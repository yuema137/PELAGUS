/**
 * Helpers for the resume tests, which run real processes: the engine is
 * killed at a chosen point (the fault fixture), then the run is resumed.
 * Program starts are counted by `fixtures/counter/sitecustomize.py`, one line
 * per start of a node program, so a program run again without a journal
 * entry shows as an extra line.
 */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect } from "vitest";
import type { RunModel } from "../src/journal/model.js";
import { PROC, scanProcesses } from "../src/process.js";
import { resumeRun, runTeam } from "../src/index.js";
import { numbers, programNode, readRun, teamNode, tempDir, waitFor, writeFiles } from "./fixtures.js";

const repo = resolve(import.meta.dirname, "../../..");
export const example = join(repo, "examples/best-of-three");
export const exampleTeam = join(example, "team.yaml");
export const exampleInput = readFileSync(join(example, "input.json"), "utf8");
const fixture = join(import.meta.dirname, "fixtures/engine-with-faults.mjs");
export const cli = join(repo, "packages/engine/dist/cli.js");
const PYTHONPATH = [join(repo, "packages/sdk-python/src"), join(import.meta.dirname, "fixtures/counter")].join(":");

/** The example's summary, as every run of it ends (written by hand from the first engine's run). */
export const SUMMARY = { estimate: 4.925098, uncertainty: 0.049911, seed: 3, resolution: 1, text: "Estimated value 4.925 ± 0.050, from the run with resolution 1 (seed 3)." };

/** A directory for program-start counters; programs this process starts (runs and resumes in process) count into it. */
export function counting(): string {
  const counter = tempDir("pelagus-count-");
  process.env.PYTHONPATH = PYTHONPATH;
  process.env.PELAGUS_TEST_COUNTER = counter;
  return counter;
}

export function counts(counter: string): Record<string, number> {
  return Object.fromEntries(readdirSync(counter).map((f) => [f, readFileSync(join(counter, f), "utf8").trim().split("\n").length]));
}

/** Runs the fault fixture (a new run, or with `resume` a resume of `target`) to its own SIGKILL; returns the run directory. */
export function killed(faults: object[], counter: string, run: { manifest?: string; input?: string } | { resume: string; options?: object }): string {
  const runs = "resume" in run ? "" : tempDir("pelagus-runs-");
  const args = "resume" in run ? ["resume", run.resume, JSON.stringify(faults), JSON.stringify(run.options ?? {})] : [run.manifest ?? exampleTeam, run.input ?? exampleInput, runs, JSON.stringify(faults)];
  const ended = spawnSync("node", [fixture, ...args], { env: { ...process.env, PYTHONPATH, PELAGUS_TEST_COUNTER: counter }, encoding: "utf8" });
  expect([ended.signal, ended.stderr]).toEqual(["SIGKILL", ""]);
  return "resume" in run ? run.resume : join(runs, readdirSync(runs)[0]!);
}

/**
 * Starts the fault fixture resuming `dir` with a wait point named by `fault`;
 * resolves once it says it is waiting there, with the child (to signal by its
 * own pid) and its exit code to come.
 */
export async function waitingAt(fault: object, dir: string, options: object = {}): Promise<{ child: ChildProcess; exited: Promise<number | null> }> {
  const child = spawn("node", [fixture, "resume", dir, JSON.stringify([fault]), JSON.stringify(options)], { env: { ...process.env, PYTHONPATH }, stdio: ["ignore", "ignore", "pipe"] });
  const exited = new Promise<number | null>((done) => child.once("exit", (code) => done(code)));
  let said = "";
  child.stderr!.on("data", (d) => (said += d));
  await waitFor(() => said.startsWith("waiting at "), 25_000);
  return { child, exited };
}

/** The live members of the process groups the run's attempts recorded. */
export function liveGroups(dir: string): number[] {
  const groups = readdirSync(join(dir, "work")).flatMap((w) => (existsSync(join(dir, "work", w, "pgid")) ? [Number(readFileSync(join(dir, "work", w, "pgid"), "utf8"))] : []));
  return scanProcesses(PROC).filter((p) => groups.includes(p.pgid) && !p.zombie).map((p) => p.pid);
}

/** Waits until every program the killed engine left has ended by itself (the example's programs take well under a second). */
export async function settled(dir: string): Promise<void> {
  await waitFor(() => liveGroups(dir).length === 0);
}

export async function resumed(dir: string, options: Parameters<typeof resumeRun>[1] = {}) {
  const log: string[] = [];
  const result = await resumeRun(dir, { differential: true, log: (l) => log.push(l), ...options });
  return { result, log, ...readRun(dir) };
}

/** Per team attempt, by its members' path (digests differ between runs): fired hyperedges, each instance's state and output, the team's output. */
export function byTeamPath(model: RunModel): Record<string, unknown> {
  return Object.fromEntries(
    [...model.teams.values()].map((team) => [
      team.members,
      { fired: [...team.firings.keys()].sort(), instances: Object.fromEntries([...team.instances].map(([id, o]) => [id, [o.state, o.output]]).sort()), output: team.output && { value: team.output.value } },
    ]),
  );
}

export const attemptsAt = (model: RunModel, path: string) =>
  (model.invocations.get(path) ?? []).map((a) => [a.started.entry.attempt, a.ended?.entry.state, a.ended?.entry.failure?.class, a.ended?.entry.failure?.details]);
export const firingPaths = (model: RunModel) => model.firings.map((f) => f.entry.path);

/** A one-node team whose program writes "started" to stderr and sleeps on its first `sleepy` attempts, and succeeds after them. */
export function sleepyTeam(sleepy: number): string {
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

/** A copy of the example, so a test can edit it after a run started from it. */
export function exampleCopy(): { team: string; dir: string; edit(file: string, from: string, to: string): void } {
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

export const controlOf = (model: RunModel, n = 0) => model.read.lines.filter((l) => l.entry.kind === "control")[n]!.entry as unknown as Record<string, unknown>;
export const lineOf = (model: RunModel, kind: string, path: string, n = 0) => model.read.lines.filter((l) => l.entry.kind === kind && (l.entry as { path?: string }).path === path)[n]!;

/** The example run once without interruption, per team attempt by members' path: what every resumed run of it must end as. */
export async function uninterruptedExample(): Promise<Record<string, unknown>> {
  counting();
  return byTeamPath(readRun((await runTeam(exampleTeam, JSON.parse(exampleInput), { runsDir: tempDir("pelagus-runs-"), differential: true })).dir).model);
}
