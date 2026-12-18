/**
 * Trace: where a result came from (backward, `backward.ts`), and what was
 * built on it (forward, `forward.ts`). This module holds what both walks
 * share: the shape of a trace, and one walk's record of the relations it
 * followed, the paths and definitions it met, and the entries it showed
 * (each once). Each step carries its evidence: `recorded` (an entry says
 * so), `derived` (a stage kind's rule makes it certain, `fields.ts`), or
 * `unknown`. Entries a resume ran again are never followed as sources; they
 * are listed as not followed.
 */
import type { EarlierDefinition } from "@pelagus/spec";
import { type AttemptLines, definitionPath, rootPath, type RunModel } from "../journal/model.js";
import { nameIn } from "../read-run.js";
import { excludedWhy } from "../view/mirrors/limits.js";
import { failureWords } from "../view/mirrors/vocabulary.js";
import { TargetError } from "./targets.js";

/** One step of a trace: a line with its state and evidence, lines of detail under it, and the steps it leads to. */
export interface TraceStep {
  label: string;
  state?: string;
  evidence?: string;
  /** Lines under the step; `clauses` are kept whole when wrapped. */
  details: { text: string; evidence?: string; clauses?: string[] }[];
  children: TraceStep[];
}

/** One relation followed, for agents (the JSON form). */
export interface TraceRelation {
  from: string;
  relation: "output-of" | "input-of" | "delivered-by" | "item" | "field" | "handed-back" | "defined-by" | "control" | "supplied-by" | "set-by";
  to: { line?: number; entry?: string; path?: string; object?: string };
  evidence: "recorded" | "derived" | "unknown";
  rule?: string;
  note?: string;
  excluded?: string;
  earlier_definition?: EarlierDefinition;
}

export interface Trace {
  direction: "back" | "forward";
  question: string;
  root: TraceStep;
  relations: TraceRelation[];
  /** Entries at the paths followed that no longer count, with why. */
  notFollowed: string[];
  /** The definitions the steps ran under: label, digest, and the journal line since which it is in force (when not since line 1). */
  definitions: { label: string; digest: string; since?: number }[];
  /** What the trace concludes, after the tree (forward). */
  conclusions: string[];
  notRecorded: string[];
}

export interface TraceOptions {
  /** How many levels of steps below the first to show; unlimited by default. */
  depth?: number;
}

/** The run's own attempt: the root's last; a run whose root never started has nothing to trace. */
export function rootAttempt(model: RunModel): AttemptLines {
  const root = model.invocations.get(rootPath(model))?.at(-1);
  if (!root) throw new TargetError("the run's root never started, so there is nothing to trace");
  return root;
}

/** The state of an attempt in a step: finished, or how it failed. */
export function stateOf(attempt: AttemptLines): string {
  const ended = attempt.ended?.entry;
  if (!ended) return "started";
  return ended.state === "succeeded" ? "finished" : failureWords(ended.failure!, ended.state);
}

/** One walk: the relations followed, the paths and definitions met, each entry shown once. */
export class Walk {
  readonly relations: TraceRelation[] = [];
  /** The paths of the attempts and hand-offs this walk followed. */
  readonly paths = new Set<string>();
  private readonly shown = new Set<string>();
  private readonly defs = new Map<string, { label: string; digest: string; since?: number }>();

  constructor(
    readonly model: RunModel,
    /** How many levels of steps below the first to show. */
    readonly depth: number,
  ) {}

  /** The line of an attempt's output: recorded, or folded into the hand-off whose rule made it whole. */
  outputLine(attempt: AttemptLines, folded?: string): TraceStep {
    this.paths.add(attempt.path);
    const ended = attempt.ended;
    const line = ended?.line ?? attempt.started.line;
    this.relate(attempt.path, "output-of", { entry: ended?.digest ?? attempt.started.digest, line }, "recorded");
    const evidence = folded ? `derived: ${folded} (line ${line})` : `recorded (line ${line})`;
    return { label: `${attempt.path}  output${folded ? ", whole" : ""}`, state: stateOf(attempt), evidence, details: [], children: [] };
  }

  seen(digest: string): boolean {
    if (this.shown.has(digest)) return true;
    this.shown.add(digest);
    return false;
  }

  cut(step: TraceStep): TraceStep {
    return { ...step, children: [{ label: "… (more with a greater --depth)", details: [], children: [] }] };
  }

  relate(from: string, relation: TraceRelation["relation"], to: TraceRelation["to"], evidence: TraceRelation["evidence"], rule?: string, note?: string): void {
    const entry = to.entry;
    const excluded = entry ? this.model.excluded.get(entry) : undefined;
    const mark = entry ? this.model.earlierDefinitions.get(entry) : undefined;
    this.relations.push({ from, relation, to, evidence, ...(rule ? { rule } : {}), ...(note ? { note } : {}), ...(excluded ? { excluded } : {}), ...(mark ? { earlier_definition: mark } : {}) });
  }

  define(label: string, digest: string, kind: "node" | "hyperedge", path: string): void {
    const at = definitionPath(path);
    const since = this.model.inForceSince(kind, at);
    const inForce = (kind === "node" ? this.model.inForce.nodes : this.model.inForce.hyperedges)[at];
    this.defs.set(`${label} ${digest}`, { label, digest, ...(since > 1 && inForce === digest ? { since } : {}) });
  }

  definitions(): { label: string; digest: string; since?: number }[] {
    const kind = (d: { label: string }) => (d.label.startsWith("node ") ? 0 : 1);
    return [...this.defs.values()].sort((a, b) => kind(a) - kind(b) || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
  }

  /** Entries at the paths this trace followed that a resume ran again: not followed, with why. */
  notFollowed(): string[] {
    const firings = this.model.firings.filter((f) => this.paths.has(f.entry.path) && this.model.excluded.has(f.digest));
    const attempts = [...this.model.attempts.values()].filter((a) => this.paths.has(a.path) && this.model.excluded.has(a.started.digest));
    return [
      ...firings.map((f) => `the hand-off ${nameIn(this.model, f.entry)} at line ${f.line}, ${excludedWhy(this.model, f.digest, "line")}`),
      ...attempts.map((a) => `${a.path} attempt ${a.started.entry.attempt} at line ${a.started.line}, ${excludedWhy(this.model, a.started.digest, "line")}`),
    ];
  }
}
