/**
 * The result file a driver returns, the files a validator or stage program
 * writes, and the records a person reads: one per invocation attempt, one per
 * firing, and the run record. The records are a view; the journal (see
 * `journal.ts`) is what a run commits.
 */
import Type, { type Static } from "typebox";
import { closed, FieldPath, Identifier } from "./common.js";
import { CanonicalHyperedge } from "./hyperedge.js";

const Timestamp = Type.String({ format: "date-time" });

/** Why an invocation produced no valid output. `class` is open; a few values are reserved. */
export const Failure = closed({
  class: Type.String({
    minLength: 1,
    description:
      "Owned by the node. Reserved: output_invalid, timeout, resource, driver_error, halt, no_output, loop_failed, input_invalid, interrupted, reference_mismatch.",
  }),
  blame: Type.Union([Type.Literal("node"), Type.Literal("environment"), Type.Literal("infrastructure")]),
  retryable: Type.Boolean(),
  counts_as_attempt: Type.Boolean({ description: "False when the failure was predicted before any cost." }),
  message: Type.String(),
  details: Type.Optional(Type.Object({}, { additionalProperties: true, description: "Open structured details; for class interrupted, how it was interrupted." })),
});
export type Failure = Static<typeof Failure>;

/** `result.json`, written once by a driver into its work directory. */
export const InvocationResult = Type.Union(
  [
    closed({ state: Type.Literal("succeeded"), output: Type.Unknown() }),
    closed({ state: Type.Literal("failed"), failure: Failure }),
  ],
  { description: "a result: { state: succeeded, output } or { state: failed, failure }" },
);
export type InvocationResult = Static<typeof InvocationResult>;

export const InvocationState = Type.Union([
  Type.Literal("succeeded"),
  Type.Literal("failed"),
  Type.Literal("refused"),
]);
export type InvocationState = Static<typeof InvocationState>;

/**
 * Set on a record kept under a definition that changed and that the operator
 * accepted when resuming: the definition path, its old and new digests, and
 * the digest of the control entry that accepted it.
 */
export const EarlierDefinition = closed({ path: Type.String(), old: Type.String(), new: Type.String(), control: Type.String() });
export type EarlierDefinition = Static<typeof EarlierDefinition>;

/** A record a resume ran again (--rerun-changed): the digest of the control entry that excluded it. It stays in the journal; the run goes on without it. */
export const ExcludedBy = Type.String({ description: "Digest of the control entry from which this record no longer counts: it was produced under, or depends on, a definition that a resume ran again." });

/** One attempt of one invocation of a node instance. NNNN in a record id is the journal line that completed the record. */
export const InvocationRecord = closed({
  kind: Type.Literal("invocation"),
  id: Type.String({ description: "Record id: NNNN-invocation-<path>." }),
  run: Type.String(),
  path: Type.String({ description: "Invocation path, e.g. best-of-three/sim-a." }),
  node: Identifier,
  definition: Type.String({ description: "Digest of the node definition the attempt ran under." }),
  attempt: Type.Integer({ minimum: 1 }),
  firing: Type.Optional(Type.String({ description: "Id of the firing record whose delivery caused this invocation." })),
  idempotency_key: Type.String({ description: "The same for every attempt of the same work: firing, path and node definition." }),
  input: Type.Optional(
    Type.Unknown({
      description:
        "What the attempt was given. Absent: it was given no input of its own (the root of a run driven from outside, whose boundary values arrive with each hand-off from the team's input).",
    }),
  ),
  set: Type.Optional(Type.Record(Type.String(), Type.Unknown(), { description: "Fields of the delivery the caller set when taking it up: dotted path to value." })),
  by: Type.Optional(Type.Unknown({ description: "Who asked for it from outside: the actor document (pelagus-actor/1), as it stated itself; null when that document is missing from the store." })),
  stated_reason: Type.Optional(Type.String({ description: "The reason the caller stated, in its own words." })),
  state: InvocationState,
  output: Type.Optional(Type.Unknown()),
  failure: Type.Optional(Failure),
  evidence: closed(
    {
      exit_code: Type.Optional(Type.Union([Type.Integer(), Type.Null()])),
      signal: Type.Optional(Type.Union([Type.String(), Type.Null()])),
      notes: Type.Array(Type.String()),
    },
    "What the engine observed, beyond the driver's own result.",
  ),
  files: Type.Array(Type.String(), { description: "Attachment paths relative to the record directory; each is a link to the stored file." }),
  logs: Type.Array(Type.String(), { description: "Log files relative to the record directory (stdout.log, stderr.log); empty logs are not kept." }),
  startedAt: Timestamp,
  endedAt: Timestamp,
  produced_under_earlier_definition: Type.Optional(EarlierDefinition),
  excluded_by: Type.Optional(ExcludedBy),
});
export type InvocationRecord = Static<typeof InvocationRecord>;

/** The state of a node instance as seen by a hyperedge. */
export const SourceState = Type.Union([
  Type.Literal("succeeded"),
  Type.Literal("failed"),
  Type.Literal("refused"),
  Type.Literal("skipped"),
  Type.Literal("blocked"),
]);
export type SourceState = Static<typeof SourceState>;

/** What one tail contributes to a firing. */
export const Item = closed({
  index: Type.Integer({ minimum: 0 }),
  instance: Identifier,
  field: Type.Optional(FieldPath),
  role: Type.Optional(Identifier),
  optional: Type.Boolean(),
  state: SourceState,
  record: Type.Optional(Type.String({ description: "Id of the record its value came from: the source's invocation record, or for input the team's." })),
  value: Type.Optional(Type.Unknown()),
  failure: Type.Optional(Failure),
});
export type Item = Static<typeof Item>;

export const Admission = closed({
  item: Type.Integer({ minimum: 0 }),
  admission: Type.Union([Type.Literal("absent"), Type.Literal("rejected"), Type.Literal("admissible")]),
  reasons: Type.Array(Type.String()),
});
export type Admission = Static<typeof Admission>;

/** A unit built by combine: a value and the items it came from. */
export const Unit = closed({
  sources: Type.Array(Type.Integer({ minimum: 0 }), { description: "Indices of the items this unit came from." }),
  value: Type.Unknown(),
});
export type Unit = Static<typeof Unit>;

export const CombineResult = closed({
  units: Type.Array(Unit),
  ranking: Type.Optional(
    Type.Array(closed({ item: Type.Integer({ minimum: 0 }), value: Type.Number() }), {
      description: "Ranked items, best first, with the value they were ranked by.",
    }),
  ),
});
export type CombineResult = Static<typeof CombineResult>;

export const HeadStatus = Type.Union([Type.Literal("delivered"), Type.Literal("skipped"), Type.Literal("blocked")]);
export type HeadStatus = Static<typeof HeadStatus>;

export const Delivery = closed({
  head: Identifier,
  status: HeadStatus,
  value: Type.Optional(Type.Unknown()),
  reason: Type.Optional(Type.String()),
});
export type Delivery = Static<typeof Delivery>;

export const FiringOutcome = Type.Union([
  Type.Literal("delivered"),
  Type.Literal("rejected"),
  Type.Literal("failed"),
  Type.Literal("not_fired"),
]);
export type FiringOutcome = Static<typeof FiringOutcome>;

/** One firing of a hyperedge: everything that entered, what was refused and why, and what each head received. */
export const FiringRecord = closed({
  kind: Type.Literal("firing"),
  id: Type.String({ description: "Record id: NNNN-firing-<path>." }),
  run: Type.String(),
  path: Type.String({ description: "Firing path: the team's path and the hyperedge id, e.g. best-of-three/keep-most-precise." }),
  firing: Type.String({ description: "The firing id: a digest of the run, the path, the hyperedge digest and the entries its tails came from." }),
  hyperedge: Type.String({ description: "Digest of the hyperedge definition it fired under." }),
  definition: CanonicalHyperedge,
  items: Type.Array(Item),
  admissions: Type.Array(Admission),
  combine: Type.Optional(CombineResult),
  selection: Type.Optional(Type.Array(Type.Integer({ minimum: 0 }), { description: "Indices of the chosen units." })),
  programs: Type.Array(
    closed({ stage: Type.String(), validator: Type.Optional(Identifier), item: Type.Optional(Type.Integer({ minimum: 0 })), output: Type.Unknown() }),
    { description: "Each validator's verdict and each stage program's output, in the order they ran." },
  ),
  deliveries: Type.Array(Delivery),
  outcome: FiringOutcome,
  reason: Type.Optional(Type.String()),
  by: Type.Optional(Type.Unknown({ description: "Who asked for it from outside: the actor document (pelagus-actor/1), as it stated itself; null when that document is missing from the store." })),
  stated_reason: Type.Optional(Type.String({ description: "The reason the caller stated, in its own words." })),
  startedAt: Timestamp,
  endedAt: Timestamp,
  produced_under_earlier_definition: Type.Optional(EarlierDefinition),
  excluded_by: Type.Optional(ExcludedBy),
});
export type FiringRecord = Static<typeof FiringRecord>;

/** A run's state, as a record and a status give it. */
export const RunStatus = Type.Union(
  [Type.Literal("open"), Type.Literal("running"), Type.Literal("succeeded"), Type.Literal("failed"), Type.Literal("interrupted")],
  {
    description:
      "open: a run driven from outside that has not ended, with no command working on it and nothing left unfinished. running: an engine or a command holds it. interrupted: stopped from outside before it reached its own conclusion, or a command on it died; it keeps complete records. succeeded, failed: it ended. (halted is reserved for a run a node halts.)",
  },
);
export type RunStatus = Static<typeof RunStatus>;

/** The record of one run of a node. */
export const RunRecord = closed({
  id: Type.String(),
  node: Type.String(),
  manifest: Type.String(),
  status: RunStatus,
  startedAt: Timestamp,
  endedAt: Type.Optional(Timestamp),
  output: Type.Optional(Type.String({ description: "Id of the invocation record of the node that was run." })),
  error: Type.Optional(Type.String()),
  notes: Type.Optional(Type.Array(Type.String(), { description: "What a reader should know about the journal this view was built from." })),
});
export type RunRecord = Static<typeof RunRecord>;

/** The verdict a validator must write to PELAGUS_VERDICT. A rejection carries at least one reason. */
export const Verdict = Type.Union(
  [
    closed({ accept: Type.Literal(true), reasons: Type.Optional(Type.Array(Type.String())) }),
    closed({ accept: Type.Literal(false), reasons: Type.Array(Type.String({ minLength: 1 }), { minItems: 1 }) }),
  ],
  { description: "a verdict: { accept: true } or { accept: false, reasons: [at least one] }" },
);
export type Verdict = Static<typeof Verdict>;

/** What a combine program writes to PELAGUS_OUTPUT. It reads `{ items: [...] }`, the admissible items. */
export const CombineProgramOutput = closed({
  units: Type.Array(
    closed({
      value: Type.Unknown(),
      sources: Type.Optional(Type.Array(Type.Integer({ minimum: 0 }), { description: "Item indices; default every admissible item." })),
    }),
  ),
});

/** What a select program writes. It reads `{ units: [...] }`. */
export const SelectProgramOutput = closed({
  selected: Type.Array(Type.Integer({ minimum: 0 }), { description: "Indices of the chosen units, in the order wanted." }),
});

/** What a distribute program writes. It reads `{ units: [...], heads: [...] }`; a head it leaves out is skipped. */
export const DistributeProgramOutput = closed({
  deliveries: Type.Record(Identifier, Type.Unknown(), { description: "Head id to the value it receives." }),
});
