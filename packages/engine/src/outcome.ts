/**
 * The outcome annotation, `x-pelagus-outcome`: a JSON Schema annotation on an
 * output field marking it as the node's own verdict or score. JSON Schema
 * ignores keywords it does not define, so a schema carrying it validates as
 * before; PELAGUS reads it only to show the field as the node's own claim.
 *
 * Two forms:
 * - `{ "kind": "verdict", "pass": [<values>], "fail": [<values>] }`: a
 *   judgement by the node; a value in neither list, and null, is unknown.
 * - `{ "kind": "score", "metric": "<name>", "standing": "validated" | "unvalidated" }`.
 *
 * The one rule for which annotation applies to a value (`outcomeAt`): walk the
 * schema along the value's path: an object key through `properties`, else
 * `additionalProperties`; an array index through `prefixItems` at that index,
 * else `items`. A local `$ref` (`#...`) is followed; any other `$ref` makes
 * the answer unknown. Under `allOf` an annotation in one branch applies; under
 * `anyOf` or `oneOf` only if every branch the value matches gives the same
 * answer. Two different answers that both apply make it unknown.
 */
import { isDeepStrictEqual } from "node:util";
import { atPointer } from "./json-pointer.js";
import type { SchemaValidator } from "./validate.js";

export const OUTCOME_KEYWORD = "x-pelagus-outcome";

export type OutcomeAnnotation = { kind: "verdict"; pass: unknown[]; fail: unknown[] } | { kind: "score"; metric: string; standing: "validated" | "unvalidated" };

/** The annotation's form, as a JSON Schema checked by the load's validator. */
export const OUTCOME_FORM: object = {
  oneOf: [
    {
      type: "object",
      properties: { kind: { const: "verdict" }, pass: { type: "array", minItems: 1 }, fail: { type: "array", minItems: 1 } },
      required: ["kind", "pass", "fail"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: { kind: { const: "score" }, metric: { type: "string", minLength: 1 }, standing: { enum: ["validated", "unvalidated"] } },
      required: ["kind", "metric", "standing"],
      additionalProperties: false,
    },
  ],
};

/** What applies to a value: no annotation, one annotation, or unknown (with why). */
export type Outcome = { none: true } | { annotation: OutcomeAnnotation } | { unknown: string };

const NONE: Outcome = { none: true };
const BRANCHES_DISAGREE = "its schema gives different meanings in different branches";

/** How a verdict judges a value: pass, fail, or unknown (a value in neither list, or null). */
export function judged(annotation: OutcomeAnnotation & { kind: "verdict" }, value: unknown): "pass" | "fail" | "unknown" {
  if (annotation.pass.some((v) => isDeepStrictEqual(v, value))) return "pass";
  if (annotation.fail.some((v) => isDeepStrictEqual(v, value))) return "fail";
  return "unknown";
}

/** The outcome that applies to the value at `path` inside `value` (the whole output), under `schema`. */
export function outcomeAt(schema: unknown, path: (string | number)[], value: unknown, validator: SchemaValidator): Outcome {
  return new Walk(schema, validator).at(schema, path, value);
}

/** One lookup: the root schema (for local `$ref`), the validator, and the schemas met on the way (each visited once per place). */
class Walk {
  private readonly met = new Map<object, Set<number>>();
  private readonly rooted = new Map<object, object>();

  constructor(
    private readonly root: unknown,
    private readonly validator: SchemaValidator,
  ) {}

  /** The outcome for `rest` of the path inside `here`, the value at this schema's place. */
  at(schema: unknown, rest: (string | number)[], here: unknown): Outcome {
    if (typeof schema !== "object" || schema === null || Array.isArray(schema) || this.seen(schema, rest.length)) return NONE;
    const s = schema as Record<string, unknown>;
    const parts: Outcome[] = [];
    if (rest.length === 0 && s[OUTCOME_KEYWORD] !== undefined) parts.push({ annotation: s[OUTCOME_KEYWORD] as OutcomeAnnotation });
    if (rest.length > 0) parts.push(this.at(child(s, rest[0]!), rest.slice(1), step(here, rest[0]!)));
    if (typeof s.$ref === "string") parts.push(this.reference(s.$ref, rest, here));
    if (Array.isArray(s.allOf)) parts.push(...s.allOf.map((branch) => this.at(branch, rest, here)));
    for (const key of ["anyOf", "oneOf"]) if (Array.isArray(s[key])) parts.push(this.matching(s[key] as unknown[], rest, here));
    return together(parts);
  }

  private seen(schema: object, depth: number): boolean {
    const depths = this.met.get(schema) ?? new Set<number>();
    this.met.set(schema, depths);
    if (depths.has(depth)) return true;
    depths.add(depth);
    return false;
  }

  private reference(ref: string, rest: (string | number)[], here: unknown): Outcome {
    if (!ref.startsWith("#")) return { unknown: "its schema refers to another file" };
    const target = atPointer(this.root, decodeURIComponent(ref.slice(1)));
    return target === undefined ? { unknown: `its schema refers to ${ref}, which is not there` } : this.at(target, rest, here);
  }

  /** Under anyOf or oneOf: the branches `here` matches must agree. */
  private matching(branches: unknown[], rest: (string | number)[], here: unknown): Outcome {
    const answers = branches.filter((b) => this.matches(b, here)).map((b) => this.at(b, rest, here));
    if (answers.length === 0) return NONE;
    return answers.every((a) => isDeepStrictEqual(a, answers[0])) ? answers[0]! : { unknown: BRANCHES_DISAGREE };
  }

  private matches(branch: unknown, here: unknown): boolean {
    if (typeof branch === "boolean") return branch;
    if (typeof branch !== "object" || branch === null) return false;
    try {
      return this.validator.check(this.withRootDefinitions(branch), here).ok;
    } catch {
      return false;
    }
  }

  /** A branch compiled on its own, with the root's definitions beside it so its local references resolve. */
  private withRootDefinitions(branch: object): object {
    const known = this.rooted.get(branch);
    if (known) return known;
    const root = (typeof this.root === "object" && this.root !== null ? this.root : {}) as Record<string, unknown>;
    const definitions = Object.fromEntries(["$defs", "definitions"].flatMap((k) => (root[k] === undefined ? [] : [[k, root[k]]])));
    const compiled = { ...definitions, ...branch };
    this.rooted.set(branch, compiled);
    return compiled;
  }
}

/** The subschema for one step of a path: an object key or an array index. */
function child(schema: Record<string, unknown>, key: string | number): unknown {
  if (typeof key === "number") {
    const prefix = schema.prefixItems;
    return Array.isArray(prefix) && key < prefix.length ? prefix[key] : schema.items;
  }
  const properties = schema.properties as Record<string, unknown> | undefined;
  return properties !== undefined && Object.hasOwn(properties, key) ? properties[key] : schema.additionalProperties;
}

function step(value: unknown, key: string | number): unknown {
  return typeof value === "object" && value !== null ? (value as Record<string | number, unknown>)[key] : undefined;
}

/** Answers that all apply to one value: no annotation is neutral; unknown wins; two different annotations are unknown. */
function together(parts: Outcome[]): Outcome {
  const found = parts.filter((p) => !("none" in p));
  if (found.length === 0) return NONE;
  const unknown = found.find((p) => "unknown" in p);
  if (unknown) return unknown;
  return found.every((p) => isDeepStrictEqual(p, found[0])) ? found[0]! : { unknown: BRANCHES_DISAGREE };
}

/** An annotated value inside an output: its path, the value, and what applies to it. */
export interface AnnotatedValue {
  path: (string | number)[];
  value: unknown;
  outcome: { annotation: OutcomeAnnotation } | { unknown: string };
}

/** Every value inside `value` (an output) that an annotation, or an unknown standing, applies to, in document order. */
export function annotatedValues(schema: unknown, value: unknown, validator: SchemaValidator): AnnotatedValue[] {
  const found: AnnotatedValue[] = [];
  const visit = (here: unknown, path: (string | number)[]) => {
    if (path.length > 0) {
      const outcome = outcomeAt(schema, path, value, validator);
      if (!("none" in outcome)) found.push({ path, value: here, outcome });
    }
    if (Array.isArray(here)) here.forEach((v, i) => visit(v, [...path, i]));
    else if (typeof here === "object" && here !== null) for (const [k, v] of Object.entries(here)) visit(v, [...path, k]);
  };
  visit(value, []);
  return found;
}
