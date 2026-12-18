/**
 * The journal (`journal.jsonl`): the append-only log of a run and its single
 * commit point. Each line is the canonical JSON (RFC 8785) of one entry. Every
 * entry carries `seq` (1, 2, 3, ...), `prev` (the digest of the previous
 * line's bytes, null on line 1) and `at`; the digest of an entry is the
 * sha256 of its line without the newline.
 *
 * Format `pelagus-journal/1`. It grows only by additions: new optional fields
 * on existing entries (whose absence has a stated meaning) and new entry
 * kinds. An engine refuses an entry kind or a field it does not know. Names
 * set aside for later steps (`body_started`, `body_ended`, `loop_ended`,
 * `run_halted`, the control verb `clear_halt`) are deliberately not declared
 * here, so this engine refuses them like any unknown name.
 *
 * A field whose value is stored instead of written inline (its canonical
 * encoding is over 1024 bytes) is written `<field>_stored` (a StoredValue)
 * in place of `<field>`.
 */
import Type, { type Static, type TSchema } from "typebox";
import { closed, ContentReference, Digest, digestOf, FieldPath, Identifier, StoredValue } from "./common.js";
import { Admission, Failure, FiringOutcome, HeadStatus, InvocationState, SourceState } from "./records.js";

export const JOURNAL_FORMAT = "pelagus-journal/1";

const Timestamp = Type.String({ format: "date-time" });

/** One segment of an invocation path: an id, then `@n`, `#a` and `[b]`, each optional, in that order. */
const SEGMENT = "[a-z][a-z0-9-]*(@[2-9]|@[1-9][0-9]+)?(#[1-9][0-9]*)?(\\[[1-9][0-9]*\\])?";

/**
 * An invocation path: segments joined by `/`. The first is the root node's
 * id, each further one a node instance id; a firing's path ends with the
 * hyperedge id. On a segment, in this order: `@n` (n >= 2) for the n-th use
 * of that instance or hyperedge in a run driven from outside (the first use
 * has none); `#a` (a >= 2) on a team's segment for the members of its
 * attempt a; `[b]` for the members of a loop team's body b (defined for
 * loops, which no engine of this format produces). A leaf's attempt is never
 * in the path.
 */
const InvocationPath = Type.String({ pattern: `^${SEGMENT}(/${SEGMENT})*$` });

/** A definition path: a place in the team, with no attempt or body segments. */
const DefinitionPath = Type.String({ pattern: "^[a-z][a-z0-9-]*(/[a-z][a-z0-9-]*)*$" });

/** The fields every entry has, and its kind. */
function entry<K extends string, P extends Record<string, TSchema>>(kind: K, properties: P, description: string) {
  return closed(
    { kind: Type.Literal(kind), seq: Type.Integer({ minimum: 1 }), prev: Type.Union([Digest, Type.Null()]), at: Timestamp, ...properties },
    description,
  );
}

const Value = Type.Unknown({ description: "A JSON value written inline (its canonical encoding is at most 1024 bytes)." });

/** Fields written by the commands that drive a run from outside; absent from every entry a team run writes. */
const By = Type.Optional(digestOf("The actor document (pelagus-actor/1, in the store) of whoever asked for this from outside, as it stated itself; never checked. Absent: not asked for from outside"));
const StatedReason = Type.Optional(
  Type.String({ maxLength: 2048, description: "The reason the caller stated for asking (--reason), in its own words, at most 2048 characters; recorded, never checked. Not a firing's own reason for its outcome (reason)." }),
);
const Key = Type.Optional(Type.String({ minLength: 1, maxLength: 256, description: "The caller's own name for this use (--key): a later call with the same key and the same call is answered from the journal." }));
const Call = Type.Optional(digestOf("The call's identity (format pelagus-call-identity/1): the verb, the target and the arguments that decide what is used; two calls with one key have the same call"));

// ---------------------------------------------------------------- run_started

/** Identity lock: what a resume compares, the definition digests, and what is only recorded. */
export const IdentityLock = closed({
  compared: closed(
    {
      context: Type.Null({ description: "Digest of the bound context; null: this team binds none." }),
      schedule: Type.Union([Type.Literal("serial"), Type.Literal("outside")], {
        description:
          "Scheduling mode. serial: a scheduler of ours drives the run, one step at a time. outside: the run is driven from outside (pelagus open), one use at a time; the team's own schedule is recorded in its definitions and not used.",
      }),
      seed: Type.Null({ description: "Run seed; null: none." }),
      retention: closed({}, "Declared retention switches; none yet."),
    },
    "Compared on resume; a difference refuses it.",
  ),
  definitions: closed(
    {
      team: Digest,
      implementations: Digest,
    },
    "The root team's structure digest, and the digest of every leaf's implementation.",
  ),
  recorded: closed(
    {
      engine: Type.String({ description: "Engine version." }),
      host: Type.String(),
      manifest: Type.String({ description: "Absolute path of the root manifest." }),
      node: Type.String({ description: "Node.js version." }),
      platform: Type.String({ description: "<os>-<arch>." }),
    },
    "Recorded only.",
  ),
});
export type IdentityLock = Static<typeof IdentityLock>;

/** What a person reads about a node: in no digest, so a change is a note, never a refusal. */
export const Label = closed({ id: Identifier, description: Type.Optional(Type.String()) });
export type Label = Static<typeof Label>;

export const RunStarted = entry(
  "run_started",
  {
    journal: Type.Literal(JOURNAL_FORMAT),
    run: Type.String({ minLength: 1 }),
    lock: IdentityLock,
    definitions: closed(
      {
        nodes: Type.Record(DefinitionPath, Digest, { description: "Node definition digest of every node path." }),
        hyperedges: Type.Record(DefinitionPath, Digest, { description: "Hyperedge digest of every hyperedge path (team path / hyperedge id)." }),
        teams: Type.Record(DefinitionPath, Digest, { description: "Digest of each team's own definition, by team path." }),
        labels: Type.Record(DefinitionPath, Label, { description: "Labels of every node path." }),
      },
      "Every definition digest, so a resume can tell which changed.",
    ),
    supply: Type.Optional(
      closed(
        {
          fed: Type.Boolean({
            description: "Whether a whole input may be supplied to a node instance that a hyperedge feeds. false: such an instance takes its input only from a delivery (one field of which may be set by the caller).",
          }),
        },
        "The supply policy of a run driven from outside, recorded when it is opened; every command, verify and the pages read it from here. Absent (every team run, and every journal written before this field): no supply policy applies, and verify makes no policy check.",
      ),
    ),
    by: By,
  },
  "The first entry: the run, its identity lock and its definitions.",
);
export type RunStarted = Static<typeof RunStarted>;

// ---------------------------------------------------------------- invocations

export const InvocationStarted = entry(
  "invocation_started",
  {
    path: InvocationPath,
    attempt: Type.Integer({ minimum: 1 }),
    node: Digest,
    firing: Type.Union([Digest, Type.Null()], { description: "Id of the firing whose delivery caused this invocation; null for the root." }),
    parent: Type.Union([Digest, Type.Null()], { description: "Digest of the invocation_started entry of the team attempt this belongs to; null for the root." }),
    idempotency_key: Digest,
    work: Type.Union([Type.String({ minLength: 1 }), Type.Null()], { description: "Work directory, relative to the run directory; null when nothing was started." }),
    input: Type.Optional(Value),
    input_stored: Type.Optional(StoredValue),
    set: Type.Optional(
      Type.Record(FieldPath, Type.Unknown(), {
        description: "Fields of the delivery replaced by the caller when it was taken up (--set): dotted path to value. The input is the delivery with these fields replaced; every other field is the delivery's.",
      }),
    ),
    by: By,
    stated_reason: StatedReason,
    key: Key,
    call: Call,
  },
  "An attempt begins. Written before anything of the attempt runs.",
);
export type InvocationStarted = Static<typeof InvocationStarted>;

const Evidence = closed(
  {
    exit_code: Type.Optional(Type.Union([Type.Integer(), Type.Null()])),
    signal: Type.Optional(Type.Union([Type.String(), Type.Null()])),
    notes: Type.Array(Type.String()),
  },
  "What the engine observed, beyond the driver's own result.",
);

export const InvocationEnded = entry(
  "invocation_ended",
  {
    path: InvocationPath,
    attempt: Type.Integer({ minimum: 1 }),
    started: Digest,
    state: InvocationState,
    output: Type.Optional(Value),
    output_stored: Type.Optional(StoredValue),
    failure: Type.Optional(Failure),
    evidence: Evidence,
    files: Type.Union([ContentReference, Type.Null()], { description: "The attempt's files/ directory; null when it was empty or nothing ran." }),
    logs: closed({ stdout: Type.Union([ContentReference, Type.Null()]), stderr: Type.Union([ContentReference, Type.Null()]) }, "Null for an empty or absent log."),
  },
  "An attempt ended: succeeded with an output, or failed or refused with a failure.",
);
export type InvocationEnded = Static<typeof InvocationEnded>;

// ---------------------------------------------------------------- firings

export const JournalItem = closed({
  index: Type.Integer({ minimum: 0 }),
  instance: Identifier,
  field: Type.Optional(FieldPath),
  role: Type.Optional(Identifier),
  optional: Type.Boolean(),
  state: SourceState,
  record: Type.Optional(Digest),
  value: Type.Optional(Value),
  value_stored: Type.Optional(StoredValue),
  failure: Type.Optional(Failure),
});
export type JournalItem = Static<typeof JournalItem>;

const JournalUnit = closed({
  sources: Type.Array(Type.Integer({ minimum: 0 })),
  value: Type.Optional(Value),
  value_stored: Type.Optional(StoredValue),
});

const JournalDelivery = closed({
  head: Identifier,
  status: HeadStatus,
  value: Type.Optional(Value),
  value_stored: Type.Optional(StoredValue),
  reason: Type.Optional(Type.String()),
});

/** What a validator or a stage program wrote: its verdict or its output. Verification reads it instead of running the program. */
export const ProgramRun = closed({
  stage: Type.Union([Type.Literal("validator"), Type.Literal("combine"), Type.Literal("select"), Type.Literal("distribute")]),
  validator: Type.Optional(Identifier),
  item: Type.Optional(Type.Integer({ minimum: 0 })),
  output: Type.Optional(Value),
  output_stored: Type.Optional(StoredValue),
});
export type ProgramRun = Static<typeof ProgramRun>;

export const FiringEntry = entry(
  "firing",
  {
    id: Digest,
    path: InvocationPath,
    hyperedge: Digest,
    parent: Digest,
    started_at: Timestamp,
    items: Type.Array(JournalItem),
    admissions: Type.Array(Admission),
    combine: Type.Optional(
      closed({
        units: Type.Array(JournalUnit),
        ranking: Type.Optional(Type.Array(closed({ item: Type.Integer({ minimum: 0 }), value: Type.Number() }))),
      }),
    ),
    selection: Type.Optional(Type.Array(Type.Integer({ minimum: 0 }))),
    programs: Type.Array(ProgramRun),
    deliveries: Type.Array(JournalDelivery),
    outcome: FiringOutcome,
    reason: Type.Optional(Type.String()),
    by: By,
    stated_reason: StatedReason,
    key: Key,
    call: Call,
  },
  "One firing of a hyperedge, committed once, whatever its outcome.",
);
export type FiringEntry = Static<typeof FiringEntry>;

// ---------------------------------------------------------------- run end, control, repair

export const RunEnded = entry(
  "run_ended",
  { state: Type.Union([Type.Literal("succeeded"), Type.Literal("failed")]), by: By, stated_reason: StatedReason },
  "The run reached its own conclusion (for a run driven from outside, a caller ended it). Never written for a run that was stopped from outside.",
);
export type RunEnded = Static<typeof RunEnded>;

// An array of exactly two rather than a tuple type: a tuple's schema form is not valid JSON Schema 2020-12.
const ChangedDefinition = Type.Array(Digest, { minItems: 2, maxItems: 2, description: "Old and new digest." });

export const Control = entry(
  "control",
  {
    verb: Type.Literal("resume"),
    epoch: Type.Integer({ minimum: 2, description: "1 is the first engine process of the run; each resume adds one." }),
    changed: Type.Record(DefinitionPath, ChangedDefinition, { description: "Definitions that changed and that no committed entry cites." }),
    accepted: Type.Record(DefinitionPath, closed({ old: Digest, new: Digest, note: Type.String() }), { description: "Changed definitions the operator named to keep finished work under." }),
    rerun: Type.Optional(
      Type.Record(DefinitionPath, ChangedDefinition, {
        description:
          "Changed definitions that finished work cites and that are run again (--rerun-changed): from this entry on, every entry produced under an earlier definition at that path, and everything that depends on it, is excluded. Written on every control entry, empty when nothing is run again, so an engine that cannot apply it refuses the journal. Absent: nothing is run again.",
      }),
    ),
    notes: Type.Array(Type.String()),
    rerun_changed: Type.Boolean({ description: "Exactly whether rerun is not empty." }),
    assume_stopped: Type.Boolean(),
    by: By,
  },
  "An operator request. Written by resume, one per resume, and by a command on a run driven from outside that first had to take the run up after a command died; the run model applies it.",
);
export type Control = Static<typeof Control>;

export const JournalRepaired = entry(
  "journal_repaired",
  {
    after_seq: Type.Integer({ minimum: 0 }),
    dropped: Digest,
    dropped_bytes: Type.Integer({ minimum: 1 }),
    shape: Type.Union([Type.Literal("cut"), Type.Literal("invalid")]),
  },
  "A bad final line was set aside in the store and the journal truncated before it. Read by this engine; written by resume.",
);
export type JournalRepaired = Static<typeof JournalRepaired>;

/** Every entry kind of `pelagus-journal/1`, by kind. */
export const ENTRY_KINDS = {
  run_started: RunStarted,
  invocation_started: InvocationStarted,
  invocation_ended: InvocationEnded,
  firing: FiringEntry,
  run_ended: RunEnded,
  control: Control,
  journal_repaired: JournalRepaired,
} as const;

export const JournalEntry = Type.Union([RunStarted, InvocationStarted, InvocationEnded, FiringEntry, RunEnded, Control, JournalRepaired], {
  description: "one journal entry",
});
export type JournalEntry = Static<typeof JournalEntry>;
export type EntryKind = JournalEntry["kind"];

/** How a run was interrupted: in `failure.details` of every failure of class `interrupted`, checked when entries are read. */
export const InterruptionDetails = closed({
  interruption: Type.Union([Type.Literal("stopped"), Type.Literal("found_unfinished")], {
    description: "stopped: the engine stopped the attempt itself (certain). found_unfinished: found open after the engine died.",
  }),
  group: Type.Union([Type.Literal("gone"), Type.Literal("may_still_run")], { description: "The attempt's process group after the bounded stop." }),
});
export type InterruptionDetails = Static<typeof InterruptionDetails>;
