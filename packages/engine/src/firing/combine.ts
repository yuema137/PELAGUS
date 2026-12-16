/**
 * Combine: builds units from the admissible items, in declared order. Ties
 * keep declared order; completion order is never an input.
 */
import { type CanonicalHyperedge, CombineProgramOutput, type CombineResult, type Item, type Unit } from "@pelagus/spec";
import { tailNamed, valueAt } from "../values.js";
import { runStageProgram } from "./stage-program.js";
import { type StageContext, StageError } from "./types.js";

/** The result, and the reason the firing is rejected when combine has nothing to build from. */
export interface Combined {
  result: CombineResult;
  shortfall?: string;
}

export async function combine(hyperedge: CanonicalHyperedge, admissible: Item[], context: StageContext): Promise<Combined> {
  const spec = hyperedge.combine;
  switch (spec.kind) {
    case "pass":
      return { result: { units: admissible.map(unitOf), rejected: [] } };
    case "collect":
      return { result: { units: [{ sources: admissible.map((i) => i.index), value: { items: admissible.map((i) => i.value) } }], rejected: [] } };
    case "map":
      return combineMap(hyperedge, spec.fields, admissible);
    case "rank":
      return combineRank(admissible, spec.field, spec.order);
    case "program": {
      const output = (await runStageProgram("combine", spec, { items: admissible }, CombineProgramOutput, context)) as { units: Unit[] };
      const all = admissible.map((i) => i.index);
      return { result: { units: output.units.map((u) => ({ sources: u.sources ?? all, value: u.value })), rejected: [] } };
    }
  }
}

function unitOf(item: Item): Unit {
  return { sources: [item.index], value: item.value };
}

/**
 * One unit assembled field by field. A field names a tail (or role) and
 * optionally a path in its value. A named tail that is not admissible leaves
 * nothing to build, so the firing is rejected; a path that does not resolve in
 * an admissible value is an error and fails the firing.
 */
function combineMap(hyperedge: CanonicalHyperedge, fields: Record<string, string>, admissible: Item[]): Combined {
  const value: Record<string, unknown> = {};
  const sources = new Set<number>();
  for (const [field, ref] of Object.entries(fields)) {
    const [name, ...path] = ref.split(".");
    const tail = tailNamed(hyperedge, name!)!;
    const item = admissible.find((i) => hyperedge.from[i.index] === tail);
    if (!item) return { result: { units: [], rejected: [] }, shortfall: `map needs '${name}', which is not admissible` };
    const lookup = path.length > 0 ? valueAt(item.value, path.join(".")) : { found: true as const, value: item.value };
    if (!lookup.found) throw new StageError(`map: '${ref}' does not resolve in the value of ${item.instance}`);
    value[field] = lookup.value;
    sources.add(item.index);
  }
  return { result: { units: [{ sources: [...sources].sort((a, b) => a - b), value }], rejected: [] } };
}

/** One unit per item, best first by a numeric field. An item without a number there is rejected with the reason. */
function combineRank(admissible: Item[], field: string, order: "min" | "max"): Combined {
  const ranked: { item: Item; value: number }[] = [];
  const rejected: CombineResult["rejected"] = [];
  for (const item of admissible) {
    const lookup = valueAt(item.value, field);
    if (lookup.found && typeof lookup.value === "number" && Number.isFinite(lookup.value)) ranked.push({ item, value: lookup.value });
    else rejected.push({ item: item.index, reason: `rank: '${field}' is ${lookup.found ? `not a number (${JSON.stringify(lookup.value)})` : "missing"}` });
  }
  // Array.prototype.sort is stable, so equal values keep declared order.
  ranked.sort((a, b) => (order === "min" ? a.value - b.value : b.value - a.value));
  const result: CombineResult = {
    units: ranked.map((r) => unitOf(r.item)),
    ranking: ranked.map((r) => ({ item: r.item.index, value: r.value })),
    rejected,
  };
  return ranked.length > 0 ? { result } : { result, shortfall: `rank: no admissible item has a numeric '${field}'` };
}
