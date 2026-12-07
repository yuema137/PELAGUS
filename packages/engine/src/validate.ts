/** JSON Schema validation for manifests, node inputs and node outputs. */
import { Ajv2020, type ErrorObject, type ValidateFunction } from "ajv/dist/2020.js";

const ajv = new Ajv2020({ allErrors: true, strict: false, validateFormats: false });
const cache = new WeakMap<object, ValidateFunction>();

export interface ValidationResult {
  ok: boolean;
  /** One readable line per problem, e.g. "/score: must have required property 'score'". */
  errors: string[];
}

export function validate(schema: object, data: unknown): ValidationResult {
  let fn = cache.get(schema);
  if (!fn) {
    fn = ajv.compile(schema);
    cache.set(schema, fn);
  }
  const ok = fn(data) as boolean;
  return { ok, errors: ok ? [] : formatErrors(fn.errors ?? []) };
}

function formatErrors(errors: ErrorObject[]): string[] {
  return errors.map((e) => `${e.instancePath || "/"}: ${e.message ?? "is invalid"}`);
}
