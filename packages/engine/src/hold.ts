/**
 * Holding an existing run for one command: a resume, or one use of a run
 * driven from outside. The lock is taken first and the command's stop
 * sources (signals, an abort) are attached at once; then the event loop gets
 * one turn, so a signal that arrived while the lock was being taken is
 * handled before anything is read or written under the lock. A stop that
 * comes before the command made its engine writes nothing: it lets go of the
 * lock, and the journal is unchanged. Once the command made its engine, a
 * stop is recorded as in any run (`stopRun`, `stoppable`).
 */
import type { Engine } from "./drivers/adapter.js";
import { stoppable } from "./engine.js";
import type { Faults, WaitPoint } from "./faults.js";
import { type StopSources, type StopState, type StoppableRun, throwIfStopping, withStopSources } from "./interrupt.js";
import { type LockHolder, releaseLock, type TakenLock } from "./journal/lock.js";
import { createProcessGroups, type ProcessGroups } from "./process.js";

/** A run this process holds the lock of, for one command. */
export interface Hold {
  dir: string;
  /** The dead holder the lock was taken over from: a command or engine that died holding the run. */
  previous?: LockHolder;
  /** Shared with the engine, which the command makes with them (`createEngine`). */
  stop: StopState;
  groups: ProcessGroups;
  /** Set once the command made its engine: from then on a stop is recorded in the journal. */
  engine?: Engine;
}

export interface HoldOptions extends StopSources {
  faults: Faults;
  /** Where the event loop gets its turn once the lock is held. */
  point: WaitPoint;
}

/**
 * Takes the lock of the run in `dir` with `take` (which throws, holding
 * nothing, when the lock cannot be taken), and runs `body` while holding
 * it, with the stop sources attached until `body` ends.
 */
export async function holdRun<T>(dir: string, take: () => TakenLock, options: HoldOptions, body: (hold: Hold) => Promise<T>): Promise<T> {
  const { previous } = take();
  const hold: Hold = { dir, ...(previous ? { previous } : {}), stop: { reason: undefined }, groups: createProcessGroups() };
  return withStopSources(stoppableHold(hold), options, async () => {
    await options.faults.turn(options.point);
    throwIfStopping(hold.stop);
    return body(hold);
  });
}

/** What `stopRun` acts on: the engine's open attempts once there is an engine; before that, letting go of the lock is all there is to do. */
function stoppableHold(hold: Hold): StoppableRun {
  return {
    stop: hold.stop,
    groups: hold.groups,
    record: (reason, groups) => (hold.engine ? stoppable(hold.engine).record(reason, groups) : releaseLock(hold.dir)),
  };
}
