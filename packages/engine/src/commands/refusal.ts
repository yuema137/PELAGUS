/**
 * How a command says that it did nothing: one line on stderr and exit 2 for
 * an error a person can act on (a manifest's problems, an input or argument
 * that cannot be used, a journal that cannot be read, a lock, a refusal),
 * and, for the commands of a run driven from outside, exit 75 when another
 * process is at work on the run. Anything else is a defect, and is thrown.
 */
import { ConfigError, InputError, UseRefused } from "../errors.js";
import { LockError } from "../journal/lock.js";
import { JournalError } from "../journal/reader.js";
import { ResumeRefused } from "../resume/take-up.js";
import type { Printer } from "./inspect.js";

/** An argument a command cannot use, said in one line. */
export class ArgumentError extends Error {
  override name = "ArgumentError";
}

/** Exit code: another process is at work on the run; trying again later may succeed. */
export const BUSY = 75;

/** Prints why nothing was done and returns the exit code; `busy`: whether a run being busy is told apart (exit 75). */
export function refused(err: unknown, print: Pick<Printer, "err">, busy: boolean): number {
  if (busy && err instanceof LockError && err.busy) {
    print.err(`busy: ${err.message}; wait for it with --wait`);
    return BUSY;
  }
  const kinds: [new (...args: never[]) => Error, string][] = [
    [ConfigError, "configuration error: "],
    [InputError, "input error: "],
    [JournalError, "journal error: "],
    [LockError, "lock error: "],
    [UseRefused, "refused: "],
    [ArgumentError, "refused: "],
    [ResumeRefused, ""],
  ];
  const kind = kinds.find(([type]) => err instanceof type);
  if (!kind) throw err;
  print.err(`${kind[1]}${(err as Error).message}`);
  return 2;
}
