/**
 * Load checks of the outcome annotation `x-pelagus-outcome` (its meaning and
 * lookup are in `outcome.ts`): its form wherever it appears in a schema, and
 * two different annotations for one place in the branches of one `allOf`
 * (problems); output fields that look like a verdict but carry none (loose
 * points: they are shown as ordinary values, which may be what the author
 * wants).
 */
import { isDeepStrictEqual } from "node:util";
import { pointer } from "../json-pointer.js";
import { OUTCOME_FORM, OUTCOME_KEYWORD, type OutcomeAnnotation } from "../outcome.js";
import type { SchemaValidator } from "../validate.js";
import type { Findings } from "./problems.js";
import { subschemas } from "./schema-keywords.js";

const FORMS = "{ kind: verdict, pass: [values], fail: [values] } or { kind: score, metric: <name>, standing: validated | unvalidated }";

/** Words in an `enum` that mark a field as a verdict, and boolean field names that do. The one list of the heuristic. */
const VERDICT_WORDS = ["valid", "invalid", "passed", "failed", "accepted", "rejected", "confirmed", "refuted"];
const VERDICT_BOOLEANS = ["passed", "accepted", "admitted", "valid"];

/** Reports every annotation of the wrong form, and every `allOf` whose branches annotate one place differently. */
export function checkOutcomeAnnotations(schema: object, file: string, at: string, findings: Findings, validator: SchemaValidator): void {
  for (const [place, node] of schemaObjects(schema, at)) {
    const annotation = node[OUTCOME_KEYWORD];
    if (annotation !== undefined) checkForm(annotation, pointer(place, OUTCOME_KEYWORD), file, findings, validator);
    if (Array.isArray(node.allOf)) checkAllOf(node.allOf, pointer(place, "allOf"), file, findings);
  }
}

/** Lists, as loose points, the fields of an output schema that look like a verdict and carry no annotation. */
export function listUnannotatedVerdicts(schema: object, file: string, at: string, findings: Findings): void {
  for (const [place, node] of schemaObjects(schema, at)) {
    const properties = node.properties;
    if (typeof properties !== "object" || properties === null) continue;
    for (const [name, field] of Object.entries(properties)) {
      if (!looksLikeVerdict(name, field)) continue;
      const what = `output field '${name}' looks like a verdict but has no ${OUTCOME_KEYWORD} annotation (pages show it as an ordinary value)`;
      const where = pointer(place, "properties", name);
      if (!findings.loose.some((l) => l.file === file && l.at === where && l.what === what)) findings.loosePoint(file, where, what);
    }
  }
}

function checkForm(annotation: unknown, place: string, file: string, findings: Findings, validator: SchemaValidator): void {
  if (!validator.check(OUTCOME_FORM, annotation).ok) {
    findings.problem(file, place, `${OUTCOME_KEYWORD} must be ${FORMS}`, `write one of the two forms; see the annotation in packages/spec/REFERENCE.md`);
    return;
  }
  const verdict = annotation as OutcomeAnnotation;
  if (verdict.kind !== "verdict") return;
  const both = verdict.pass.filter((v) => verdict.fail.some((f) => isDeepStrictEqual(f, v)));
  if (both.length > 0) findings.problem(file, place, `${JSON.stringify(both[0])} is in both pass and fail`, "list each value in pass or in fail, not in both");
}

/** Two branches of one allOf that annotate the same place (through `properties`) differently. */
function checkAllOf(branches: unknown[], place: string, file: string, findings: Findings): void {
  const seen = new Map<string, { annotation: unknown; at: string }>();
  branches.forEach((branch, i) => {
    for (const [path, annotation] of annotationsByPath(branch, "")) {
      const at = pointer(place, i) + path;
      const first = seen.get(path);
      if (!first) seen.set(path, { annotation, at });
      else if (!isDeepStrictEqual(first.annotation, annotation)) {
        findings.problem(file, at, `this ${OUTCOME_KEYWORD} differs from the one at ${first.at}, which annotates the same place`, "keep one of the two annotations");
      }
    }
  });
}

/** The annotations in a schema reached through `properties` alone, by their schema path. */
function annotationsByPath(schema: unknown, path: string): [string, unknown][] {
  if (!isObject(schema)) return [];
  const own: [string, unknown][] = schema[OUTCOME_KEYWORD] !== undefined ? [[pointer(path, OUTCOME_KEYWORD), schema[OUTCOME_KEYWORD]]] : [];
  const properties = isObject(schema.properties) ? Object.entries(schema.properties) : [];
  return [...own, ...properties.flatMap(([name, sub]) => annotationsByPath(sub, pointer(path, "properties", name)))];
}

function looksLikeVerdict(name: string, field: unknown): boolean {
  if (!isObject(field) || field[OUTCOME_KEYWORD] !== undefined) return false;
  if (Array.isArray(field.enum) && field.enum.some((v) => VERDICT_WORDS.includes(v as string))) return true;
  return field.type === "boolean" && VERDICT_BOOLEANS.includes(name);
}

/** Every schema object in `schema`, itself first, each with its place. */
function schemaObjects(schema: unknown, at: string): [string, Record<string, unknown>][] {
  if (!isObject(schema)) return [];
  return [[at, schema], ...subschemas(schema, at).flatMap(([sub, where]) => schemaObjects(sub, where))];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
