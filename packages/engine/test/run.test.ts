import { cpSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { getEventListeners } from "node:events";
import { join, relative, resolve } from "node:path";
import { type FiringRecord, FiringRecord as FiringRecordSchema, type InvocationRecord, InvocationRecord as InvocationRecordSchema, RunRecord } from "@pelagus/spec";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { ConfigError, createValidator, loadManifest, runTeam } from "../src/index.js";
import { gone, pidOnceWritten, removeTempDirs, sleeperTeam, tempDir } from "./fixtures.js";

afterAll(removeTempDirs);

const repo = resolve(import.meta.dirname, "../../..");
const example = join(repo, "examples/best-of-three");
const input = JSON.parse(readFileSync(join(example, "input.json"), "utf8"));

beforeAll(() => {
  // The example nodes import pelagus_sdk; use the copy in this repository.
  process.env.PYTHONPATH = join(repo, "packages/sdk-python/src");
});

/** Copies the example to a temporary directory and applies `edit` to its team manifest. */
function exampleCopy(edit: (team: Record<string, any>) => void = () => {}): string {
  const dir = tempDir("pelagus-test-");
  cpSync(example, dir, { recursive: true });
  const teamFile = join(dir, "team.yaml");
  const team = parse(readFileSync(teamFile, "utf8"));
  edit(team);
  writeFileSync(teamFile, stringify(team));
  return teamFile;
}

async function run(teamFile: string, teamInput: unknown = input) {
  const result = await runTeam(teamFile, teamInput, { runsDir: tempDir("pelagus-runs-") });
  const ids = readdirSync(join(result.dir, "records")).sort();
  const read = (id: string) => JSON.parse(readFileSync(join(result.dir, "records", id, "record.json"), "utf8"));
  const invocations: InvocationRecord[] = ids.filter((i) => i.includes("-invocation-")).map(read);
  const firings: FiringRecord[] = ids.filter((i) => i.includes("-firing-")).map(read);
  const firing = (id: string) => firings.find((f) => f.path === `best-of-three/${id}`)!;
  return { result, invocations, firings, firing };
}

/** The instance a firing delivered to its single head came from, read through the record's own indices. */
function chosenSource(f: FiringRecord): string {
  const unit = f.combine!.units[f.selection![0]!]!;
  return f.items[unit.sources[0]!]!.instance;
}

describe("best-of-three, as at 03e8a33", () => {
  it("leaves out the faulty run, keeps the most precise one, and records everything", async () => {
    const { result, invocations, firings, firing } = await run(join(example, "team.yaml"));
    expect(result.run.status).toBe("succeeded");
    const schemas = createValidator();
    expect(schemas.check(RunRecord, result.run).errors).toEqual([]);
    for (const r of invocations) expect(schemas.check(InvocationRecordSchema, r).errors).toEqual([]);
    for (const f of firings) expect(schemas.check(FiringRecordSchema, f).errors).toEqual([]);

    const simB = invocations.find((r) => r.path === "best-of-three/sim-b")!;
    expect(simB.state).toBe("failed");
    expect(simB.failure!.class).toBe("output_invalid");
    expect(simB.failure!.message).toContain("must have required property 'uncertainty'");

    const keep = firing("keep-most-precise");
    expect(keep.admissions.map((a) => a.admission)).toEqual(["admissible", "absent", "admissible"]);
    expect(keep.combine!.ranking).toEqual([{ item: 2, value: 0.049911 }, { item: 0, value: 0.094547 }]);
    expect(chosenSource(keep)).toBe("sim-c");

    const simC = invocations.find((r) => r.path === "best-of-three/sim-c")!;
    expect(simC.files).toEqual(["files/events.csv"]);
    expect(existsSync(join(result.dir, "records", simC.id, "files/events.csv"))).toBe(true);

    expect(result.outcome.output).toEqual({
      estimate: 4.925098,
      uncertainty: 0.049911,
      seed: 3,
      resolution: 1,
      text: "Estimated value 4.925 ± 0.050, from the run with resolution 1 (seed 3).",
    });
  });

  it("loads to the canonical definition written out by hand", () => {
    const loaded = loadManifest(join(example, "team.yaml"));
    expect(loaded.problems).toEqual([]);
    expect(loaded.loose).toEqual([]);
    const tail = (instance: string) => ({ instance, optional: false });
    const admit = (accepts: string, require: string) => ({ accepts, predicates: [], validators: [], require });
    const when = { ready: "all" };
    expect(loaded.node!.team!.hyperedges.map((h) => h.definition)).toEqual([
      {
        id: "hand-out",
        from: [tail("input")],
        to: [tail("sim-a"), tail("sim-b"), tail("sim-c")],
        when,
        admit: admit("none", "all"),
        combine: { kind: "pass" },
        select: { kind: "all" },
        distribute: {
          kind: "replicate",
          with: { "sim-a": { seed: 1, resolution: 2 }, "sim-b": { seed: 2, resolution: 0.5, inject_fault: true }, "sim-c": { seed: 3, resolution: 1 } },
        },
      },
      {
        id: "keep-most-precise",
        from: [tail("sim-a"), tail("sim-b"), tail("sim-c")],
        to: [tail("summarize")],
        when,
        admit: admit("none", "any"),
        combine: { kind: "rank", field: "uncertainty", order: "min" },
        select: { kind: "top-k", k: 1 },
        distribute: { kind: "single" },
      },
      {
        id: "hand-back",
        from: [tail("summarize")],
        to: [tail("output")],
        when,
        admit: admit("heads", "all"),
        combine: { kind: "pass" },
        select: { kind: "all" },
        distribute: { kind: "single" },
      },
    ]);
    expect(loaded.node!.team!.schedule).toEqual({ kind: "graph" });
    const sources = Object.fromEntries(Object.entries(loaded.node!.team!.instances).map(([id, i]) => [id, i.node.sources]));
    expect(sources).toEqual({ "sim-a": ["simulate.py"], "sim-b": ["simulate.py"], "sim-c": ["simulate.py"], summarize: ["summarize.py"] });
  });
});

describe("old behaviours in the new form", () => {
  it("onReject: fail is require: all; the run fails and names sim-b", async () => {
    const team = exampleCopy((t) => (t.driver.hyperedges["keep-most-precise"].require = "all"));
    const { result, firing } = await run(team);
    expect(result.run.status).toBe("failed");
    expect(firing("keep-most-precise").outcome).toBe("not_fired");
    expect(result.run.error).toContain("best-of-three/sim-b failed: output_invalid");
    expect(result.run.error).toContain("uncertainty");
  });

  it("onReject: retry for an output that fails its own schema is attempts on the instance", async () => {
    const team = exampleCopy((t) => (t.driver.nodes["sim-b"].attempts = 3));
    const { result, invocations } = await run(team);
    expect(result.run.status).toBe("succeeded");
    const simB = invocations.filter((r) => r.path === "best-of-three/sim-b");
    expect(simB.map((r) => [r.attempt, r.state])).toEqual([[1, "failed"], [2, "failed"], [3, "failed"]]);
  });

  it("a validator rejects the coarsest run at admit; the record keeps its value and reason", async () => {
    const team = exampleCopy((t) => {
      t.driver.hyperedges["keep-most-precise"].admit = {
        validators: [
          {
            id: "max-resolution",
            command: ["python3", "-c", "import pelagus_sdk\nif pelagus_sdk.item()['value']['resolution'] >= 2: pelagus_sdk.reject('resolution too coarse')\npelagus_sdk.accept()"],
          },
        ],
      };
    });
    const { result, firing } = await run(team);
    expect(result.run.status).toBe("succeeded");
    const keep = firing("keep-most-precise");
    expect(keep.admissions[0]).toEqual({ item: 0, admission: "rejected", reasons: ["validator max-resolution: resolution too coarse"] });
    expect(keep.items[0]!.value).toMatchObject({ seed: 1, resolution: 2 });
    expect(chosenSource(keep)).toBe("sim-c");
  });

  it("reversing the rank order chooses another run", async () => {
    const team = exampleCopy((t) => (t.driver.hyperedges["keep-most-precise"].order = "max"));
    const { result, firing } = await run(team);
    expect(chosenSource(firing("keep-most-precise"))).toBe("sim-a");
    expect(result.outcome.output).toMatchObject({ seed: 1, resolution: 2 });
  });
});

describe("the runs directory", () => {
  it("may be given as a relative path, as the CLI's default is", async () => {
    const runsDir = relative(process.cwd(), tempDir("pelagus-runs-"));
    const result = await runTeam(join(example, "team.yaml"), input, { runsDir });
    expect(result.run.status).toBe("succeeded");
  });
});

describe("signal handlers in library use", () => {
  const counts = () => [process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")];

  it("are not installed by runTeam without exitOnSignal, during or after the run", async () => {
    const before = counts();
    const running = runTeam(join(example, "team.yaml"), input, { runsDir: tempDir("pelagus-runs-") });
    expect(counts()).toEqual(before);
    await new Promise((r) => setTimeout(r, 100));
    expect(counts()).toEqual(before);
    await running;
    expect(counts()).toEqual(before);
  });

  it("with exitOnSignal are installed during the run and removed after it", async () => {
    const before = counts();
    const running = runTeam(join(example, "team.yaml"), input, { runsDir: tempDir("pelagus-runs-"), exitOnSignal: true });
    expect(counts()).toEqual(before.map((n) => n + 1));
    await running;
    expect(counts()).toEqual(before);
  });
});

describe("stopping a run from a library caller (abort signal, real processes)", () => {
  const runJson = (runs: string) => JSON.parse(readFileSync(join(runs, readdirSync(runs)[0]!, "run.json"), "utf8"));

  it("stops the running program, records the run as interrupted and rejects with the abort reason", async () => {
    const { teamFile, pidFile } = sleeperTeam();
    const runs = tempDir("pelagus-runs-");
    const controller = new AbortController();
    const running = runTeam(teamFile, { x: 1 }, { runsDir: runs, signal: controller.signal });
    const sleeper = await pidOnceWritten(pidFile);
    const reason = new Error("the caller gave up");
    const abortedAt = Date.now();
    controller.abort(reason);
    await expect(running).rejects.toBe(reason);
    expect(Date.now() - abortedAt).toBeLessThan(2000);
    expect(await gone(sleeper)).toBe(true);
    expect(runJson(runs)).toMatchObject({ status: "failed", error: "interrupted: abort: the caller gave up" });
    expect(getEventListeners(controller.signal, "abort")).toEqual([]);
  });

  it("starts no program when the signal is already aborted", async () => {
    const { teamFile, pidFile } = sleeperTeam();
    const runs = tempDir("pelagus-runs-");
    const reason = new Error("never mind");
    await expect(runTeam(teamFile, { x: 1 }, { runsDir: runs, signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
    expect(readdirSync(join(runs, readdirSync(runs)[0]!, "work"))).toEqual([]);
    expect(existsSync(pidFile)).toBe(false);
    expect(runJson(runs)).toMatchObject({ status: "failed", error: "interrupted: abort: never mind" });
  });

  it("has no effect after the run ended, and leaves no listener", async () => {
    const controller = new AbortController();
    const runs = tempDir("pelagus-runs-");
    const result = await runTeam(join(example, "team.yaml"), input, { runsDir: runs, signal: controller.signal });
    expect(getEventListeners(controller.signal, "abort")).toEqual([]);
    controller.abort();
    expect(result.run.status).toBe("succeeded");
    expect(runJson(runs).status).toBe("succeeded");
  });
});

describe("failures", () => {
  it("records a program that cannot start, and fails the run naming it", async () => {
    const team = exampleCopy();
    const nodeFile = join(team, "..", "nodes/simulate.yaml");
    const node = parse(readFileSync(nodeFile, "utf8"));
    node.driver.command = ["definitely-not-a-program"];
    writeFileSync(nodeFile, stringify(node));
    const { result } = await run(team);
    expect(result.run.status).toBe("failed");
    expect(result.run.error).toContain("cannot start 'definitely-not-a-program'");
    expect(result.outcome.failure!.blame).toBe("environment");
  });

  it("refuses an unknown node file before anything runs", async () => {
    const team = exampleCopy((t) => (t.driver.nodes["sim-a"].use = "nodes/missing.yaml"));
    const runs = tempDir("pelagus-runs-");
    const error = await runTeam(team, input, { runsDir: runs }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).problems.map((p) => p.at)).toEqual(["/driver/nodes/sim-a/use"]);
    expect(readdirSync(runs)).toEqual([]);
  });
});
