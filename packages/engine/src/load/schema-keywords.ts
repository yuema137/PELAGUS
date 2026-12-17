/**
 * Finding keywords in a user's JSON Schema that the schema language does not
 * define. They are allowed (JSON Schema ignores annotations it does not know),
 * so a misspelling such as `requird` silently loosens a schema; `pelagus
 * review` lists each one as a loose point.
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
]);

/** Keywords whose value is a map of names to schemas. */
const SCHEMA_MAPS = ["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"];
/** Keywords whose value is a schema, or a list of schemas. */
const SUBSCHEMAS = [
  "items", "prefixItems", "additionalItems", "unevaluatedItems", "contains", "additionalProperties", "unevaluatedProperties",
  "propertyNames", "contentSchema", "not", "if", "then", "else", "allOf", "anyOf", "oneOf",
];

/** JSON pointers of every unknown keyword in `schema`. */
export function unknownKeywords(schema: unknown, at = ""): string[] {
  if (typeof schema !== "object" || schema === null || Array.isArray(schema)) return [];
  const found: string[] = [];
  for (const [key, value] of Object.entries(schema)) {
    if (!KNOWN.has(key)) found.push(pointer(at, key));
    else if (SCHEMA_MAPS.includes(key) && isObject(value)) {
      for (const [name, sub] of Object.entries(value)) found.push(...unknownKeywords(sub, pointer(at, key, name)));
    } else if (SUBSCHEMAS.includes(key)) {
      const subs = Array.isArray(value) ? value.map((sub, i) => [sub, pointer(at, key, i)] as const) : [[value, pointer(at, key)] as const];
      for (const [sub, where] of subs) found.push(...unknownKeywords(sub, where));
    }
  }
  return found;
}

function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
