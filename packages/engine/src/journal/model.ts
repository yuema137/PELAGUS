/**
 * The run model: the one interpreter of a journal. It turns entries into the
 * run's attempts, team attempts, firings, outcomes and citations. The view,
 * verification, the engine's differential check and the tests read a run
 * through it; nothing else folds entries.
 *
 * Paths: the root segment is the root node's id, every further segment a
 * node instance id; the members of a team's attempt a (a >= 2) carry `#a` on
 * that team's segment. An instance's outcome is its last attempt, once
 * `nextAttempt` says no attempt follows, so the model and the engine agree
 * on when a retried invocation is over.
 *
 * A resume's `control` entries are applied here too (see `control.ts`): the
 * definitions in force, the entries a resume ran again (excluded: kept in
 * the journal, left out of every outcome) and the entries kept under a
 * definition the operator accepted (marked).
 */
import type { Control, EarlierDefinition, FiringEntry, InvocationEnded, InvocationStarted, JournalEntry, RunStarted, RunStatus, StoredValue } from "@pelagus/spec";
import type { ContentStore } from "../content/store.js";
import type { Definitions } from "../identity/documents.js";
import type { DefinitionKind } from "../identity/lock.js";
import { type EndedAttempt, nextAttempt } from "./attempts.js";
import { Citations, type CitationIndex } from "./citations.js";
import { ControlFold, type DefinitionUse } from "./control.js";
import { JournalError, type JournalLine, type JournalRead } from "./reader.js";
import { valueOf, withResolvedValue } from "./values.js";

/** A run's state: the spec's run status (`open` only for a run driven from outside). */
export type RunState = RunStatus;

/** One attempt of one invocation: its start and, once it ended, its end. */
export interface AttemptLines {
  path: string;
  started: Line<InvocationStarted>;
  ended?: Line<InvocationEnded>;
  /** The own definition of the team it belongs to, as in force when it started: where its attempts budget is read. */
  teamOwn?: string;
}

export type Line<E extends JournalEntry> = JournalLine & { entry: E };

/** How an instance stands in one team attempt. Instances not in the map are pending. */
export interface InstanceOutcome {
  state: "succeeded" | "failed" | "refused" | "skipped" | "blocked";
  output?: unknown;
  /** The ended entry of its last attempt (absent for skipped or blocked). */
  ended?: Line<InvocationEnded>;
}

/** One attempt of a team: its members' outcomes, its firings by hyperedge id, what reached its output. */
export interface TeamAttempt {
  started: Line<InvocationStarted>;
  /** The team's own definition in force when this attempt started. */
  own?: string;
  /** Prefix of its members' and firings' paths: the team's path, with `#a` from attempt 2. */
  members: string;
  firings: Map<string, Line<FiringEntry>>;
  instances: Map<string, InstanceOutcome>;
  /** What reached the team's output, and the firing that handed it back (the counting one: excluded firings are left out). */
  output?: { value: unknown; firing: Line<FiringEntry> };
}

/** A delivery to a head whose invocation has not started. */
export interface PendingDelivery {
  firing: Line<FiringEntry>;
  head: string;
  path: string;
}

export interface RunModel {
  read: JournalRead;
  run: string;
  runStarted: RunStarted;
  state: RunState;
  /** Every attempt by the digest of its invocation_started entry. */
  attempts: Map<string, AttemptLines>;
  /** The attempts of each invocation path, in order, excluded ones included (attempt numbers count them). */
  invocations: Map<string, AttemptLines[]>;
  /** Every team attempt that is not excluded, by the digest of its invocation_started entry. */
  teams: Map<string, TeamAttempt>;
  /** Every firing, excluded ones included. */
  firings: Line<FiringEntry>[];
  /** Every attempt that has not ended, excluded ones included (a process of one may still run). */
  open: AttemptLines[];
  pending: PendingDelivery[];
  citations: CitationIndex;
  /** 1 for the first engine process of the run; each resume's control entry adds one. */
  epoch: number;
  /** The digest in force at each definition path: run_started's, as each control entry changed them. */
  inForce: Definitions;
  /** Every digest ever in force at each definition path. */
  everInForce: Map<string, Set<string>>;
  /** The journal line since which the digest in force at a definition is in force: 1 (run_started), or the control entry that put it there. */
  inForceSince(kind: DefinitionKind, path: string): number;
  /** The definition each entry was produced under (attempts' starts and firings), by entry digest. */
  producedUnder: Map<string, DefinitionUse>;
  /** Entries a resume ran again: by entry digest, the digest of the control entry from which they no longer count. */
  excluded: Map<string, string>;
  /** Entries kept under a definition that changed and that an operator accepted when resuming, by entry digest. */
  earlierDefinitions: Map<string, EarlierDefinition>;
  /** The resumes' control entries, in journal order (what each changed is applied above; these are the requests as written). */
  controls: Line<Control>[];
  /** The entry with this digest. */
  entry(digest: string): JournalLine | undefined;
  /** A value field of an entry part, inline or stored. */
  value(holder: object, field: string): unknown;
  /** An entry part (item, unit, delivery) with its `value` read back, whichever form it was written in. */
  resolved<P extends { value?: unknown; value_stored?: StoredValue }>(part: P): Omit<P, "value" | "value_stored"> & { value?: unknown };
  /** A JSON object of the store, checked against its digest: a definition document, a tree manifest. */
  object(digest: string): unknown;
  /** The hyperedge document a firing cites. */
  hyperedgeOf(firing: FiringEntry): unknown;
}

/** The path a definition has in the team: no attempt or body segments. */
export function definitionPath(path: string): string {
  return path.replace(/#[0-9]+|\[[0-9]+\]/g, "");
}

/** The root's path: the one definition path with no `/`. */
export function rootPath(model: Pick<RunModel, "runStarted">): string {
  return Object.keys(model.runStarted.definitions.nodes).find((path) => !path.includes("/"))!;
}

/** Where a team attempt's members and firings live. */
export function membersPath(teamPath: string, attempt: number): string {
  return attempt >= 2 ? `${teamPath}#${attempt}` : teamPath;
}

/** The output delivery's head, the team's own boundary. */
const OUTPUT = "output";

/**
 * What to say of a journal with no entry, which has nothing to interpret: an
 * engine that holds the run is starting it, otherwise the run never started.
 * Undefined once the journal has an entry.
 */
export function notStarted(read: JournalRead, driving: boolean): string | undefined {
  if (read.lines.length > 0) return undefined;
  return driving ? "the run has no entry yet: an engine holds it and is starting it" : "the run never started: its journal has no entry";
}

/**
 * Interprets a journal. `driving` says whether an engine drives the run now
 * (it holds the run's lock); without a `run_ended` entry the run is then
 * running, and otherwise interrupted.
 */
export function interpret(read: JournalRead, store: ContentStore, driving: boolean): RunModel {
  const first = read.lines[0];
  if (!first || first.entry.kind !== "run_started") throw new JournalError(`${read.file} has no run_started entry`);
  const fold = new Fold(store, first.entry);
  for (const line of read.lines) fold.add(line);
  const ended = fold.runEnded;
  const control = fold.control;
  const model: RunModel = {
    read,
    run: first.entry.run,
    runStarted: first.entry,
    state: ended ? ended.state : driving ? "running" : "interrupted",
    attempts: fold.attempts,
    invocations: fold.invocations,
    teams: withoutExcluded(fold.teams, control.excluded),
    firings: fold.firings,
    open: [...fold.attempts.values()].filter((a) => !a.ended),
    pending: [],
    citations: fold.citations,
    epoch: control.epoch,
    inForce: control.inForce,
    everInForce: control.everInForce,
    inForceSince: (kind, path) => control.inForceSince(kind, path),
    producedUnder: fold.producedUnder,
    excluded: control.excluded,
    earlierDefinitions: control.marks,
    controls: fold.controls,
    entry: (digest) => fold.byDigest.get(digest),
    value: (holder, field) => valueOf(holder, field, store),
    resolved: (part) => withResolvedValue(part, store),
    object: (digest) => store.readJson(digest),
    hyperedgeOf: (firing) => store.readJson(firing.hyperedge),
  };
  for (const team of model.teams.values()) settleInstances(team, model, store);
  model.pending = pendingDeliveries(model);
  return model;
}

/** The team attempts that are not excluded, each without its excluded firings. */
function withoutExcluded(teams: Map<string, TeamAttempt>, excluded: Map<string, string>): Map<string, TeamAttempt> {
  const kept = new Map<string, TeamAttempt>();
  for (const [digest, team] of teams) {
    if (excluded.has(digest)) continue;
    kept.set(digest, { ...team, firings: new Map([...team.firings].filter(([, f]) => !excluded.has(f.digest))) });
  }
  return kept;
}

/** Entries in order into attempts, team attempts and firings. */
class Fold {
  readonly attempts = new Map<string, AttemptLines>();
  readonly invocations = new Map<string, AttemptLines[]>();
  readonly teams = new Map<string, TeamAttempt>();
  readonly firings: Line<FiringEntry>[] = [];
  readonly controls: Line<Control>[] = [];
  readonly byDigest = new Map<string, JournalLine>();
  readonly citations = new Citations();
  readonly producedUnder = new Map<string, DefinitionUse>();
  readonly control: ControlFold;
  runEnded: { state: "succeeded" | "failed" } | undefined;
  private readonly firingById = new Map<string, string>();

  constructor(
    private readonly store: ContentStore,
    runStarted: RunStarted,
  ) {
    this.control = new ControlFold(runStarted);
  }

  add(line: JournalLine): void {
    this.byDigest.set(line.digest, line);
    if (isKind(line, "invocation_started")) this.started(line);
    else if (isKind(line, "invocation_ended")) this.ended(line);
    else if (isKind(line, "firing")) this.fired(line);
    else if (isKind(line, "run_ended")) this.runEnded = { state: line.entry.state };
    else if (isKind(line, "control")) this.controls.push(line);
    this.citations.add(line.entry, line.digest, (id) => this.firingById.get(id), (digest) => this.store.readJson(digest));
    const use = this.producedUnder.get(line.digest);
    const cites = this.citations.cites(line.digest).flatMap((c) => (this.byDigest.has(c.to) ? [c.to] : []));
    const team = this.teams.has(line.digest) ? { teamEnd: () => this.attempts.get(line.digest)?.ended?.digest, members: () => this.membersOf(line.digest) } : {};
    this.control.add({ line, cites, ...(use ? { use } : {}), ...team });
  }

  /** The entries that belong to a team attempt: its members' starts and its firings. */
  private membersOf(team: string): string[] {
    return this.citations.citedBy(team).flatMap((c) => (c.field === "/parent" ? [c.from] : []));
  }

  private started(line: Line<InvocationStarted>): void {
    const parent = line.entry.parent === null ? undefined : this.teams.get(line.entry.parent);
    const teamOwn = parent && this.control.teamOwn(definitionPath(parent.started.entry.path));
    const attempt: AttemptLines = { path: line.entry.path, started: line, ...(teamOwn ? { teamOwn } : {}) };
    this.attempts.set(line.digest, attempt);
    const list = this.invocations.get(attempt.path);
    if (list) list.push(attempt);
    else this.invocations.set(attempt.path, [attempt]);
    const path = definitionPath(line.entry.path);
    if (!isTeamNode(this.store.readJson(line.entry.node))) {
      this.producedUnder.set(line.digest, { kind: "node", path, digest: line.entry.node });
      return;
    }
    const own = this.control.teamOwn(path);
    this.teams.set(line.digest, { started: line, ...(own ? { own } : {}), members: membersPath(line.entry.path, line.entry.attempt), firings: new Map(), instances: new Map() });
    if (own) this.producedUnder.set(line.digest, { kind: "team", path, digest: own });
  }

  private ended(line: Line<InvocationEnded>): void {
    const attempt = this.attempts.get(line.entry.started);
    if (!attempt) throw new JournalError(`journal.jsonl line ${line.line} ends an attempt that never started`);
    if (attempt.ended) throw new JournalError(`journal.jsonl line ${line.line} ends an attempt that line ${attempt.ended.line} already ended`);
    attempt.ended = line;
  }

  private fired(line: Line<FiringEntry>): void {
    const team = this.teams.get(line.entry.parent);
    if (!team) throw new JournalError(`journal.jsonl line ${line.line} is a firing whose parent is not a team attempt`);
    team.firings.set(line.entry.path.slice(team.members.length + 1), line);
    this.firings.push(line);
    this.firingById.set(line.entry.id, line.digest);
    this.producedUnder.set(line.digest, { kind: "hyperedge", path: definitionPath(line.entry.path), digest: line.entry.hyperedge });
  }
}

/** Narrows a line by its entry's kind. */
export function isKind<K extends JournalEntry["kind"]>(line: JournalLine, kind: K): line is Line<Extract<JournalEntry, { kind: K }>> {
  return line.entry.kind === kind;
}

function isTeamNode(document: unknown): boolean {
  return (document as { format?: unknown }).format === "pelagus-team-node/1";
}

/** Each member's outcome in a team attempt: its finished invocation, or the firing that did not deliver to it. Excluded entries do not count. */
function settleInstances(team: TeamAttempt, model: RunModel, store: ContentStore): void {
  for (const firing of team.firings.values()) {
    for (const d of firing.entry.deliveries) {
      if (d.head === OUTPUT && d.status === "delivered") team.output = { value: model.value(d, "value"), firing };
      else if (d.head !== OUTPUT && d.status !== "delivered") team.instances.set(d.head, { state: d.status });
    }
  }
  for (const [path, all] of model.invocations) {
    const attempts = countedAttempts(all, model).filter((a) => a.started.entry.parent === team.started.digest);
    if (attempts.length === 0) continue;
    const instance = path.slice(team.members.length + 1);
    const last = attempts.at(-1)!;
    const history = endedAttempts(attempts);
    if (!last.ended || history.length < attempts.length || !nextAttempt(history, attemptsBudget(last, instance, store)).done) continue;
    const end = last.ended;
    team.instances.set(instance, { state: end.entry.state, ended: end, ...(end.entry.state === "succeeded" ? { output: model.value(end.entry, "output") } : {}) });
  }
}

/** The attempts that count: those no resume ran again. */
export function countedAttempts(attempts: AttemptLines[], model: Pick<RunModel, "excluded">): AttemptLines[] {
  return attempts.filter((a) => !model.excluded.has(a.started.digest));
}

/** How the attempts that ended ended, in order: what `nextAttempt` decides from. */
export function endedAttempts(attempts: AttemptLines[]): EndedAttempt[] {
  return attempts.flatMap((a) => (a.ended ? [{ state: a.ended.entry.state, ...(a.ended.entry.failure ? { failure: a.ended.entry.failure } : {}) }] : []));
}

/** An instance's `attempts`, from its team's own definition as in force when its last attempt started. */
export function attemptsBudget(attempt: AttemptLines, instance: string, store: ContentStore): number {
  if (!attempt.teamOwn) return 1;
  const own = store.readJson(attempt.teamOwn) as { instances: Record<string, { attempts: number }> };
  return own.instances[instance]?.attempts ?? 1;
}

/** Deliveries to member heads that no invocation_started cites yet. */
function pendingDeliveries(model: RunModel): PendingDelivery[] {
  const deliveries = [...model.teams.values()].flatMap((team) =>
    [...team.firings.values()].flatMap((firing) =>
      firing.entry.deliveries.filter((d) => d.head !== OUTPUT && d.status === "delivered").map((d) => ({ firing, head: d.head, path: `${team.members}/${d.head}` })),
    ),
  );
  return deliveries.filter(({ firing, path }) => !countedAttempts(model.invocations.get(path) ?? [], model).some((a) => a.started.entry.firing === firing.entry.id));
}
