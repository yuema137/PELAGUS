/**
 * Reading `journal.jsonl`, strictly. Every line but the last must be a
 * complete entry that parses, re-encodes to the same bytes, has the next
 * `seq`, the digest of the line before as `prev`, and a known shape;
 * otherwise the journal is unreadable and the error names the line. Unread
 * history is never treated as empty history.
 *
 * The final line alone may be bad: cut short (no newline at the end of the
 * file) or complete but invalid. A writer may be in the middle of appending
 * it, or a power loss may have left it so. Reading reports it and returns
 * the entries before it, without changing the file.
 *
 * An entry kind or field this engine does not know is refused on any line,
 * with a message that says a newer engine wrote it: a newer engine's entry is
 * never mistaken for damage.
 */
import { existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { ENTRY_KINDS, InterruptionDetails, type JournalEntry } from "@pelagus/spec";
import type { ErrorObject } from "ajv/dist/2020.js";
import { canonicalJson, digestOfBytes } from "../digest.js";
import type { SchemaValidator } from "../validate.js";

/** One entry with where it is: its 1-based line number and its digest (of its line, without the newline). */
export interface JournalLine {
  entry: JournalEntry;
  digest: string;
  line: number;
}

/** A bad final line, reported and not read. */
export interface BadFinalLine {
  line: number;
  shape: "cut" | "invalid";
  /** All bytes after the last good line. */
  bytes: number;
  why: string;
}

export interface JournalRead {
  file: string;
  lines: JournalLine[];
  /** Bytes of the good lines, newlines included: where a repair would truncate. */
  goodBytes: number;
  finalLine?: BadFinalLine;
}

/** A journal whose history cannot be read. */
export class JournalError extends Error {
  override name = "JournalError";
}

const NEWLINE = 0x0a;

export function readJournal(file: string, validator: SchemaValidator): JournalRead {
  if (!existsSync(file)) throw new JournalError(`no journal: ${file} does not exist`);
  const bytes = readFileSync(file);
  const lines: JournalLine[] = [];
  let start = 0;
  for (let n = 1; start < bytes.length; n++) {
    const end = bytes.indexOf(NEWLINE, start);
    const complete = end >= 0;
    const text = bytes.subarray(start, complete ? end : bytes.length);
    const isLast = !complete || end + 1 === bytes.length;
    if (!complete) return withBadFinal(file, lines, start, { line: n, shape: "cut", bytes: bytes.length - start, why: "it has no newline" });
    const checked = checkLine(text, n, lines.at(-1), validator, file);
    if ("problem" in checked && isLast) return withBadFinal(file, lines, start, { line: n, shape: "invalid", bytes: bytes.length - start, why: checked.problem });
    if ("problem" in checked) throw new JournalError(`${basename(file)} line ${n} is not a valid entry: ${checked.problem}. The history cannot be read.`);
    lines.push({ entry: checked.entry, digest: digestOfBytes(text), line: n });
    start = end + 1;
  }
  return { file, lines, goodBytes: start };
}

function withBadFinal(file: string, lines: JournalLine[], goodBytes: number, finalLine: BadFinalLine): JournalRead {
  return { file, lines, goodBytes, finalLine };
}

/** The entry on a complete line, or why it is not the next entry. A newer engine's name throws instead. */
function checkLine(text: Buffer, n: number, previous: JournalLine | undefined, validator: SchemaValidator, file: string): { entry: JournalEntry } | { problem: string } {
  const decoded = text.toString("utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoded);
  } catch {
    return { problem: "it is not JSON" };
  }
  // The second test catches bytes that are not UTF-8, which decoding would have replaced.
  if (encodeOrUndefined(parsed) !== decoded || !Buffer.from(decoded).equals(text)) return { problem: "it does not re-encode to its own bytes" };
  const fields = parsed as { kind?: unknown; seq?: unknown; prev?: unknown };
  if (typeof fields.kind !== "string") return { problem: "it has no kind" };
  if (!Object.hasOwn(ENTRY_KINDS, fields.kind)) throw newer(file, n, "kind", fields.kind);
  const shape = shapeProblem(parsed, fields.kind as keyof typeof ENTRY_KINDS, validator, file, n);
  if (shape) return { problem: shape };
  const seq = previous ? previous.entry.seq + 1 : 1;
  if (fields.seq !== seq) return { problem: `its seq is ${String(fields.seq)}, not ${seq}` };
  if (fields.prev !== (previous?.digest ?? null)) return { problem: `its prev is ${String(fields.prev)}, not the digest of line ${previous?.line ?? "none"}` };
  if ((fields.kind === "run_started") !== (n === 1)) return { problem: n === 1 ? "line 1 must be run_started" : "run_started may only be line 1" };
  return { entry: parsed as JournalEntry };
}

function encodeOrUndefined(value: unknown): string | undefined {
  try {
    return canonicalJson(value);
  } catch {
    return undefined;
  }
}

/** The schema of the entry's kind and the rules a schema cannot state. */
function shapeProblem(entry: unknown, kind: keyof typeof ENTRY_KINDS, validator: SchemaValidator, file: string, n: number): string | undefined {
  const errors = validator.errors(ENTRY_KINDS[kind], entry);
  const unknown = errors.find((e) => e.keyword === "additionalProperties");
  if (unknown) throw newer(file, n, "field", (unknown.params as { additionalProperty: string }).additionalProperty);
  if (errors.length > 0) return `it is not a valid ${kind} entry: ${describe(errors[0]!)}`;
  return crossFieldProblem(entry as JournalEntry, validator);
}

function describe(error: ErrorObject): string {
  return `${error.instancePath || "/"} ${error.message ?? "is invalid"}`;
}

/** Rules across fields: one form of each value, outputs and failures by state, and how an interruption is described. */
function crossFieldProblem(entry: JournalEntry, validator: SchemaValidator): string | undefined {
  const both = bothForms(entry);
  if (both) return `it has both ${both} and ${both}_stored`;
  if (entry.kind === "control" && entry.rerun_changed !== Object.keys(entry.rerun ?? {}).length > 0) return "its rerun_changed must say exactly whether rerun names a definition";
  if (entry.kind !== "invocation_ended") return undefined;
  const hasOutput = entry.output !== undefined || entry.output_stored !== undefined;
  if (entry.state === "succeeded" && (!hasOutput || entry.failure)) return "a succeeded attempt has an output and no failure";
  if (entry.state !== "succeeded" && (hasOutput || !entry.failure)) return `a ${entry.state} attempt has a failure and no output`;
  if (entry.failure?.class === "interrupted" && !validator.check(InterruptionDetails, entry.failure.details).ok) {
    return "a failure of class interrupted needs details { interruption: stopped | found_unfinished, group: gone | may_still_run }";
  }
  return undefined;
}

/** A field written both inline and stored, anywhere in the entry. */
function bothForms(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  for (const [key, child] of Object.entries(value)) {
    if (!Array.isArray(value) && Object.hasOwn(value, `${key}_stored`)) return key;
    const inner = bothForms(child);
    if (inner) return inner;
  }
  return undefined;
}

function newer(file: string, n: number, what: "kind" | "field", name: string): JournalError {
  return new JournalError(
    `${basename(file)} line ${n} was written by a newer PELAGUS engine: unknown ${what} '${name}'. Use an engine at least as new as the one that wrote this run.`,
  );
}
