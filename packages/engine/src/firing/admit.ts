/**
 * Admit: decides, per present item, whether it may be built on. A rejected
 * item stays in the record with its value and reasons; it is filtered out and
 * never blocks the firing.
 */
import { isDeepStrictEqual } from "node:util";
import type { Admission, CanonicalHyperedge, CanonicalValidator, Item, Predicate } from "@pelagus/spec";
import { valueAt } from "../values.js";
import { combineAdmission } from "./combine.js";
import type { StageContext } from "./types.js";

/**
 * Checks, in order: the accepts schemas, the predicates, and what the combine
 * kind needs of each value (a number to rank by, for example). Every reason
 * from these declared checks is recorded. The validator programs run last,
 * and only on items that passed all of them.
 */
export async function admit(items: Item[], hyperedge: CanonicalHyperedge, accepts: object[], context: StageContext): Promise<Admission[]> {
  const spec = hyperedge.admit;
  const admissions: Admission[] = [];
  for (const item of items) {
    if (item.state !== "succeeded") {
      admissions.push({ item: item.index, admission: "absent", reasons: [`source ${item.state}`] });
      continue;
    }
    const reasons = checkValue(item, hyperedge, accepts, context);
    // Validators run only on items that passed the declared checks, so they can rely on the shape.
    for (const validator of reasons.length === 0 ? spec.validators : []) {
      reasons.push(...(await runValidator(validator, item, context)));
    }
    admissions.push({ item: item.index, admission: reasons.length === 0 ? "admissible" : "rejected", reasons });
  }
  return admissions;
}

function checkValue(item: Item, hyperedge: CanonicalHyperedge, accepts: object[], context: StageContext): string[] {
  if (!("value" in item)) return [`the output of ${item.instance} has no field '${item.field}'`];
  const reasons = accepts.flatMap((schema) => context.validator.check(schema, item.value).errors.map((e) => `accepts: ${e}`));
  for (const predicate of hyperedge.admit.predicates) {
    const failed = checkPredicate(item.value, predicate);
    if (failed) reasons.push(failed);
  }
  const forCombine = combineAdmission(hyperedge.combine, item.value);
  if (forCombine) reasons.push(forCombine);
  return reasons;
}

/** The reason a value fails a predicate, or undefined when it holds. */
export function checkPredicate(value: unknown, predicate: Predicate): string | undefined {
  const { field, op, value: expected } = predicate;
  const label = `predicate ${field} ${op} ${JSON.stringify(expected)}`;
  const lookup = valueAt(value, field);
  if (!lookup.found) return `${label}: field '${field}' is missing`;
  const actual = lookup.value;
  if (op === "eq" || op === "ne") return isDeepStrictEqual(actual, expected) === (op === "eq") ? undefined : `${label}: got ${JSON.stringify(actual)}`;
  if (op === "in") return (expected as unknown[]).some((e) => isDeepStrictEqual(actual, e)) ? undefined : `${label}: got ${JSON.stringify(actual)}`;
  if (typeof actual !== "number" || typeof expected !== "number") return `${label}: ${JSON.stringify(actual)} is not comparable as a number`;
  const holds = { gt: actual > expected, ge: actual >= expected, lt: actual < expected, le: actual <= expected }[op];
  return holds ? undefined : `${label}: got ${actual}`;
}

/** A validator's reasons for rejecting an item, from its verdict (see `ProgramRunner`). */
async function runValidator(validator: CanonicalValidator, item: Item, context: StageContext): Promise<string[]> {
  const verdict = await context.programs.verdict(validator, item);
  return verdict.accept ? [] : verdict.reasons.map((r) => `validator ${validator.id}: ${r}`);
}
