/**
 * The `field` relation: what a hand-off's delivered value is made of, by
 * rule of its stage kinds, read from the hyperedge definition the firing ran
 * under. `pass` and `rank` keep each item's value whole as a unit; `collect`
 * puts item k at `/items/k`; `map` takes each field from its named tail and
 * path; `single` hands the one unit on, `replicate` hands it to every head
 * with the head's `with` fields added, `per-item` hands unit k to head k. A
 * stage program's mapping is not recorded: only the items its unit came from.
 */
import type { CanonicalCombine, CanonicalDistribute, CanonicalHyperedge, FiringEntry } from "@pelagus/spec";

/** What a delivered value is made of. Items are indices into the firing's items. */
export type Derivation =
  | { kind: "whole"; item: number; rule: string }
  | { kind: "replicated"; item: number; added: Record<string, unknown>; rule: string }
  | { kind: "collected"; items: number[]; rule: string }
  | { kind: "mapped"; fields: { field: string; item: number; path?: string }[]; rule: string }
  | { kind: "not-recorded"; items: number[]; note: string };

type CombineRule = (unit: number[], definition: CanonicalHyperedge, firing: FiringEntry) => Derivation;
type Kind<U> = U extends { kind: infer K } ? K & string : never;

/** How each combine kind makes a unit from its items. */
export const COMBINE_FIELDS: Record<Kind<CanonicalCombine>, CombineRule> = {
  pass: (unit) => ({ kind: "whole", item: unit[0]!, rule: "pass" }),
  rank: (unit) => ({ kind: "whole", item: unit[0]!, rule: "rank" }),
  collect: (unit) => ({ kind: "collected", items: unit, rule: "collect puts item k at /items/k" }),
  map: (unit, definition, firing) => ({ kind: "mapped", fields: mapped(definition, firing, unit), rule: "map takes each field from its named tail" }),
  program: (unit) => ({ kind: "not-recorded", items: unit, note: notRecorded(unit) }),
};

/** Which unit each distribute kind hands to a head: the one selected unit, or for `per-item` the unit at the head's position; a program's is not recorded. */
export const DISTRIBUTE_UNIT: Record<Kind<CanonicalDistribute>, (firing: FiringEntry, definition: CanonicalHyperedge, head: string) => number | undefined> = {
  single: (firing) => firing.selection?.[0],
  replicate: (firing) => firing.selection?.[0],
  "per-item": (firing, definition, head) => firing.selection?.[definition.to.findIndex((t) => t.instance === head)],
  program: () => undefined,
};

function notRecorded(items: number[]): string {
  return `the unit came from items ${items.join(", ")}; how its fields map is not recorded`;
}

/** The fields of a `map` unit, each from its tail's item. */
function mapped(definition: CanonicalHyperedge, firing: FiringEntry, unit: number[]): { field: string; item: number; path?: string }[] {
  if (definition.combine.kind !== "map") return [];
  return Object.entries(definition.combine.fields).map(([field, source]) => {
    const instance = definition.from[source.tail]?.instance;
    const item = firing.items.find((i) => i.instance === instance && unit.includes(i.index))?.index ?? -1;
    return { field, item, ...(source.path ? { path: source.path } : {}) };
  });
}

/** What the value a firing delivered to `head` is made of, or undefined when it delivered nothing there. */
export function derivationOf(firing: FiringEntry, definition: CanonicalHyperedge, head: string): Derivation | undefined {
  const delivered = firing.deliveries.find((d) => d.head === head && d.status === "delivered");
  if (!delivered) return undefined;
  const units = firing.combine?.units ?? [];
  const at = DISTRIBUTE_UNIT[definition.distribute.kind](firing, definition, head);
  const unit = at === undefined ? undefined : units[at];
  if (!unit || definition.select.kind === "program") {
    const items = unit?.sources ?? firing.items.map((i) => i.index);
    return { kind: "not-recorded", items, note: notRecorded(items) };
  }
  const made = COMBINE_FIELDS[definition.combine.kind](unit.sources, definition, firing);
  if (made.kind !== "whole") return made;
  const added: Record<string, unknown> = definition.distribute.kind === "replicate" ? { ...definition.distribute.with[head] } : {};
  const rule = `${definition.combine.kind} and ${definition.distribute.kind} keep a value whole`;
  return Object.keys(added).length > 0 ? { kind: "replicated", item: made.item, added, rule } : { ...made, rule };
}
