/**
 * The team driver: node instances, the hyperedges between them, and the
 * scheduler that decides which ready hyperedge fires next. A team is itself a
 * node, so teams nest.
 */
import Type, { type Static } from "typebox";
import { closed, Identifier, keyedById } from "./common.js";
import { Hyperedge } from "./hyperedge.js";

/** One use of a node definition inside a team. */
export const NodeInstance = closed({
  use: Type.String({ minLength: 1, description: "Path of the node manifest, relative to this manifest." }),
  attempts: Type.Optional(
    Type.Integer({ minimum: 1, description: "Attempts allowed for one invocation of this instance. Default 1." }),
  ),
});
export type NodeInstance = Static<typeof NodeInstance>;

export const Schedule = Type.Union(
  [
    closed({ kind: Type.Literal("graph") }, "Fire every ready hyperedge, in declared order among those ready."),
    closed(
      { kind: Type.Literal("sequence"), order: Type.Array(Identifier, { minItems: 1 }) },
      "Fire the hyperedges in the listed order; each must be ready when its turn comes.",
    ),
    closed(
      { kind: Type.Literal("none") },
      "No scheduler of ours: the team is driven from outside (pelagus open), one use of a node or a hyperedge at a time. It cannot be run with pelagus run, nor be a member of another team.",
    ),
  ],
  { description: "a scheduler kind: graph, sequence or none" },
);
export type Schedule = Static<typeof Schedule>;

export const TeamDriver = closed({
  kind: Type.Literal("team"),
  nodes: keyedById(NodeInstance, "Instance id to node instance."),
  hyperedges: keyedById(Hyperedge, "Hyperedge id to hyperedge."),
  schedule: Type.Optional(Schedule),
});
export type TeamDriver = Static<typeof TeamDriver>;
