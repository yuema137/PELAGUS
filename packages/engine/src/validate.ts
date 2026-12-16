/** JSON Schema validation for manifests, node inputs and node outputs. */
import { Ajv2020, type ErrorObject, type ValidateFunction } from "ajv/dist/2020.js";

// `verbose` keeps the failing schema and data on each error, which the loader
// needs to explain union failures by the branch the author meant.
const ajv = new Ajv2020({ allErrors: true, strict: false, validateFormats: false, verbose: true });
const cache = new WeakMap<object, ValidateFunction>();

export interface ValidationResult {
  ok: boolean;
  /** One readable line per problem, e.g. "/score: must have required property 'score'". */
  errors: string[];
}

export function validate(schema: object, data: unknown): ValidationResult {
  const errors = schemaErrors(schema, data);
  return { ok: errors.length === 0, errors: formatErrors(errors) };
}

/** The raw validation errors, for callers that explain them in their own words. */
export function schemaErrors(schema: object, data: unknown): ErrorObject[] {
  let fn = cache.get(schema);
  if (!fn) {
    fn = ajv.compile(schema);
    cache.set(schema, fn);
  }
  return fn(data) ? [] : [...(fn.errors ?? [])];
}

function formatErrors(errors: ErrorObject[]): string[] {
  return errors.map((e) => `${e.instancePath || "/"}: ${e.message ?? "is invalid"}`);
}
