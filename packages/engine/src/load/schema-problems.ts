/**
 * Turns JSON Schema validation errors on a manifest into problems a person can
 * act on. A failed union is explained by the branch the author meant (by its
 * `kind`, or by the type of the value), not by every branch at once.
 */
import type { ErrorObject } from "ajv/dist/2020.js";
import type { SchemaValidator } from "../validate.js";
import { pointer } from "../json-pointer.js";
import type { Findings } from "./problems.js";

/** Fields of later versions: refused with a message that says so. */
const NOT_YET_FIELDS: Record<string, string> = {
  reads: "context (`reads`) is not supported yet",
  sees: "`sees` (what a node may reach) is not supported yet",
  state: "team `state` is not supported yet",
};

/** Kinds and values of later versions. */
const NOT_YET_VALUES = new Set(["agent", "human", "batch", "service", "concat", "threshold", "split", "project", "loop", "code"]);

/** Validates `data` against `schema` and records one problem per real mistake. */
export function reportSchemaProblems(schema: object, data: unknown, file: string, findings: Findings, validator: SchemaValidator): boolean {
  const errors = narrowUnions(validator.errors(schema, data));
  for (const e of errors) {
    const { at, message, fix } = explain(e);
    findings.problem(file, at, message, fix);
  }
  return errors.length === 0;
}

type Branch = { type?: string | string[]; const?: unknown; properties?: { kind?: { const?: unknown } } };

/**
 * Replaces each failed `anyOf` by the errors of the branch the value was meant
 * for. Outer unions are handled first, so errors inside discarded branches go
 * with them.
 */
function narrowUnions(input: ErrorObject[]): ErrorObject[] {
  let errors = input;
  const unions = input.filter((e) => e.keyword === "anyOf").sort((a, b) => a.schemaPath.length - b.schemaPath.length);
  for (const union of unions) {
    if (!errors.includes(union)) continue;
    const inside = (e: ErrorObject) => e.schemaPath.startsWith(`${union.schemaPath}/`);
    const branchOf = (e: ErrorObject) => Number(e.schemaPath.slice(union.schemaPath.length + 1).split("/")[0]);
    const chosen = chooseBranch(union, errors.filter(inside).map(branchOf));
    const kept = errors.filter((e) => e !== union && (!inside(e) || branchOf(e) === chosen));
    errors = chosen === undefined ? [...kept, union] : kept;
  }
  return errors;
}

/** The branch the value was meant for, or undefined when no branch fits it at all. */
function chooseBranch(union: ErrorObject, failingBranches: number[]): number | undefined {
  const branches = union.schema as Branch[];
  const data = union.data as { kind?: unknown } | undefined;
  const byKind = branches.findIndex((b) => b.properties?.kind?.const !== undefined && b.properties.kind.const === data?.kind);
  if (byKind >= 0) return byKind;
  if (branches.some((b) => b.properties?.kind?.const !== undefined) && typeof data === "object") return undefined;
  const typed = branches.map((b, i) => (typeMatches(b, union.data) ? i : -1)).filter((i) => i >= 0);
  if (typed.length === 0) return undefined;
  // Among the branches of the right type, the one with the fewest errors is the closest.
  const count = (i: number) => failingBranches.filter((b) => b === i).length;
  return typed.reduce((best, i) => (count(i) < count(best) ? i : best));
}

function typeMatches(branch: Branch, data: unknown): boolean {
  if (branch.const !== undefined) return branch.const === data;
  const actual = Array.isArray(data) ? "array" : data === null ? "null" : typeof data;
  const types = Array.isArray(branch.type) ? branch.type : [branch.type];
  return types.some((t) => t === actual || (t === "integer" && typeof data === "number"));
}

function explain(e: ErrorObject): { at: string; message: string; fix: string } {
  const at = e.instancePath;
  const parent = e.parentSchema as { description?: string; properties?: Record<string, unknown> } | undefined;
  switch (e.keyword) {
    case "additionalProperties": {
      const name = String(e.params.additionalProperty);
      const known = Object.keys(parent?.properties ?? {}).join(", ");
      if (name in NOT_YET_FIELDS) return { at: pointer(at, name), message: NOT_YET_FIELDS[name]!, fix: "remove it" };
      return { at: pointer(at, name), message: `unknown field '${name}'`, fix: `remove it, or use one of: ${known}` };
    }
    case "required":
      return { at, message: `missing required field '${e.params.missingProperty}'`, fix: `add '${e.params.missingProperty}'` };
    case "anyOf":
      return explainUnion(e);
    case "const":
      return explainValue(at, e.data, `must be '${String(e.params.allowedValue)}'`);
    default:
      return { at, message: `${e.message ?? "is invalid"} (got ${JSON.stringify(e.data)})`, fix: `change the value${parent?.description ? ` (${parent.description})` : ""}` };
  }
}

function explainUnion(e: ErrorObject): { at: string; message: string; fix: string } {
  const branches = e.schema as Branch[];
  const kinds = branches.map((b) => b.properties?.kind?.const).filter((k) => k !== undefined);
  const data = e.data as { kind?: unknown } | undefined;
  if (kinds.length > 0 && typeof data === "object" && data !== null) {
    if (data.kind === undefined) return { at: e.instancePath, message: "missing field 'kind'", fix: `add kind: one of ${kinds.join(", ")}` };
    return explainValue(pointer(e.instancePath, "kind"), data.kind, `unknown kind '${String(data.kind)}'; expected one of ${kinds.join(", ")}`);
  }
  const description = (e.parentSchema as { description?: string } | undefined)?.description ?? "a value of another form";
  return explainValue(e.instancePath, e.data, `expected ${description}, got ${JSON.stringify(e.data)}`);
}

function explainValue(at: string, value: unknown, message: string): { at: string; message: string; fix: string } {
  if (typeof value === "string" && NOT_YET_VALUES.has(value)) {
    return { at, message: `'${value}' is not supported yet`, fix: "use one of the kinds this version supports" };
  }
  return { at, message, fix: "change the value" };
}
