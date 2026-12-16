/**
 * Admit: decides, per present item, whether it may be built on. A rejected
 * item stays in the record with its value and reasons; it is filtered out and
 * never blocks the firing.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { type Admission, type CanonicalHyperedge, type Item, type Predicate, type Validator, Verdict } from "@pelagus/spec";
import { valueAt } from "../values.js";
import { combineKind } from "./combine.js";
import { runToCleanExit } from "./stage-program.js";
import { type StageContext, StageError } from "./types.js";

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
 * by PELAGUS_ITEM. The validator must write a verdict to PELAGUS_VERDICT and
 * exit 0: `{ accept: true }` or `{ accept: false, reasons }`. Anything else
 * (no verdict, a malformed one, another exit) throws a StageError, so a
 * validator that does nothing, or writes to the wrong place, admits nothing.
 */
async function runValidator(validator: Validator, item: Item, context: StageContext): Promise<string[]> {
  const name = `validator ${validator.id}`;
  const work = await runToCleanExit(`${name} item ${item.index}`, validator.command, validator.wall_seconds!, (w) => {
    const itemFile = join(w, "item.json");
    writeFileSync(itemFile, JSON.stringify(item, null, 2) + "\n");
    return { PELAGUS_ITEM: itemFile, PELAGUS_VERDICT: join(w, "verdict.json") };
  }, context);
  const verdict = readVerdict(name, join(work, "verdict.json"), context);
  return verdict.accept ? [] : verdict.reasons.map((r) => `${name}: ${r}`);
}

const VERDICT_FORM = '{"accept": true} or {"accept": false, "reasons": ["..."]}';

function readVerdict(name: string, file: string, context: StageContext): Verdict {
  if (!existsSync(file)) throw new StageError(`${name} exited 0 without writing a verdict to PELAGUS_VERDICT; expected ${VERDICT_FORM}`);
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new StageError(`${name} wrote a verdict that is not JSON; expected ${VERDICT_FORM}`);
  }
  if (!context.validator.check(Verdict, value).ok) throw new StageError(`${name} wrote a malformed verdict ${JSON.stringify(value)}; expected ${VERDICT_FORM}`);
  return value as Verdict;
}
