/**
 * PELAGUS core types: node, contract, workflow and artifact.
 *
 * Each type is defined once with TypeBox. The same definitions give TypeScript
 * types for the engine and frontend, and JSON Schema (see `schemas/`) for
 * coding agents and plugins in any language.
 */
import Type, { type Static } from "typebox";

const Identifier = Type.String({
  pattern: "^[a-z][a-z0-9-]*$",
  description: "Lowercase identifier: letters, digits and hyphens, starting with a letter.",
});

/**
 * A JSON Schema, given inline or as a path to a JSON file. A path is resolved
 * relative to the manifest that contains it.
 */
export const SchemaRef = Type.Union(
  [
    Type.String({ minLength: 1, description: "Path to a JSON Schema file, relative to this manifest." }),
    Type.Object({}, { additionalProperties: true, description: "Inline JSON Schema." }),
  ],
);
export type SchemaRef = Static<typeof SchemaRef>;

/** What a non-leaf node does when an output is rejected, by its own schema or at a contract entry. */
export const RejectPolicy = Type.Object(
  {
    action: Type.Union([Type.Literal("fail"), Type.Literal("drop"), Type.Literal("retry")], {
      description:
        "fail: stop this node and report the rejection upward. drop: continue without the rejected output. " +
        "retry: run the producing step again, up to maxRetries times, then fail.",
    }),
    maxRetries: Type.Optional(Type.Integer({ minimum: 1, description: "Re-runs allowed per step when action is retry." })),
  },
  { additionalProperties: false },
);
export type RejectPolicy = Static<typeof RejectPolicy>;

/**
 * A validator plugin for rules a JSON Schema cannot express. The engine runs
 * the command with PELAGUS_ARTIFACT set to the path of the artifact record. Exit
 * code 0 accepts; any other exit code rejects, and the last line of stderr (or
 * stdout) is recorded as the reason.
 */
export const Validator = Type.Object(
  {
    id: Identifier,
    command: Type.Array(Type.String(), { minItems: 1, description: "Run in the directory of this manifest." }),
  },
  { additionalProperties: false },
);
export type Validator = Static<typeof Validator>;

/** The decision layer of a contract: how accepted inputs become the next step's input. */
export const Decision = Type.Union(
  [
    Type.Object(
      { policy: Type.Literal("pass-through") },
      { additionalProperties: false, description: "Deliver the single accepted input unchanged." },
    ),
    Type.Object(
      { policy: Type.Literal("collect-all") },
      { additionalProperties: false, description: "Deliver { items: [...] } with every accepted input." },
    ),
    Type.Object(
      {
        policy: Type.Literal("best-by"),
        field: Type.String({ minLength: 1, description: "Dotted path to a numeric field in each input, e.g. metrics.score." }),
        order: Type.Union([Type.Literal("max"), Type.Literal("min")]),
      },
      { additionalProperties: false, description: "Deliver the accepted input with the highest (max) or lowest (min) field value." },
    ),
  ],
);
export type Decision = Static<typeof Decision>;

/**
 * A contract joins the outputs of one or more steps to the step that consumes
 * it. Its compatibility layer checks each output against what the consumer
 * accepts (plus any validators); only accepted outputs reach its decision layer.
 */
export const Contract = Type.Object(
  {
    from: Type.Array(Identifier, { minItems: 1, description: "Steps whose outputs enter this contract." }),
    validators: Type.Optional(Type.Array(Validator)),
    decision: Decision,
  },
  { additionalProperties: false },
);
export type Contract = Static<typeof Contract>;

/** Where a workflow step gets its input. */
export const StepInput = Type.Union(
  [
    Type.Object(
      {
        from: Type.Literal("input"),
        set: Type.Optional(Type.Object({}, { additionalProperties: true, description: "Fields added to or replacing the node input." })),
      },
      { additionalProperties: false, description: "The enclosing node's own input." },
    ),
    Type.Object(
      { contract: Identifier },
      { additionalProperties: false, description: "The output of a contract's decision layer." },
    ),
  ],
);
export type StepInput = Static<typeof StepInput>;

export const Step = Type.Object(
  {
    id: Identifier,
    call: Type.String({ minLength: 1, description: "Alias of a node listed under `nodes`." }),
    input: StepInput,
  },
  { additionalProperties: false },
);
export type Step = Static<typeof Step>;

/** A workflow: steps run in the order listed; `output` names the step whose output is the node's output. */
export const Workflow = Type.Object(
  {
    steps: Type.Array(Step, { minItems: 1 }),
    output: Identifier,
  },
  { additionalProperties: false },
);
export type Workflow = Static<typeof Workflow>;

const nodeBase = {
  id: Identifier,
  description: Type.Optional(Type.String()),
  input: SchemaRef,
  output: SchemaRef,
};

/** A leaf node driven by an ordinary program. It does the work and never calls another node. */
export const DeterministicLeafNode = Type.Object(
  {
    ...nodeBase,
    kind: Type.Literal("leaf"),
    driver: Type.Literal("deterministic"),
    command: Type.Array(Type.String(), {
      minItems: 1,
      description:
        "Program to run, in the directory of this manifest. It reads PELAGUS_INPUT, writes PELAGUS_OUTPUT, " +
        "may put attachments in PELAGUS_FILES, and exits 0 on success.",
    }),
  },
  { additionalProperties: false },
);
export type DeterministicLeafNode = Static<typeof DeterministicLeafNode>;

/** A non-leaf node holds a subgraph of nodes and contracts, and runs it by a workflow. */
export const NonLeafNode = Type.Object(
  {
    ...nodeBase,
    kind: Type.Literal("non-leaf"),
    nodes: Type.Record(Type.String({ minLength: 1 }), Type.String({ minLength: 1 }), {
      description: "Alias → path of a node manifest, relative to this manifest.",
    }),
    contracts: Type.Optional(Type.Record(Type.String({ minLength: 1 }), Contract)),
    workflow: Workflow,
    onReject: Type.Optional(RejectPolicy),
  },
  { additionalProperties: false },
);
export type NonLeafNode = Static<typeof NonLeafNode>;

export const NodeManifest = Type.Union([DeterministicLeafNode, NonLeafNode]);
export type NodeManifest = Static<typeof NodeManifest>;

/** One recorded artifact: the authoritative, agent-facing record of an input, output or contract decision. */
export const ArtifactRecord = Type.Object(
  {
    id: Type.String(),
    run: Type.String(),
    role: Type.Union([Type.Literal("input"), Type.Literal("output"), Type.Literal("contract")]),
    status: Type.Union([Type.Literal("accepted"), Type.Literal("rejected")]),
    reasons: Type.Array(Type.String(), { description: "Why the artifact was rejected; empty when accepted." }),
    producer: Type.Object(
      {
        node: Type.String({ description: "Id of the node, or name of the contract, that produced it." }),
        step: Type.String({ description: "Step path within the run, e.g. sim-a or study/sim-a." }),
        attempt: Type.Integer({ minimum: 1 }),
      },
      { additionalProperties: false },
    ),
    parents: Type.Array(Type.String(), { description: "Ids of the artifacts this one was derived from." }),
    decision: Type.Optional(
      Type.Object(
        { policy: Type.String(), chosen: Type.Optional(Type.String()), note: Type.String() },
        { additionalProperties: false },
      ),
    ),
    files: Type.Array(Type.String(), { description: "Attachment paths relative to the artifact directory." }),
    createdAt: Type.String({ format: "date-time" }),
    data: Type.Unknown(),
  },
  { additionalProperties: false },
);
export type ArtifactRecord = Static<typeof ArtifactRecord>;

/** The record of one run of a node. */
export const RunRecord = Type.Object(
  {
    id: Type.String(),
    node: Type.String(),
    manifest: Type.String(),
    status: Type.Union([Type.Literal("running"), Type.Literal("succeeded"), Type.Literal("failed")]),
    startedAt: Type.String({ format: "date-time" }),
    endedAt: Type.Optional(Type.String({ format: "date-time" })),
    output: Type.Optional(Type.String({ description: "Id of the accepted output artifact." })),
    error: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
);
export type RunRecord = Static<typeof RunRecord>;

/** Every exported schema, keyed by the file name it is written to under `schemas/`. */
export const schemas = {
  node: NodeManifest,
  contract: Contract,
  workflow: Workflow,
  "artifact-record": ArtifactRecord,
  "run-record": RunRecord,
} as const;
