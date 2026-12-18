/**
 * The forms of a run driven from outside, for callers in any language: who
 * asks (the actor), what one command answers (`pelagus-call/1`), how a run
 * stands (`pelagus-status/1`) and what a team offers to a caller
 * (`pelagus-describe/1`). Every command prints one of these with `--json`.
 */
import Type, { type Static } from "typebox";
import { closed, Digest, digestOf, Identifier } from "./common.js";
import { CanonicalHyperedge } from "./hyperedge.js";
import { Failure, FiringOutcome, HeadStatus, InvocationState, RunStatus } from "./records.js";

const Stated = Type.Object({}, { additionalProperties: true, description: "Anything else the caller says about itself: recorded, not interpreted." });
const Text = Type.String({ minLength: 1 });

/** What a caller says about itself: `PELAGUS_ACTOR` (JSON), or the file given with `--by`. */
export const ActorStatement = Type.Union(
  [
    closed({ kind: Type.Literal("person"), name: Text, stated: Type.Optional(Stated) }, "A person, by the name they give."),
    closed({ kind: Type.Literal("agent"), harness: Text, session: Text, model: Type.Optional(Text), stated: Type.Optional(Stated) }, "A coding agent: its harness, its session, and its model if it says."),
    closed({ kind: Type.Literal("program"), program: Type.String({ minLength: 1, description: "Path of the program's file; the engine hashes it." }), stated: Type.Optional(Stated) }, "A program, by its file."),
    closed({ kind: Type.Literal("unknown"), stated: Type.Optional(Stated) }, "A caller that does not say who it is."),
  ],
  { description: "who asks: { kind: person, name } | { kind: agent, harness, session, model? } | { kind: program, program: <path> } | { kind: unknown }" },
);
export type ActorStatement = Static<typeof ActorStatement>;

const ACTOR_FORMAT = Type.Literal("pelagus-actor/1");

/**
 * The actor document: a statement as the engine stores it, with `stated`
 * always present and a program's file digest computed by the engine. Every
 * entry a command writes for a caller names it by digest (`by`). Nothing in
 * it is checked except a program's digest, which is the file's at the time.
 */
export const Actor = Type.Union(
  [
    closed({ format: ACTOR_FORMAT, kind: Type.Literal("person"), name: Text, stated: Stated }),
    closed({ format: ACTOR_FORMAT, kind: Type.Literal("agent"), harness: Text, session: Text, model: Type.Optional(Text), stated: Stated }),
    closed({
      format: ACTOR_FORMAT,
      kind: Type.Literal("program"),
      program: closed({ path: Type.String({ minLength: 1, description: "Absolute path of the program's file." }), digest: digestOf("The file's content when the command ran") }),
      stated: Stated,
    }),
    closed({ format: ACTOR_FORMAT, kind: Type.Literal("unknown"), stated: Stated }),
  ],
  { description: "an actor document (pelagus-actor/1): person, agent, program or unknown" },
);
export type Actor = Static<typeof Actor>;

/** Where an invocation's input came from. */
const InputFrom = Type.Union(
  [
    closed({
      firing: Type.String({ description: "Path of the hand-off whose delivery it took up." }),
      line: Type.Integer({ minimum: 1, description: "Journal line of that firing." }),
      set: Type.Record(Type.String(), Type.Unknown(), { description: "Fields the caller set on the delivery (dotted path to value); empty when none." }),
    }),
    closed({ supplied: Type.String({ description: "Who supplied the whole input, as it stated itself." }) }),
  ],
  { description: "a delivery { firing, line, set } or a supplied input { supplied }" },
);

/** A value as a result shows it: the value itself, or where it is stored when its canonical encoding is over 1024 bytes. */
const ShownValue = Type.Unknown({ description: "The value, or { stored: <store path> } when its canonical encoding is over 1024 bytes." });

const InvocationAnswer = closed({
  path: Type.String({ description: "Invocation path, with @n from the second use of an instance." }),
  attempts: Type.Integer({ minimum: 1, description: "Attempts recorded for this use." }),
  state: InvocationState,
  input_from: InputFrom,
  by: Type.String({ description: "Who asked for it, as it stated itself, in words." }),
  output: Type.Optional(ShownValue),
  failure: Type.Optional(Failure),
  record: digestOf("The invocation_ended entry of its last attempt"),
  files: Type.Optional(Type.String({ description: "Store path of the attempt's files/ tree, relative to the run directory." })),
});

const FiringAnswer = closed({
  path: Type.String({ description: "Firing path, with @n from the second firing of a hand-off." }),
  id: digestOf("The firing id"),
  outcome: FiringOutcome,
  reason: Type.Optional(Type.String({ description: "Why it did not deliver (the firing's own reason)." })),
  deliveries: Type.Array(closed({ head: Identifier, status: HeadStatus, value: Type.Optional(ShownValue), reason: Type.Optional(Type.String()) })),
});

/** What the run offers next: instances with a delivery not taken up, and hand-offs whose tails have all ended since their last firing. */
const Next = closed({
  pending: Type.Array(Identifier, { description: "Instances with a delivery waiting to be taken up." }),
  ready: Type.Array(Identifier, { description: "Hand-offs every tail of which has an ended use newer than their last firing." }),
});

/** What one writing command answers (`--json`). */
export const CallResult = closed(
  {
    format: Type.Literal("pelagus-call/1"),
    verb: Type.Union([Type.Literal("open"), Type.Literal("invoke"), Type.Literal("fire"), Type.Literal("end")]),
    run: Type.String({ description: "The run directory, as an absolute path." }),
    reused: Type.Boolean({ description: "true: the same call with the same key was already made; it was answered from the journal and nothing was written." }),
    entries: Type.Array(Type.Integer({ minimum: 1 }), { description: "Journal lines this command wrote; empty when reused." }),
    state: Type.Optional(RunStatus),
    page: Type.Optional(Type.String({ description: "The run's page (run.md), as an absolute path." })),
    invocation: Type.Optional(InvocationAnswer),
    firing: Type.Optional(FiringAnswer),
    next: Next,
  },
  "What one command on a run driven from outside answers.",
);
export type CallResult = Static<typeof CallResult>;

/** How a run stands (`pelagus status --json`). Read from the journal; takes no lock. */
export const Status = closed(
  {
    format: Type.Literal("pelagus-status/1"),
    run: Type.String({ description: "The run directory, as an absolute path." }),
    state: RunStatus,
    team: Identifier,
    notes: Type.Optional(Type.Array(Type.String(), { description: "What a reader should know beyond the state." })),
    invocations: Type.Array(
      closed({
        path: Type.String(),
        state: Type.Union([InvocationState, Type.Literal("started")], { description: "How its last attempt ended; started: it has not ended." }),
        attempts: Type.Integer({ minimum: 1 }),
        line: Type.Integer({ minimum: 1, description: "Journal line of its last entry." }),
        by: Type.String({ description: "Who asked for it, in words; for a member of a team instance, that instance's caller." }),
        actor: Type.Union([Actor, Type.Null()], { description: "Who asked for it, as the actor document it stated (pelagus-actor/1); null when that document is missing from the store." }),
        failure: Type.Optional(Type.String({ description: "The failure's class." })),
      }),
    ),
    pending: Type.Array(closed({ instance: Identifier, firing: Digest, line: Type.Integer({ minimum: 1 }) })),
    ready: Type.Array(Identifier),
    hyperedges: Type.Record(Identifier, closed({ fired: Type.Integer({ minimum: 0 }), waiting_for: Type.Optional(Type.Array(Identifier)) })),
    open_attempts: Type.Array(closed({ path: Type.String(), attempt: Type.Integer({ minimum: 1 }), line: Type.Integer({ minimum: 1 }) })),
  },
  "How a run stands.",
);
export type Status = Static<typeof Status>;

const Side = closed({
  schema: Type.Unknown({ description: "The schema: a path relative to the directory of the team's manifest (`manifest`), or the schema itself when the manifest gives it inline." }),
  required: Type.Array(Type.String(), { description: "The fields the schema requires." }),
});

/** What a team offers a caller (`pelagus describe --json`). */
export const Describe = closed(
  {
    format: Type.Literal("pelagus-describe/1"),
    team: Identifier,
    manifest: Type.String({ description: "The team's manifest, as an absolute path; every schema path below is relative to its directory." }),
    schedule: closed(
      {
        kind: Type.Union([Type.Literal("graph"), Type.Literal("sequence"), Type.Literal("none")]),
        used: Type.Boolean({ description: "Whether the team's own scheduler drives a run: false for a run driven from outside, which this describes." }),
      },
      "The team's own schedule.",
    ),
    boundary: closed({ input: Side, output: Side }),
    instances: Type.Record(
      Identifier,
      closed({
        node: Identifier,
        manifest: Type.String({ description: "The node's manifest, relative to the directory of the team's manifest." }),
        description: Type.Optional(Type.String()),
        input: Side,
        output: Side,
        attempts: Type.Integer({ minimum: 1 }),
        fed_by: Type.Array(Identifier, { description: "The hand-offs that deliver to it." }),
        takes_supplied_input: Type.Boolean({ description: "Whether a whole input may be supplied to it (--input): true when no hand-off feeds it, or when the run's policy allows it." }),
      }),
    ),
    hyperedges: Type.Record(
      Identifier,
      closed({
        from: Type.Array(Type.String()),
        to: Type.Array(Type.String()),
        rule: Type.String({ description: "Its rule, in words." }),
        // The hyperedge in canonical form: its endpoints, and each stage (when, admit, combine, select, distribute, with what distribute adds for each head) as data.
        definition: CanonicalHyperedge,
      }),
    ),
  },
  "What a team offers a caller.",
);
export type Describe = Static<typeof Describe>;

/** What a command prints with `--json` when it did not do what was asked (exit 2 or 75). */
export const Refusal = closed(
  {
    format: Type.Literal("pelagus-refusal/1"),
    command: Type.String({ description: "The command that refused: open, invoke, fire, end, status, describe, resume or verify." }),
    busy: Type.Boolean({ description: "true: another process holds the run (exit 75); trying again later may succeed. false: refused (exit 2)." }),
    reason: Type.String({ description: "Why, and what to do, as the command prints it for people." }),
    line: Type.Optional(Type.Integer({ minimum: 1, description: "The journal line of a closing entry the command added before refusing (a root that had ended without run_ended)." })),
    recovered: Type.Optional(
      Type.Integer({ minimum: 1, description: "The journal line of the control entry with which the command recovered the run first (a command had stopped unexpectedly); that recovery stands." }),
    ),
  },
  "Nothing of the use asked for was written; a closing entry or a recovery made first is reported.",
);
export type Refusal = Static<typeof Refusal>;

/** What `pelagus verify --json` answers. */
export const VerifyResult = closed(
  {
    format: Type.Literal("pelagus-verify/1"),
    run: Type.String({ description: "The run directory, as an absolute path." }),
    findings: Type.Array(Type.String(), { description: "What does not hold; none for a run that verifies." }),
    information: Type.Array(Type.String(), { description: "What a reader should know, which is not a finding." }),
  },
  "The offline check of a run.",
);
export type VerifyResult = Static<typeof VerifyResult>;

