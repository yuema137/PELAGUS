/** Running a node manifest: load and check it, open the run, invoke the node once on the given input, and record how the run ended. */
import type { RunRecord } from "@pelagus/spec";
import { checkLaunchFiles, launchFiles, storing } from "./content/references.js";
import { canonicalJson, EncodingError } from "./digest.js";
import type { Engine, InvocationOutcome } from "./drivers/adapter.js";
import { now, type OpenOptions, openRun, stoppable } from "./engine.js";
import { type StopSources, throwIfStopping, withStopSources } from "./interrupt.js";
import { invoke } from "./invoke.js";
import { ConfigError, InputError } from "./errors.js";
import { JournalError } from "./journal/reader.js";
import { loadManifestOrThrow } from "./load/index.js";
import { buildView } from "./view/index.js";

export interface RunOptions extends OpenOptions, StopSources {
  /** The directory `$file` paths in the input are relative to (the command line gives its current directory); without it the input may not name files. */
  inputFiles?: string;
}

export interface RunResult {
  run: RunRecord;
  /** Directory of this run. */
  dir: string;
  /** How the invocation of the node ended; `outcome.record` is the digest of its last `invocation_ended` entry. */
  outcome: InvocationOutcome;
}

/**
 * Runs the node in `manifestPath` (usually a team) on the `given` input and
 * records everything under `options.runsDir`. A manifest with load problems
 * throws a ConfigError, and an input that cannot be used an InputError,
 * before anything is created. A run stopped from outside never records an
 * end of its own (see `interrupt.ts`).
 */
export async function runTeam(manifestPath: string, given: unknown, options: RunOptions): Promise<RunResult> {
  const node = loadManifestOrThrow(manifestPath);
  if (node.team?.schedule.kind === "none") {
    const id = node.definition.id;
    throw new ConfigError(`${id} has no scheduler of ours (schedule: none); drive it with pelagus open, or give it schedule: { kind: graph }`);
  }
  checkInput(given, options.inputFiles);
  let input = given;
  const engine = openRun(node, options, invoke, (store) => {
    if (options.inputFiles !== undefined) input = launchFiles(given, options.inputFiles, storing(store));
  });
  return driveToEnd(engine, options, () => invoke({ node, path: node.definition.id, input, attempts: 1, firing: null, parent: null }, engine));
}

/** Drives a new run to its end (`endRun`) with its stop sources attached. */
export async function driveToEnd(engine: Engine, sources: StopSources, root: () => Promise<InvocationOutcome>): Promise<RunResult> {
  return withStopSources(stoppable(engine), sources, () => endRun(engine, root));
}

/**
 * Drives a run to its end: `root` invokes (or continues) the root node; its
 * outcome is recorded with `run_ended`, and the process lets go of the run,
 * whatever happens. A run stopped from outside records no end. The caller
 * attaches the stop sources.
 */
export async function endRun(engine: Engine, root: () => Promise<InvocationOutcome>): Promise<RunResult> {
  let outcome: InvocationOutcome;
  try {
    outcome = await root();
    throwIfStopping(engine.stop);
    engine.faults.at("before-run-ended");
    engine.run.append({ kind: "run_ended", at: now(), state: outcome.state === "succeeded" ? "succeeded" : "failed" });
    engine.checkJournal?.();
  } catch (err) {
    letGoAfterError(engine);
    throw err;
  }
  return { run: letGo(engine), dir: engine.run.dir, outcome };
}

/** The input must have a canonical form, and every file it names must be readable; otherwise nothing is created. */
function checkInput(input: unknown, inputFiles: string | undefined): void {
  try {
    canonicalJson(input);
  } catch (err) {
    if (err instanceof EncodingError) throw new InputError(`the input cannot be recorded: ${err.message}`);
    throw err;
  }
  const files = checkLaunchFiles(input, inputFiles);
  if (!files.ok) throw new InputError(files.problem);
}

/** This process lets go of the run: the lock is released and the view rebuilt from the journal. */
export function letGo(engine: Engine): RunRecord {
  engine.run.release();
  const view = buildView(engine.run.dir, false);
  // An opened run has committed run_started, so this names a broken journal.
  if ("notStarted" in view) throw new JournalError(`${engine.run.journalFile}: ${view.notStarted}`);
  return view.run;
}

/** Lets go after an error, which stays the error reported: a view that cannot be built then is only logged. */
export function letGoAfterError(engine: Engine): void {
  try {
    letGo(engine);
  } catch (err) {
    engine.log(`the view could not be built: ${(err as Error).message}; rebuild it with pelagus view ${engine.run.dir}`);
  }
}
