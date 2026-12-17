/**
 * The node: an interface (id, description, input, output), a driver that does
 * the work, a runtime it runs in, and optional extensions. Only the interface
 * is visible to other nodes.
 */
import Type, { type Static } from "typebox";
import { closed, Command, Identifier, SchemaRef, Sources, WallSeconds } from "./common.js";
import { TeamDriver } from "./team.js";

/** A driver that runs a command through the invocation protocol. */
export const ProgramDriver = closed({
  kind: Type.Literal("program"),
  command: Command,
  sources: Type.Optional(Sources),
});
export type ProgramDriver = Static<typeof ProgramDriver>;

export const Driver = Type.Union([ProgramDriver, TeamDriver], { description: "a driver kind: program or team" });
export type Driver = Static<typeof Driver>;

export const Runtime = closed({
  where: Type.Optional(Type.Literal("local", { description: "A child process on this host." })),
  resources: Type.Optional(closed({ wall_seconds: Type.Optional(WallSeconds) })),
});
export type Runtime = Static<typeof Runtime>;

export const NodeDefinition = closed({
  pelagus: Type.Literal("v1alpha", { description: "Version of the manifest form." }),
  id: Identifier,
  description: Type.Optional(Type.String({ description: "What a consumer of this node should know about it." })),
  input: SchemaRef,
  output: SchemaRef,
  driver: Driver,
  runtime: Type.Optional(Runtime),
  extensions: Type.Optional(
    Type.Record(Type.String({ minLength: 1 }), Type.Unknown(), {
      description: "Declared optional capabilities. A driver that cannot honour one makes the node fail to load.",
    }),
  ),
});
export type NodeDefinition = Static<typeof NodeDefinition>;
