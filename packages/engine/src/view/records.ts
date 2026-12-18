/**
 * The records a person reads, rendered from the run model: one invocation
 * record per ended attempt, one firing record per firing, and the run
 * record. A record's number is the journal line that completed it, so
 * `0010-firing-best-of-three.keep-most-precise` is line 10. Values are shown
 * resolved, attachments, logs and the files an output names as links to
 * the stored files (an output's under `values/<pointer>/<name>`). A record a
 * resume ran again carries `excluded_by`; one kept under a definition the
 * operator accepted carries `produced_under_earlier_definition`. A record of
 * a run driven from outside also says who asked (`by`, the actor document)
 * and the reason it stated, and an invocation the fields set on its
 * delivery. Nothing here reads anything but the journal (through the model)
 * and the store.
 */
import type { ContentReference, FiringEntry, FiringRecord, InvocationRecord, Item, RunRecord } from "@pelagus/spec";
import type { TreeManifest } from "../content/tree.js";
import { definitionOf, type HyperedgeDocument } from "../identity/documents.js";
import { type AttemptLines, definitionPath, type Line, rootPath, type RunModel } from "../journal/model.js";
import { storedJson } from "../read-run.js";
import { valueLinks } from "./mirrors/facts.js";

/** A link to a stored object, by its place in the record's directory. */
export interface RecordLink {
  path: string;
  object: string;
}

export interface RenderedRecord {
  id: string;
  record: InvocationRecord | FiringRecord;
  /** Directories to make in the record's directory, then links to stored objects. */
  dirs: string[];
  links: RecordLink[];
}

export interface RenderedView {
  run: RunRecord;
  records: RenderedRecord[];
}

export function renderView(model: RunModel, notes: string[]): RenderedView {
  const ids = recordIds(model);
  const invocations = [...model.attempts.values()].filter((a) => a.ended).map((a) => invocationRecord(a, model, ids));
  const firings = model.firings.map((f) => firingRecord(f, model, ids));
  const records = [...invocations, ...firings].sort((a, b) => (a.id < b.id ? -1 : 1));
  return { run: runRecord(model, ids, notes), records };
}

/** Record ids by the digest they stand for: an attempt's started and ended entries, a firing's id. */
export interface RecordIds {
  ofEntry: Map<string, string>;
  ofFiring: Map<string, string>;
}

export function recordIds(model: RunModel): RecordIds {
  const ids: RecordIds = { ofEntry: new Map(), ofFiring: new Map() };
  for (const attempt of model.attempts.values()) {
    if (!attempt.ended) continue;
    const id = recordId(attempt.ended.line, "invocation", attempt.path);
    ids.ofEntry.set(attempt.started.digest, id);
    ids.ofEntry.set(attempt.ended.digest, id);
  }
  for (const firing of model.firings) ids.ofFiring.set(firing.entry.id, recordId(firing.line, "firing", firing.entry.path));
  return ids;
}

function recordId(line: number, kind: "invocation" | "firing", path: string): string {
  return `${String(line).padStart(4, "0")}-${kind}-${path.replace(/[^a-z0-9-]+/gi, ".")}`;
}

function invocationRecord(attempt: AttemptLines, model: RunModel, ids: RecordIds): RenderedRecord {
  const started = attempt.started.entry;
  const ended = attempt.ended!.entry;
  const id = ids.ofEntry.get(attempt.ended!.digest)!;
  const files = filesLinks(ended.files, model);
  const logs = [ended.logs.stdout, ended.logs.stderr].filter((log): log is ContentReference => log !== null);
  const output = model.value(ended, "output");
  const mark = model.earlierDefinitions.get(attempt.ended!.digest);
  const excludedBy = model.excluded.get(attempt.started.digest);
  const record: InvocationRecord = {
    kind: "invocation",
    id,
    run: model.run,
    path: attempt.path,
    node: model.runStarted.definitions.labels[definitionPath(attempt.path)]?.id ?? attempt.path.split("/").pop()!,
    definition: started.node,
    attempt: started.attempt,
    ...(started.firing ? { firing: ids.ofFiring.get(started.firing) ?? started.firing } : {}),
    idempotency_key: started.idempotency_key,
    ...valueField("input", model.value(started, "input")),
    ...(started.set ? { set: started.set } : {}),
    ...caller(started, model),
    state: ended.state,
    ...(output !== undefined ? { output } : {}),
    ...(ended.failure ? { failure: ended.failure } : {}),
    evidence: ended.evidence,
    files: files.links.map((l) => l.path),
    logs: logs.map((log) => log.name!),
    startedAt: started.at,
    endedAt: ended.at,
    ...(mark ? { produced_under_earlier_definition: mark } : {}),
    ...(excludedBy ? { excluded_by: excludedBy } : {}),
  };
  const values = output === undefined ? [] : valueLinks(output);
  const valueDirs = [...new Set(values.flatMap((l) => parents(l.path)))];
  return { id, record, dirs: [...files.dirs, ...valueDirs], links: [...files.links, ...logs.map((log) => ({ path: log.name!, object: log.$content })), ...values] };
}

/** Every directory above a relative path, outermost first: `values/a/f` gives `values`, `values/a`. */
function parents(path: string): string[] {
  const parts = path.split("/").slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
}

/** The attempt's files/ tree as directories and links, under `files/` in the record's directory. */
function filesLinks(files: ContentReference | null, model: RunModel): { dirs: string[]; links: RecordLink[] } {
  if (!files) return { dirs: [], links: [] };
  const manifest = model.object(files.$content) as TreeManifest;
  const dirs = ["files", ...Object.entries(manifest.entries).filter(([, e]) => e.type === "dir").map(([p]) => `files/${p}`)];
  const links = Object.entries(manifest.entries).flatMap(([p, e]) => (e.type === "file" ? [{ path: `files/${p}`, object: e.digest }] : []));
  return { dirs, links };
}

function firingRecord(line: Line<FiringEntry>, model: RunModel, ids: RecordIds): RenderedRecord {
  const entry = line.entry;
  const id = ids.ofFiring.get(entry.id)!;
  const mark = model.earlierDefinitions.get(line.digest);
  const excludedBy = model.excluded.get(line.digest);
  const record: FiringRecord = {
    kind: "firing",
    id,
    run: model.run,
    path: entry.path,
    firing: entry.id,
    hyperedge: entry.hyperedge,
    definition: definitionOf(model.hyperedgeOf(entry) as HyperedgeDocument),
    items: entry.items.map((item) => viewItem(item, model, ids)),
    admissions: entry.admissions,
    ...(entry.combine ? { combine: { ...entry.combine, units: entry.combine.units.map((u) => ({ sources: u.sources, value: model.value(u, "value") })) } } : {}),
    ...(entry.selection ? { selection: entry.selection } : {}),
    programs: entry.programs.map(({ output: _o, output_stored: _s, ...rest }, i) => ({ ...rest, output: model.value(entry.programs[i]!, "output") })),
    deliveries: entry.deliveries.map((delivery) => model.resolved(delivery)),
    outcome: entry.outcome,
    ...(entry.reason ? { reason: entry.reason } : {}),
    ...caller(entry, model),
    startedAt: entry.started_at,
    endedAt: entry.at,
    ...(mark ? { produced_under_earlier_definition: mark } : {}),
    ...(excludedBy ? { excluded_by: excludedBy } : {}),
  };
  return { id, record, dirs: [], links: [] };
}

/** A value field of a record, left out when the entry has no such value. */
function valueField<F extends string>(field: F, value: unknown): Partial<Record<F, unknown>> {
  return value === undefined ? {} : ({ [field]: value } as Record<F, unknown>);
}

/** Who asked for an entry from outside (its actor document, read back from the store) and the reason it stated. */
function caller(entry: { by?: string; stated_reason?: string }, model: RunModel): { by?: unknown; stated_reason?: string } {
  return { ...(entry.by ? { by: storedJson(model, entry.by) ?? null } : {}), ...(entry.stated_reason !== undefined ? { stated_reason: entry.stated_reason } : {}) };
}

function viewItem(item: FiringEntry["items"][number], model: RunModel, ids: RecordIds): Item {
  const resolved = model.resolved(item);
  return resolved.record ? { ...resolved, record: ids.ofEntry.get(resolved.record) ?? resolved.record } : resolved;
}

function runRecord(model: RunModel, ids: RecordIds, notes: string[]): RunRecord {
  const path = rootPath(model);
  const root = model.invocations.get(path)?.at(-1);
  const ended = root?.ended?.entry;
  const last = model.read.lines.at(-1)!.entry;
  return {
    id: model.run,
    node: model.runStarted.definitions.labels[path]?.id ?? path,
    manifest: model.runStarted.lock.recorded.manifest,
    status: model.state,
    startedAt: model.runStarted.at,
    ...(model.state !== "running" && model.state !== "open" ? { endedAt: last.at } : {}),
    ...(root?.ended ? { output: ids.ofEntry.get(root.ended.digest)! } : {}),
    ...(ended?.failure ? { error: `${ended.failure.class}: ${ended.failure.message}` } : {}),
    ...(notes.length > 0 ? { notes } : {}),
  };
}
