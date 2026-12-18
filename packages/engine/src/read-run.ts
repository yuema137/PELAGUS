/**
 * Reading a run for people: its journal through the run model (the one
 * interpreter of the journal), and the definition documents its entries cite,
 * read from the store without ever failing a page: a missing or changed
 * object is unavailable, and the caller says so. Used by trace, show and the
 * view's pages. Nothing here reads `records/`, `run.json` or a page.
 */
import { join } from "node:path";
import type { CanonicalHyperedge, FiringEntry, InvocationStarted, Label } from "@pelagus/spec";
import { contentReferences } from "./content/references.js";
import { ContentStore } from "./content/store.js";
import type { TreeManifest } from "./content/tree.js";
import { definitionOf, type HyperedgeDocument } from "./identity/documents.js";
import { lockState } from "./journal/lock.js";
import { definitionPath, interpret, notStarted, rootPath, type RunModel, type TeamAttempt } from "./journal/model.js";
import { type BadFinalLine, type JournalLine, readJournal } from "./journal/reader.js";
import { createValidator, type SchemaValidator } from "./validate.js";

export interface RunRead {
  model: RunModel;
  store: ContentStore;
  validator: SchemaValidator;
  /** Whether an engine holds the run's lock (it may be writing now). */
  driving: boolean;
  finalLine?: BadFinalLine;
}

/**
 * The run in `runDir`, or why there is nothing to read (as `view` says it).
 * Throws JournalError for a history that cannot be read. `driving` says
 * whether an engine drives the run now; by default the lock is asked.
 */
export function readRunDirectory(runDir: string, driving?: boolean): RunRead | { notStarted: string } {
  const validator = createValidator();
  const lock = lockState(runDir);
  const held = driving ?? lock === "held";
  const read = readJournal(join(runDir, "journal.jsonl"), validator);
  const never = notStarted(read, held);
  if (never) return { notStarted: never };
  const store = new ContentStore(runDir);
  return { model: interpret(read, store, held, !held && lock === "stale"), store, validator, driving: held, ...(read.finalLine ? { finalLine: read.finalLine } : {}) };
}

/** A stored JSON object, or undefined when it is missing or has changed. */
export function storedJson(model: RunModel, digest: string): unknown {
  try {
    return model.object(digest);
  } catch {
    return undefined;
  }
}

/** The canonical hyperedge a firing ran under, or undefined when its document is not in the store. */
export function hyperedgeDefinition(model: RunModel, firing: FiringEntry): CanonicalHyperedge | undefined {
  const document = storedJson(model, firing.hyperedge) as HyperedgeDocument | undefined;
  return typeof document?.definition === "object" && document.definition !== null ? definitionOf(document) : undefined;
}

/** A team attempt's hyperedges as the definitions in force say, in declared order, each with its id; one whose document is not in the store is left out. */
export function teamHyperedges(model: RunModel, team: TeamAttempt): { id: string; definition: CanonicalHyperedge }[] {
  const own = team.own ? (storedJson(model, team.own) as { hyperedges?: string[] } | undefined) : undefined;
  const path = definitionPath(team.started.entry.path);
  return (own?.hyperedges ?? []).flatMap((id) => {
    const digest = model.inForce.hyperedges[`${path}/${id}`];
    const document = digest ? (storedJson(model, digest) as HyperedgeDocument | undefined) : undefined;
    return document && typeof document.definition === "object" && document.definition !== null ? [{ id, definition: definitionOf(document) }] : [];
  });
}

/** The input and output schemas of a node definition (leaf or team), each undefined when not in the store. */
export function nodeSchemas(model: RunModel, node: string): { input?: object; output?: object } {
  const document = storedJson(model, node) as { interface?: string; structure?: string } | undefined;
  const structure = document?.structure ? (storedJson(model, document.structure) as { interface?: string } | undefined) : undefined;
  const iface = document?.interface ?? structure?.interface;
  const schemas = iface ? (storedJson(model, iface) as { input?: string; output?: string } | undefined) : undefined;
  const read = (digest: string | undefined) => (digest ? (storedJson(model, digest) as object | undefined) : undefined);
  const input = read(schemas?.input);
  const output = read(schemas?.output);
  return { ...(input ? { input } : {}), ...(output ? { output } : {}) };
}

/** The names of the source files a leaf node's program runs, or undefined when unknown (a team, or a document not in the store). */
export function programSources(model: RunModel, node: string): string[] | undefined {
  const document = storedJson(model, node) as { implementation?: string } | undefined;
  const implementation = document?.implementation ? (storedJson(model, document.implementation) as { driver?: { sources?: Record<string, string> } } | undefined) : undefined;
  const sources = implementation?.driver?.sources;
  return sources ? Object.keys(sources) : undefined;
}

/** Whether a node definition is a team. */
export function isTeamDefinition(model: RunModel, node: string): boolean {
  return (storedJson(model, node) as { format?: unknown } | undefined)?.format === "pelagus-team-node/1";
}

/** The label (node id and description) recorded for the place of an invocation. */
export function labelOf(model: RunModel, path: string): Label | undefined {
  return model.runStarted.definitions.labels[definitionPath(path)];
}

/**
 * The name of an instance or hyperedge in its team: its path below the team
 * attempt it belongs to (the team attempt's `members` prefix); the root is
 * its own path.
 */
export function nameIn(model: RunModel, entry: Pick<InvocationStarted, "path" | "parent">): string {
  const team = entry.parent ? model.teams.get(entry.parent) : undefined;
  return team && entry.path.startsWith(`${team.members}/`) ? entry.path.slice(team.members.length + 1) : entry.path;
}

/** The run's own team attempt: the root path's last attempt that counts (or its last), when the root is a team that started. */
export function rootTeam(model: RunModel): TeamAttempt | undefined {
  const all = model.invocations.get(rootPath(model)) ?? [];
  const root = all.filter((a) => !model.excluded.has(a.started.digest)).at(-1) ?? all.at(-1);
  return root && model.teams.get(root.started.digest);
}

/**
 * The earliest end of an attempt before journal line `before` that produced
 * content `digest`: a file of its `files/`, or a reference in its output.
 * What supplied content is the same as, when it is (equal bytes, not proof
 * of a copy).
 */
export function producedEarlier(model: RunModel, digest: string, before: number): { what: string; line: number } | undefined {
  for (const line of model.read.lines.slice(0, before - 1)) {
    if (line.entry.kind !== "invocation_ended") continue;
    const ended = line.entry;
    const name = nameIn(model, model.attempts.get(ended.started)!.started.entry);
    const files = ended.files ? (storedJson(model, ended.files.$content) as TreeManifest | undefined) : undefined;
    const file = Object.entries(files?.entries ?? {}).find(([, e]) => e.type === "file" && e.digest === digest)?.[0];
    if (file) return { what: `${name}'s ${file}`, line: line.line };
    const outputs = contentReferences(model.value(ended, "output"));
    if (outputs.ok && outputs.value.some((r) => r.reference.$content === digest)) return { what: `${name}'s output`, line: line.line };
  }
  return undefined;
}

/** The journal's last entry: its line and recorded time (what "as of" means on a page). */
export function lastEntry(model: RunModel): { line: number; at: string } {
  const last = model.read.lines.at(-1)!;
  return { line: last.line, at: last.entry.at };
}

/** The entry at journal line `line`, if the journal has one. */
export function entryAt(model: RunModel, line: number): JournalLine | undefined {
  return Number.isInteger(line) && line >= 1 ? model.read.lines[line - 1] : undefined;
}
