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

/**
 * Files whose content is part of a definition's digest: the scripts a
 * command runs, or directories of them. Paths are relative to the manifest
 * that declares the command. When left out, every command argument that names
 * an existing file in or below that manifest's directory is taken; write
 * `sources: []` to say there are none.
 */
export const Sources = Type.Array(Type.String({ minLength: 1 }), {
  description: "Files or directories the command runs, relative to this manifest; default: command arguments that name a file here.",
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

const DIGEST_PATTERN = "^sha256:[0-9a-f]{64}$";

/** A content digest: `sha256:` and 64 lowercase hex digits. */
export const Digest = Type.String({ pattern: DIGEST_PATTERN, description: "sha256: followed by 64 lowercase hex digits." });
export type Digest = Static<typeof Digest>;

/** A digest with what it is the digest of. */
export function digestOf(description: string) {
  return Type.String({ pattern: DIGEST_PATTERN, description: `${description} (sha256: followed by 64 lowercase hex digits)` });
}

/** A file name without a directory: no `/`, not `.` or `..`. */
const FileName = Type.String({ pattern: "^(?!\\.\\.?$)[^/\\u0000]+$", description: "A file name, without a directory." });

/**
 * A reference to stored content, in a value. A node receives the content as
 * a file under its work directory (see `inputs` in invocation.json). The keys
 * `$content` and `$file` are reserved in values: an object carrying either
 * must have exactly the keys allowed here.
 */
export const ContentReference = closed(
  {
    $content: Digest,
    media_type: Type.String({ minLength: 1, description: "inode/directory for a directory tree." }),
    bytes: Type.Integer({ minimum: 0, description: "Size of the file, or the sum of the file sizes of a directory." }),
    name: Type.Optional(FileName),
  },
  "Stored content, by digest.",
);
export type ContentReference = Static<typeof ContentReference>;

/**
 * What a node writes in its output to hand on a file it wrote: a path under
 * its `files/` directory. The engine stores the file and puts a content
 * reference in its place.
 */
export const FileRequest = closed(
  {
    $file: Type.String({ minLength: 1, description: "Path relative to the attempt's files/ directory, without '..'." }),
    media_type: Type.Optional(Type.String({ minLength: 1 })),
  },
  "A file to store, named by its path under files/.",
);
export type FileRequest = Static<typeof FileRequest>;

/**
 * A JSON value stored once instead of written inline, because its canonical
 * encoding is over 1024 bytes. A field `<field>` whose value is stored is
 * written `<field>_stored` with this object in its place.
 */
export const StoredValue = closed({ digest: Digest, bytes: Type.Integer({ minimum: 0 }) }, "A JSON value stored by digest.");
export type StoredValue = Static<typeof StoredValue>;
