/**
 * One writing command on a run driven from outside, whatever it does: the
 * run directory is the only thing commands share. In order:
 *
 * 1. Take the run's lock (taking it over from a dead holder on this host)
 *    and attach the stop sources at once (`hold.ts`). A live holder, or
 *    another process taking the run over, is `busy`; with `wait` the command
 *    tries again every half second.
 * 2. Under the lock, read the journal. Refuse a run that never started, one
 *    a scheduler of ours drives, and one that ended. A root that ended
 *    without `run_ended` (its command died between the two) gets only that
 *    entry; the command then refuses its own use.
 * 3. Take the run up through resume's own entry point (`takeUpHeld`) when a
 *    command died with work unfinished (the lock was a dead holder's, a
 *    program attempt is open, or the final line is bad) or a definition
 *    changed: one `control` entry, naming who recovered it. A change that
 *    finished work depends on, or an addition, refuses as resume does.
 * 4. The command's own checks (`body`), writing nothing; then, once it asks
 *    for the engine, the definitions and the actor document are stored and
 *    the open root's state is made live (other team attempts are fixed as
 *    the journal holds them), and the use is written.
 * 5. Let go: the lock is released and the view rebuilt.
 *
 * A refusal before the engine lets go of the lock and leaves the journal
 * byte-identical.
 */
import { resolve } from "node:path";
import type { Actor } from "@pelagus/spec";
import type { Engine } from "../drivers/adapter.js";
import { createEngine, now } from "../engine.js";
import { UseRefused } from "../errors.js";
import { type Fault, Faults } from "../faults.js";
import { type Hold, holdRun } from "../hold.js";
import { identify } from "../identity/documents.js";
import { computeLock } from "../identity/lock.js";
import type { StopSources } from "../interrupt.js";
import { invoke } from "../invoke.js";
import { nextAttempt } from "../journal/attempts.js";
import { LockError, ownsLock, releaseLock, takeOverLock } from "../journal/lock.js";
import { interpret, notStarted, rootPath, type RunModel, type TeamAttempt } from "../journal/model.js";
import { readJournal, type JournalRead } from "../journal/reader.js";
import { loadManifestOrThrow } from "../load/index.js";
import type { LoadedNode } from "../model.js";
import { ContentStore } from "../content/store.js";
import { type OrphanHost } from "../resume/orphans.js";
import { resumeDecision } from "../resume/rule.js";
import { frozenTeams, recordedInvocation } from "../resume/start.js";
import { ResumeRefused, takeUpHeld } from "../resume/take-up.js";
import { RunDirectory } from "../run-dir.js";
import { letGo, letGoAfterError } from "../run.js";
import { TeamStates } from "../schedule/states.js";
import { createValidator, type SchemaValidator } from "../validate.js";
import { actorDocument } from "./actor.js";

export interface UseOptions extends StopSources {
  /** What the caller states about itself (`PELAGUS_ACTOR`, `--by`); absent: it stated nothing. */
  actor?: unknown;
  /** Wait while another process holds the run, trying again every half second (`--wait`). */
  wait?: boolean;
  /** The operator says no process of the run is running any more: a holder on another host is taken over. */
  assumeStopped?: boolean;
  /** Receives one line per event. */
  log?: (line: string) => void;
  /** After each entry, check the journal against the engine's live state (for tests). */
  differential?: boolean;
  /** Fault points (for tests). */
  faults?: Fault[];
  /** Replaces this host's /proc and the signal to a process group (for tests). */
  host?: OrphanHost;
  /** For a recovery by `pelagus resume`: changed definitions whose finished work is kept, as resume takes them. */
  acceptChanged?: string[];
  /** For a recovery by `pelagus resume`: run again what was produced under a changed definition. */
  rerunChanged?: boolean;
}

/** A run this command holds, as its use sees it. */
export interface HeldRun {
  dir: string;
  model: RunModel;
  /** The team, as loaded from its manifest now (its definitions are the ones in force). */
  node: LoadedNode;
  /** The open root's team attempt. */
  root: TeamAttempt;
  actor: Actor;
  validator: SchemaValidator;
  /** Journal lines before this command wrote anything (a recovery's entries are this command's too). */
  before: number;
  /** The journal line of the control entry when this command recovered the run first. */
  recovered?: number;
  /**
   * How the run ended, when it has: the use may only be answered from the
   * journal (a keyed call made before, an end with the same arguments);
   * anything that would write is refused (`endedRefusal`).
   */
  ended?: "succeeded" | "failed";
  /** The engine; the first call stores what the use needs and makes the root's state live. Call it once every refusal check has passed. */
  engine(): Engine;
  /** The open root's live state (the engine's). */
  states(): TeamStates;
  /** The digest of the actor document, once stored. */
  by(): string;
}

const WAIT_MS = 500;

/** Runs `body` as one writing use of the run in `runDir`; see the steps above. */
export async function useRun<T>(runDir: string, options: UseOptions, body: (held: HeldRun) => Promise<T>): Promise<T> {
  const dir = resolve(runDir);
  const validator = createValidator();
  const actor = actorDocument(options.actor, validator);
  const faults = new Faults(options.faults);
  const take = () => takeOverLock(dir, { assumeStopped: options.assumeStopped ?? false, taker: "command", ...(options.host ? { proc: options.host.proc } : {}) });
  for (;;) {
    try {
      return await holdRun(dir, take, { ...options, faults, point: "outside-locked" }, (hold) => usingHeld(hold, { validator, actor, faults, options }, body));
    } catch (err) {
      if (!(err instanceof LockError && err.busy && options.wait)) throw err;
      await new Promise((done) => setTimeout(done, WAIT_MS));
    }
  }
}

interface Context {
  validator: SchemaValidator;
  actor: Actor;
  faults: Faults;
  options: UseOptions;
}

async function usingHeld<T>(hold: Hold, ctx: Context, body: (held: HeldRun) => Promise<T>): Promise<T> {
  let result: T;
  let prepared: HeldRun | undefined;
  try {
    prepared = prepare(hold, ctx);
    result = await body(prepared);
  } catch (err) {
    if (err instanceof UseRefused && prepared?.recovered !== undefined) err.recoveredAt = prepared.recovered;
    if (hold.engine) letGoAfterError(hold.engine);
    else if (ownsLock(hold.dir)) releaseLock(hold.dir);
    throw err;
  }
  if (hold.engine) {
    hold.engine.checkJournal?.();
    letGo(hold.engine);
  } else releaseLock(hold.dir);
  return result;
}

/** Steps 2 and 3, under the lock: the run as its journal holds it, recovered when it must be. */
function prepare(hold: Hold, ctx: Context): HeldRun {
  const read = readJournal(resolve(hold.dir, "journal.jsonl"), ctx.validator);
  const never = notStarted(read, true);
  if (never) throw new UseRefused(`${never}; open a run with pelagus open`);
  const model = interpret(read, new ContentStore(hold.dir), true);
  if (model.runStarted.lock.compared.schedule !== "outside") throw new UseRefused(`the run ${hold.dir} is driven by a scheduler of ours (it was started with pelagus run); continue it with pelagus resume`);
  if (model.state === "succeeded" || model.state === "failed") return { ...held(hold, ctx, model, loadTeam(model), read.lines.length), ended: model.state };
  const root = openRoot(model);
  if (root.ended) closeRun(hold, ctx, model, root.ended.entry.state === "succeeded" ? "succeeded" : "failed");
  const node = loadTeam(model);
  if (mustTakeUp(hold, read, model, node, ctx.options)) {
    // The engine's identity is of the team as the take-up loaded it; the use works with that same team.
    const taken = takenUp(hold, ctx);
    const control = taken.model.controls.find((c) => c.line > read.lines.length);
    return { ...held(hold, ctx, taken.model, taken.node, read.lines.length), ...(control ? { recovered: control.line } : {}) };
  }
  return held(hold, ctx, model, node, read.lines.length);
}

/** The take-up of a run a command died in, or whose definitions changed; its refusal said as this command's own. */
function takenUp(hold: Hold, ctx: Context): ReturnType<typeof takeUpHeld> {
  try {
    return takeUpHeld(hold, ctx.validator, ctx.faults, { ...ctx.options, by: ctx.actor });
  } catch (err) {
    if (err instanceof ResumeRefused) throw new UseRefused(asUseRefusal(err.message));
    throw err;
  }
}

/** Resume's refusal as a command's: without resume's "resume refused: " (the command line says "refused: " itself); its ways on name `pelagus resume`, which recovers such a run. */
function asUseRefusal(message: string): string {
  return message.replace(/^resume refused: /, "");
}

/** Why nothing more can be done in a run that ended. */
export function endedRefusal(state: "succeeded" | "failed"): UseRefused {
  return new UseRefused(`the run has ended (${state}); open a new run to go on`);
}

/** The open root's attempt: the root path's one attempt, which `pelagus open` wrote. */
function openRoot(model: RunModel): { started: TeamAttempt["started"]; ended?: { entry: { state: string } } } {
  const attempt = model.invocations.get(rootPath(model))?.[0];
  if (!attempt) throw new UseRefused("the run's root never started; open a new run with pelagus open");
  return attempt;
}

/** A root that ended without `run_ended`: the closing entry is added, and nothing else; the use is then refused. */
function closeRun(hold: Hold, ctx: Context, model: RunModel, state: "succeeded" | "failed"): never {
  const run = RunDirectory.open(hold.dir, model.run, ctx.validator, { hooks: ctx.faults });
  const line = run.append({ kind: "run_ended", at: now(), state }).line;
  run.release();
  throw new UseRefused(`the run has ended (${state}): its root had ended and its closing entry was missing, so it was added now (journal line ${line}); nothing else was done`, line);
}

function loadTeam(model: RunModel): LoadedNode {
  const node = loadManifestOrThrow(model.runStarted.lock.recorded.manifest);
  if (!node.team) throw new UseRefused(`${model.runStarted.lock.recorded.manifest} is no longer a team`);
  return node;
}

/** Whether the run must be taken up first: a command died with work unfinished, or a definition changed (refused there when finished work depends on it). */
function mustTakeUp(hold: Hold, read: JournalRead, model: RunModel, node: LoadedNode, options: UseOptions): boolean {
  if (hold.previous || read.finalLine || model.open.some((a) => !model.teams.has(a.started.digest))) return true;
  const identity = identify(node);
  const current = { lock: computeLock(identity, node.path, "outside"), definitions: identity.definitions };
  const decision = resumeDecision(model, current, { acceptChanged: options.acceptChanged ?? [], rerunChanged: options.rerunChanged ?? false });
  if (decision.refusal) throw new UseRefused(asUseRefusal(decision.refusal));
  return [decision.changed, decision.accepted, decision.rerun].some((d) => Object.keys(d).length > 0) || decision.notes.length > 0;
}

function held(hold: Hold, ctx: Context, model: RunModel, node: LoadedNode, before: number): HeldRun {
  const root = model.teams.get(openRoot(model).started.digest)!;
  let live: { engine: Engine; by: string } | undefined;
  const engine = (): Engine => {
    if (model.state === "succeeded" || model.state === "failed") throw endedRefusal(model.state);
    if (live) return live.engine;
    const made = hold.engine ?? makeEngine(hold, ctx, model, node);
    hold.engine = made;
    made.teams.set(root.started.digest, TeamStates.fromModel(root, model, Object.keys(node.team!.instances)));
    live = { engine: made, by: made.run.store.putJson(ctx.actor).digest };
    return made;
  };
  return {
    dir: hold.dir,
    model,
    node,
    root,
    actor: ctx.actor,
    validator: ctx.validator,
    before,
    engine,
    states: () => engine().teams.get(root.started.digest) as TeamStates,
    by: () => (engine(), live!.by),
  };
}

/** The engine for a run nothing recovered: the definitions stored, every team attempt fixed as the journal holds it. */
function makeEngine(hold: Hold, ctx: Context, model: RunModel, node: LoadedNode): Engine {
  const run = RunDirectory.open(hold.dir, model.run, ctx.validator, { hooks: ctx.faults });
  const engine = createEngine(run, identify(node), ctx.faults, ctx.options, invoke, hold);
  for (const document of engine.identity.documents.values()) run.store.putJson(document);
  engine.teams = frozenTeams(model);
  return engine;
}

/** Whether the invocation at `path` (of `instance`) is over: its attempts leave none to run. */
export function isOver(held: HeldRun, path: string, instance: string): boolean {
  const prior = recordedInvocation(held.model, path);
  return !prior.open && prior.history.length > 0 && nextAttempt(prior.history, held.node.team!.instances[instance]!.attempts).done;
}

/** `pelagus resume` on a run driven from outside: recovers it when a command left it unfinished (one `control` entry), and does nothing else; nothing is written when there is nothing to recover. */
export async function recoverRun(runDir: string, options: UseOptions): Promise<void> {
  try {
    await useRun(runDir, options, async () => {});
  } catch (err) {
    // A root that had ended without its closing entry: adding that entry was the recovery.
    if (!(err instanceof UseRefused && err.closedAt !== undefined)) throw err;
  }
}
