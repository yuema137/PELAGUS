/** Reading manifest and schema files. A failure is a problem in the list, never a crash. */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { SchemaRef } from "@pelagus/spec";
import { parse as parseYaml } from "yaml";
import type { LoadContext, Reference } from "./context.js";
import { checkOutcomeAnnotations } from "./outcome-annotation.js";
import { unknownKeywords } from "./schema-keywords.js";
import { type Findings } from "./problems.js";

export function readManifest(file: string, ref: Reference | undefined, findings: Findings): unknown {
  if (!existsSync(file)) {
    if (ref) findings.problem(ref.file, ref.at, `node file ${file} does not exist`, "correct the path; it is relative to the manifest that names it");
    else findings.problem(file, "/", "the manifest does not exist", "check the path given on the command line");
    return undefined;
  }
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    findings.problem(file, "/", readError(err), "give the path of a manifest file");
    return undefined;
  }
  try {
    return parseYaml(text);
  } catch (err) {
    findings.problem(file, "/", `not readable as YAML: ${firstLine(err)}`, "fix the YAML syntax at the reported line");
    return undefined;
  }
}

/** Why a path that exists could not be read, in words. */
function readError(err: unknown): string {
  const code = (err as NodeJS.ErrnoException).code;
  if (code === "EISDIR") return "this is a directory, not a file";
  if (code === "EACCES") return "this file cannot be read: permission denied";
  return `this file cannot be read: ${code ?? firstLine(err)}`;
}

/** Resolves a schema reference. `any` gives the empty schema; the caller records it as a loose point. */
export function resolveSchema(ref: SchemaRef, dir: string, where: Reference, ctx: LoadContext): object | undefined {
  if (ref === "any") return {};
  const read = typeof ref === "string" ? schemaFile(resolve(dir, ref), where, ctx) : inlineSchema(ref, where, ctx);
  const schema = read && oneSchemaPerId(read, typeof ref === "string" ? resolve(dir, ref) : `${where.file} at ${where.at}`, where, ctx);
  if (!schema) return undefined;
  try {
    ctx.validator.errors(schema, null);
  } catch (err) {
    ctx.findings.problem(where.file, where.at, `not a usable JSON Schema: ${firstLine(err)}`, "correct the schema");
    return undefined;
  }
  return schema;
}

/** A schema file, read once per load. */
function schemaFile(file: string, where: Reference, ctx: LoadContext): object | undefined {
  const known = ctx.schemaFiles.get(file);
  if (known) return known;
  const schema = readSchemaFile(file, where, ctx.findings);
  if (schema) {
    ctx.schemaFiles.set(file, schema);
    checkKeywords(schema, file, "", ctx);
  }
  return schema;
}

function inlineSchema(schema: object, where: Reference, ctx: LoadContext): object {
  checkKeywords(schema, where.file, where.at, ctx);
  return schema;
}

/**
 * Within one load, an `$id` names one schema. A second schema with the same
 * `$id` and the same content (key order does not matter) is that schema (it is
 * compiled once); one with different content is refused, naming both places.
 */
function oneSchemaPerId(schema: object, place: string, where: Reference, ctx: LoadContext): object | undefined {
  const id = (schema as { $id?: unknown }).$id;
  if (typeof id !== "string") return schema;
  const known = ctx.schemaIds.get(id);
  if (!known) {
    ctx.schemaIds.set(id, { schema, place });
    return schema;
  }
  if (isDeepStrictEqual(known.schema, schema)) return known.schema;
  ctx.findings.problem(where.file, where.at, `$id '${id}' is already used by a different schema, at ${known.place}`, "give one of the two schemas another $id, or make them the same");
  return undefined;
}

/** Unknown keywords are loose points; a misformed outcome annotation is a problem. */
function checkKeywords(schema: object, file: string, at: string, ctx: LoadContext): void {
  for (const place of unknownKeywords(schema, at)) {
    ctx.findings.loosePoint(file, place, `unknown schema keyword '${place.split("/").pop()}' (ignored by validation; a misspelling?)`);
  }
  checkOutcomeAnnotations(schema, file, at, ctx.findings, ctx.validator);
}

function readSchemaFile(file: string, where: Reference, findings: Findings): object | undefined {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    findings.problem(where.file, where.at, `schema file ${file} cannot be read`, "correct the path; it is relative to this manifest");
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) return parsed;
    findings.problem(file, "/", "a JSON Schema must be a JSON object", "make the file a JSON object");
  } catch (err) {
    findings.problem(file, "/", `not valid JSON: ${firstLine(err)}`, "fix the JSON syntax");
  }
  return undefined;
}

function firstLine(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).split("\n")[0]!;
}
