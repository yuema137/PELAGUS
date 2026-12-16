/** Building blocks shared by the node, hyperedge and record types. */
import Type, { type Static, type TSchema } from "typebox";

export const Identifier = Type.String({
  pattern: "^[a-z][a-z0-9-]*$",
  description: "Lowercase identifier: letters, digits and hyphens, starting with a letter.",
});

/** A dotted path into a JSON object, for example `metrics.score`. */
export const FieldPath = Type.String({
  pattern: "^[A-Za-z0-9_-]+(\\.[A-Za-z0-9_-]+)*$",
  description: "Dotted path into a JSON object, for example metrics.score.",
});

/**
 * A JSON Schema, given inline or as a path to a JSON file, or the word `any`.
 * A path is resolved relative to the manifest that contains it. `any` accepts
 * every value and is listed by `pelagus review` as a loose point.
 */
export const SchemaRef = Type.Union(
  [
    Type.Literal("any", { description: "Accept any JSON value (a loose point)." }),
    Type.String({ minLength: 1, description: "Path to a JSON Schema file, relative to this manifest." }),
    Type.Object({}, { additionalProperties: true, description: "Inline JSON Schema." }),
  ],
  { description: "a JSON Schema: a file path, an inline object, or the word any" },
);
export type SchemaRef = Static<typeof SchemaRef>;

/** A command line, run in the directory of the manifest that declares it. */
export const Command = Type.Array(Type.String(), {
  minItems: 1,
  description: "Program and arguments, run in the directory of the manifest that declares it.",
});

export const WallSeconds = Type.Number({
  exclusiveMinimum: 0,
  description: "Wall-time limit in seconds; the engine stops the program when it is exceeded.",
});

/** A closed object type: an unknown field is an error, never ignored. */
export function closed<P extends Record<string, TSchema>>(properties: P, description?: string) {
  return Type.Object(properties, { additionalProperties: false, ...(description ? { description } : {}) });
}

/** A map keyed by identifiers. A key that is not an identifier is an error, never ignored. */
export function keyedById<V extends TSchema>(value: V, description?: string) {
  return Type.Record(Identifier, value, { additionalProperties: false, ...(description ? { description } : {}) });
}
