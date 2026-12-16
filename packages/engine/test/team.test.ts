import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { FiringRecord, InvocationRecord } from "@pelagus/spec";
import { beforeAll, describe, expect, it } from "vitest";
import { runTeam } from "../src/run.js";
import { numbers, programNode, teamNode, writeFiles } from "./fixtures.js";

const repo = resolve(import.meta.dirname, "../../..");
beforeAll(() => {
  process.env.PYTHONPATH = join(repo, "packages/sdk-python/src");
});

const py = (body: string) => ["python3", "-c", `import pelagus_sdk\n${body}`];

/** Members: `double` maps {x} to {x: 2x}; `broken` fails; `sum` maps {items: [{x}]} to {x: sum}. */
const members = {
  "s/x.json": numbers("x"),
  "s/items.json": { type: "object", required: ["items"], properties: { items: { type: "array", items: numbers("x") } }, additionalProperties: false },
  "double.yaml": programNode("double", "s/x.json", "s/x.json", py("pelagus_sdk.run(lambda i: {'x': i['x'] * 2})")),
  "broken.yaml": programNode("broken", "s/x.json", "s/x.json", py("import sys; sys.exit('broken on purpose')")),
  "sum.yaml": programNode("sum", "s/items.json", "s/x.json", py("pelagus_sdk.run(lambda i: {'x': sum(e['x'] for e in i['items'])})")),
};

async function run(files: Record<string, unknown>, input: unknown = { x: 1 }) {
  const dir = writeFiles({ ...members, ...files });
  const result = await runTeam(join(dir, "team.yaml"), input, { runsDir: mkdtempSync(join(tmpdir(), "pelagus-runs-")) });
  const ids = readdirSync(join(result.dir, "records")).sort();
  const read = (id: string) => JSON.parse(readFileSync(join(result.dir, "records", id, "record.json"), "utf8"));
  const invocations: InvocationRecord[] = ids.filter((i) => i.includes("-invocation-")).map(read);
  const firings: FiringRecord[] = ids.filter((i) => i.includes("-firing-")).map(read);
  return { result, invocations, firings };
}

const team = (nodes: Record<string, string>, hyperedges: object, extra?: object) => teamNode("t", "s/x.json", "s/x.json", nodes, hyperedges, extra);

describe("graph scheduler", () => {
  it("runs a three-node chain and records each invocation and firing", async () => {
    const { result, invocations, firings } = await run({
      "team.yaml": team({ a: "double.yaml", b: "double.yaml", c: "double.yaml" }, {
        in: { from: "input", to: "a" }, ab: { from: "a", to: "b" }, bc: { from: "b", to: "c" }, out: { from: "c", to: "output" },
      }),
    });
    expect(result.outcome).toMatchObject({ state: "succeeded", output: { x: 8 } });
    expect(invocations.map((r) => [r.path, r.state])).toEqual([["t", "succeeded"], ["t/a", "succeeded"], ["t/b", "succeeded"], ["t/c", "succeeded"]]);
    expect(firings.map((f) => [f.path, f.outcome])).toEqual([["t/in", "delivered"], ["t/ab", "delivered"], ["t/bc", "delivered"], ["t/out", "delivered"]]);
    expect(invocations[2]!.firing).toBe(firings[1]!.id);
  });

  it("with require: any, fires with the producer that succeeded and records the one that failed", async () => {
    const { result, firings } = await run({
      "team.yaml": team({ p1: "double.yaml", p2: "broken.yaml", s: "sum.yaml" }, {
        in: { from: "input", to: ["p1", "p2"] }, gather: { from: ["p1", "p2"], to: "s", require: "any" }, out: { from: "s", to: "output" },
      }),
    });
    expect(result.outcome).toMatchObject({ state: "succeeded", output: { x: 2 } });
    const gather = firings.find((f) => f.path === "t/gather")!;
    expect(gather.items[1]).toMatchObject({ instance: "p2", state: "failed", failure: { class: "driver_error", message: "the program exited with code 1: broken on purpose" } });
  });

  it("by default (require: all) blocks the consumer, and the team fails naming the failed producer", async () => {
    const { result, invocations, firings } = await run({
      "team.yaml": team({ p1: "double.yaml", p2: "broken.yaml", s: "sum.yaml" }, {
        in: { from: "input", to: ["p1", "p2"] }, gather: { from: ["p1", "p2"], to: "s" }, out: { from: "s", to: "output" },
      }),
    });
    expect(result.run.status).toBe("failed");
    expect(result.outcome.failure).toEqual({
      class: "no_output",
      blame: "node",
      retryable: false,
      counts_as_attempt: true,
      message: "nothing was delivered to the output: t/p2 failed: driver_error: the program exited with code 1: broken on purpose",
    });
    expect(invocations.map((r) => r.path)).toEqual(["t", "t/p1", "t/p2"]);
    expect(firings.find((f) => f.path === "t/gather")!.deliveries).toEqual([
      { head: "s", status: "blocked", reason: "require all is not met: 1 of 2 required tails present (p2 failed)" },
    ]);
    expect(result.run.error).toContain("t/p2 failed");
  });

  it("takes the blame of the first cause", async () => {
    const files = { ...members, "broken.yaml": programNode("broken", "s/x.json", "s/x.json", ["no-such-program"]) };
    const { result } = await run({
      ...files,
      "team.yaml": team({ p: "broken.yaml", s: "double.yaml" }, { in: { from: "input", to: "p" }, ps: { from: "p", to: "s" }, out: { from: "s", to: "output" } }),
    });
    expect(result.outcome.failure).toMatchObject({ class: "no_output", blame: "environment" });
    expect(result.outcome.failure!.message).toContain("t/p failed: driver_error: cannot start 'no-such-program'");
  });

  it("refuses a team input that does not satisfy the team's input schema, before any member runs", async () => {
    const { result, invocations } = await run(
      { "team.yaml": team({ a: "double.yaml" }, { in: { from: "input", to: "a" }, out: { from: "a", to: "output" } }) },
      { x: "one" },
    );
    expect(result.outcome.state).toBe("refused");
    expect(invocations.map((r) => r.path)).toEqual(["t"]);
  });

  it("invokes only the heads a hyperedge names: removing a head changes who is invoked", async () => {
    const both = await run({
      "team.yaml": team({ a: "double.yaml", b: "double.yaml", s: "sum.yaml" }, { in: { from: "input", to: ["a", "b"] }, g: { from: ["a", "b"], to: "s" }, out: { from: "s", to: "output" } }),
    });
    const one = await run({
      "team.yaml": team({ a: "double.yaml", s: "sum.yaml" }, { in: { from: "input", to: ["a"] }, g: { from: ["a"], to: "s", collect: true }, out: { from: "s", to: "output" } }),
    });
    expect(both.invocations.map((r) => r.path)).toEqual(["t", "t/a", "t/b", "t/s"]);
    expect(one.invocations.map((r) => r.path)).toEqual(["t", "t/a", "t/s"]);
    expect([both.result.outcome.output, one.result.outcome.output]).toEqual([{ x: 4 }, { x: 2 }]);
  });
});

describe("sequence scheduler", () => {
  it("fires in the listed order", async () => {
    const { result, firings } = await run({
      "team.yaml": team(
        { a: "double.yaml", b: "double.yaml", s: "sum.yaml" },
        { in: { from: "input", to: ["a", "b"] }, g: { from: ["a", "b"], to: "s" }, out: { from: "s", to: "output" } },
        { schedule: { kind: "sequence", order: ["in", "g", "out"] } },
      ),
    });
    expect(result.outcome.output).toEqual({ x: 4 });
    expect(firings.map((f) => f.path)).toEqual(["t/in", "t/g", "t/out"]);
  });
});

describe("nested teams", () => {
  const inner = (backAdmit: object = {}) =>
    teamNode("inner", "s/x.json", "s/x.json", { a: "double.yaml" }, { in: { from: "input", to: "a" }, back: { from: "a", to: "output", ...backAdmit } });
  const outer = team({ sub: "inner.yaml", c: "double.yaml" }, { in: { from: "input", to: "sub" }, mid: { from: "sub", to: "c" }, out: { from: "c", to: "output" } });

  it("records a nested team's members under the outer instance path", async () => {
    const { result, invocations } = await run({ "inner.yaml": inner(), "team.yaml": outer });
    expect(result.outcome.output).toEqual({ x: 4 });
    expect(invocations.map((r) => r.path)).toEqual(["t", "t/sub", "t/sub/a", "t/c"]);
  });

  it("fails the outer team, naming the rejection, when the nested team's output hyperedge is rejected", async () => {
    const reject = { admit: { predicates: [{ field: "x", op: "gt", value: 100 }] } };
    const { result, invocations, firings } = await run({ "inner.yaml": inner(reject), "team.yaml": outer });
    expect(firings.find((f) => f.path === "t/sub/back")).toMatchObject({ outcome: "rejected", reason: "no item is admissible" });
    const sub = invocations.find((r) => r.path === "t/sub")!;
    expect(sub.failure).toMatchObject({ class: "no_output", message: "nothing was delivered to the output: t/sub/back rejected: no item is admissible" });
    expect(result.outcome.failure!.message).toBe(
      "nothing was delivered to the output: t/sub failed: no_output: nothing was delivered to the output: t/sub/back rejected: no item is admissible",
    );
    expect(invocations.map((r) => r.path)).toEqual(["t", "t/sub", "t/sub/a"]);
  });
});
