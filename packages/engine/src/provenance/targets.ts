/**
 * What `trace` and `show` are asked about, as the journal names it: an
 * invocation path (`--attempt n` for one of its attempts, the last by
 * default, excluded ones counted as the journal numbers them), a hand-off's
 * path (its counting firing by default), `run`, an entry or a stored object
 * by digest, or with `--line n` whatever entry is at that journal line.
 * Paths are taken whole, never split (`sim-a@2`, the second use of sim-a in
 * a run driven from outside, is its own path); a target not found gives the
 * nearest paths of the run.
 */
import type { Control, FiringEntry, JournalEntry } from "@pelagus/spec";
import { type AttemptLines, definitionPath, type Line, type RunModel } from "../journal/model.js";
import { entryAt, lastEntry } from "../read-run.js";

export type Subject = { kind: "attempt"; attempt: AttemptLines } | { kind: "firing"; firing: Line<FiringEntry> } | { kind: "control"; control: Line<Control> } | { kind: "run" };

/** A target that names nothing in the run, or options that do not fit it; the message says what to give instead. */
export class TargetError extends Error {
  override name = "TargetError";
}

export interface TargetOptions {
  attempt?: number;
  line?: number;
}

export function resolveTarget(model: RunModel, target: string | undefined, options: TargetOptions): Subject {
  if (options.attempt !== undefined && options.line !== undefined) throw new TargetError("give --attempt or --line, not both");
  if (options.line !== undefined) return atLine(model, target, options.line);
  if (target === undefined || target === "run") {
    if (options.attempt !== undefined) throw new TargetError("--attempt needs an invocation path");
    return { kind: "run" };
  }
  const attempts = model.invocations.get(target);
  if (attempts) return { kind: "attempt", attempt: chosenAttempt(target, attempts, options.attempt) };
  const firings = model.firings.filter((f) => f.entry.path === target);
  if (firings.length > 0) {
    if (options.attempt !== undefined) throw new TargetError(`${target} is a hand-off, which has no attempts; choose one of its firings with --line`);
    return { kind: "firing", firing: firings.filter((f) => !model.excluded.has(f.digest)).at(-1) ?? firings.at(-1)! };
  }
  if (target.startsWith("sha256:")) return byDigest(model, target);
  throw new TargetError(`no invocation or hand-off ${target} in this run; nearest: ${nearest(model, target).join(", ")}${suffixHint(target)}`);
}

/** What a target's suffix means, when it has one: `@n` a use from outside, `#a` an attempt of a team. */
function suffixHint(target: string): string {
  if (target.includes("@")) return "; @n marks the n-th use of a step in a run driven from outside, # an attempt of a team: to see an earlier attempt of a node, give its path and --attempt <n>";
  if (target.includes("#")) return "; # marks an attempt of a team, as in team#2/member: to see an earlier attempt of a node, give its path and --attempt <n>";
  return "";
}

function chosenAttempt(path: string, attempts: AttemptLines[], attempt: number | undefined): AttemptLines {
  if (attempt === undefined) return attempts.at(-1)!;
  const found = attempts.find((a) => a.started.entry.attempt === attempt);
  if (!found) throw new TargetError(`${path} has no attempt ${attempt}; its attempts are ${attempts.map((a) => a.started.entry.attempt).join(", ")}`);
  return found;
}

function atLine(model: RunModel, target: string | undefined, line: number): Subject {
  const entry = entryAt(model, line);
  if (!entry) throw new TargetError(`the journal has no line ${line}; it has ${lastEntry(model).line} lines`);
  const path = "path" in entry.entry ? entry.entry.path : undefined;
  if (target !== undefined && target !== "run" && path !== target) throw new TargetError(`journal line ${line} is ${path ? `an entry of ${path}` : `a ${entry.entry.kind} entry`}, not of ${target}`);
  return ofEntry(model, entry);
}

function ofEntry(model: RunModel, entry: Line<JournalEntry>): Subject {
  const e = entry.entry;
  if (e.kind === "invocation_started") return { kind: "attempt", attempt: model.attempts.get(entry.digest)! };
  if (e.kind === "invocation_ended") return { kind: "attempt", attempt: model.attempts.get(e.started)! };
  if (e.kind === "firing") return { kind: "firing", firing: entry as Line<FiringEntry> };
  if (e.kind === "control") return { kind: "control", control: entry as Line<Control> };
  return { kind: "run" };
}

/** An entry by its digest, or the entry that cites a stored object (a file inside an attempt's files/ belongs to that attempt). */
function byDigest(model: RunModel, digest: string): Subject {
  const entry = model.entry(digest);
  if (entry) return ofEntry(model, entry);
  const citing = model.citations.citedBy(digest)[0] ?? treeCiting(model, digest);
  const from = citing && model.entry(citing.from);
  if (from) return ofEntry(model, from);
  throw new TargetError(`${digest} is neither an entry of this run nor an object it cites`);
}

/** The citation of a stored directory (an attempt's files/, or a directory in a value) that holds the file `digest`. */
function treeCiting(model: RunModel, digest: string): { from: string } | undefined {
  for (const attempt of model.attempts.values()) {
    const files = attempt.ended?.entry.files;
    const manifest = files ? (model.object(files.$content) as { entries: Record<string, { digest?: string }> }) : undefined;
    if (manifest && Object.values(manifest.entries).some((e) => e.digest === digest)) return { from: attempt.ended!.digest };
  }
  return undefined;
}

/** The uses of the step a target names, when there are any (the same path without its `@n`); otherwise up to ten paths of the run nearest to it, by edit distance on whole strings. */
export function nearest(model: RunModel, target: string): string[] {
  const paths = [...new Set([...model.invocations.keys(), ...model.firings.map((f) => f.entry.path)])];
  const uses = paths.filter((p) => definitionPath(p) === definitionPath(target) && target.includes("@"));
  if (uses.length > 0) return uses;
  return paths
    .map((p) => [p, distance(p, target)] as const)
    .sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, 10)
    .map(([p]) => p);
}

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}
