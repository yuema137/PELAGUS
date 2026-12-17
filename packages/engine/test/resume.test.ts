/**
 * Resume, with real processes: the engine is killed at a chosen point (the
 * fault fixture), then the run is resumed. Program starts are counted by
 * `fixtures/counter/sitecustomize.py`, one line per start of a node program,
 * so a program run again without a journal entry shows as an extra line.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import type { RunModel } from "../src/journal/model.js";
import { PROC, processInfo, scanProcesses } from "../src/process.js";
import { resumeRun, runTeam } from "../src/index.js";
import { numbers, programNode, readRun, removeTempDirs, teamNode, tempDir, waitFor, writeFiles } from "./fixtures.js";

afterAll(removeTempDirs);

const repo = resolve(import.meta.dirname, "../../..");
const example = join(repo, "examples/best-of-three");
const exampleTeam = join(example, "team.yaml");
const exampleInput = readFileSync(join(example, "input.json"), "utf8");
const fixture = join(import.meta.dirname, "fixtures/engine-with-faults.mjs");
const cli = join(repo, "packages/engine/dist/cli.js");
const PYTHONPATH = [join(repo, "packages/sdk-python/src"), join(import.meta.dirname, "fixtures/counter")].join(":");

/** The example's summary, as every run of it ends (written by hand from the first engine's run). */
const SUMMARY = { estimate: 4.925098, uncertainty: 0.049911, seed: 3, resolution: 1, text: "Estimated value 4.925 ± 0.050, from the run with resolution 1 (seed 3)." };

/** A directory for program-start counters; programs this process starts (runs and resumes in process) count into it. */
function counting(): string {
  const counter = tempDir("pelagus-count-");
  process.env.PYTHONPATH = PYTHONPATH;
  process.env.PELAGUS_TEST_COUNTER = counter;
  return counter;
}

function counts(counter: string): Record<string, number> {
  return Object.fromEntries(readdirSync(counter).map((f) => [f, readFileSync(join(counter, f), "utf8").trim().split("\n").length]));
}

/** Runs the fault fixture (a new run, or with `resume` a resume of `target`) to its own SIGKILL; returns the run directory. */
function killed(faults: object[], counter: string, run: { manifest?: string; input?: string } | { resume: string; options?: object }): string {
  const runs = "resume" in run ? "" : tempDir("pelagus-runs-");
  const args = "resume" in run ? ["resume", run.resume, JSON.stringify(faults), JSON.stringify(run.options ?? {})] : [run.manifest ?? exampleTeam, run.input ?? exampleInput, runs, JSON.stringify(faults)];
  const ended = spawnSync("node", [fixture, ...args], { env: { ...process.env, PYTHONPATH, PELAGUS_TEST_COUNTER: counter }, encoding: "utf8" });
  expect([ended.signal, ended.stderr]).toEqual(["SIGKILL", ""]);
  return "resume" in run ? run.resume : join(runs, readdirSync(runs)[0]!);
}

/** The live members of the process groups the run's attempts recorded. */
function liveGroups(dir: string): number[] {
  const groups = readdirSync(join(dir, "work")).flatMap((w) => (existsSync(join(dir, "work", w, "pgid")) ? [Number(readFileSync(join(dir, "work", w, "pgid"), "utf8"))] : []));
  return scanProcesses(PROC).filter((p) => groups.includes(p.pgid) && !p.zombie).map((p) => p.pid);
}

/** Waits until every program the killed engine left has ended by itself (the example's programs take well under a second). */
async function settled(dir: string): Promise<void> {
  await waitFor(() => liveGroups(dir).length === 0);
}

async function resumed(dir: string, options: Parameters<typeof resumeRun>[1] = {}) {
  const log: string[] = [];
  const result = await resumeRun(dir, { differential: true, log: (l) => log.push(l), ...options });
  return { result, log, ...readRun(dir) };
}

/** Per team attempt, by its members' path (digests differ between runs): fired hyperedges, each instance's state and output, the team's output. */
function byTeamPath(model: RunModel): Record<string, unknown> {
  return Object.fromEntries(
    [...model.teams.values()].map((team) => [
      team.members,
      { fired: [...team.firings.keys()].sort(), instances: Object.fromEntries([...team.instances].map(([id, o]) => [id, [o.state, o.output]]).sort()), output: team.output },
    ]),
  );
}

const attemptsAt = (model: RunModel, path: string) =>
  (model.invocations.get(path) ?? []).map((a) => [a.started.entry.attempt, a.ended?.entry.state, a.ended?.entry.failure?.class, a.ended?.entry.failure?.details]);
const firingPaths = (model: RunModel) => model.firings.map((f) => f.entry.path);

let uninterrupted: Record<string, unknown>;

beforeAll(async () => {
  counting();
  uninterrupted = byTeamPath(readRun((await runTeam(exampleTeam, JSON.parse(exampleInput), { runsDir: tempDir("pelagus-runs-"), differential: true })).dir).model);
});

describe("the program-start counter", () => {
  it("counts one start per attempt, not the Python children a program starts", async () => {
    const counter = counting();
    const child = "import subprocess,sys; subprocess.run([sys.executable,'-c','pass'],check=True)";
    const code = `${child}; import json,os; open(os.environ['PELAGUS_OUTPUT'],'w').write(json.dumps({'x': 1}))`;
    const dir = writeFiles({ "x.json": numbers("x"), "n.yaml": programNode("n", "x.json", "x.json", ["python3", "-c", code]), "team.yaml": teamNode("t", "x.json", "x.json", { n: "n.yaml" }, { in: { from: "input", to: "n" }, back: { from: "n", to: "output" } }) });
    await runTeam(join(dir, "team.yaml"), { x: 1 }, { runsDir: tempDir("pelagus-runs-") });
    expect(counts(counter)).toEqual({ "t.n": 1 });
  });
});

describe("resuming the example (real processes)", () => {
  it("killed while sim-b runs: sim-b runs again, nothing finished runs again, and the run ends as an uninterrupted one", async () => {
    const counter = counting();
    const dir = killed([{ point: "spawned", n: 2 }], counter, {});
    await settled(dir);
    const { result, model, log } = await resumed(dir);
    expect([result.run.status, result.outcome.output]).toEqual(["succeeded", SUMMARY]);
    expect(counts(counter)).toEqual({ "best-of-three.sim-a": 1, "best-of-three.sim-b": 2, "best-of-three.sim-c": 1, "best-of-three.summarize": 1 });
    expect(firingPaths(model)).toEqual(["best-of-three/hand-out", "best-of-three/keep-most-precise", "best-of-three/hand-back"]);
    expect(attemptsAt(model, "best-of-three/sim-b")).toEqual([
      [1, "failed", "interrupted", { interruption: "found_unfinished", group: "gone" }],
      [2, "failed", "output_invalid", undefined],
    ]);
    expect(model.invocations.get("best-of-three/sim-b")![0]!.ended!.entry.failure!.message).toMatch(/^the engine stopped while this attempt was running; it may have run to completion\. Its process group [0-9]+ had already ended\.$/);
    expect(model.read.lines.map((l) => l.entry.kind).slice(6, 8)).toEqual(["control", "invocation_ended"]);
    expect(model.read.lines[6]!.entry).toMatchObject({ verb: "resume", epoch: 2, changed: {}, accepted: {}, rerun: {}, notes: [], rerun_changed: false, assume_stopped: false });
    expect(log.slice(0, 3)).toEqual([expect.stringMatching(/^resume: run .*, epoch 2; no definition changed$/), expect.stringMatching(/^closed best-of-three\/sim-b attempt 1: found unfinished\./), "continue best-of-three (best-of-three, attempt 1)"]);
    expect(byTeamPath(model)).toEqual(uninterrupted);
    expect(liveGroups(dir)).toEqual([]);
  });

  it("killed before the selecting firing's commit: the firing is made once, and no simulation runs again", async () => {
    const counter = counting();
    const dir = killed([{ point: "before-firing-commit", n: 2 }], counter, {});
    const { result, model } = await resumed(dir);
    expect([result.outcome.output, counts(counter)]).toEqual([SUMMARY, { "best-of-three.sim-a": 1, "best-of-three.sim-b": 1, "best-of-three.sim-c": 1, "best-of-three.summarize": 1 }]);
    expect(firingPaths(model)).toEqual(["best-of-three/hand-out", "best-of-three/keep-most-precise", "best-of-three/hand-back"]);
    expect(byTeamPath(model)).toEqual(uninterrupted);
  });

  it("killed after the selecting firing committed: summarize runs from the recorded delivery, and the firing's validator does not run again", async () => {
    const counter = counting();
    const copy = tempDir("pelagus-example-");
    spawnSync("cp", ["-r", `${example}/.`, copy]);
    const team = readFileSync(join(copy, "team.yaml"), "utf8");
    const validator = `import pelagus_sdk\nopen('${join(counter, "validator")}','a').write('x\\n')\npelagus_sdk.accept()`;
    writeFileSync(join(copy, "team.yaml"), team.replace("keep-most-precise:", `keep-most-precise:\n      admit: { validators: [{ id: count, command: [python3, -c, ${JSON.stringify(validator)}] }] }`));
    const dir = killed([{ point: "after-firing-commit", n: 2 }], counter, { manifest: join(copy, "team.yaml") });
    expect(counts(counter)).toMatchObject({ validator: 2, "best-of-three.sim-a": 1 });
    const { result, model } = await resumed(dir);
    expect([result.outcome.output, counts(counter)]).toEqual([SUMMARY, { validator: 2, "best-of-three.sim-a": 1, "best-of-three.sim-b": 1, "best-of-three.sim-c": 1, "best-of-three.summarize": 1 }]);
    expect(firingPaths(model).filter((p) => p.endsWith("keep-most-precise"))).toHaveLength(1);
  });

  it("killed in the middle of line 7: view and verify leave the file alone; resume sets the cut line aside and goes on", async () => {
    const counter = counting();
    const dir = killed([{ point: "torn-entry", n: 7 }], counter, {});
    await settled(dir);
    const file = join(dir, "journal.jsonl");
    const before = readFileSync(file);
    const torn = before.subarray(before.lastIndexOf(0x0a) + 1);
    expect(torn.length).toBe(300);
    expect(spawnSync("node", [cli, "verify", dir], { encoding: "utf8" }).stdout).toContain("information: journal.jsonl line 7 is cut short (it has no newline); it is not verified");
    spawnSync("node", [cli, "view", dir]);
    expect(readFileSync(file).equals(before)).toBe(true);
    const { result, model } = await resumed(dir);
    const dropped = `sha256:${createHash("sha256").update(torn).digest("hex")}`;
    expect(model.read.lines[6]!.entry).toMatchObject({ kind: "journal_repaired", after_seq: 6, dropped, dropped_bytes: 300, shape: "cut" });
    expect(readFileSync(join(dir, "store/sha256", dropped.slice(7))).equals(torn)).toBe(true);
    expect([result.outcome.output, counts(counter)["best-of-three.sim-b"]]).toEqual([SUMMARY, 2]);
    expect(byTeamPath(model)).toEqual(uninterrupted);
  });

  it("killed after a damaged line 7: resume sets it aside as invalid; the same damage on a middle line refuses, writing nothing", async () => {
    const counter = counting();
    const dir = killed([{ point: "corrupt-entry", n: 7 }], counter, {});
    await settled(dir);
    const middle = tempDir("pelagus-middle-");
    spawnSync("cp", ["-r", `${dir}/.`, middle]);
    const { model } = await resumed(dir);
    expect(model.read.lines[6]!.entry).toMatchObject({ kind: "journal_repaired", after_seq: 6, shape: "invalid" });
    const lines = readFileSync(join(middle, "journal.jsonl"), "utf8").split("\n");
    writeFileSync(join(middle, "journal.jsonl"), [...lines.slice(0, 3), lines[6], ...lines.slice(3, 6), ""].join("\n"));
    const before = readFileSync(join(middle, "journal.jsonl"));
    const lock = readFileSync(join(middle, "lock"), "utf8");
    const refused = spawnSync("node", [cli, "resume", middle], { encoding: "utf8" });
    expect([refused.status, refused.stderr]).toEqual([2, "journal error: journal.jsonl line 4 is not a valid entry: it is not JSON. The history cannot be read.\n"]);
    expect(readFileSync(join(middle, "journal.jsonl")).equals(before)).toBe(true);
    expect(readFileSync(join(middle, "lock"), "utf8")).toBe(lock);
  });

  it("killed three times while sim-b runs: four attempts in four work directories, the budget untouched", async () => {
    const counter = counting();
    const dir = killed([{ point: "spawned", n: 2 }], counter, {});
    for (let i = 0; i < 2; i++) {
      await settled(dir);
      killed([{ point: "spawned", n: 1 }], counter, { resume: dir });
    }
    await settled(dir);
    const { result, model } = await resumed(dir);
    expect(result.outcome.output).toEqual(SUMMARY);
    const simB = model.invocations.get("best-of-three/sim-b")!;
    expect(simB.map((a) => [a.started.entry.attempt, a.ended!.entry.failure!.class])).toEqual([
      [1, "interrupted"],
      [2, "interrupted"],
      [3, "interrupted"],
      [4, "output_invalid"],
    ]);
    expect(new Set(simB.map((a) => a.started.entry.work)).size).toBe(4);
    expect(counts(counter)).toEqual({ "best-of-three.sim-a": 1, "best-of-three.sim-b": 4, "best-of-three.sim-c": 1, "best-of-three.summarize": 1 });
    expect(model.epoch).toBe(4);
    expect(byTeamPath(model)).toEqual(uninterrupted);
  });

  it("killed between the root's end and run_ended: resume records only the end", async () => {
    const counter = counting();
    const dir = killed([{ point: "before-run-ended", n: 1 }], counter, {});
    const before = readRun(dir).model.read.lines.length;
    const { result, model } = await resumed(dir);
    expect([result.run.status, result.outcome.output]).toEqual(["succeeded", SUMMARY]);
    expect(model.read.lines.slice(before).map((l) => l.entry.kind)).toEqual(["control", "run_ended"]);
    expect(counts(counter)).toEqual({ "best-of-three.sim-a": 1, "best-of-three.sim-b": 1, "best-of-three.sim-c": 1, "best-of-three.summarize": 1 });
  });

  it("after an edit nothing finished was produced under: proceeds, records it, and runs under the new definition", async () => {
    const counter = counting();
    const copy = tempDir("pelagus-example-");
    spawnSync("cp", ["-r", `${example}/.`, copy]);
    const dir = killed([{ point: "before-firing-commit", n: 2 }], counter, { manifest: join(copy, "team.yaml") });
    const team = join(copy, "team.yaml");
    writeFileSync(team, readFileSync(team, "utf8").replace("order: min", "order: max"));
    const { result, model } = await resumed(dir);
    expect(Object.keys((model.read.lines.find((l) => l.entry.kind === "control")!.entry as { changed: object }).changed)).toEqual(["best-of-three/keep-most-precise"]);
    expect(result.outcome.output).toMatchObject({ seed: 1, resolution: 2 });
  });

  it("after the same edit once the firing committed: refused naming its line, the journal byte-identical", async () => {
    const counter = counting();
    const copy = tempDir("pelagus-example-");
    spawnSync("cp", ["-r", `${example}/.`, copy]);
    const dir = killed([{ point: "after-firing-commit", n: 2 }], counter, { manifest: join(copy, "team.yaml") });
    const team = join(copy, "team.yaml");
    writeFileSync(team, readFileSync(team, "utf8").replace("order: min", "order: max"));
    const before = readFileSync(join(dir, "journal.jsonl"));
    const refused = spawnSync("node", [cli, "resume", dir], { encoding: "utf8" });
    expect(refused.status).toBe(2);
    expect(refused.stderr.split("\n").slice(0, 3)).toEqual([
      "resume refused: a definition changed that finished work depends on.",
      expect.stringMatching(/^ {2}hyperedge best-of-three\/keep-most-precise sha256:[0-9a-f]{64} -> sha256:[0-9a-f]{64}$/),
      "    produced under it: journal line 10",
    ]);
    expect(readFileSync(join(dir, "journal.jsonl")).equals(before)).toBe(true);
    expect(existsSync(join(dir, "lock"))).toBe(false);
  });
});

describe("refusals (nothing is written)", () => {
  it("of a run a live engine holds, naming it", async () => {
    const counter = counting();
    const dir = killed([{ point: "before-firing-commit", n: 2 }], counter, {});
    const parent = processInfo(process.ppid, PROC)!;
    writeFileSync(join(dir, "lock"), `${process.ppid} ${parent.startTime} ${(await import("node:os")).hostname()}\n`);
    const before = readFileSync(join(dir, "journal.jsonl"));
    await expect(resumeRun(dir)).rejects.toThrow(`is locked by process ${process.ppid} (start time ${parent.startTime})`);
    expect(readFileSync(join(dir, "journal.jsonl")).equals(before)).toBe(true);
  });

  it("of a run that ended, and of a run that never started", async () => {
    const counter = counting();
    const ended = (await runTeam(exampleTeam, JSON.parse(exampleInput), { runsDir: tempDir("pelagus-runs-") })).dir;
    await expect(resumeRun(ended)).rejects.toThrow("resume refused: the run already ended (succeeded); there is nothing to resume");
    const never = killed([{ point: "after-object", n: 1 }], counter, {});
    // The killed engine's lock stays; the refusal comes before the lock is taken.
    const lock = readFileSync(join(never, "lock"), "utf8");
    await expect(resumeRun(never)).rejects.toThrow("resume refused: the run never started: its journal has no entry; start a new run");
    expect([readFileSync(join(never, "journal.jsonl"), "utf8"), readFileSync(join(never, "lock"), "utf8"), existsSync(join(ended, "lock"))]).toEqual(["", lock, false]);
  });

  it("of a run whose recorded manifest is gone, naming --manifest; with --manifest it resumes", async () => {
    const counter = counting();
    const copy = tempDir("pelagus-example-");
    spawnSync("cp", ["-r", `${example}/.`, copy]);
    const dir = killed([{ point: "before-firing-commit", n: 2 }], counter, { manifest: join(copy, "team.yaml") });
    const moved = tempDir("pelagus-example-");
    spawnSync("cp", ["-r", `${copy}/.`, moved]);
    spawnSync("rm", ["-r", copy]);
    await expect(resumeRun(dir)).rejects.toThrow(`resume refused: the team's manifest ${join(copy, "team.yaml")} does not exist; give it with --manifest <path>`);
    expect((await resumed(dir, { manifest: join(moved, "team.yaml") })).result.outcome.output).toEqual(SUMMARY);
  });
});

/** A one-node team whose program writes "started" to stderr and sleeps on its first `sleepy` attempts, and succeeds after them. */
function sleepyTeam(sleepy: number): string {
  const code = [
    "import json,os,sys,time",
    "a = json.load(open(os.environ['PELAGUS_INVOCATION']))['identity']['attempt']",
    "sys.stderr.write('started\\n'); sys.stderr.flush()",
    `if a <= ${sleepy}: time.sleep(300)`,
    "open(os.environ['PELAGUS_OUTPUT'],'w').write(json.dumps({'x': a}))",
  ].join("\n");
  const dir = writeFiles({
    "x.json": numbers("x"),
    "s.yaml": programNode("s", "x.json", "x.json", ["python3", "-c", code]),
    "team.yaml": teamNode("t", "x.json", "x.json", { s: "s.yaml" }, { in: { from: "input", to: "s" }, back: { from: "s", to: "output" } }),
  });
  return join(dir, "team.yaml");
}

describe("an attempt still running when its engine died (real processes)", () => {
  it("has its group stopped, its logs kept, and runs again", async () => {
    const counter = counting();
    const dir = killed([{ point: "spawned", n: 1 }], counter, { manifest: sleepyTeam(1), input: '{"x": 0}' });
    await waitFor(() => existsSync(join(counter, "t.s")));
    expect(liveGroups(dir).length).toBeGreaterThan(0);
    const { result, model } = await resumed(dir);
    expect(result.outcome.output).toEqual({ x: 2 });
    const first = model.invocations.get("t/s")![0]!.ended!.entry;
    expect(first.failure!.message).toMatch(/Its process group [0-9]+ was still running and was stopped\.$/);
    expect(first.failure!.details).toEqual({ interruption: "found_unfinished", group: "gone" });
    // sha256 of "started\n" (computed with sha256sum).
    expect(first.logs.stderr).toEqual({ $content: "sha256:eff64b343dcb2b1dc113648e7089b9ce9f8a7f6c7808a03a2cffb4ad7302f606", media_type: "text/plain", bytes: 8, name: "stderr.log" });
    expect(liveGroups(dir)).toEqual([]);
  });

  it("stopped by Ctrl-C, and again during a resume: each resume goes on from the last stopped attempt", async () => {
    counting();
    const runs = tempDir("pelagus-runs-");
    const interrupt = async (args: string[]) => {
      const engine = spawn("node", [cli, ...args], { stdio: ["ignore", "pipe", "ignore"] });
      let out = "";
      engine.stdout.on("data", (d) => (out += d));
      const exited = new Promise<number | null>((r) => engine.once("exit", (code) => r(code)));
      await waitFor(() => /run {3}t\/s/.test(out));
      await new Promise((r) => setTimeout(r, 300));
      engine.kill("SIGINT");
      return { code: await exited, out };
    };
    const first = await interrupt(["run", sleepyTeam(2), "--input", writeFiles({ "i.json": { x: 0 } }) + "/i.json", "--runs", runs]);
    const dir = join(runs, readdirSync(runs)[0]!);
    expect([first.code, first.out]).toEqual([130, expect.stringContaining(`interrupted: SIGINT; resume with: pelagus resume ${dir}`)]);
    const second = await interrupt(["resume", dir]);
    expect(second.code).toBe(130);
    expect(readRun(dir).model.read.lines.some((l) => l.entry.kind === "run_ended")).toBe(false);
    const { result, model } = await resumed(dir);
    expect(result.outcome.output).toEqual({ x: 3 });
    expect(attemptsAt(model, "t/s").map((a) => [a[0], a[2], a[3]])).toEqual([
      [1, "interrupted", { interruption: "stopped", group: "gone" }],
      [2, "interrupted", { interruption: "stopped", group: "gone" }],
      [3, undefined, undefined],
    ]);
  });
});

describe("a nested team (real processes)", () => {
  it("killed while its member runs continues in place, at both levels", async () => {
    counting();
    const code = "import json,os\nopen(os.environ['PELAGUS_OUTPUT'],'w').write(json.dumps({'x': 1}))";
    const dir = writeFiles({
      "x.json": numbers("x"),
      "w.yaml": programNode("w", "x.json", "x.json", ["python3", "-c", code]),
      "sub.yaml": teamNode("sub", "x.json", "x.json", { w: "w.yaml" }, { in: { from: "input", to: "w" }, out: { from: "w", to: "output" } }),
      "team.yaml": teamNode("t", "x.json", "x.json", { sub: "sub.yaml" }, { in: { from: "input", to: "sub" }, out: { from: "sub", to: "output" } }),
    });
    const team = join(dir, "team.yaml");
    const whole = byTeamPath(readRun((await runTeam(team, { x: 0 }, { runsDir: tempDir("pelagus-runs-"), differential: true })).dir).model);
    const counter = counting();
    const run = killed([{ point: "spawned", n: 1 }], counter, { manifest: team, input: '{"x": 0}' });
    await settled(run);
    const { result, model, log } = await resumed(run);
    expect(result.outcome.output).toEqual({ x: 1 });
    expect(log.filter((l) => l.startsWith("continue"))).toEqual(["continue t (t, attempt 1)", "continue t/sub (sub, attempt 1)"]);
    expect(attemptsAt(model, "t/sub").map((a) => [a[0], a[1]])).toEqual([[1, "succeeded"]]);
    expect(attemptsAt(model, "t/sub/w").map((a) => [a[0], a[2]])).toEqual([
      [1, "interrupted"],
      [2, undefined],
    ]);
    expect(counts(counter)).toEqual({ "t.sub.w": 2 });
    expect(byTeamPath(model)).toEqual(whole);
  });
});

describe("a program that can no longer be started", () => {
  it("fails its new attempt as in any run", async () => {
    const counter = counting();
    const dir = writeFiles({ "x.json": numbers("x"), "run.sh": "#!/bin/sh\nsleep 300\n", "s.yaml": { ...(programNode("s", "x.json", "x.json", ["./run.sh"]) as object), driver: { kind: "program", command: ["./run.sh"], sources: [] } } });
    spawnSync("chmod", ["+x", join(dir, "run.sh")]);
    writeFileSync(join(dir, "team.yaml"), stringify(teamNode("t", "x.json", "x.json", { s: "s.yaml" }, { in: { from: "input", to: "s" }, back: { from: "s", to: "output" } })));
    const run = killed([{ point: "spawned", n: 1 }], counter, { manifest: join(dir, "team.yaml"), input: '{"x": 0}' });
    spawnSync("rm", [join(dir, "run.sh")]);
    const { result, model } = await resumed(run);
    expect(result.run.status).toBe("failed");
    expect(attemptsAt(model, "t/s").map((a) => [a[0], a[2]])).toEqual([
      [1, "interrupted"],
      [2, "driver_error"],
    ]);
    expect(model.invocations.get("t/s")![1]!.ended!.entry.failure!.message).toContain("cannot start './run.sh'");
    expect(liveGroups(run)).toEqual([]);
  });
});

/** A copy of the example, so a test can edit it after a run started from it. */
function exampleCopy(): { team: string; dir: string; edit(file: string, from: string, to: string): void } {
  const dir = tempDir("pelagus-example-");
  spawnSync("cp", ["-r", `${example}/.`, dir]);
  return {
    team: join(dir, "team.yaml"),
    dir,
    edit: (file, from, to) => {
      const path = join(dir, file);
      const text = readFileSync(path, "utf8");
      expect(text.includes(from)).toBe(true);
      writeFileSync(path, text.replace(from, to));
    },
  };
}

const controlOf = (model: RunModel, n = 0) => model.read.lines.filter((l) => l.entry.kind === "control")[n]!.entry as unknown as Record<string, unknown>;
const lineOf = (model: RunModel, kind: string, path: string, n = 0) => model.read.lines.filter((l) => l.entry.kind === kind && (l.entry as { path?: string }).path === path)[n]!;

describe("resuming after an edit that finished work depends on (real processes)", () => {
  it("--rerun-changed runs again the firing made under the old definition and what depends on it", async () => {
    const counter = counting();
    const copy = exampleCopy();
    const dir = killed([{ point: "after-firing-commit", n: 3 }], counter, { manifest: copy.team });
    copy.edit("team.yaml", "order: min", "order: max");
    const { result, model } = await resumed(dir, { rerunChanged: true });
    const control = controlOf(model);
    expect([Object.keys(control.rerun as object), control.rerun_changed]).toEqual([["best-of-three/keep-most-precise"], true]);
    expect(result.outcome.output).toMatchObject({ seed: 1, resolution: 2 });
    const excludedLines = [...model.excluded.keys()].map((d) => model.entry(d)!.line).sort((a, b) => a - b);
    expect(excludedLines).toEqual([10, 11, 12, 13]);
    expect(firingPaths(model).filter((p) => p.endsWith("keep-most-precise"))).toHaveLength(2);
    expect(attemptsAt(model, "best-of-three/summarize").map((a) => [a[0], a[1]])).toEqual([
      [1, "succeeded"],
      [2, "succeeded"],
    ]);
    expect(counts(counter)).toEqual({ "best-of-three.sim-a": 1, "best-of-three.sim-b": 1, "best-of-three.sim-c": 1, "best-of-three.summarize": 2 });
    expect(JSON.parse(readFileSync(join(dir, "records", "0010-firing-best-of-three.keep-most-precise", "record.json"), "utf8")).excluded_by).toBe(model.read.lines[13]!.digest);
    expect(await (await import("../src/verify/index.js")).verifyRun(dir)).toEqual({ findings: [], information: [] });
  });

  it("--accept-changed keeps the finished firing, marks it, and verify reports the change as information", async () => {
    const counter = counting();
    const copy = exampleCopy();
    const dir = killed([{ point: "after-firing-commit", n: 2 }], counter, { manifest: copy.team });
    const keepBefore = readRun(dir).model.inForce.hyperedges["best-of-three/keep-most-precise"]!;
    copy.edit("team.yaml", "order: min", "order: max");
    const { result, model } = await resumed(dir, { acceptChanged: ["best-of-three/keep-most-precise"] });
    expect(result.outcome.output).toEqual(SUMMARY);
    const control = model.read.lines.find((l) => l.entry.kind === "control")!;
    const keepAfter = model.inForce.hyperedges["best-of-three/keep-most-precise"]!;
    expect((control.entry as unknown as { accepted: object }).accepted).toEqual({ "best-of-three/keep-most-precise": { old: keepBefore, new: keepAfter, note: "accepted without re-running" } });
    const record = JSON.parse(readFileSync(join(dir, "records", "0010-firing-best-of-three.keep-most-precise", "record.json"), "utf8"));
    expect(record.produced_under_earlier_definition).toEqual({ path: "best-of-three/keep-most-precise", old: keepBefore, new: keepAfter, control: control.digest });
    const { verifyRun } = await import("../src/verify/index.js");
    expect(await verifyRun(dir)).toEqual({ findings: [], information: [`journal.jsonl line ${control.line}: the change of best-of-three/keep-most-precise from ${keepBefore} to ${keepAfter} was accepted (accepted without re-running)`] });
    expect(counts(counter)["best-of-three.summarize"]).toBe(1);
  });

  it("a script edited after sim-a ran: refused; accepting sim-a alone still refuses naming sim-b; accepting both keeps them, marked", async () => {
    const counter = counting();
    const copy = exampleCopy();
    const dir = killed([{ point: "spawned", n: 2 }], counter, { manifest: copy.team });
    await settled(dir);
    copy.edit("nodes/simulate.py", "\n", "\n# a comment\n");
    const before = readFileSync(join(dir, "journal.jsonl"));
    await expect(resumeRun(dir)).rejects.toThrow(/node best-of-three\/sim-a .*\n {4}produced under it: journal line 4\n {2}node best-of-three\/sim-b .*\n {4}produced under it: journal line 6\n/);
    await expect(resumeRun(dir, { acceptChanged: ["best-of-three/sim-a"] })).rejects.toThrow(/^resume refused: a definition changed that finished work depends on\.\n {2}node best-of-three\/sim-b /);
    expect(readFileSync(join(dir, "journal.jsonl")).equals(before)).toBe(true);
    const { result, model } = await resumed(dir, { acceptChanged: ["best-of-three/sim-a", "best-of-three/sim-b"] });
    expect(result.outcome.output).toEqual(SUMMARY);
    const control = controlOf(model);
    expect([Object.keys(control.accepted as object).sort(), Object.keys(control.changed as object)]).toEqual([["best-of-three/sim-a", "best-of-three/sim-b"], ["best-of-three/sim-c"]]);
    const marked = [...model.earlierDefinitions.keys()].map((d) => model.entry(d)!.line).sort((a, b) => a - b);
    // sim-a's start and end, sim-b's first start and the end the resume wrote for it.
    expect(marked).toEqual([4, 5, 6, 8]);
    const simB2 = model.invocations.get("best-of-three/sim-b")![1]!.started.entry;
    expect(simB2.node).toBe(model.inForce.nodes["best-of-three/sim-b"]);
    expect(simB2.idempotency_key).not.toBe(model.invocations.get("best-of-three/sim-b")![0]!.started.entry.idempotency_key);
  });

  it("naming a path that did not change is refused; naming a changed path nothing was produced under is a note", async () => {
    const counter = counting();
    const copy = exampleCopy();
    const dir = killed([{ point: "before-firing-commit", n: 2 }], counter, { manifest: copy.team });
    await expect(resumeRun(dir, { acceptChanged: ["best-of-three/sim-a"] })).rejects.toThrow("resume refused: --accept-changed best-of-three/sim-a: best-of-three/sim-a did not change");
    copy.edit("team.yaml", "order: min", "order: max");
    const { model, log } = await resumed(dir, { acceptChanged: ["best-of-three/keep-most-precise"] });
    const note = "--accept-changed was not needed for best-of-three/keep-most-precise: nothing finished was produced under its earlier definition";
    expect([controlOf(model).notes, log]).toEqual([[note], expect.arrayContaining([`note: ${note}`])]);
  });

  it("an accepted path and --rerun-changed together: the named one kept, the other run again", async () => {
    const counter = counting();
    const copy = exampleCopy();
    const dir = killed([{ point: "after-firing-commit", n: 3 }], counter, { manifest: copy.team });
    copy.edit("team.yaml", "order: min", "order: max");
    copy.edit("nodes/summarize.py", "\n", "\n# a comment\n");
    const { result, model } = await resumed(dir, { acceptChanged: ["best-of-three/keep-most-precise"], rerunChanged: true });
    const control = controlOf(model);
    expect([Object.keys(control.accepted as object), Object.keys(control.rerun as object)]).toEqual([["best-of-three/keep-most-precise"], ["best-of-three/summarize"]]);
    expect(result.outcome.output).toEqual(SUMMARY);
    expect(counts(counter)["best-of-three.summarize"]).toBe(2);
    expect(firingPaths(model).filter((p) => p.endsWith("keep-most-precise"))).toHaveLength(1);
  });

  it("an accepted script change, work under it, and a second change: every earlier digest counts, and each mark names its own", async () => {
    const counter = counting();
    const copy = exampleCopy();
    const sims = ["best-of-three/sim-a", "best-of-three/sim-b", "best-of-three/sim-c"];
    const dir = killed([{ point: "spawned", n: 2 }], counter, { manifest: copy.team });
    await settled(dir);
    const o = readRun(dir).model.inForce.nodes["best-of-three/sim-a"]!;
    copy.edit("nodes/simulate.py", "\n", "\n# first comment\n");
    killed([{ point: "spawned", n: 1 }], counter, { resume: dir, options: { acceptChanged: ["best-of-three/sim-a", "best-of-three/sim-b"] } });
    await settled(dir);
    const n1 = readRun(dir).model.inForce.nodes["best-of-three/sim-b"]!;
    copy.edit("nodes/simulate.py", "# first comment", "# second comment");
    const refusal = await resumeRun(dir).catch((err: Error) => err.message);
    expect(refusal).toMatch(new RegExp(`node best-of-three/sim-b ${n1} -> sha256:[0-9a-f]{64}\\n {4}produced under it: journal lines 6, 9\\n`));
    const { result, model } = await resumed(dir, { acceptChanged: sims.slice(0, 2) });
    expect(result.outcome.output).toEqual(SUMMARY);
    const markOf = (line: number) => model.earlierDefinitions.get(model.read.lines[line - 1]!.digest);
    // sim-a's start (line 4) and sim-b's first start (line 6) ran under the first digest, sim-b's second start (line 9) under the accepted one.
    expect([markOf(4)?.old, markOf(6)?.old, markOf(9)?.old]).toEqual([o, o, n1]);
    expect(new Set([markOf(4)?.new, markOf(9)?.new])).toEqual(new Set([model.inForce.nodes["best-of-three/sim-b"]]));
  });

  it("accepting a team's own change keeps its finished members under the old budget and marks the team attempt", async () => {
    const counter = counting();
    const copy = exampleCopy();
    const dir = killed([{ point: "before-firing-commit", n: 2 }], counter, { manifest: copy.team });
    copy.edit("team.yaml", "sim-b: { use: nodes/simulate.yaml }", "sim-b: { use: nodes/simulate.yaml, attempts: 3 }");
    await expect(resumeRun(dir)).rejects.toThrow(/ {2}team best-of-three .*\n {4}produced under it: journal line 2\n/);
    const { result, model } = await resumed(dir, { acceptChanged: ["best-of-three", "best-of-three"] });
    expect(result.outcome.output).toEqual(SUMMARY);
    expect(attemptsAt(model, "best-of-three/sim-b").map((a) => a[2])).toEqual(["output_invalid"]);
    const team = model.invocations.get("best-of-three")![0]!;
    expect([model.earlierDefinitions.has(team.started.digest), model.earlierDefinitions.has(team.ended!.digest)]).toEqual([true, true]);
    expect(counts(counter)["best-of-three.sim-b"]).toBe(1);
  });

  it("compares with the definitions in force: an uncited change, then work under it, then another change of it", async () => {
    const counter = counting();
    const copy = exampleCopy();
    const dir = killed([{ point: "before-firing-commit", n: 2 }], counter, { manifest: copy.team });
    copy.edit("team.yaml", "hand-back: { from: summarize, to: output }", "hand-back: { from: summarize, to: output, require: any }");
    killed([{ point: "after-firing-commit", n: 2 }], counter, { resume: dir });
    let model = readRun(dir).model;
    const n1 = model.inForce.hyperedges["best-of-three/hand-back"]!;
    expect(Object.keys(controlOf(model).changed as object)).toEqual(["best-of-three/hand-back"]);
    const backLine = lineOf(model, "firing", "best-of-three/hand-back").line;
    copy.edit("team.yaml", "require: any }", 'require: any, admit: { validators: [{ id: v, command: [python3, -c, "import pelagus_sdk; pelagus_sdk.accept()"] }] } }');
    await expect(resumeRun(dir)).rejects.toThrow(new RegExp(`hyperedge best-of-three/hand-back ${n1} -> sha256:[0-9a-f]{64}\\n {4}produced under it: journal line ${backLine}\\n`));
    const accepted = await resumed(dir, { acceptChanged: ["best-of-three/hand-back"] });
    model = accepted.model;
    const mark = model.earlierDefinitions.get(lineOf(model, "firing", "best-of-three/hand-back").digest)!;
    expect([mark.old, mark.new]).toEqual([n1, model.inForce.hyperedges["best-of-three/hand-back"]]);
    expect(accepted.result.outcome.output).toEqual(SUMMARY);
  });
});
