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

/** The line said first when a command recovered the run before refusing. */
export const recoveredLine = (line: number) => `recovered the run first: a command had stopped unexpectedly (journal line ${line})`;

/**
 * Prints why nothing was done and returns the exit code; `busy`: whether a
 * run being busy is told apart (exit 75). With `json`, the answer is one
 * `pelagus-refusal/1` object on stdout instead.
 */
export function refused(err: unknown, print: Pick<Printer, "err">, busy: boolean, json?: { command: string; out: (text: string) => void }): number {
  const refusal = refusalOf(err, busy);
  if (json) {
    const { prefix: _, ...rest } = refusal;
    json.out(`${JSON.stringify({ format: "pelagus-refusal/1", command: json.command, ...rest }, null, 2)}\n`);
  } else {
    if (refusal.recovered !== undefined) print.err(recoveredLine(refusal.recovered));
    print.err(`${refusal.prefix}${refusal.reason}`);
  }
  return refusal.busy ? BUSY : 2;
}

interface RefusalOf {
  busy: boolean;
  prefix: string;
  reason: string;
  line?: number;
  recovered?: number;
}

/** What a refusal says; anything that is not one a person can act on is a defect, and is thrown. */
function refusalOf(err: unknown, busy: boolean): RefusalOf {
  if (busy && err instanceof LockError && err.busy) return { busy: true, prefix: "busy: ", reason: `${err.message}; wait for it with --wait` };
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
  const use = err instanceof UseRefused ? err : undefined;
  return {
    busy: false,
    prefix: kind[1],
    reason: (err as Error).message,
    ...(use?.closedAt !== undefined ? { line: use.closedAt } : {}),
    ...(use?.recoveredAt !== undefined ? { recovered: use.recoveredAt } : {}),
  };
}
