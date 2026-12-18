import { cpSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { getEventListeners } from "node:events";
import { join, relative, resolve } from "node:path";
import { RunRecord } from "@pelagus/spec";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { digestOfBytes, digestOfFile } from "../src/digest.js";
import { RunDirectory } from "../src/run-dir.js";
import { ConfigError, createValidator, loadManifest, runTeam } from "../src/index.js";
import { type FiringRead, gone, pidOnceWritten, readRun, removeTempDirs, sleeperTeam, tempDir, treeFiles } from "./fixtures.js";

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
  const result = await runTeam(teamFile, teamInput, { runsDir: tempDir("pelagus-runs-"), differential: true });
  const { invocations, firings, store, model } = readRun(result.dir);
  const firing = (id: string) => firings.find((f) => f.path === `best-of-three/${id}`)!;
  return { result, invocations, firings, firing, store, model };
}

/** The instance a firing delivered to its single head came from, read through the entry's own indices. */
function chosenSource(f: FiringRead): string {
  const unit = f.combine!.units[f.selection![0]!]!;
  return f.items[unit.sources[0]!]!.instance;
}

describe("best-of-three, as at 03e8a33", () => {
  it("leaves out the faulty run, keeps the most precise one, and records everything", async () => {
    const { result, invocations, firing, store, model } = await run(join(example, "team.yaml"));
    expect(result.run.status).toBe("succeeded");
    expect(model.state).toBe("succeeded");
    expect(createValidator().check(RunRecord, result.run).errors).toEqual([]);

    const simB = invocations.find((r) => r.path === "best-of-three/sim-b")!;
    expect(simB.state).toBe("failed");
    expect(simB.failure!.class).toBe("output_invalid");
    expect(simB.failure!.message).toContain("must have required property 'uncertainty'");

    const keep = firing("keep-most-precise");
    expect(keep.admissions.map((a) => a.admission)).toEqual(["admissible", "absent", "admissible"]);
    expect(keep.combine!.ranking).toEqual([{ item: 2, value: 0.049911 }, { item: 0, value: 0.094547 }]);
    expect(chosenSource(keep)).toBe("sim-c");

    const simC = invocations.find((r) => r.path === "best-of-three/sim-c")!;
    expect(simC.files).toMatchObject({ media_type: "inode/directory", name: "files" });
    expect(treeFiles(store, simC.files)).toEqual(["events.csv"]);
    const events = (store.readJson(simC.files!.$content) as { entries: Record<string, { digest: string }> }).entries["events.csv"]!;
    expect(digestOfFile(store.pathOf(events.digest))).toBe(events.digest);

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

describe("the example's journal", () => {
  it("cites, for every item, the entry its value came from: an attempt's end, or the team attempt's start for input", async () => {
    const { firings, model } = await run(join(example, "team.yaml"));
    const team = model.invocations.get("best-of-three")![0]!.started;
    for (const f of firings) {
      for (const item of f.items.filter((i) => i.record)) {
        const cited = model.entry(item.record!)!;
        if (item.instance === "input") expect(cited.digest).toBe(team.digest);
        else expect([cited.entry.kind, (cited.entry as { path: string }).path]).toEqual(["invocation_ended", `best-of-three/${item.instance}`]);
      }
    }
    expect(firings.map((f) => [f.path, f.outcome])).toEqual([
      ["best-of-three/hand-out", "delivered"],
      ["best-of-three/keep-most-precise", "delivered"],
      ["best-of-three/hand-back", "delivered"],
    ]);
    expect(model.read.lines.at(-1)!.entry).toMatchObject({ kind: "run_ended", state: "succeeded" });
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
    expect(new Set(simB.map((r) => r.idempotency_key)).size).toBe(1);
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
  const runOf = (runs: string) => readRun(join(runs, readdirSync(runs)[0]!));
  const interruptedEnds = (runs: string) => runOf(runs).invocations.filter((i) => i.failure?.class === "interrupted");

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
    expect(runOf(runs).model.state).toBe("interrupted");
    expect(JSON.parse(readFileSync(join(runs, readdirSync(runs)[0]!, "run.json"), "utf8")).status).toBe("interrupted");
    expect(interruptedEnds(runs).map((i) => [i.path, i.failure])).toEqual([
      [
        "t/s",
        {
          class: "interrupted",
          blame: "infrastructure",
          retryable: true,
          counts_as_attempt: false,
          message: "stopped by the engine: abort: the caller gave up",
          details: { interruption: "stopped", group: "gone" },
        },
      ],
    ]);
    expect(runOf(runs).model.read.lines.some((l) => l.entry.kind === "run_ended")).toBe(false);
    expect(getEventListeners(controller.signal, "abort")).toEqual([]);
  });

  it("starts no program when the signal is already aborted", async () => {
    const { teamFile, pidFile } = sleeperTeam();
    const runs = tempDir("pelagus-runs-");
    const reason = new Error("never mind");
    await expect(runTeam(teamFile, { x: 1 }, { runsDir: runs, signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
    expect(readdirSync(join(runs, readdirSync(runs)[0]!, "work"))).toEqual([]);
    expect(existsSync(pidFile)).toBe(false);
    expect(runOf(runs).model.state).toBe("interrupted");
    expect(runOf(runs).model.read.lines.map((l) => l.entry.kind)).toEqual(["run_started"]);
  });

  it("has no effect after the run ended, and leaves no listener", async () => {
    const controller = new AbortController();
    const runs = tempDir("pelagus-runs-");
    const result = await runTeam(join(example, "team.yaml"), input, { runsDir: runs, signal: controller.signal });
    expect(getEventListeners(controller.signal, "abort")).toEqual([]);
    controller.abort();
    expect(result.run.status).toBe("succeeded");
    expect(runOf(runs).model.state).toBe("succeeded");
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

  it("refuses a team with no scheduler of ours before anything is created, saying how to drive it", async () => {
    const team = exampleCopy((t) => (t.driver.schedule = { kind: "none" }));
    const runs = tempDir("pelagus-runs-");
    const error = await runTeam(team, input, { runsDir: runs }).catch((e: unknown) => e);
    expect([error instanceof ConfigError, (error as Error).message]).toEqual([true, "best-of-three has no scheduler of ours (schedule: none); drive it with pelagus open, or give it schedule: { kind: graph }"]);
    expect(readdirSync(runs)).toEqual([]);
  });
});

describe("opening an existing run directory", () => {
  it("continues its journal after the last line and numbers new work directories after the existing ones", async () => {
    const { result } = await run(join(example, "team.yaml"));
    const dir = tempDir("pelagus-reopen-");
    cpSync(result.dir, dir, { recursive: true, verbatimSymlinks: true });
    expect(readdirSync(join(dir, "work")).map((w) => w.slice(0, 4))).toEqual(["0001", "0002", "0003", "0004", "0005"]);
    const opened = RunDirectory.open(dir, result.run.id, createValidator());
    expect(relative(dir, opened.workDir("best-of-three/sim-b", 2))).toBe("work/0006-best-of-three.sim-b-2");
    const lines = readFileSync(join(dir, "journal.jsonl"), "utf8").trim().split("\n");
    const appended = opened.append({ kind: "run_ended", at: "2026-12-16T00:00:00.000Z", state: "succeeded" });
    expect([appended.line, appended.entry.prev]).toEqual([16, digestOfBytes(lines[14]!)]);
  });

  it("is refused while its journal's final line is bad", async () => {
    const { result } = await run(join(example, "team.yaml"));
    const dir = tempDir("pelagus-reopen-");
    cpSync(result.dir, dir, { recursive: true, verbatimSymlinks: true });
    writeFileSync(join(dir, "journal.jsonl"), '{"at":', { flag: "a" });
    expect(() => RunDirectory.open(dir, result.run.id, createValidator())).toThrow("journal.jsonl line 16 is cut short; it must be set aside before anything is appended");
  });
});
