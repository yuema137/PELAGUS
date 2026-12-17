/**
 * The records a person reads, rendered from the run model: one invocation
 * record per ended attempt, one firing record per firing, and the run
 * record. A record's number is the journal line that completed it, so
 * `0010-firing-best-of-three.keep-most-precise` is line 10. Values are shown
 * resolved, attachments and logs as links to the stored files. Nothing here
 * reads anything but the journal (through the model) and the store.
 */
import type { CanonicalHyperedge, ContentReference, FiringEntry, FiringRecord, InvocationRecord, Item, RunRecord } from "@pelagus/spec";
import type { TreeManifest } from "../content/tree.js";
import { type AttemptLines, definitionPath, type Line, type RunModel } from "../journal/model.js";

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
interface RecordIds {
  ofEntry: Map<string, string>;
  ofFiring: Map<string, string>;
}

function recordIds(model: RunModel): RecordIds {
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
    input: model.value(started, "input"),
    state: ended.state,
    ...(output !== undefined ? { output } : {}),
    ...(ended.failure ? { failure: ended.failure } : {}),
    evidence: ended.evidence,
    files: files.links.map((l) => l.path),
    logs: logs.map((log) => log.name!),
    startedAt: started.at,
    endedAt: ended.at,
    ...(mark ? { produced_under_earlier_definition: mark } : {}),
  };
  return { id, record, dirs: files.dirs, links: [...files.links, ...logs.map((log) => ({ path: log.name!, object: log.$content }))] };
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
  const record: FiringRecord = {
    kind: "firing",
    id,
    run: model.run,
    path: entry.path,
    firing: entry.id,
    hyperedge: entry.hyperedge,
    definition: viewDefinition((model.hyperedgeOf(entry) as { definition: CanonicalHyperedge }).definition),
    items: entry.items.map((item) => viewItem(item, model, ids)),
    admissions: entry.admissions,
    ...(entry.combine ? { combine: { ...entry.combine, units: entry.combine.units.map((u) => ({ sources: u.sources, value: model.value(u, "value") })) } } : {}),
    ...(entry.selection ? { selection: entry.selection } : {}),
    programs: entry.programs.map(({ output: _o, output_stored: _s, ...rest }, i) => ({ ...rest, output: model.value(entry.programs[i]!, "output") })),
    deliveries: entry.deliveries.map(({ value: _v, value_stored: _s, ...rest }, i) => withValue(rest, model.value(entry.deliveries[i]!, "value"))),
    outcome: entry.outcome,
    ...(entry.reason ? { reason: entry.reason } : {}),
    startedAt: entry.started_at,
    endedAt: entry.at,
    ...(mark ? { produced_under_earlier_definition: mark } : {}),
  };
  return { id, record, dirs: [], links: [] };
}

function viewItem(item: FiringEntry["items"][number], model: RunModel, ids: RecordIds): Item {
  const { value: _v, value_stored: _s, record, ...rest } = item;
  return withValue({ ...rest, ...(record ? { record: ids.ofEntry.get(record) ?? record } : {}) }, model.value(item, "value"));
}

function withValue<T extends object>(part: T, value: unknown): T & { value?: unknown } {
  return value === undefined ? part : { ...part, value };
}

/** The hyperedge as it was loaded: the identity document gives each program's sources with digests; the record lists their paths. */
function viewDefinition(definition: CanonicalHyperedge): CanonicalHyperedge {
  const paths = <S extends object>(spec: S): S => ("sources" in spec && !Array.isArray(spec.sources) ? { ...spec, sources: Object.keys(spec.sources as object) } : spec);
  return {
    ...definition,
    admit: { ...definition.admit, validators: definition.admit.validators.map(paths) },
    combine: paths(definition.combine),
    select: paths(definition.select),
    distribute: paths(definition.distribute),
  };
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
    ...(model.state !== "running" ? { endedAt: last.at } : {}),
    ...(root?.ended ? { output: ids.ofEntry.get(root.ended.digest)! } : {}),
    ...(ended?.failure ? { error: `${ended.failure.class}: ${ended.failure.message}` } : {}),
    ...(notes.length > 0 ? { notes } : {}),
  };
}

/** The root's path: the one definition path with no `/`. */
function rootPath(model: RunModel): string {
  return Object.keys(model.runStarted.definitions.nodes).find((path) => !path.includes("/"))!;
}
