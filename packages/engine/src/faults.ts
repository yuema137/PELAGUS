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
 * (the root's invocation ended, `run_ended` not yet written).
 */
import type { AppendHooks } from "./journal/writer.js";

export type FaultPoint = "spawned" | "before-firing-commit" | "after-firing-commit" | "torn-entry" | "corrupt-entry" | "after-object" | "before-run-ended";

export interface Fault {
  point: FaultPoint;
  n: number;
}

/** How many bytes of a torn line reach the file. */
const TORN_BYTES = 300;

export class Faults implements AppendHooks {
  private readonly seen = new Map<FaultPoint, number>();

  constructor(private readonly faults: Fault[] = []) {}

  /** Counts one event of `point`; kills the process when a fault names this one. */
  at(point: FaultPoint): void {
    const count = (this.seen.get(point) ?? 0) + 1;
    this.seen.set(point, count);
    if (this.faults.some((f) => f.point === point && f.n === count)) process.kill(process.pid, "SIGKILL");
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

  private named(point: FaultPoint, n: number): boolean {
    return this.faults.some((f) => f.point === point && f.n === n);
  }
}
