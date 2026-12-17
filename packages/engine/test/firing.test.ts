import { join, resolve } from "node:path";
import type { CanonicalHyperedge, FiringEntry } from "@pelagus/spec";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openRun } from "../src/engine.js";
import { checkPredicate } from "../src/firing/admit.js";
import { combineKind } from "../src/firing/combine.js";
import { distributeKind } from "../src/firing/distribute.js";
import { fire } from "../src/firing/fire.js";
import { selectKind } from "../src/firing/select.js";
import type { Source } from "../src/firing/types.js";
import { invoke } from "../src/invoke.js";
import { readJournal } from "../src/journal/reader.js";
import { loadManifestOrThrow } from "../src/load/index.js";
import { createValidator } from "../src/validate.js";
import { numbers, programNode, removeTempDirs, tempDir, writeFiles } from "./fixtures.js";

afterAll(removeTempDirs);

const repo = resolve(import.meta.dirname, "../../..");
beforeAll(() => {
  process.env.PYTHONPATH = join(repo, "packages/sdk-python/src");
});

type Stages = Partial<Pick<CanonicalHyperedge, "admit" | "combine" | "select" | "distribute">>;

/** A canonical hyperedge written out by hand. */
function edge(from: string[], to: string[], stages: Stages = {}, optional: string[] = []): CanonicalHyperedge {
  return {
    id: "h",
    from: from.map((instance) => ({ instance, optional: optional.includes(instance) })),
    to: to.map((instance) => ({ instance, optional: false })),
    when: { ready: "all" },
    admit: { accepts: "none", predicates: [], validators: [], require: "all", ...stages.admit },
    combine: stages.combine ?? { kind: "pass" },
    select: stages.select ?? { kind: "all" },
    distribute: stages.distribute ?? { kind: "single" },
  };
}

/** The digest an item cites for its source; any well-formed digest serves here. */
const SOURCE_ENTRY = `sha256:${"a".repeat(64)}`;
const ok = (value: unknown): Source => ({ state: "succeeded", value, record: SOURCE_ENTRY });
const failed: Source = {
  state: "failed",
  failure: { class: "driver_error", blame: "node", retryable: true, counts_as_attempt: true, message: "boom" },
  cause: { path: "t/b", message: "b failed: boom", blame: "node" },
};

/** A run to fire in: opened on a trivial node, so its journal starts with run_started. */
function scratchEngine() {
  const dir = writeFiles({ "x.json": numbers("x"), "n.yaml": { ...(programNode("n", "x.json", "x.json") as object), driver: { kind: "program", command: ["true"], sources: [] } } });
  return openRun(loadManifestOrThrow(join(dir, "n.yaml")), { runsDir: tempDir("pelagus-runs-") }, invoke);
}

/** Fires `definition` with the given sources; heads take anything unless `headSchemas` says otherwise. Returns the result and the committed entry. */
async function run(definition: CanonicalHyperedge, sources: Record<string, Source>, options: { accepts?: object[]; headSchemas?: Record<string, object> } = {}) {
  const engine = scratchEngine();
  const headSchemas = Object.fromEntries(definition.to.map((e) => [e.instance, options.headSchemas?.[e.instance] ?? {}]));
  const result = await fire({
    hyperedge: { definition, accepts: options.accepts ?? [], headSchemas, dir: repo },
    hyperedgeDigest: SOURCE_ENTRY,
    path: "t/h",
    parent: SOURCE_ENTRY,
    sourceOf: (i) => sources[i]!,
    validator: createValidator(),
    engine,
  });
  engine.run.release();
  const lines = readJournal(engine.run.journalFile, createValidator()).lines;
  const record = lines.at(-1)!.entry as FiringEntry;
  return { result, record, firingEntries: lines.filter((l) => l.entry.kind === "firing").length };
}

const delivered = (r: { result: { deliveries: { head: string; status: string; value?: unknown }[] } }) =>
  Object.fromEntries(r.result.deliveries.map((d) => [d.head, d.status === "delivered" ? d.value : d.status]));

describe("require: present or not", () => {
  it("does not fire when a required tail failed (default all), blocks the heads and names the source", async () => {
    const { result, record } = await run(edge(["a", "b"], ["c"], { combine: { kind: "collect" } }), { a: ok(1), b: failed });
    expect(result.outcome).toBe("not_fired");
    expect(result.reason).toBe("require all is not met: 1 of 2 required tails present (b failed)");
    expect(delivered({ result })).toEqual({ c: "blocked" });
    expect(result.cause).toEqual({ path: "t/b", message: "b failed: boom", blame: "node" });
    expect(record.items[1]).toMatchObject({ instance: "b", state: "failed", failure: { class: "driver_error", message: "boom" } });
  });

  it("fires with the rest under require: any", async () => {
    const def = edge(["a", "b"], ["c"], { admit: { accepts: "none", predicates: [], validators: [], require: "any" }, combine: { kind: "collect" } });
    const { result, record } = await run(def, { a: ok(1), b: failed });
    expect(delivered({ result })).toEqual({ c: { items: [1] } });
    expect(record.admissions).toEqual([
      { item: 0, admission: "admissible", reasons: [] },
      { item: 1, admission: "absent", reasons: ["source failed"] },
    ]);
  });

  it("ignores an optional tail, and propagates skipped from a skipped required tail", async () => {
    const opt = await run(edge(["a", "b"], ["c"], { combine: { kind: "collect" } }, ["b"]), { a: ok(1), b: failed });
    expect(opt.result.outcome).toBe("delivered");
    const skipped = await run(edge(["a"], ["c"]), { a: { state: "skipped", cause: { path: "t/x", message: "x rejected", blame: "node" } } });
    expect(skipped.result.outcome).toBe("not_fired");
    expect(delivered(skipped)).toEqual({ c: "skipped" });
  });
});

describe("require: a number", () => {
  const def = edge(["a", "b", "c"], ["d"], { admit: { accepts: "none", predicates: [], validators: [], require: 2 }, combine: { kind: "collect" } });

  it("fires when that many required tails are present", async () => {
    expect(delivered(await run(def, { a: ok(1), b: failed, c: ok(3) }))).toEqual({ d: { items: [1, 3] } });
  });

  it("does not fire when fewer are present", async () => {
    const r = await run(def, { a: ok(1), b: failed, c: failed });
    expect(r.result).toMatchObject({ outcome: "not_fired", reason: "require 2 is not met: 1 of 3 required tails present (b failed, c failed)" });
  });
});

describe("admit", () => {
  it("rejects an item that fails accepts, keeps its value and reason, and goes on with the rest", async () => {
    const def = edge(["a", "b"], ["c"], { combine: { kind: "rank", field: "y", order: "max" }, select: { kind: "top-k", k: 1 } });
    const { result, record } = await run(def, { a: ok({ y: "high" }), b: ok({ y: 2 }) }, { accepts: [numbers("y")] });
    expect(delivered({ result })).toEqual({ c: { y: 2 } });
    expect(record.items[0]!.value).toEqual({ y: "high" });
    expect(record.admissions[0]).toEqual({ item: 0, admission: "rejected", reasons: ["accepts: /y: must be number", "rank: 'y' is missing or not a number"] });
  });

  it("is rejected with skipped heads when nothing is admissible", async () => {
    const def = edge(["a"], ["c"], { admit: { accepts: "none", predicates: [{ field: "y", op: "gt", value: 5 }], validators: [], require: "all" } });
    const { result } = await run(def, { a: ok({ y: 2 }) });
    expect(result.outcome).toBe("rejected");
    expect(delivered({ result })).toEqual({ c: "skipped" });
  });

  it("records every declared reason in order: accepts, predicates, then what combine needs", async () => {
    const def = edge(["a", "b"], ["d"], {
      admit: { accepts: "none", predicates: [{ field: "ok", op: "eq", value: true }], validators: [], require: "all" },
      combine: { kind: "rank", field: "u", order: "min" },
      select: { kind: "first" },
    });
    const { record } = await run(def, { a: ok({ ok: false, u: "x" }), b: ok({ ok: true, u: 1 }) }, { accepts: [{ type: "object", required: ["id"] }] });
    expect(record.admissions[0]!.reasons).toEqual([
      "accepts: /: must have required property 'id'",
      "predicate ok eq true: got false",
      "rank: 'u' is missing or not a number",
    ]);
  });

  it.each([
    [{ field: "p", op: "eq", value: true }, { p: true }, undefined],
    [{ field: "p", op: "eq", value: true }, { p: false }, "predicate p eq true: got false"],
    [{ field: "m.s", op: "ge", value: 0.5 }, { m: { s: 0.5 } }, undefined],
    [{ field: "m.s", op: "lt", value: 0.5 }, { m: { s: 0.5 } }, "predicate m.s lt 0.5: got 0.5"],
    [{ field: "k", op: "in", value: ["x", "y"] }, { k: "y" }, undefined],
    [{ field: "k", op: "ne", value: "y" }, { k: "y" }, 'predicate k ne "y": got "y"'],
    [{ field: "k", op: "gt", value: 1 }, { k: "2" }, 'predicate k gt 1: "2" is not comparable as a number'],
    [{ field: "q", op: "eq", value: 1 }, {}, "predicate q eq 1: field 'q' is missing"],
    [{ field: "constructor", op: "ne", value: 1 }, {}, "predicate constructor ne 1: field 'constructor' is missing"],
    [{ field: "toString", op: "ne", value: 1 }, { a: 1 }, "predicate toString ne 1: field 'toString' is missing"],
  ] as const)("predicate %j on %j", (predicate, value, expected) => {
    expect(checkPredicate(value, predicate as never)).toBe(expected);
  });
});

describe("combine and select", () => {
  const three = { a: ok({ u: 0.3 }), b: ok({ u: 0.1 }), c: ok({ u: 0.2 }) };

  it("ranks by a field and keeps the best; reversing the order changes the choice", async () => {
    const min = await run(edge(["a", "b", "c"], ["d"], { combine: { kind: "rank", field: "u", order: "min" }, select: { kind: "top-k", k: 1 } }), three);
    expect(delivered(min)).toEqual({ d: { u: 0.1 } });
    expect(min.record.combine!.ranking).toEqual([{ item: 1, value: 0.1 }, { item: 2, value: 0.2 }, { item: 0, value: 0.3 }]);
    const max = await run(edge(["a", "b", "c"], ["d"], { combine: { kind: "rank", field: "u", order: "max" }, select: { kind: "top-k", k: 1 } }), three);
    expect(delivered(max)).toEqual({ d: { u: 0.3 } });
  });

  it("resolves ties to declared order", async () => {
    const tie = { a: ok({ u: 1, n: "a" }), b: ok({ u: 1, n: "b" }) };
    const r = await run(edge(["a", "b"], ["d"], { combine: { kind: "rank", field: "u", order: "max" }, select: { kind: "first" } }), tie);
    expect(delivered(r)).toEqual({ d: { u: 1, n: "a" } });
  });

  it("rejects, once and at admit, an item whose rank field is missing or not a number", async () => {
    const def = edge(["a", "b"], ["d"], { combine: { kind: "rank", field: "u", order: "min" }, select: { kind: "top-k", k: 1 } });
    const r = await run(def, { a: ok({ v: 1 }), b: ok({ u: 5 }) });
    expect(delivered(r)).toEqual({ d: { u: 5 } });
    expect(r.record.admissions).toEqual([
      { item: 0, admission: "rejected", reasons: ["rank: 'u' is missing or not a number"] },
      { item: 1, admission: "admissible", reasons: [] },
    ]);
    expect(r.record.combine!.ranking).toEqual([{ item: 1, value: 5 }]);
    const none = await run(def, { a: ok({ v: 1 }), b: ok({ u: "5" }) });
    expect(none.result).toMatchObject({ outcome: "rejected", reason: "no item is admissible" });
  });

  it("collects every admissible item into one unit", async () => {
    const r = await run(edge(["a", "b"], ["d"], { combine: { kind: "collect" } }), { a: ok(1), b: ok(2) });
    expect(delivered(r)).toEqual({ d: { items: [1, 2] } });
  });

  it("maps named tails and paths into one object", async () => {
    const def = edge(["a", "b"], ["d"], { combine: { kind: "map", fields: { plan: { tail: 0 }, code: { tail: 1, path: "src.main" } } } });
    const r = await run(def, { a: ok({ step: 1 }), b: ok({ src: { main: "x = 1" } }) });
    expect(delivered(r)).toEqual({ d: { plan: { step: 1 }, code: "x = 1" } });
    expect(r.record.combine!.units[0]!.sources).toEqual([0, 1]);
  });

  it("fails the firing when a map path does not resolve, and delivers nothing", async () => {
    const def = edge(["a", "b"], ["d"], { combine: { kind: "map", fields: { plan: { tail: 0 }, code: { tail: 1, path: "src.main" } } } });
    const r = await run(def, { a: ok({ step: 1 }), b: ok({ src: {} }) });
    expect(r.result).toMatchObject({ outcome: "failed", reason: "map: 'src.main' does not resolve in the value of b" });
    expect(delivered(r)).toEqual({ d: "blocked" });
  });
});

describe("distribute", () => {
  it("replicates with per-head additions, an added field replacing an existing one", async () => {
    const def = edge(["input"], ["a", "b"], { distribute: { kind: "replicate", with: { a: { seed: 1 }, b: { seed: 2, n: 9 } } } });
    const r = await run(def, { input: ok({ n: 400 }) });
    expect(delivered(r)).toEqual({ a: { n: 400, seed: 1 }, b: { n: 9, seed: 2 } });
  });

  it("after pass, pairs tail i with head i and leaves a hole where a tail was filtered", async () => {
    const admit = { accepts: "none" as const, predicates: [{ field: "ok", op: "eq" as const, value: true }], validators: [], require: "all" as const };
    const sources = { p1: ok({ ok: true, n: 1 }), p2: ok({ ok: false, n: 2 }), p3: ok({ ok: true, n: 3 }) };
    const skip = await run(edge(["p1", "p2", "p3"], ["c1", "c2", "c3"], { admit, distribute: { kind: "per-item", on_short: "skip" } }), sources);
    expect(delivered(skip)).toEqual({ c1: { ok: true, n: 1 }, c2: "skipped", c3: { ok: true, n: 3 } });
    expect(skip.result.deliveries[1]!.reason).toBe("tail p2 rejected: predicate ok eq true: got false");
    const fail = await run(edge(["p1", "p2", "p3"], ["c1", "c2", "c3"], { admit, distribute: { kind: "per-item", on_short: "fail" } }), sources);
    expect(fail.result).toMatchObject({ outcome: "failed", reason: "per-item has no unit for c2 (tail p2 rejected: predicate ok eq true: got false); on_short is fail" });
    expect(delivered(fail)).toEqual({ c1: "blocked", c2: "blocked", c3: "blocked" });
  });

  it("names the failed source as the reason a head got no unit", async () => {
    const admit = { accepts: "none" as const, predicates: [], validators: [], require: "any" as const };
    const r = await run(edge(["p1", "p2"], ["c1", "c2"], { admit, distribute: { kind: "per-item", on_short: "skip" } }), { p1: ok({ n: 1 }), p2: failed });
    expect(r.result.deliveries[1]).toEqual({ head: "c2", status: "skipped", reason: "tail p2 failed: driver_error: boom" });
  });

  it("many-to-many: three tails, rank, top-2, per-item to two heads, all recorded", async () => {
    const def = edge(["a", "b", "c"], ["x", "y"], {
      admit: { accepts: "none", predicates: [{ field: "u", op: "lt", value: 0.25 }], validators: [], require: "all" },
      combine: { kind: "rank", field: "u", order: "min" },
      select: { kind: "top-k", k: 2 },
      distribute: { kind: "per-item", on_short: "skip" },
    });
    const { result, record } = await run(def, { a: ok({ u: 0.3 }), b: ok({ u: 0.1 }), c: ok({ u: 0.2 }) });
    expect(delivered({ result })).toEqual({ x: { u: 0.1 }, y: { u: 0.2 } });
    expect(record.items.map((i) => [i.instance, i.value])).toEqual([["a", { u: 0.3 }], ["b", { u: 0.1 }], ["c", { u: 0.2 }]]);
    expect(record.admissions.map((a) => a.admission)).toEqual(["rejected", "admissible", "admissible"]);
    expect(record.admissions[0]!.reasons).toEqual(["predicate u lt 0.25: got 0.3"]);
    expect(record.combine!.ranking).toEqual([{ item: 1, value: 0.1 }, { item: 2, value: 0.2 }]);
    expect(record.selection).toEqual([0, 1]);
    expect(record.outcome).toBe("delivered");
  });

  it("after rank, a shortfall leaves heads skipped or fails, as declared", async () => {
    const def = (onShort: "skip" | "fail") =>
      edge(["a", "b"], ["x", "y"], { combine: { kind: "rank", field: "u", order: "min" }, distribute: { kind: "per-item", on_short: onShort } });
    const sources = { a: ok({ u: 1 }), b: ok({ v: 2 }) };
    expect(delivered(await run(def("skip"), sources))).toEqual({ x: { u: 1 }, y: "skipped" });
    expect((await run(def("fail"), sources)).result.outcome).toBe("failed");
  });

  it("fails the firing when a delivery does not fit its head, and delivers nothing", async () => {
    const def = edge(["input"], ["a", "b"], { distribute: { kind: "replicate", with: { a: { y: 1 }, b: { y: "two" } } } });
    const r = await run(def, { input: ok({}) }, { headSchemas: { a: numbers("y"), b: numbers("y") } });
    expect(r.result).toMatchObject({ outcome: "failed", reason: "the delivery to b does not fit its input: /y: must be number" });
    expect(delivered(r)).toEqual({ a: "blocked", b: "blocked" });
  });

  it("delivers to fewer heads when one head is removed from the hyperedge", async () => {
    const both = await run(edge(["input"], ["a", "b"], { distribute: { kind: "replicate", with: {} } }), { input: ok({ n: 1 }) });
    const one = await run(edge(["input"], ["a"], { distribute: { kind: "replicate", with: {} } }), { input: ok({ n: 1 }) });
    expect(Object.keys(delivered(both))).toEqual(["a", "b"]);
    expect(Object.keys(delivered(one))).toEqual(["a"]);
  });
});

describe("stage programs and validators (real subprocess)", () => {
  const validator = (code: string, wall = 30) => ({ id: "check", command: ["python3", "-c", code], sources: [], wall_seconds: wall });
  const withValidator = (code: string, wall?: number) =>
    edge(["a", "b"], ["d"], { admit: { accepts: "none", predicates: [], validators: [validator(code, wall)], require: "all" }, combine: { kind: "collect" } });
  const sources = { a: ok({ r: 2 }), b: ok({ r: 1 }) };

  it("rejects through the verdict file, keeping the value and the reason", async () => {
    const code = "import pelagus_sdk\nif pelagus_sdk.item()['value']['r'] >= 2: pelagus_sdk.reject('resolution too coarse')\npelagus_sdk.accept()";
    const { result, record } = await run(withValidator(code), sources);
    expect(delivered({ result })).toEqual({ d: { items: [{ r: 1 }] } });
    expect(record.admissions[0]).toEqual({ item: 0, admission: "rejected", reasons: ["validator check: resolution too coarse"] });
    expect(record.items[0]!.value).toEqual({ r: 2 });
  });

  it("fails the firing when the validator raises an exception (exit 1), never reading it as a rejection", async () => {
    const { result, record, firingEntries } = await run(withValidator("raise RuntimeError('bug in the check')"), sources);
    expect(result.outcome).toBe("failed");
    expect(result.reason).toBe("validator check item 0 exited with code 1: RuntimeError: bug in the check");
    expect(delivered({ result })).toEqual({ d: "blocked" });
    expect([firingEntries, record.outcome, record.id]).toEqual([1, "failed", result.id]);
  });

  it("commits an engine defect inside a stage as a failed firing, then raises it", async () => {
    const engine = scratchEngine();
    const definition = edge(["a"], ["c"], { combine: { kind: "unheard-of" } as never });
    const hyperedge = { definition, accepts: [], headSchemas: { c: {} }, dir: repo };
    const firing = fire({ hyperedge, hyperedgeDigest: SOURCE_ENTRY, path: "t/h", parent: SOURCE_ENTRY, sourceOf: () => ok(1), validator: createValidator(), engine });
    await expect(firing).rejects.toThrow("no combine kind 'unheard-of'");
    engine.run.release();
    const last = readJournal(engine.run.journalFile, createValidator()).lines.at(-1)!.entry;
    expect(last).toMatchObject({ kind: "firing", outcome: "failed", reason: "no combine kind 'unheard-of'" });
  });

  it("fails the firing on a malformed verdict", async () => {
    const code = "import json,os; open(os.environ['PELAGUS_VERDICT'],'w').write(json.dumps({'accept': False}))";
    const { result } = await run(withValidator(code), sources);
    expect(result.outcome).toBe("failed");
    expect(result.reason).toBe(
      'validator check wrote a malformed verdict {"accept":false}; expected {"accept": true} or {"accept": false, "reasons": ["..."]}',
    );
  });

  it("fails the firing when a validator exits 0 without a verdict, so it cannot admit everything", async () => {
    const { result } = await run(withValidator("pass"), sources);
    expect(result).toMatchObject({ outcome: "failed", reason: 'validator check exited 0 without writing its verdict to PELAGUS_VERDICT; expected {"accept": true} or {"accept": false, "reasons": ["..."]}' });
  });

  it("fails the firing when a stage program times out", async () => {
    const def = edge(["a", "b"], ["d"], { combine: { kind: "program", command: ["python3", "-c", "import time; time.sleep(30)"], sources: [], wall_seconds: 1 } });
    const { result } = await run(def, sources);
    expect(result).toMatchObject({ outcome: "failed", reason: "combine program exceeded its wall-time limit of 1 s" });
  });

  const program = (code: string) => ({ kind: "program" as const, command: ["python3", "-c", `import json,os; i=json.load(open(os.environ['PELAGUS_INPUT'])); json.dump(${code}, open(os.environ['PELAGUS_OUTPUT'],'w'))`], sources: [], wall_seconds: 30 });
  const three = { a: ok({ n: 1 }), b: ok({ n: 2 }), c: ok({ n: 3 }) };

  it("uses a select program's choice, in its order", async () => {
    const def = edge(["a", "b", "c"], ["x", "y"], { select: program("{'selected': [2, 0]}"), distribute: { kind: "per-item", on_short: "fail" }, combine: { kind: "rank", field: "n", order: "min" } });
    expect(delivered(await run(def, three))).toEqual({ x: { n: 3 }, y: { n: 1 } });
  });

  it.each([
    ["a duplicate index", "{'selected': [0, 0]}", "select program chose unit 0, which does not exist or is chosen twice"],
    ["an index out of range", "{'selected': [5]}", "select program chose unit 5, which does not exist or is chosen twice"],
  ])("fails the firing when a select program gives %s", async (_name, code, reason) => {
    const def = edge(["a", "b", "c"], ["d"], { combine: { kind: "collect" }, select: program(code) });
    expect((await run(def, three)).result).toMatchObject({ outcome: "failed", reason });
  });

  it("uses a distribute program's deliveries, skipping a head it leaves out, and fails on an unknown head", async () => {
    const def = (code: string) => edge(["input"], ["x", "y"], { distribute: program(code) });
    const r = await run(def("{'deliveries': {'y': i['units'][0]['value']}}"), { input: ok({ n: 7 }) });
    expect(delivered(r)).toEqual({ x: "skipped", y: { n: 7 } });
    const bad = await run(def("{'deliveries': {'z': 1}}"), { input: ok({ n: 7 }) });
    expect(bad.result).toMatchObject({ outcome: "failed", reason: "distribute program delivered to z, which are not heads" });
  });

  it.each([
    ["an item that is not admissible", "{'units': [{'value': 1, 'sources': [5]}]}", "combine program cited item 5 as a source, which is not an admissible item or is cited twice"],
    ["the same item twice", "{'units': [{'value': 1, 'sources': [0, 0]}]}", "combine program cited item 0 as a source, which is not an admissible item or is cited twice"],
  ])("fails the firing when a combine program's unit cites %s", async (_name, code, reason) => {
    const def = edge(["a", "b"], ["d"], { combine: program(code) });
    expect((await run(def, sources)).result).toMatchObject({ outcome: "failed", reason });
  });

  it("uses a combine program's units", async () => {
    const code = "import json,os; i=json.load(open(os.environ['PELAGUS_INPUT'])); json.dump({'units': [{'value': {'sum': sum(x['value']['r'] for x in i['items'])}}]}, open(os.environ['PELAGUS_OUTPUT'],'w'))";
    const def = edge(["a", "b"], ["d"], { combine: { kind: "program", command: ["python3", "-c", code], sources: [], wall_seconds: 30 } });
    expect(delivered(await run(def, sources))).toEqual({ d: { sum: 3 } });
  });
});

describe("stage kind lookups", () => {
  it("give the descriptor of every declared kind", () => {
    for (const kind of ["pass", "collect", "map", "rank", "program"] as const) expect(typeof combineKind(kind).run).toBe("function");
    for (const kind of ["all", "first", "top-k", "program"] as const) expect(typeof selectKind(kind).run).toBe("function");
    for (const kind of ["single", "replicate", "per-item", "program"] as const) expect(typeof distributeKind(kind).run).toBe("function");
  });

  it("name an unknown kind, which only an engine defect can produce", () => {
    expect(() => combineKind("x" as never)).toThrow("no combine kind 'x'");
    expect(() => selectKind("x" as never)).toThrow("no select kind 'x'");
    expect(() => distributeKind("toString" as never)).toThrow("no distribute kind 'toString'");
  });
});
