/**
 * Static compatibility between what a producer may output and what a
 * hyperedge accepts. The answer has three values. `cannot` is claimed only
 * when it follows from the two schemas: a required property that a closed
 * producer schema does not have, or two declared types that share no value.
 * A schema that uses any keyword this check does not follow (one that can add
 * properties, such as patternProperties, or one that combines schemas, such
 * as allOf) makes the answer `unknown`. Everything else is `fits` or
 * `unknown`; the check at run time stays the authority. General schema
 * containment is not decided here on purpose.
 */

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
  if (JSON.stringify(producer) === JSON.stringify(consumer) || isEmpty(consumer)) return FITS;
  const p = producer as Shape;
  const c = consumer as Shape;
  if (isComposite(p) || isComposite(c)) return UNKNOWN;
  const types = disjointTypes(p, c);
  if (types) return { verdict: "cannot", reason: `${where(path)}is ${types.producer}, but ${types.consumer} is needed` };
  if (closedObject(p)) {
    const missing = (c.required ?? []).find((name) => !own(p.properties, name));
    if (missing) return { verdict: "cannot", reason: `required property '${path ? `${path}.` : ""}${missing}' is not in the closed output schema` };
  }
  for (const [name, sub] of Object.entries(c.properties ?? {})) {
    const produced = own(p.properties, name) ? p.properties![name] : undefined;
    if (!isObject(produced) || !isObject(sub)) continue;
    const inner = compat(produced, sub, path ? `${path}.${name}` : name);
    if (inner.verdict === "cannot") return inner;
  }
  return UNKNOWN;
}

/** The part of `schema` that describes the value at a dotted `path`, when that can be told. */
export function subSchema(schema: object, path: string): { found: object } | { absent: true } | { unknown: true } {
  let current = schema as Shape;
  for (const key of path.split(".")) {
    if (isComposite(current) || isEmpty(current)) return { unknown: true };
    const next = own(current.properties, key) ? current.properties![key] : undefined;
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

function own(properties: Record<string, unknown> | undefined, name: string): boolean {
  return properties !== undefined && Object.hasOwn(properties, name);
}
