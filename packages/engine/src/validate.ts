/**
 * JSON Schema validation. Each load creates its own validator, and the run
 * uses the validator of the team it runs, so two loads in one process never
 * share compiled schemas (a schema with an `$id` can be compiled once per
 * validator only).
 */
import { Ajv2020, type ErrorObject, type ValidateFunction } from "ajv/dist/2020.js";

export interface ValidationResult {
  ok: boolean;
  /** One readable line per problem, e.g. "/score: must have required property 'score'". */
  errors: string[];
}

export interface SchemaValidator {
  /** Validates `data`; errors as readable lines. */
  check(schema: object, data: unknown): ValidationResult;
  /** The raw errors, for callers that explain them in their own words. */
  errors(schema: object, data: unknown): ErrorObject[];
}

export function createValidator(): SchemaValidator {
  // `verbose` keeps the failing schema and data on each error, which the loader
  // needs to explain union failures by the branch the author meant.
  const ajv = new Ajv2020({ allErrors: true, strict: false, validateFormats: false, verbose: true });
  const compiled = new WeakMap<object, ValidateFunction>();
  const errors = (schema: object, data: unknown): ErrorObject[] => {
    let fn = compiled.get(schema);
    if (!fn) {
      fn = ajv.compile(schema);
      compiled.set(schema, fn);
    }
    return fn(data) ? [] : [...(fn.errors ?? [])];
  };
  return {
    errors,
    check(schema, data) {
      const found = errors(schema, data);
      return { ok: found.length === 0, errors: found.map((e) => `${e.instancePath || "/"}: ${e.message ?? "is invalid"}`) };
    },
  };
}
