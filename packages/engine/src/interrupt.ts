/**
 * Stopping a run from outside: on SIGINT or SIGTERM (for command-line use) or
 * when the caller's abort signal fires (for library use). Both go through
 * `stopRun`, the one way a run is stopped. Node programs run in their own
 * process groups (so a timeout can stop each as a whole), which also means a
 * signal to the engine does not reach them; `stopRun` stops them itself.
 */
import type { GroupFate, ProcessGroups } from "./process.js";

const EXIT_CODES = { SIGINT: 130, SIGTERM: 143 } as const;
type Interrupt = keyof typeof EXIT_CODES;

/** Why the run is being stopped; undefined while it runs. One per run, set only by `stopRun`. */
export interface StopState {
  reason: string | undefined;
}

/**
 * Thrown where work would begin, or a result would be recorded, after the run
 * was stopped. It unwinds the run without recording anything more: what the
 * stop recorded stays the last word.
 */
export class RunStopped extends Error {
  override name = "RunStopped";
}

/** Throws RunStopped once the run is stopping. Called before each attempt and firing, and before each is recorded. */
export function throwIfStopping(stop: StopState): void {
  if (stop.reason !== undefined) throw new RunStopped(`the run is stopping: ${stop.reason}`);
}

/** What `stopRun` acts on. */
export interface StoppableRun {
  stop: StopState;
  groups: ProcessGroups;
  /** Records that the run was stopped, with the fate of each stopped attempt's group, synchronously (a signal handler exits right after). */
  record(reason: string, groups: Map<string, GroupFate>): void;
}

/**
 * The one way a run is stopped from outside. Synchronous and idempotent: no
 * program starts afterwards, every live program group is stopped (waiting a
 * bounded time for it to empty), and the stop is recorded.
 */
export function stopRun(run: StoppableRun, reason: string): void {
  if (run.stop.reason !== undefined) return;
  run.stop.reason = reason;
  run.groups.close();
  run.record(reason, run.groups.killAll());
}

/** How a run may be stopped from outside; part of the run options. */
export interface StopSources {
  /**
   * On SIGINT or SIGTERM, stop the run and exit the process with 130 or 143.
   * For command-line use; off by default, because a library should not exit
   * its caller's process.
   */
  exitOnSignal?: boolean;
  /**
   * When aborted, stop the run: no program starts afterwards, the running
   * ones are stopped, the run is recorded as stopped, and the run rejects
   * with the signal's reason. For library callers.
   */
  signal?: AbortSignal;
}

/**
 * Runs `body` with the requested stop sources attached, and detaches them when
 * `body` ends. An abort signal that is already aborted stops the run before
 * `body` starts anything.
 */
export async function withStopSources<T>(run: StoppableRun, sources: StopSources, body: () => Promise<T>): Promise<T> {
  const detach = [...(sources.exitOnSignal ? onSignals(run) : []), ...(sources.signal ? onAbort(run, sources.signal) : [])];
  try {
    return await body();
  } catch (err) {
    if (err instanceof RunStopped && sources.signal?.aborted) throw sources.signal.reason;
    throw err;
  } finally {
    for (const remove of detach) remove();
  }
}

function onSignals(run: StoppableRun): (() => void)[] {
  return (Object.keys(EXIT_CODES) as Interrupt[]).map((signal) => {
    const handler = () => {
      stopRun(run, signal);
      process.exit(EXIT_CODES[signal]);
    };
    process.once(signal, handler);
    return () => process.off(signal, handler);
  });
}

function onAbort(run: StoppableRun, signal: AbortSignal): (() => void)[] {
  const listener = () => stopRun(run, `abort: ${describe(signal.reason)}`);
  if (signal.aborted) {
    listener();
    return [];
  }
  signal.addEventListener("abort", listener, { once: true });
  return [() => signal.removeEventListener("abort", listener)];
}

function describe(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}
