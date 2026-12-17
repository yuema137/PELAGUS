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
 */
import type { EarlierDefinition, FiringEntry, InvocationEnded, InvocationStarted, JournalEntry, RunStarted, StoredValue } from "@pelagus/spec";
import type { ContentStore } from "../content/store.js";
import { nextAttempt } from "./attempts.js";
import { Citations, type CitationIndex } from "./citations.js";
import { JournalError, type JournalLine, type JournalRead } from "./reader.js";
import { valueOf, withResolvedValue } from "./values.js";

export type RunState = "running" | "interrupted" | "succeeded" | "failed";

/** One attempt of one invocation: its start and, once it ended, its end. */
export interface AttemptLines {
  path: string;
  started: Line<InvocationStarted>;
  ended?: Line<InvocationEnded>;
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
  /** Prefix of its members' and firings' paths: the team's path, with `#a` from attempt 2. */
  members: string;
  firings: Map<string, Line<FiringEntry>>;
  instances: Map<string, InstanceOutcome>;
  output?: { value: unknown };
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
  /** The attempts of each invocation path, in order. */
  invocations: Map<string, AttemptLines[]>;
  /** Every team attempt by the digest of its invocation_started entry. */
  teams: Map<string, TeamAttempt>;
  firings: Line<FiringEntry>[];
  open: AttemptLines[];
  pending: PendingDelivery[];
  citations: CitationIndex;
  /**
   * Entries kept under a definition that changed and that an operator
   * accepted when resuming, by entry digest. Filled from `control` entries;
   * no engine of this version writes one, so it is empty.
   */
  earlierDefinitions: Map<string, EarlierDefinition>;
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
  const fold = new Fold(store);
  for (const line of read.lines) fold.add(line);
  const ended = fold.runEnded;
  const model: RunModel = {
    read,
    run: first.entry.run,
    runStarted: first.entry,
    state: ended ? ended.state : driving ? "running" : "interrupted",
    attempts: fold.attempts,
    invocations: fold.invocations,
    teams: fold.teams,
    firings: fold.firings,
    open: [...fold.attempts.values()].filter((a) => !a.ended),
    pending: [],
    citations: fold.citations,
    earlierDefinitions: new Map(),
    entry: (digest) => fold.byDigest.get(digest),
    value: (holder, field) => valueOf(holder, field, store),
    resolved: (part) => withResolvedValue(part, store),
    object: (digest) => store.readJson(digest),
    hyperedgeOf: (firing) => store.readJson(firing.hyperedge),
  };
  for (const team of fold.teams.values()) settleInstances(team, model, store);
  model.pending = pendingDeliveries(model);
  return model;
}

/** Entries in order into attempts, team attempts and firings. */
class Fold {
  readonly attempts = new Map<string, AttemptLines>();
  readonly invocations = new Map<string, AttemptLines[]>();
  readonly teams = new Map<string, TeamAttempt>();
  readonly firings: Line<FiringEntry>[] = [];
  readonly byDigest = new Map<string, JournalLine>();
  readonly citations = new Citations();
  runEnded: { state: "succeeded" | "failed" } | undefined;
  private readonly firingById = new Map<string, string>();

  constructor(private readonly store: ContentStore) {}

  add(line: JournalLine): void {
    this.byDigest.set(line.digest, line);
    if (isKind(line, "invocation_started")) this.started(line);
    else if (isKind(line, "invocation_ended")) this.ended(line);
    else if (isKind(line, "firing")) this.fired(line);
    else if (isKind(line, "run_ended")) this.runEnded = { state: line.entry.state };
    this.citations.add(line.entry, line.digest, (id) => this.firingById.get(id), (digest) => this.store.readJson(digest));
  }

  private started(line: Line<InvocationStarted>): void {
    const attempt: AttemptLines = { path: line.entry.path, started: line };
    this.attempts.set(line.digest, attempt);
    const list = this.invocations.get(attempt.path);
    if (list) list.push(attempt);
    else this.invocations.set(attempt.path, [attempt]);
    if (isTeamNode(this.store.readJson(line.entry.node))) {
      const members = membersPath(line.entry.path, line.entry.attempt);
      this.teams.set(line.digest, { started: line, members, firings: new Map(), instances: new Map() });
    }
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
  }
}

/** Narrows a line by its entry's kind. */
export function isKind<K extends JournalEntry["kind"]>(line: JournalLine, kind: K): line is Line<Extract<JournalEntry, { kind: K }>> {
  return line.entry.kind === kind;
}

function isTeamNode(document: unknown): boolean {
  return (document as { format?: unknown }).format === "pelagus-team-node/1";
}

/** Each member's outcome in a team attempt: its finished invocation, or the firing that did not deliver to it. */
function settleInstances(team: TeamAttempt, model: RunModel, store: ContentStore): void {
  const budget = attemptsBudget(team, model, store);
  for (const firing of team.firings.values()) {
    for (const d of firing.entry.deliveries) {
      if (d.head === OUTPUT && d.status === "delivered") team.output = { value: model.value(d, "value") };
      else if (d.head !== OUTPUT && d.status !== "delivered") team.instances.set(d.head, { state: d.status });
    }
  }
  for (const [path, attempts] of model.invocations) {
    if (attempts[0]!.started.entry.parent !== team.started.digest) continue;
    const instance = path.slice(team.members.length + 1);
    const last = attempts.at(-1)!.ended;
    const history = attempts.flatMap((a) => (a.ended ? [{ state: a.ended.entry.state, ...(a.ended.entry.failure ? { failure: a.ended.entry.failure } : {}) }] : []));
    if (!last || history.length < attempts.length || !nextAttempt(history, budget(instance)).done) continue;
    team.instances.set(instance, { state: last.entry.state, ended: last, ...(last.entry.state === "succeeded" ? { output: model.value(last.entry, "output") } : {}) });
  }
}

/** The `attempts` of each instance, from the team's own definition document. */
function attemptsBudget(team: TeamAttempt, model: RunModel, store: ContentStore): (instance: string) => number {
  const own = model.runStarted.definitions.teams[definitionPath(team.started.entry.path)];
  const instances = own ? (store.readJson(own) as { instances: Record<string, { attempts: number }> }).instances : {};
  return (instance) => instances[instance]?.attempts ?? 1;
}

/** Deliveries to member heads that no invocation_started cites yet. */
function pendingDeliveries(model: RunModel): PendingDelivery[] {
  const deliveries = [...model.teams.values()].flatMap((team) =>
    [...team.firings.values()].flatMap((firing) =>
      firing.entry.deliveries.filter((d) => d.head !== OUTPUT && d.status === "delivered").map((d) => ({ firing, head: d.head, path: `${team.members}/${d.head}` })),
    ),
  );
  return deliveries.filter(({ firing, path }) => !(model.invocations.get(path) ?? []).some((a) => a.started.entry.firing === firing.entry.id));
}
