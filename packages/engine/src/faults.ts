/**
 * Fault injection for tests of what a hard kill leaves behind. A test fixture
 * passes `RunOptions.faults`, a list of `{ point, n }`; when the n-th event
 * of that point happens, the engine kills its own process with SIGKILL, so
 * nothing after it runs: no handler, no clean-up. The command line never
 * sets faults, and no environment variable turns them on.
 *
 * Points: `spawned` (after the n-th node program started), `before-firing-commit`
 * and `after-firing-commit` (around the n-th firing entry), `torn-entry` (line
 * n written only in part), `corrupt-entry` (line n written whole but damaged),
 * `after-object` (after the n-th object entered the store), `before-run-ended`
 * (the root's invocation ended, `run_ended` not yet written),
 * `before-open-run-ended` (a run driven from outside: `end` wrote the root's
 * end, `run_ended` not yet written).
 *
 * Wait points are where the engine gives the event loop a turn, so a signal
 * that arrived meanwhile is handled: `take-up-locked` (a resume holds the
 * lock and has written nothing) and `outside-locked` (a command on a run
 * driven from outside holds the lock and has written nothing). A fault there
 * makes the process wait, after saying so on stderr, so a test can signal it
 * at that point.
 */
import type { AppendHooks } from "./journal/writer.js";

export type FaultPoint = "spawned" | "before-firing-commit" | "after-firing-commit" | "torn-entry" | "corrupt-entry" | "after-object" | "before-run-ended" | "before-open-run-ended";

export type WaitPoint = "take-up-locked" | "outside-locked";

export interface Fault {
  point: FaultPoint | WaitPoint;
  n: number;
}

/** How long a wait point holds a process under test; bounded, so a test that died leaves nothing waiting for long. */
const WAIT_MS = 60_000;

/** How many bytes of a torn line reach the file. */
const TORN_BYTES = 300;

export class Faults implements AppendHooks {
  private readonly seen = new Map<FaultPoint | WaitPoint, number>();

  constructor(private readonly faults: Fault[] = []) {}

  /** Counts one event of `point`; kills the process when a fault names this one. */
  at(point: FaultPoint): void {
    if (this.named(point, this.count(point))) process.kill(process.pid, "SIGKILL");
  }

  /** One turn of the event loop at `point`; when a fault names this one, a wait (said on stderr) for the test's signal. */
  async turn(point: WaitPoint): Promise<void> {
    if (!this.named(point, this.count(point))) return new Promise((done) => setImmediate(done));
    process.stderr.write(`waiting at ${point}\n`);
    return new Promise((done) => setTimeout(done, WAIT_MS));
  }

  private count(point: FaultPoint | WaitPoint): number {
    const count = (this.seen.get(point) ?? 0) + 1;
    this.seen.set(point, count);
    return count;
  }

  /** The bytes written for line `seq`: torn or damaged when a fault names it. */
  bytes(seq: number, line: Buffer): Buffer {
    if (this.named("torn-entry", seq)) return line.subarray(0, Math.min(TORN_BYTES, line.length - 1));
    if (!this.named("corrupt-entry", seq)) return line;
    const damaged = Buffer.from(line);
    damaged[damaged.length - 2] = 0x5d; // the closing brace becomes "]": complete, but not JSON
    return damaged;
  }

  /** After line `seq` was written: a torn or damaged line is the last thing this process does. */
  written(seq: number): void {
    if (this.named("torn-entry", seq) || this.named("corrupt-entry", seq)) process.kill(process.pid, "SIGKILL");
  }

  private named(point: FaultPoint | WaitPoint, n: number): boolean {
    return this.faults.some((f) => f.point === point && f.n === n);
  }
}
