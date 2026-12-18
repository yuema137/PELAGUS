/**
 * Taking up an existing run: everything a resume does before the run goes on,
 * so that a caller can then continue the root to its end (`resumeRun`), or a
 * command on a run driven from outside can make its use (`outside/use.ts`,
 * through `takeUpHeld`, which starts with the lock held).
 *
 * Order (nothing is written before every refusal check has passed, and the
 * lock is let go on a refusal):
 * 1. Read the journal (a bad final line is tolerated): refuse a run that
 *    never started, one that ended, and one a newer engine wrote (the reader).
 * 2. Take the writer lock, or take it over from a dead holder, and attach the
 *    stop sources at once (`hold.ts`): a signal before step 5 lets go of the
 *    lock and writes nothing.
 * 3. Read the journal again under the lock, load the team's manifest (the
 *    recorded one, or `manifest`), and decide by the resume rule.
 * 4. Refuse on a host without /proc, unless the operator says the run's
 *    processes have stopped.
 * 5. Set a bad final line aside and record `journal_repaired`.
 * 6. Record the `control` entry.
 * 7. Close every program attempt left open as interrupted, after stopping
 *    what it left running (see `orphans.ts`), keeping its logs once its group
 *    is gone.
 * Then the view is rebuilt.
 */
import { existsSync } from "node:fs";
import type { Actor } from "@pelagus/spec";
import { join, resolve } from "node:path";
import { ingestLogs } from "../content/ingest.js";
import { ContentStore } from "../content/store.js";
import type { Engine } from "../drivers/adapter.js";
import { adapterFor } from "../drivers/index.js";
import { createEngine, now, type OpenOptions } from "../engine.js";
import { failures } from "../failures.js";
import { Faults } from "../faults.js";
import { type Hold, holdRun } from "../hold.js";
import { identify } from "../identity/documents.js";
import { computeLock } from "../identity/lock.js";
import type { StopSources } from "../interrupt.js";
import { invoke } from "../invoke.js";
import { releaseLock, takeOverLock } from "../journal/lock.js";
import { interpret, notStarted, rootPath, type RunModel } from "../journal/model.js";
import { readJournal } from "../journal/reader.js";
import { setAsideFinalLine } from "../journal/writer.js";
import { loadManifestOrThrow } from "../load/index.js";
import type { LoadedNode } from "../model.js";
import { PROC } from "../process.js";
import { RunDirectory } from "../run-dir.js";
import { createValidator, type SchemaValidator } from "../validate.js";
import { buildView } from "../view/index.js";
import { type OrphanHost, stopOrphan } from "./orphans.js";
import { type ResumeDecision, resumeDecision } from "./rule.js";
import { driverKindOf, frozenTeams } from "./start.js";

export interface TakeUpOptions extends Omit<OpenOptions, "runsDir"> {
  /** The team's manifest, when it is no longer at the path the run recorded. */
  manifest?: string;
  /** Definition paths whose change is accepted without running again (`--accept-changed`). */
  acceptChanged?: string[];
  /** Run again what was produced under a changed definition (`--rerun-changed`). */
  rerunChanged?: boolean;
  /** The operator says no process of the run is running any more (`--assume-stopped`). */
  assumeStopped?: boolean;
  /** Replaces this host's /proc and the signal to a process group, for tests; both together, so a test never signals a real group it read from a made-up /proc. */
  host?: OrphanHost;
  /** Who takes the run up, recorded on the control entry: a command on a run driven from outside (its actor document). */
  by?: Actor;
}

/** A resume that was refused; nothing was written. */
export class ResumeRefused extends Error {
  override name = "ResumeRefused";
}

export interface TakenUp {
  engine: Engine;
  /** The run as the journal holds it once taken up. */
  model: RunModel;
  /** The root node, as loaded from the manifest now. */
  node: LoadedNode;
  decision: ResumeDecision;
}

const NO_PROC = "cannot tell whether processes of this run are still running on this host (it has no /proc); stop them, then resume with --assume-stopped";

/**
 * Takes up the run in `runDir` and hands it to `then`, which goes on with it
 * (continues the root, say). The stop sources stay attached from the moment
 * the lock is taken until `then` ends.
 */
export async function takeUpRun<T>(runDir: string, options: TakeUpOptions & StopSources, then: (taken: TakenUp) => Promise<T>): Promise<T> {
  const dir = resolve(runDir);
  const validator = createValidator();
  const faults = new Faults(options.faults);
  readResumable(dir, validator);
  const take = () => takeOverLock(dir, { assumeStopped: options.assumeStopped ?? false, ...(options.host ? { proc: options.host.proc } : {}) });
  return holdRun(dir, take, { ...options, faults, point: "take-up-locked" }, (hold) => then(takeUpHeld(hold, validator, faults, options)));
}

/**
 * Steps 3 to 7 for a run whose lock this process holds: the second entry
 * point, for a command on a run driven from outside that must first recover
 * the run. A refusal writes nothing and lets go of the lock before it throws.
 */
export function takeUpHeld(hold: Hold, validator: SchemaValidator, faults: Faults, options: TakeUpOptions): TakenUp {
  let checked: Checked;
  try {
    checked = check(hold.dir, validator, options);
  } catch (err) {
    releaseLock(hold.dir);
    throw err;
  }
  return write(hold, validator, faults, checked, options);
}

interface Checked {
  model: RunModel;
  badFinalLine: boolean;
  node: LoadedNode;
  decision: ResumeDecision;
}

/** Steps 1 and 3: the run as its journal holds it, refused unless it can be resumed. */
function readResumable(dir: string, validator: SchemaValidator): { model: RunModel; badFinalLine: boolean } {
  const read = readJournal(join(dir, "journal.jsonl"), validator);
  const never = notStarted(read, false);
  if (never) throw new ResumeRefused(`resume refused: ${never}; start a new run`);
  const model = interpret(read, new ContentStore(dir), true);
  if (model.state === "succeeded" || model.state === "failed") throw new ResumeRefused(`resume refused: the run already ended (${model.state}); there is nothing to resume`);
  // The run's input is recorded only by its root's first attempt.
  if (!model.invocations.has(rootPath(model))) throw new ResumeRefused("resume refused: the run stopped before its root node started, so its input was never recorded; start a new run");
  return { model, badFinalLine: read.finalLine !== undefined };
}

/** Steps 3 and 4, under the lock: the journal again, the manifest, the rule, the platform. */
function check(dir: string, validator: SchemaValidator, options: TakeUpOptions): Checked {
  const { model, badFinalLine } = readResumable(dir, validator);
  const manifest = resolve(options.manifest ?? model.runStarted.lock.recorded.manifest);
  if (!existsSync(manifest)) throw new ResumeRefused(`resume refused: the team's manifest ${manifest} does not exist; give it with --manifest <path>`);
  const node = loadManifestOrThrow(manifest);
  const identity = identify(node);
  const current = { lock: computeLock(identity, manifest, model.runStarted.lock.compared.schedule), definitions: identity.definitions };
  const decision = resumeDecision(model, current, { acceptChanged: options.acceptChanged ?? [], rerunChanged: options.rerunChanged ?? false });
  if (decision.refusal) throw new ResumeRefused(decision.refusal);
  if ((options.host?.proc ?? PROC).pids() === undefined && !options.assumeStopped) throw new ResumeRefused(`resume refused: ${NO_PROC}`);
  return { model, badFinalLine, node, decision };
}

/** Steps 5 to 7, and the view. */
function write(hold: Hold, validator: SchemaValidator, faults: Faults, checked: Checked, options: TakeUpOptions): TakenUp {
  const { node, decision } = checked;
  const dir = hold.dir;
  const store = new ContentStore(dir);
  const repaired = checked.badFinalLine ? setAsideFinalLine(join(dir, "journal.jsonl"), store, validator) : undefined;
  const engine = createEngine(RunDirectory.open(dir, checked.model.run, validator, { hooks: faults }), identify(node), faults, options, invoke, hold);
  hold.engine = engine;
  for (const document of engine.identity.documents.values()) engine.run.store.putJson(document);
  const reread = () => interpret(readJournal(engine.run.journalFile, validator), engine.run.store, true);
  engine.teams = frozenTeams(checked.model);
  if (repaired) engine.run.append({ kind: "journal_repaired", at: now(), ...repaired });
  const epoch = checked.model.epoch + 1;
  const by = options.by ? { by: engine.run.store.putJson(options.by).digest } : {};
  engine.run.append({ kind: "control", at: now(), verb: "resume", epoch, ...recorded(decision), rerun_changed: Object.keys(decision.rerun).length > 0, assume_stopped: options.assumeStopped ?? false, ...by });
  engine.log(`resume: run ${engine.run.id}, epoch ${epoch}; ${summary(decision)}`);
  for (const note of decision.notes) engine.log(`note: ${note}`);
  let model = reread();
  engine.teams = frozenTeams(model);
  closeOpenPrograms(engine, model, options);
  model = reread();
  buildView(dir, true);
  return { engine, model, node, decision };
}

function recorded(decision: ResumeDecision) {
  return { changed: decision.changed, accepted: decision.accepted, rerun: decision.rerun, notes: decision.notes };
}

function summary(decision: ResumeDecision): string {
  const parts = [
    ["changed (nothing was produced under it)", Object.keys(decision.changed)],
    ["accepted", Object.keys(decision.accepted)],
    ["run again", Object.keys(decision.rerun)],
  ].flatMap(([what, paths]) => (paths!.length > 0 ? [`${what}: ${(paths as string[]).join(", ")}`] : []));
  return parts.length > 0 ? parts.join("; ") : "no definition changed";
}

/** Step 7: every open attempt whose driver starts a new attempt after an interruption is closed as interrupted. */
function closeOpenPrograms(engine: Engine, model: RunModel, options: TakeUpOptions): void {
  for (const open of model.open) {
    const started = open.started;
    if (adapterFor(driverKindOf(model, started.entry.node)).onInterrupted !== "new-attempt") continue;
    const work = join(engine.run.dir, started.entry.work!);
    const found = options.assumeStopped ? { fate: "gone" as const, found: "Its processes were assumed stopped by the operator (--assume-stopped)." } : stopOrphan(work, started.digest, options.host);
    engine.run.append({
      kind: "invocation_ended",
      at: now(),
      path: started.entry.path,
      attempt: started.entry.attempt,
      started: started.digest,
      state: "failed",
      failure: failures.foundUnfinished(found.found, found.fate),
      evidence: { notes: [] },
      files: null,
      logs: found.fate === "gone" ? ingestLogs(work, engine.run.store) : { stdout: null, stderr: null },
    });
    engine.log(`closed ${started.entry.path} attempt ${started.entry.attempt}: found unfinished. ${found.found}`);
  }
}
