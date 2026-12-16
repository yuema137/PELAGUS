/**
 * Admit: decides, per present item, whether it may be built on. A rejected
 * item stays in the record with its value and reasons; it is filtered out and
 * never blocks the firing.
 */
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { type Admission, type CanonicalHyperedge, type Item, type Predicate, type Validator, Verdict } from "@pelagus/spec";
import { valueAt } from "../values.js";
import { combineKind } from "./combine.js";
import { readStageFile, runToCleanExit } from "./stage-program.js";
import type { StageContext } from "./types.js";

/**
 * Checks, in order: the accepts schemas, the predicates, what the combine kind
 * needs of each value (a number to rank by, for example), then the validators.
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
  const forCombine = combineKind(hyperedge.combine).admission?.(hyperedge.combine, item.value);
  if (forCombine) reasons.push(forCombine);
  for (const predicate of hyperedge.admit.predicates) {
    const failed = checkPredicate(item.value, predicate);
    if (failed) reasons.push(failed);
  }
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

/**
 * Runs one validator on one item. The item, as recorded, is in the file named
 * by PELAGUS_ITEM (and PELAGUS_ARTIFACT, as earlier validators read it). Exit 0
 * without a verdict accepts; a verdict `{ accept: false, reasons }` rejects;
 * anything else throws a StageError.
 */
async function runValidator(validator: Validator, item: Item, context: StageContext): Promise<string[]> {
  const name = `validator ${validator.id}`;
  const work = await runToCleanExit(`${name} item ${item.index}`, validator.command, validator.wall_seconds!, (w) => {
    const itemFile = join(w, "item.json");
    writeFileSync(itemFile, JSON.stringify(item, null, 2) + "\n");
    return { PELAGUS_ITEM: itemFile, PELAGUS_ARTIFACT: itemFile, PELAGUS_VERDICT: join(w, "verdict.json") };
  }, context);
  const verdictFile = join(work, "verdict.json");
  if (!existsSync(verdictFile)) return [];
  const verdict = readStageFile(name, verdictFile, Verdict, context) as Verdict;
  return verdict.accept ? [] : verdict.reasons.map((r) => `${name}: ${r}`);
}
