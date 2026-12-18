/**
 * Opening a run (by a scheduler of ours, or to be driven from outside):
 * computing the identity of what will run, creating the run directory,
 * storing every definition document, and committing `run_started` with the
 * identity lock, before any node runs. Also how a stopped run is
 * recorded, and the differential check that compares the journal with the
 * engine's live state.
 */
import { join } from "node:path";
import { type Actor, JOURNAL_FORMAT } from "@pelagus/spec";
import { ingestLogs } from "./content/ingest.js";
import type { ContentStore } from "./content/store.js";
import type { Engine, InvocationRequest, InvocationOutcome } from "./drivers/adapter.js";
import { failures } from "./failures.js";
import { type Fault, Faults } from "./faults.js";
import { identify, type Identity } from "./identity/documents.js";
import { computeLock } from "./identity/lock.js";
import type { StopState, StoppableRun } from "./interrupt.js";
import { compareProjections, projectModel, type Projection } from "./journal/differential.js";
import { interpret } from "./journal/model.js";
import { readJournal } from "./journal/reader.js";
import type { LoadedNode } from "./model.js";
import { createProcessGroups, type GroupFate, type ProcessGroups } from "./process.js";
import { RunDirectory } from "./run-dir.js";
import { createValidator, type SchemaValidator } from "./validate.js";
import { buildView } from "./view/index.js";

export interface OpenOptions {
  /** Directory that receives one sub-directory per run. */
  runsDir: string;
  /** Receives one line per event; defaults to no output. */
  log?: (line: string) => void;
  /** After each entry, check that the state rebuilt from the journal equals the engine's (for tests). */
  differential?: boolean;
  /** Kill the engine's own process at chosen points (for tests of what a hard kill leaves). */
  faults?: Fault[];
}

/** How a run driven from outside is opened: the supply policy it records, and who opened it. */
export interface OutsideOpening {
  supply: { fed: boolean };
  actor: Actor;
}

/**
 * Opens a run of `node`; `invoke` runs an invocation through the engine.
 * `storeInput` puts content the run's input names into the store before
 * `run_started` is committed. With `outside`, the run is opened to be driven
 * from outside: `run_started` records that mode, the supply policy and who
 * opened it.
 */
export function openRun(
  node: LoadedNode,
  options: OpenOptions,
  invoke: (request: InvocationRequest, engine: Engine) => Promise<InvocationOutcome>,
  storeInput: (store: ContentStore) => void = () => {},
  outside?: OutsideOpening,
): Engine {
  const identity = identify(node);
  const faults = new Faults(options.faults);
  const engine = createEngine(RunDirectory.create(options.runsDir, { hooks: faults }), identity, faults, options, invoke);
  for (const document of identity.documents.values()) engine.run.store.putJson(document);
  storeInput(engine.run.store);
  const lock = computeLock(identity, node.path, outside ? "outside" : "serial");
  const opened = outside ? { supply: outside.supply, by: engine.run.store.putJson(outside.actor).digest } : {};
  engine.run.append({ kind: "run_started", at: now(), journal: JOURNAL_FORMAT, run: engine.run.id, lock, definitions: identity.definitions, ...opened });
  return engine;
}

/**
 * The engine for a run directory this process holds: its process groups, stop
 * state and live state, its fault points, and with `differential` the check
 * of the journal against the live state before every append. A command that
 * attached its stop sources before it made its engine (`hold.ts`) gives the
 * engine the stop state and process groups those sources act on.
 */
export function createEngine(
  run: RunDirectory,
  identity: Identity,
  faults: Faults,
  options: Omit<OpenOptions, "runsDir" | "faults">,
  invoke: (request: InvocationRequest, engine: Engine) => Promise<InvocationOutcome>,
  held: { stop: StopState; groups: ProcessGroups } = { stop: { reason: undefined }, groups: createProcessGroups() },
): Engine {
  run.store.onStored = () => faults.at("after-object");
  const engine: Engine = {
    run,
    identity,
    groups: held.groups,
    stop: held.stop,
    running: new Map(),
    teams: new Map(),
    faults,
    log: options.log ?? (() => {}),
    invoke: (request) => invoke(request, engine),
  };
  if (options.differential) {
    const validator = createValidator();
    engine.checkJournal = () => checkDifferential(engine, validator);
    run.beforeAppend = engine.checkJournal;
  }
  return engine;
}

/** What `stopRun` acts on for this engine: every open leaf attempt ends as interrupted, and the run is let go. */
export function stoppable(engine: Engine): StoppableRun {
  return { stop: engine.stop, groups: engine.groups, record: (reason, groups) => recordStop(engine, reason, groups) };
}

function recordStop(engine: Engine, reason: string, groups: Map<string, GroupFate>): void {
  for (const [token, attempt] of engine.running) {
    const group = groups.get(token) ?? "gone";
    engine.run.append({
      kind: "invocation_ended",
      at: now(),
      path: attempt.path,
      attempt: attempt.attempt,
      started: token,
      state: "failed",
      failure: failures.interrupted(reason, group),
      evidence: { notes: [] },
      files: null,
      logs: group === "gone" ? ingestLogs(attempt.work, engine.run.store) : { stdout: null, stderr: null },
    });
  }
  engine.running.clear();
  engine.run.release();
  // A signal handler exits right after this, so the view is rebuilt here; a failure must not stop the exit.
  try {
    buildView(engine.run.dir, false);
  } catch (err) {
    process.stderr.write(`the view could not be built: ${(err as Error).message}; rebuild it with pelagus view ${engine.run.dir}\n`);
  }
  engine.log(`interrupted: ${reason}; resume with: pelagus resume ${engine.run.dir}`);
  engine.log(`page: ${join(engine.run.dir, "run.md")}`);
}

/** The journal, read back and interpreted, must give the engine's live state. Not checked while the run is stopping. */
function checkDifferential(engine: Engine, validator: SchemaValidator): void {
  if (engine.stop.reason !== undefined) return;
  const read = readJournal(engine.run.journalFile, validator);
  // Before run_started there is nothing to compare.
  if (read.lines.length === 0) return;
  const model = interpret(read, engine.run.store, true);
  const live: Projection = {};
  for (const [token, team] of engine.teams) live[token] = team.project();
  compareProjections(projectModel(model), live);
}

export function now(): string {
  return new Date().toISOString();
}
