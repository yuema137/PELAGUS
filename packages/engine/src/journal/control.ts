/**
 * What a resume's `control` entries change in how a journal is read. Part of
 * the run model (only `model.ts` uses it): the model stays the one
 * interpreter of the journal.
 *
 * - Definitions in force: the run starts under `run_started.definitions`;
 *   each control entry, in journal order, puts the new digest of every
 *   definition it records as changed, accepted or run again in force at its
 *   path. A pair's old digest is the one in force before it, which also tells
 *   which kind of definition the pair is about (digests of different kinds
 *   never coincide, while a hyperedge and a node instance may share an id).
 * - The definition each entry was produced under: a leaf attempt's node, a
 *   firing's hyperedge, a team attempt's own definition as in force when it
 *   started.
 * - Exclusions (`rerun`): from a control entry on, every earlier entry
 *   produced under another digest at a path it runs again is excluded, and so
 *   is every entry that cites an excluded one (an attempt's end, a firing
 *   whose item came from it, an invocation its firing caused, the members of
 *   a team attempt). A team attempt that had ended is excluded whole when
 *   anything in it is: its output may come from that work. Excluded entries
 *   stay in the journal; the run goes on without them.
 * - Marks (`accepted`): every earlier entry produced under another digest at
 *   an accepted path, and its end, is marked with the digest it was produced
 *   under, the accepted digest and the control entry.
 */
import type { Control, EarlierDefinition, RunStarted } from "@pelagus/spec";
import type { Definitions } from "../identity/documents.js";
import { DEFINITION_KINDS, type DefinitionKind } from "../identity/lock.js";
import { JournalError, type JournalLine } from "./reader.js";

/** The definition an entry was produced under. */
export interface DefinitionUse {
  kind: DefinitionKind;
  path: string;
  digest: string;
}

/** What the fold knows of an entry when it is added. */
export interface FoldedLine {
  line: JournalLine;
  /** The definition it was produced under, if it was produced under one (an attempt's start, a firing). */
  use?: DefinitionUse;
  /** Digests of the entries it cites. */
  cites: string[];
  /** For a team attempt's start: the digest of its end, once there is one. */
  teamEnd?: () => string | undefined;
  /** For a team attempt's start: the digests of the entries that belong to it (members' starts and firings). */
  members?: () => string[];
}

type Pair = readonly [old: string, new: string];

export class ControlFold {
  readonly inForce: Definitions;
  /** Every digest ever in force at a definition path. */
  readonly everInForce = new Map<string, Set<string>>();
  /** The journal line since which the digest in force at a definition (`<kind> <path>`) is in force: 1, or the control entry that put it there. */
  private readonly since = new Map<string, number>();
  /** Excluded entries: the digest of the control entry that excluded each. */
  readonly excluded = new Map<string, string>();
  /** Marked entries: kept under a definition the operator accepted. */
  readonly marks = new Map<string, EarlierDefinition>();
  epoch = 1;
  private readonly seen: FoldedLine[] = [];

  constructor(started: RunStarted) {
    const d = started.definitions;
    this.inForce = { nodes: { ...d.nodes }, hyperedges: { ...d.hyperedges }, teams: { ...d.teams }, labels: d.labels };
    for (const [, key] of DEFINITION_KINDS) for (const [path, digest] of Object.entries(d[key])) this.remember(path, digest);
  }

  /** The journal line since which the definition of `kind` at `path` has its digest in force. */
  inForceSince(kind: DefinitionKind, path: string): number {
    return this.since.get(`${kind} ${path}`) ?? 1;
  }

  /** The own definition in force now for the team at `path`. */
  teamOwn(path: string): string | undefined {
    return this.inForce.teams[path];
  }

  /** Adds an entry, in journal order. */
  add(folded: FoldedLine): void {
    this.seen.push(folded);
    const by = folded.cites.map((d) => this.excluded.get(d)).find((c) => c !== undefined);
    if (by !== undefined) this.excluded.set(folded.line.digest, by);
    const mark = folded.cites.map((d) => this.marks.get(d)).find((m) => m !== undefined);
    if (mark && folded.line.entry.kind === "invocation_ended") this.marks.set(folded.line.digest, mark);
    if (folded.line.entry.kind === "control") this.apply(folded.line.entry, folded.line);
  }

  private apply(control: Control, line: JournalLine): void {
    this.epoch = control.epoch;
    const rerun = this.kinds(control.rerun ?? {}, line);
    const accepted = this.kinds(Object.fromEntries(Object.entries(control.accepted).map(([p, a]) => [p, [a.old, a.new] as const])), line);
    const changed = this.kinds(control.changed, line);
    this.exclude(rerun, line.digest);
    this.mark(accepted, line.digest);
    for (const pairs of [rerun, accepted, changed]) for (const { kind, path, pair } of pairs) this.putInForce(kind, path, pair[1], line.line);
  }

  /** Each pair with the kind of definition whose digest in force is its old one. */
  private kinds(pairs: Record<string, readonly string[]>, line: JournalLine): { kind: DefinitionKind; path: string; pair: Pair }[] {
    return Object.entries(pairs).map(([path, [old, now]]) => {
      const kind = DEFINITION_KINDS.find(([, key]) => this.inForce[key][path] === old)?.[0];
      if (!kind) throw new JournalError(`journal.jsonl line ${line.line} records ${path} as changed from ${old}, which is not the definition in force there`);
      return { kind, path, pair: [old!, now!] as const };
    });
  }

  private putInForce(kind: DefinitionKind, path: string, digest: string, line: number): void {
    const key = DEFINITION_KINDS.find(([k]) => k === kind)![1];
    this.inForce[key][path] = digest;
    this.since.set(`${kind} ${path}`, line);
    this.remember(path, digest);
  }

  private remember(path: string, digest: string): void {
    const set = this.everInForce.get(path);
    if (set) set.add(digest);
    else this.everInForce.set(path, new Set([digest]));
  }

  /** Excludes what was produced under another digest at a path run again, then everything that depends on it, until nothing more is. */
  private exclude(pairs: { kind: DefinitionKind; path: string; pair: Pair }[], control: string): void {
    if (pairs.length === 0) return;
    const seed = (f: FoldedLine) => pairs.some(({ kind, path, pair }) => f.use?.kind === kind && f.use.path === path && f.use.digest !== pair[1]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const folded of this.seen) {
        if (this.excluded.has(folded.line.digest) || !(seed(folded) || this.dependsOnExcluded(folded))) continue;
        this.excluded.set(folded.line.digest, control);
        grew = true;
      }
    }
  }

  /** It cites an excluded entry, or it is an ended team attempt with an excluded entry inside. */
  private dependsOnExcluded(folded: FoldedLine): boolean {
    if (folded.cites.some((d) => this.excluded.has(d))) return true;
    return folded.teamEnd?.() !== undefined && (folded.members?.() ?? []).some((d) => this.excluded.has(d));
  }

  private mark(pairs: { kind: DefinitionKind; path: string; pair: Pair }[], control: string): void {
    for (const folded of this.seen) {
      const use = folded.use;
      const accepted = use && pairs.find(({ kind, path, pair }) => use.kind === kind && use.path === path && use.digest !== pair[1]);
      if (!accepted || this.excluded.has(folded.line.digest)) continue;
      const mark: EarlierDefinition = { path: accepted.path, old: use.digest, new: accepted.pair[1], control };
      this.marks.set(folded.line.digest, mark);
      const end = this.seen.find((f) => f.line.entry.kind === "invocation_ended" && f.cites.includes(folded.line.digest));
      if (end) this.marks.set(end.line.digest, mark);
    }
  }
}
