/**
 * The rule that decides whether a run may be resumed under the definitions
 * it would run under now, and what the resume records. Pure: it reads the
 * run model and the current definitions and writes nothing.
 *
 * The current definitions are compared with the definitions in force (the
 * run's own, as earlier resumes changed them), at every definition path:
 * leaf nodes, hyperedges and each team's own definition. A team's node digest
 * is left out: it is made of its own definition, its hyperedges and its
 * members, which are compared themselves.
 *
 * - An instance or hyperedge added or removed, or a changed compared
 *   setting, refuses the resume.
 * - A changed definition that no counted entry was produced under proceeds,
 *   recorded in `changed`.
 * - One that some counted entry was produced under (the entry "cites" it)
 *   refuses, naming where the definition in force is stored, unless the
 *   operator names its path with `--accept-changed` (kept, recorded in
 *   `accepted`, every such entry marked) or resumes with `--rerun-changed`
 *   (recorded in `rerun`; what was produced under it, and what depends on
 *   that, runs again). Named paths are accepted; with both options every
 *   other cited path runs again.
 * - A changed label (`id`, `description`) is a note.
 */
import { isDeepStrictEqual } from "node:util";
import type { IdentityLock } from "@pelagus/spec";
import { digestHex } from "../digest.js";
import type { Definitions } from "../identity/documents.js";
import { changedDefinitions, type DefinitionChanges, type DefinitionKind } from "../identity/lock.js";
import type { RunModel } from "../journal/model.js";
import { programSources, storedJson } from "../read-run.js";

export interface ResumeOptions {
  /** Definition paths whose change the operator accepts without running again. */
  acceptChanged: string[];
  /** Run again what was produced under a changed definition and everything that depends on it. */
  rerunChanged: boolean;
}

export interface ResumeDecision {
  /** Why the resume is refused; nothing else applies then. */
  refusal?: string;
  changed: Record<string, [string, string]>;
  accepted: Record<string, { old: string; new: string; note: string }>;
  rerun: Record<string, [string, string]>;
  notes: string[];
}

interface Change {
  kind: DefinitionKind;
  path: string;
  old: string;
  new: string;
}

const ACCEPTED_NOTE = "accepted without re-running";
/** Citing lines named in a refusal, per definition. */
const NAMED_CITATIONS = 5;

export function resumeDecision(model: RunModel, current: { lock: IdentityLock; definitions: Definitions }, options: ResumeOptions): ResumeDecision {
  const decision: ResumeDecision = { changed: {}, accepted: {}, rerun: {}, notes: [] };
  const refuse = (refusal: string): ResumeDecision => ({ ...decision, refusal });
  if (!isDeepStrictEqual(model.runStarted.lock.compared, current.lock.compared)) {
    return refuse(`resume refused: the run's compared settings changed (recorded ${JSON.stringify(model.runStarted.lock.compared)}, now ${JSON.stringify(current.lock.compared)}); start a new run.`);
  }
  const diff = changedDefinitions(model.inForce, current.definitions);
  if (diff.topology.length > 0) return refuse(shapeRefusal(diff.topology, model.runStarted.lock.compared.schedule));
  const changes = diff.changed.filter((c) => !(c.kind === "node" && Object.hasOwn(current.definitions.teams, c.path)));
  const named = namedPathsProblem(options.acceptChanged, changes, current.definitions);
  if (named) return refuse(`resume refused: ${named}`);
  const unresolved: { change: Change; citing: Citing }[] = [];
  for (const change of changes) {
    const citing = citingLines(model, change);
    const pair: [string, string] = [change.old, change.new];
    const accept = options.acceptChanged.includes(change.path);
    if (citing.produced.length + citing.kept.length === 0) {
      decision.changed[change.path] = pair;
      if (accept) decision.notes.push(`--accept-changed was not needed for ${change.path}: nothing finished was produced under its earlier definition`);
    } else if (accept) decision.accepted[change.path] = { old: change.old, new: change.new, note: ACCEPTED_NOTE };
    else if (options.rerunChanged) decision.rerun[change.path] = pair;
    else unresolved.push({ change, citing });
  }
  for (const label of diff.labels) decision.notes.push(`the label of ${label.path} changed (labels are in no digest): ${JSON.stringify(label.old)} -> ${JSON.stringify(label.new)}`);
  if (unresolved.length > 0) return refuse(citedRefusal(unresolved, model));
  return decision;
}

/**
 * Why a run whose team gained or lost an instance or hyperedge cannot go on.
 * A run driven from outside that only gained some says so in its own words:
 * this version cannot add to an open run.
 */
function shapeRefusal(topology: DefinitionChanges["topology"], mode: IdentityLock["compared"]["schedule"]): string {
  if (mode === "outside" && topology.every((t) => t.change === "added")) {
    const added = topology.filter((t) => t.kind !== "team").map((t) => `${t.kind} ${t.path}`);
    return `this version cannot add to an open run (added: ${added.join(", ")}); open a new run with the changed team, or remove the addition to continue this one`;
  }
  const lines = topology.map((t) => `  ${t.kind} ${t.path} ${t.change}`);
  return ["resume refused: the team's shape changed (an instance or a hyperedge was added or removed):", ...lines, "Restore the recorded team to continue this run, or start a new run."].join("\n");
}

/** A named path must be a definition path of this team whose definition changed, at one kind only. */
function namedPathsProblem(paths: string[], changes: Change[], current: Definitions): string | undefined {
  for (const path of paths) {
    if (/[@#[\]]/.test(path)) return `--accept-changed ${path}: a definition path has no attempt or body segments`;
    const known = [current.nodes, current.hyperedges, current.teams].some((map) => Object.hasOwn(map, path));
    if (!known) return `--accept-changed ${path}: there is no such definition path in this team`;
    if (!changes.some((c) => c.path === path)) return `--accept-changed ${path}: ${path} did not change`;
  }
  const shared = changes.find((c, i) => changes.findIndex((d) => d.path === c.path) !== i);
  if (shared) return `${shared.path} names both a node instance and a hyperedge, and both changed; a resume records changes by path and cannot tell them apart. Restore one of the two definitions, or start a new run.`;
  return undefined;
}

/**
 * The counted entries that depend on a changed definition: those produced
 * under the digest in force, and those produced under an earlier digest and
 * kept (on the operator's word, at an earlier resume).
 */
interface Citing {
  produced: number[];
  kept: number[];
}

function citingLines(model: RunModel, change: Change): Citing {
  const ever = model.everInForce.get(change.path) ?? new Set();
  const citing: Citing = { produced: [], kept: [] };
  for (const [digest, use] of model.producedUnder) {
    if (use.kind !== change.kind || use.path !== change.path || !ever.has(use.digest) || model.excluded.has(digest)) continue;
    (use.digest === change.old ? citing.produced : citing.kept).push(model.entry(digest)!.line);
  }
  citing.produced.sort((a, b) => a - b);
  citing.kept.sort((a, b) => a - b);
  return citing;
}

/** Names each changed definition (in force since which line, and now), the lines that depend on it, and the three ways on. */
function citedRefusal(unresolved: { change: Change; citing: Citing }[], model: RunModel): string {
  const described = unresolved.flatMap(({ change, citing }) => [
    `  ${change.kind} ${change.path}`,
    `    in force: ${change.old} (since journal line ${model.inForceSince(change.kind, change.path)})`,
    `    stored:   ${storedAs(model, change)}`,
    `    now:      ${change.new}`,
    ...linesLine("produced under it", citing.produced),
    ...linesLine("kept under it", citing.kept),
  ]);
  const accept = unresolved.map(({ change }) => `--accept-changed ${change.path}`).join(" ");
  return [
    "resume refused: a definition changed that finished work depends on.",
    ...described,
    "Restore the definition in force to continue this run, resume with --rerun-changed",
    `to run again everything that depends on it, or resume with ${accept}`,
    "to keep the finished work as it is.",
  ].join("\n");
}

/**
 * Where the definition in force is kept in the run, so a person can read it
 * and restore it: its document in the store, its format, and for a node the
 * source files its program ran (their content is in the digest, not stored).
 */
function storedAs(model: RunModel, change: Change): string {
  const place = `store/sha256/${digestHex(change.old)}`;
  const document = storedJson(model, change.old) as { format?: unknown } | undefined;
  if (!document) return `not in the run's store (it would be ${place})`;
  const format = typeof document.format === "string" ? document.format : "a document of no known format";
  const sources = change.kind === "node" ? programSources(model, change.old) : undefined;
  return `${place} in the run directory (${format}${sources && sources.length > 0 ? `; its sources: ${sources.join(", ")}` : ""})`;
}

/** `    <what>: journal line(s) ...`, with at most a few lines named; nothing when there are none. */
function linesLine(what: string, lines: number[]): string[] {
  if (lines.length === 0) return [];
  const shown = lines.slice(0, NAMED_CITATIONS).join(", ");
  const more = lines.length > NAMED_CITATIONS ? ` and ${lines.length - NAMED_CITATIONS} more` : "";
  return [`    ${what}: journal line${lines.length > 1 ? "s" : ""} ${shown}${more}`];
}
