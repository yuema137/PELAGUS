/** Reading manifest and schema files. A failure is a problem in the list, never a crash. */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { SchemaRef } from "@pelagus/spec";
import { parse as parseYaml } from "yaml";
import type { LoadContext } from "./context.js";
import { unknownKeywords } from "./schema-keywords.js";
import { type Findings } from "./problems.js";

/** Where a file was named, so a missing file is reported at the reference. */
export interface Reference {
  file: string;
  at: string;
}

export function readManifest(file: string, ref: Reference | undefined, findings: Findings): unknown {
  if (!existsSync(file)) {
    if (ref) findings.problem(ref.file, ref.at, `node file ${file} does not exist`, "correct the path; it is relative to the manifest that names it");
    else findings.problem(file, "/", "the manifest does not exist", "check the path given on the command line");
    return undefined;
  }
  try {
    return parseYaml(readFileSync(file, "utf8"));
  } catch (err) {
    findings.problem(file, "/", `not readable as YAML: ${firstLine(err)}`, "fix the YAML syntax at the reported line");
    return undefined;
  }
}

/** Resolves a schema reference. `any` gives the empty schema; the caller records it as a loose point. */
export function resolveSchema(ref: SchemaRef, dir: string, where: Reference, ctx: LoadContext): object | undefined {
  if (ref === "any") return {};
  const schema = typeof ref === "string" ? schemaFile(resolve(dir, ref), where, ctx) : inlineSchema(ref, where, ctx);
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
    listUnknownKeywords(schema, file, "", ctx);
  }
  return schema;
}

function inlineSchema(schema: object, where: Reference, ctx: LoadContext): object {
  listUnknownKeywords(schema, where.file, where.at, ctx);
  return schema;
}

function listUnknownKeywords(schema: object, file: string, at: string, ctx: LoadContext): void {
  for (const place of unknownKeywords(schema, at)) {
    ctx.findings.loosePoint(file, place, `unknown schema keyword '${place.split("/").pop()}' (ignored by validation; a misspelling?)`);
  }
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
