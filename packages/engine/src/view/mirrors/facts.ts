/**
 * Plain facts: recorded values shown as they were recorded. Numbers as their
 * JSON text (never rounded), strings as written, null as "unknown"; objects
 * and arrays as compact JSON; stored files as their name, size and type. A
 * field table follows the schema's `properties` order, then other keys
 * sorted; labels come from `title`, meanings from `description`. A value an
 * outcome annotation applies to says so: the node's own claim, not checked.
 */
import type { ContentReference } from "@pelagus/spec";
import { DIRECTORY_MEDIA_TYPE } from "../../content/references.js";
import type { TreeManifest } from "../../content/tree.js";
import { pointer } from "../../json-pointer.js";
import type { RunModel } from "../../journal/model.js";
import { judged, type Outcome, outcomeAt } from "../../outcome.js";
import { storedJson } from "../../read-run.js";
import type { SchemaValidator } from "../../validate.js";
import { cell, table } from "./page.js";
import { sizeWords } from "./vocabulary.js";

/** Compact JSON longer than this is cut, and says so. */
const COMPACT = 120;

/** How a value is shown: where its stored files are linked, and who reported it. */
export interface FactsContext {
  model: RunModel;
  validator: SchemaValidator;
  /** Whose claim an annotated value is (the node id). */
  reporter: string;
  /** Link stored files under `values/` (an output in its record's directory); otherwise name them only. */
  linkValues: boolean;
  /** What to say beside the value of a field, by field (a field a caller set: who, and what the hand-off gave). */
  notes?: Record<string, string>;
}

/** A recorded value in words, as recorded. */
export function shownValue(value: unknown, at: string, ctx: FactsContext): string {
  if (value === null) return "unknown";
  if (value === "") return "(empty text)";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return JSON.stringify(value);
  if (isReference(value)) return referenceWords(value, at, ctx);
  if (valueLinks(value).length > 0 || holdsDirectory(value)) return withFiles(value, at, ctx);
  const text = JSON.stringify(value);
  return text.length <= COMPACT ? text : `${text.slice(0, COMPACT - 1)}… (${text.length} characters)`;
}

/** A list or object that holds stored files, compact, each file in words as at the top level (never as raw JSON with a digest). */
function withFiles(value: unknown, at: string, ctx: FactsContext): string {
  if (isReference(value)) return referenceWords(value, at, ctx);
  if (Array.isArray(value)) return `[${value.map((v, i) => withFiles(v, pointer(at, i), ctx)).join(", ")}]`;
  if (typeof value === "object" && value !== null) return `{${Object.entries(value).map(([k, v]) => `${k}: ${withFiles(v, pointer(at, k), ctx)}`).join(", ")}}`;
  return JSON.stringify(value);
}

function holdsDirectory(value: unknown): boolean {
  if (isReference(value)) return value.media_type === DIRECTORY_MEDIA_TYPE;
  return typeof value === "object" && value !== null && Object.values(value).some(holdsDirectory);
}

/** A content reference: a stored file, or each file of a stored directory. */
function referenceWords(reference: ContentReference, at: string, ctx: FactsContext): string {
  const name = reference.name ?? reference.$content;
  if (reference.media_type !== DIRECTORY_MEDIA_TYPE) {
    const shown = ctx.linkValues ? `[${name}](${valueLink(at, name)})` : name;
    return `file ${shown} (${sizeWords(reference.bytes)}, ${reference.media_type}), stored`;
  }
  const manifest = storedJson(ctx.model, reference.$content) as TreeManifest | undefined;
  if (!manifest) return `directory ${name} (${sizeWords(reference.bytes)}), not in the store`;
  return Object.entries(manifest.entries)
    .flatMap(([path, entry]) => (entry.type === "file" ? [`file ${path} (${sizeWords(entry.bytes)}), stored`] : []))
    .join("; ");
}

/** Where the view links a stored file found at `at` in an output: `values/<pointer>/<name>`. */
export function valueLink(at: string, name: string): string {
  return `values${at}/${name}`;
}

/** Every single-file content reference inside a value, with the link the view makes for it. */
export function valueLinks(value: unknown, at = ""): { path: string; object: string }[] {
  if (isReference(value)) return value.media_type === DIRECTORY_MEDIA_TYPE ? [] : [{ path: valueLink(at, value.name ?? value.$content), object: value.$content }];
  if (typeof value !== "object" || value === null) return [];
  const entries = Array.isArray(value) ? value.map((v, i) => [String(i), v] as const) : Object.entries(value);
  return entries.flatMap(([key, child]) => valueLinks(child, pointer(at, key)));
}

/** The files of an attempt's `files/` tree, linked into its record directory: `file [name](files/name) (n bytes), stored`. */
export function attachments(files: ContentReference | null, model: RunModel): string[] {
  if (!files) return [];
  const manifest = storedJson(model, files.$content) as TreeManifest | undefined;
  if (!manifest) return [`the files/ directory (${sizeWords(files.bytes)}), not in the store`];
  return Object.entries(manifest.entries).flatMap(([path, entry]) => (entry.type === "file" ? [`file [${path}](files/${path}) (${sizeWords(entry.bytes)}), stored`] : []));
}

/**
 * A value as a table of its fields: Field, Value, and Meaning when any field
 * has a description. Absent fields are not listed. A value that is not an
 * object is one row, "value".
 */
export function fieldsTable(value: unknown, schema: object | undefined, ctx: FactsContext): string {
  const properties = ((schema as { properties?: Record<string, { title?: string; description?: string }> } | undefined)?.properties ?? {}) as Record<string, { title?: string; description?: string }>;
  const rows = fieldRows(value, properties, schema, ctx);
  const meanings = rows.some((r) => r.meaning !== "");
  return table(meanings ? ["Field", "Value", "Meaning"] : ["Field", "Value"], rows.map((r) => (meanings ? [r.label, r.value, r.meaning] : [r.label, r.value])));
}

interface Row {
  label: string;
  value: string;
  meaning: string;
}

function fieldRows(value: unknown, properties: Record<string, { title?: string; description?: string }>, schema: object | undefined, ctx: FactsContext): Row[] {
  if (typeof value !== "object" || value === null || Array.isArray(value) || isReference(value)) {
    return [{ label: "value", value: cell(annotated(shownValue(value, "", ctx), outcomeAt(schema, [], value, ctx.validator), value, ctx)), meaning: "" }];
  }
  const record = value as Record<string, unknown>;
  const declared = Object.keys(properties).filter((k) => Object.hasOwn(record, k));
  const others = Object.keys(record).filter((k) => !Object.hasOwn(properties, k)).sort();
  return [...declared, ...others].map((key) => {
    const field = properties[key] ?? {};
    const said = annotated(shownValue(record[key], pointer("", key), ctx), outcomeAt(schema, [key], value, ctx.validator), record[key], ctx);
    const shown = ctx.notes?.[key] ? `${said} (${ctx.notes[key]})` : said;
    return { label: cell(field.title ?? key.replaceAll("_", " ")), value: cell(shown), meaning: cell(field.description ?? "") };
  });
}

/** A value with what its annotation says: the node's own verdict or score, or that its standing is unknown. */
function annotated(shown: string, outcome: Outcome, value: unknown, ctx: FactsContext): string {
  if ("none" in outcome) return shown;
  if ("unknown" in outcome) return `${shown} (as reported by ${ctx.reporter}; standing unknown: ${outcome.unknown})`;
  const a = outcome.annotation;
  if (a.kind === "verdict") return `${shown} (as reported by ${ctx.reporter}: ${judged(a, value)})`;
  return `${shown} (as reported by ${ctx.reporter}: ${a.standing} score on ${a.metric})`;
}

function isReference(value: unknown): value is ContentReference {
  return typeof value === "object" && value !== null && !Array.isArray(value) && Object.hasOwn(value, "$content");
}
