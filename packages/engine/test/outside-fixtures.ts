/**
 * Helpers for the tests of runs driven from outside, which run real
 * programs: a run of the example opened by person Ada, the design's session
 * step by step through the library (each step its own engine, with the
 * differential check on), and the fault fixture making one use until it is
 * killed. Every expected value in the tests is written by hand.
 */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect } from "vitest";
import { stringify } from "yaml";
import { endOutside, fireIn, invokeIn, openOutside } from "../src/index.js";
import type { UseOptions } from "../src/outside/use.js";
import { tempDir, waitFor } from "./fixtures.js";
import { exampleCopy, exampleTeam } from "./resume-fixtures.js";

const fixture = join(import.meta.dirname, "fixtures/engine-with-faults.mjs");

/** What person Ada states about herself. */
export const ADA = { kind: "person", name: "Ada" };

/** The options of every use in these tests: Ada asks, the differential check is on. */
export const AS_ADA: UseOptions = { actor: ADA, differential: true };

/** A new run of `team` (the example by default) opened by Ada; returns its directory. */
export async function opened(team = exampleTeam, extra: { supplyToFed?: boolean } = {}): Promise<string> {
  return (await openOutside(team, { runsDir: tempDir("pelagus-runs-"), ...AS_ADA, ...extra })).run;
}

/** The design's session, in order: each step one use. */
export const SESSION = [
  (run: string) => fireIn(run, "hand-out", { ...AS_ADA, input: { samples: 400, truth: 5.0 }, reason: "one study at three resolutions" }),
  (run: string) => invokeIn(run, "sim-a", AS_ADA),
  (run: string) => invokeIn(run, "sim-b", AS_ADA),
  (run: string) => invokeIn(run, "sim-c", AS_ADA),
  (run: string) => fireIn(run, "keep-most-precise", { ...AS_ADA, reason: "two of three succeeded; keep the most precise" }),
  (run: string) => invokeIn(run, "summarize", AS_ADA),
  (run: string) => fireIn(run, "hand-back", AS_ADA),
  (run: string) => endOutside(run, { ...AS_ADA, reason: "summary delivered" }),
];

/** Makes the first `steps` steps of the session on `run`. */
export async function sessionUpTo(run: string, steps: number): Promise<void> {
  for (const step of SESSION.slice(0, steps)) await step(run);
}

export const journalOf = (run: string) => readFileSync(join(run, "journal.jsonl"));

/** The fault fixture makes one use (`invoke`, `fire` or `end`) of `run` until the fault kills it. */
export function killedUse(verb: "invoke" | "fire" | "end", run: string, target: string, faults: object[], options: object = {}): void {
  const ended = spawnSync("node", [fixture, "outside", verb, run, target, JSON.stringify(faults), JSON.stringify({ actor: ADA, ...options })], { encoding: "utf8", cwd: resolve(run) });
  expect([ended.signal, ended.stderr]).toEqual(["SIGKILL", ""]);
}

/**
 * Starts the fault fixture making one use with a wait point named by `fault`;
 * resolves once it says it is waiting there, with the child (to signal by its
 * own pid) and its exit code to come.
 */
export async function waitingUse(verb: "invoke" | "fire" | "end", run: string, target: string, fault: object, options: object = {}): Promise<{ child: ChildProcess; exited: Promise<number | null> }> {
  const child = spawn("node", [fixture, "outside", verb, run, target, JSON.stringify([fault]), JSON.stringify({ actor: ADA, ...options })], { stdio: ["ignore", "ignore", "pipe"] });
  const exited = new Promise<number | null>((done) => child.once("exit", (code) => done(code)));
  let said = "";
  child.stderr!.on("data", (d) => (said += d));
  await waitFor(() => said.startsWith("waiting at "), 25_000);
  return { child, exited };
}

/** The design's study: an open team whose instance pick is a scheduled team that runs the three simulations. */
export function study(): string {
  const copy = exampleCopy();
  const pickBest = {
    pelagus: "v1alpha",
    id: "pick-best",
    description: "Run the toy measurement at three resolutions and return the most precise result.",
    input: "../schemas/study.json",
    output: "../schemas/simulation-result.json",
    driver: {
      kind: "team",
      nodes: { "sim-a": { use: "../nodes/simulate.yaml" }, "sim-b": { use: "../nodes/simulate.yaml" }, "sim-c": { use: "../nodes/simulate.yaml" } },
      hyperedges: {
        "hand-out": { from: "input", to: ["sim-a", "sim-b", "sim-c"], with: { "sim-a": { seed: 1, resolution: 2.0 }, "sim-b": { seed: 2, resolution: 0.5, inject_fault: true }, "sim-c": { seed: 3, resolution: 1.0 } } },
        "keep-most-precise": { from: ["sim-a", "sim-b", "sim-c"], to: "output", require: "any", rank: "uncertainty", order: "min", keep: 1 },
      },
    },
  };
  const studyTeam = {
    pelagus: "v1alpha",
    id: "study",
    input: "schemas/study.json",
    output: "schemas/summary.json",
    driver: { kind: "team", schedule: { kind: "none" }, nodes: { pick: { use: "teams/pick-best.yaml" }, summarize: { use: "nodes/summarize.yaml" } }, hyperedges: { "summarize-best": { from: "pick", to: "summarize" }, "hand-back": { from: "summarize", to: "output" } } },
  };
  mkdirSync(join(copy.dir, "teams"));
  writeFileSync(join(copy.dir, "teams/pick-best.yaml"), stringify(pickBest));
  writeFileSync(join(copy.dir, "study.yaml"), stringify(studyTeam));
  return join(copy.dir, "study.yaml");
}
