/**
 * Static compatibility between what a producer may output and what a
 * hyperedge accepts. The answer has three values:
 *
 * - `cannot` means: every value the producer schema allows fails the
 *   consumer schema. It is claimed only when that follows from three rules,
 *   each sound on its own:
 *   1. both schemas declare types and the type sets share no value;
 *   2. the producer can only be an object, is closed, does not declare a
 *      property the consumer requires, and so never has it;
 *   3. the producer can only be an object and requires a property, so every
 *      produced value has it, and the producer's schema for that property
 *      `cannot` satisfy the consumer's (applied recursively).
 * - `fits` means: every such value passes (here, only when the schemas are
 *   equal, whatever their key order, or the consumer is empty).
 * - `unknown` is everything else, including any schema that uses a keyword
 *   these rules do not follow (one that can add properties, such as
 *   patternProperties, or one that combines schemas, such as allOf).
 *
 * The check at run time stays the authority. General schema containment is
 * not decided here on purpose.
 */
import { isDeepStrictEqual } from "node:util";

export type Compat = { verdict: "fits" } | { verdict: "unknown" } | { verdict: "cannot"; reason: string };

interface Shape {
  type?: string | string[];
  properties?: Record<string, unknown>;
  required?: string[];
  additionalProperties?: unknown;
}

/** Keywords whose effect this check does not follow: they combine schemas, refer elsewhere, or can admit more properties. */
const NOT_FOLLOWED = [
  "$ref", "$dynamicRef", "allOf", "anyOf", "oneOf", "not", "if", "then", "else",
  "patternProperties", "dependentSchemas", "dependencies", "unevaluatedProperties",
];

const FITS: Compat = { verdict: "fits" };
const UNKNOWN: Compat = { verdict: "unknown" };

/** Can a value valid under `producer` satisfy `consumer`? */
export function compat(producer: object, consumer: object, path = ""): Compat {
  if (isDeepStrictEqual(producer, consumer) || isEmpty(consumer)) return FITS;
  const p = producer as Shape;
  const c = consumer as Shape;
  if (isComposite(p) || isComposite(c)) return UNKNOWN;
  // Rule 1.
  const types = disjointTypes(p, c);
  if (types) return { verdict: "cannot", reason: `${where(path)}is ${types.producer}, but ${types.consumer} is needed` };
  // Rules 2 and 3 speak about properties, so they need every produced value to be an object.
  if (!onlyObjects(p)) return UNKNOWN;
  if (closedObject(p)) {
    const missing = (c.required ?? []).find((name) => propertySchema(p, name) === undefined);
    if (missing) return { verdict: "cannot", reason: `required property '${path ? `${path}.` : ""}${missing}' is not in the closed output schema` };
  }
  for (const name of p.required ?? []) {
    const produced = propertySchema(p, name);
    const needed = propertySchema(c, name);
    if (!isObject(produced) || !isObject(needed)) continue;
    const inner = compat(produced, needed, path ? `${path}.${name}` : name);
    if (inner.verdict === "cannot") return inner;
  }
  return UNKNOWN;
}

/** The schema a schema declares for one of its own properties; never an inherited name such as `constructor`. */
export function propertySchema(schema: object, name: string): unknown {
  const properties = (schema as Shape).properties;
  return properties !== undefined && Object.hasOwn(properties, name) ? properties[name] : undefined;
}

/** The part of `schema` that describes the value at a dotted `path`, when that can be told. */
export function subSchema(schema: object, path: string): { found: object } | { absent: true } | { unknown: true } {
  let current = schema as Shape;
  for (const key of path.split(".")) {
    if (isComposite(current) || isEmpty(current)) return { unknown: true };
    const next = propertySchema(current, key);
    if (isObject(next)) {
      current = next as Shape;
      continue;
    }
    return closedObject(current) ? { absent: true } : { unknown: true };
  }
  return { found: current };
}

function disjointTypes(p: Shape, c: Shape): { producer: string; consumer: string } | undefined {
  const pt = typeList(p);
  const ct = typeList(c);
  if (!pt || !ct) return undefined;
  const overlaps = pt.some((a) => ct.some((b) => a === b || (a === "integer" && b === "number") || (a === "number" && b === "integer")));
  return overlaps ? undefined : { producer: pt.join(" or "), consumer: ct.join(" or ") };
}

function typeList(s: Shape): string[] | undefined {
  if (s.type === undefined) return undefined;
  return Array.isArray(s.type) ? s.type : [s.type];
}

function onlyObjects(s: Shape): boolean {
  const types = typeList(s);
  return types !== undefined && types.length === 1 && types[0] === "object";
}

function closedObject(s: Shape): boolean {
  return s.additionalProperties === false;
}

function isComposite(s: Shape): boolean {
  return NOT_FOLLOWED.some((keyword) => keyword in s);
}

function isEmpty(s: object): boolean {
  return Object.keys(s).filter((k) => !["$schema", "title", "description", "$id"].includes(k)).length === 0;
}

function isObject(v: unknown): v is object {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function where(path: string): string {
  return path ? `'${path}' ` : "the output ";
}
