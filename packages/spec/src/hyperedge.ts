/**
 * The hyperedge: a directed hand-off from a set of tail endpoints to a set of
 * head endpoints, run in four stages (admit, combine, select, distribute).
 *
 * Two forms are defined. `Hyperedge` is what an author writes: defaults may be
 * left out and a few shorthands are allowed. `CanonicalHyperedge` is what the
 * loader produces from it: every stage and default written out. Both forms of
 * the same hand-off load to the same canonical definition.
 */
import Type, { type Static } from "typebox";
import { closed, Command, FieldPath, Identifier, keyedById, SchemaRef, Sources, WallSeconds } from "./common.js";

// ---------------------------------------------------------------- endpoints

/** `sim-a`, or `sim-a.result.score` for a named field of an instance's output. */
const EndpointName = Type.String({
  pattern: "^[a-z][a-z0-9-]*(\\.[A-Za-z0-9_-]+)*$",
  description: "A node instance id, input or output, optionally followed by a dotted field path.",
});

/** One endpoint, written out. `input` and `output` name the team's own boundary. */
export const Endpoint = closed({
  instance: Identifier,
  field: Type.Optional(FieldPath),
  role: Type.Optional(Identifier),
  optional: Type.Optional(Type.Boolean({ description: "A tail whose absence does not stop the firing." })),
});
export type Endpoint = Static<typeof Endpoint>;

const Endpoints = Type.Union(
  [EndpointName, Endpoint, Type.Array(Type.Union([EndpointName, Endpoint]), { minItems: 1 })],
  { description: "one endpoint or a list of endpoints" },
);

/** An endpoint in canonical form: `optional` is always present. */
export const CanonicalEndpoint = closed({
  instance: Identifier,
  field: Type.Optional(FieldPath),
  role: Type.Optional(Identifier),
  optional: Type.Boolean(),
});
export type CanonicalEndpoint = Static<typeof CanonicalEndpoint>;

// ---------------------------------------------------------------- admit

/** A comparison on one field of an item's value. */
export const Predicate = closed({
  field: FieldPath,
  op: Type.Union([
    Type.Literal("eq"),
    Type.Literal("ne"),
    Type.Literal("gt"),
    Type.Literal("ge"),
    Type.Literal("lt"),
    Type.Literal("le"),
    Type.Literal("in"),
  ]),
  value: Type.Unknown({ description: "A JSON value; a list of values for `in`." }),
});
export type Predicate = Static<typeof Predicate>;

/**
 * A validator program for rules a schema cannot express. The engine sets
 * PELAGUS_ITEM to the item file and PELAGUS_VERDICT to where the verdict must
 * be written. The validator writes `{ "accept": true }` or
 * `{ "accept": false, "reasons": [...] }` and exits 0. Any other ending (no
 * verdict, a malformed one, another exit) is a stage error and fails the firing.
 */
export const Validator = closed({
  id: Identifier,
  command: Command,
  sources: Type.Optional(Sources),
  wall_seconds: Type.Optional(WallSeconds),
});
export type Validator = Static<typeof Validator>;

/** A validator in canonical form: the loader always writes its sources and its wall-time limit. */
export const CanonicalValidator = closed({
  id: Identifier,
  command: Command,
  sources: Sources,
  wall_seconds: WallSeconds,
});
export type CanonicalValidator = Static<typeof CanonicalValidator>;

/** How many of the non-optional tails must have succeeded for the hyperedge to fire. */
export const Require = Type.Union(
  [Type.Literal("all"), Type.Literal("any"), Type.Integer({ minimum: 1 })],
  { description: "all, any, or a minimum number of present tails" },
);
export type Require = Static<typeof Require>;

/**
 * What an item must satisfy before combine. `heads`: the heads' input schemas
 * (the default when items are delivered unchanged). `none`: no schema check at
 * admit; the delivery check after distribute is the authority.
 */
const Accepts = Type.Union([Type.Literal("heads"), Type.Literal("none"), SchemaRef], {
  description: "heads, none, or a JSON Schema",
});

export const Admit = Type.Union(
  [
    Type.Literal("open", { description: "No schema check at admit (a loose point)." }),
    closed({
      accepts: Type.Optional(Accepts),
      predicates: Type.Optional(Type.Array(Predicate)),
      validators: Type.Optional(Type.Array(Validator)),
      require: Type.Optional(Require),
    }),
  ],
  { description: "open, or an object with accepts, predicates, validators and require" },
);
export type Admit = Static<typeof Admit>;

export const CanonicalAdmit = closed({
  accepts: Accepts,
  predicates: Type.Array(Predicate),
  validators: Type.Array(CanonicalValidator),
  require: Require,
});
export type CanonicalAdmit = Static<typeof CanonicalAdmit>;

// ---------------------------------------------------------------- stages

/** Any stage may name a program instead of a built-in kind. */
export const StageProgram = closed(
  { kind: Type.Literal("program"), command: Command, sources: Type.Optional(Sources), wall_seconds: Type.Optional(WallSeconds) },
  "A program that computes the stage; it reads PELAGUS_INPUT and writes PELAGUS_OUTPUT.",
);
export type StageProgram = Static<typeof StageProgram>;

/** A stage program in canonical form: the loader always writes its sources and its wall-time limit. */
export const CanonicalStageProgram = closed(
  { kind: Type.Literal("program"), command: Command, sources: Sources, wall_seconds: WallSeconds },
  "A program that computes the stage; it reads PELAGUS_INPUT and writes PELAGUS_OUTPUT.",
);
export type CanonicalStageProgram = Static<typeof CanonicalStageProgram>;

/** `<tail id or role>` or `<tail id or role>.<dotted.path>`. */
const SourceRef = Type.String({
  pattern: "^[a-z][a-z0-9-]*(\\.[A-Za-z0-9_-]+)*$",
  description: "A tail id or role, optionally followed by a dotted path into its value.",
});

/** Which end of a ranking is best. */
export const RankOrder = Type.Union([Type.Literal("min"), Type.Literal("max")], { description: "min: lowest first. max: highest first." });
export type RankOrder = Static<typeof RankOrder>;

// Each stage kind is one member schema. The authored and the canonical unions
// share every member that has the same form in both, and differ only where
// the loader writes something out (map sources, replicate's with, per-item's
// on_short, a program's sources and wall_seconds).

const PassCombine = closed({ kind: Type.Literal("pass") }, "One unit per admissible item, in declared order.");
const CollectCombine = closed({ kind: Type.Literal("collect") }, "One unit { items: [...] } holding every admissible item.");
const MapCombine = closed(
  { kind: Type.Literal("map"), fields: Type.Record(Type.String({ minLength: 1 }), SourceRef) },
  "One unit assembled field by field from named tails.",
);
const RankCombine = closed(
  { kind: Type.Literal("rank"), field: FieldPath, order: RankOrder },
  "One unit per item, ordered by a numeric field; ties keep declared order.",
);

/** A `map` field in canonical form: the tail by its position in `from`, and an optional path in its value. */
export const MapSource = closed({ tail: Type.Integer({ minimum: 0 }), path: Type.Optional(FieldPath) });
export type MapSource = Static<typeof MapSource>;

const CanonicalMapCombine = closed(
  { kind: Type.Literal("map"), fields: Type.Record(Type.String({ minLength: 1 }), MapSource) },
  "One unit assembled field by field; each source names a tail by its position in from.",
);

export const Combine = Type.Union([PassCombine, CollectCombine, MapCombine, RankCombine, StageProgram], {
  description: "a combine kind: pass, collect, map, rank or program",
});
export type Combine = Static<typeof Combine>;

/** Combine in canonical form: `map` names its tails by position, resolved once when the team loads. */
export const CanonicalCombine = Type.Union([PassCombine, CollectCombine, CanonicalMapCombine, RankCombine, CanonicalStageProgram]);
export type CanonicalCombine = Static<typeof CanonicalCombine>;

const AllSelect = closed({ kind: Type.Literal("all") }, "Every unit.");
const FirstSelect = closed({ kind: Type.Literal("first") }, "The first unit.");
const TopKSelect = closed({ kind: Type.Literal("top-k"), k: Type.Integer({ minimum: 1 }) }, "The first k units of a ranking.");

export const Select = Type.Union([AllSelect, FirstSelect, TopKSelect, StageProgram], {
  description: "a select kind: all, first, top-k or program",
});
export type Select = Static<typeof Select>;

/** Select in canonical form: a program's wall-time limit is written out. */
export const CanonicalSelect = Type.Union([AllSelect, FirstSelect, TopKSelect, CanonicalStageProgram]);
export type CanonicalSelect = Static<typeof CanonicalSelect>;

/** Per-head additions for `replicate`: each head's object is merged into the unit. */
const PerHead = keyedById(Type.Object({}, { additionalProperties: true }));

const OnShort = Type.Union([Type.Literal("fail"), Type.Literal("skip")], {
  description: "fail: a head left without a unit fails the firing. skip: that head is skipped.",
});

const SingleDistribute = closed({ kind: Type.Literal("single") }, "The one unit to the one head.");

export const Distribute = Type.Union(
  [
    SingleDistribute,
    closed({ kind: Type.Literal("replicate"), with: Type.Optional(PerHead) }, "The one unit to every head."),
    closed({ kind: Type.Literal("per-item"), on_short: Type.Optional(OnShort) }, "Unit i to head i."),
    StageProgram,
  ],
  { description: "a distribute kind: single, replicate, per-item or program" },
);
export type Distribute = Static<typeof Distribute>;

/** Distribute in canonical form: replicate's `with`, per-item's `on_short` and a program's wall-time limit are written out. */
export const CanonicalDistribute = Type.Union([
  SingleDistribute,
  closed({ kind: Type.Literal("replicate"), with: PerHead }, "The one unit to every head."),
  closed({ kind: Type.Literal("per-item"), on_short: OnShort }, "Unit i to head i."),
  CanonicalStageProgram,
]);
export type CanonicalDistribute = Static<typeof CanonicalDistribute>;

export const When = closed({ ready: Type.Literal("all") });
export type When = Static<typeof When>;

// ---------------------------------------------------------------- hyperedge

/**
 * A hyperedge as written in a team manifest, keyed by its id. Besides the
 * stage objects it accepts these shorthands: `with` (replicate with per-head
 * additions), `rank` + `order` + `keep` (rank, then top-k), `collect: true`,
 * and `require`. A shorthand and the stage it stands for cannot both be given.
 */
export const Hyperedge = closed({
  from: Endpoints,
  to: Endpoints,
  when: Type.Optional(When),
  admit: Type.Optional(Admit),
  combine: Type.Optional(Combine),
  select: Type.Optional(Select),
  distribute: Type.Optional(Distribute),
  require: Type.Optional(Require),
  with: Type.Optional(PerHead),
  rank: Type.Optional(FieldPath),
  order: Type.Optional(RankOrder),
  keep: Type.Optional(Type.Integer({ minimum: 1 })),
  collect: Type.Optional(Type.Literal(true)),
});
export type Hyperedge = Static<typeof Hyperedge>;

/** A hyperedge with every stage and default written out, as recorded in firing records. */
export const CanonicalHyperedge = closed({
  id: Identifier,
  from: Type.Array(CanonicalEndpoint, { minItems: 1 }),
  to: Type.Array(CanonicalEndpoint, { minItems: 1 }),
  when: When,
  admit: CanonicalAdmit,
  combine: CanonicalCombine,
  select: CanonicalSelect,
  distribute: CanonicalDistribute,
});
export type CanonicalHyperedge = Static<typeof CanonicalHyperedge>;
