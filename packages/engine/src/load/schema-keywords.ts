/**
 * Finding keywords in a user's JSON Schema that the schema language does not
 * define. They are allowed (JSON Schema ignores annotations it does not know),
 * so a misspelling such as `requird` silently loosens a schema; `pelagus
 * review` lists each one as a loose point. The one PELAGUS annotation,
 * `x-pelagus-outcome`, is known (its form is checked in `outcome-annotation.ts`).
 * Also the one list of where a schema holds subschemas, for every walk of a
 * user's schema.
 */
import { pointer } from "../json-pointer.js";

const KNOWN = new Set([
  "$schema", "$id", "$anchor", "$dynamicAnchor", "$ref", "$dynamicRef", "$defs", "$comment", "$vocabulary",
  "type", "enum", "const", "multipleOf", "maximum", "exclusiveMaximum", "minimum", "exclusiveMinimum",
  "maxLength", "minLength", "pattern", "format", "contentEncoding", "contentMediaType", "contentSchema",
  "items", "prefixItems", "additionalItems", "unevaluatedItems", "contains", "maxContains", "minContains", "maxItems", "minItems", "uniqueItems",
  "properties", "patternProperties", "additionalProperties", "unevaluatedProperties", "propertyNames",
  "required", "dependentRequired", "dependentSchemas", "maxProperties", "minProperties",
  "allOf", "anyOf", "oneOf", "not", "if", "then", "else",
  "title", "description", "default", "examples", "deprecated", "readOnly", "writeOnly",
  // Earlier drafts, still common in the wild.
  "definitions", "dependencies",
  // PELAGUS annotations.
  "x-pelagus-outcome",
]);

/** Keywords whose value is a map of names to schemas. */
const SCHEMA_MAPS = ["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"];
/** Keywords whose value is a schema, or a list of schemas. */
const SUBSCHEMAS = [
  "items", "prefixItems", "additionalItems", "unevaluatedItems", "contains", "additionalProperties", "unevaluatedProperties",
  "propertyNames", "contentSchema", "not", "if", "then", "else", "allOf", "anyOf", "oneOf",
];

/** JSON pointers of every unknown keyword in `schema`, in key order. */
export function unknownKeywords(schema: unknown, at = ""): string[] {
  if (!isObject(schema)) return [];
  return Object.entries(schema).flatMap(([key, value]) =>
    KNOWN.has(key) ? subschemasUnder(key, value, at).flatMap(([sub, where]) => unknownKeywords(sub, where)) : [pointer(at, key)],
  );
}

/** The subschemas directly inside a schema object, with their places, in key order. */
export function subschemas(schema: object, at: string): [sub: unknown, at: string][] {
  return Object.entries(schema).flatMap(([key, value]) => subschemasUnder(key, value, at));
}

/** The subschemas a keyword holds: none, one, a list, or a map of names to schemas. */
function subschemasUnder(key: string, value: unknown, at: string): [unknown, string][] {
  if (SCHEMA_MAPS.includes(key)) return isObject(value) ? Object.entries(value).map(([name, sub]) => [sub, pointer(at, key, name)]) : [];
  if (!SUBSCHEMAS.includes(key)) return [];
  return Array.isArray(value) ? value.map((sub, i) => [sub, pointer(at, key, i)]) : [[value, pointer(at, key)]];
}

function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
