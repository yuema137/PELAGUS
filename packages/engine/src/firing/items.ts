/** Items: what each tail contributes to a firing, and whether enough of them are present. */
import type { CanonicalEndpoint, CanonicalHyperedge, Item } from "@pelagus/spec";
import { valueAt } from "../values.js";
import type { Cause, Source } from "./types.js";

/** One item per tail, in declared order. */
export function buildItems(hyperedge: CanonicalHyperedge, sourceOf: (instance: string) => Source): Item[] {
  return hyperedge.from.map((tail, index) => buildItem(tail, index, sourceOf(tail.instance)));
}

/** What the tail at `index` contributes from its source. A field endpoint contributes that field of the source's output. */
export function buildItem(tail: CanonicalEndpoint, index: number, source: Source): Item {
  const item: Item = { index, instance: tail.instance, optional: tail.optional, state: source.state };
  if (tail.field) item.field = tail.field;
  if (tail.role) item.role = tail.role;
  if (source.record) item.record = source.record;
  if (source.failure) item.failure = source.failure;
  if (source.state === "succeeded") {
    const lookup = tail.field ? valueAt(source.value, tail.field) : { found: true as const, value: source.value };
    if (lookup.found) item.value = lookup.value;
  }
  return item;
}

export type RequireCheck = { met: true } | { met: false; reason: string; heads: "blocked" | "skipped"; cause?: Cause };

/**
 * `require`: how many non-optional tails must be present (their source
 * succeeded). When it is not met the hyperedge does not fire. Its heads are
 * blocked, unless every missing tail was itself skipped: a skipped required
 * tail propagates `skipped` (and blocked wins over skipped).
 */
export function checkRequire(hyperedge: CanonicalHyperedge, items: Item[], sourceOf: (instance: string) => Source): RequireCheck {
  const required = items.filter((i) => !i.optional);
  const present = required.filter((i) => i.state === "succeeded").length;
  const rule = hyperedge.admit.require;
  const needed = rule === "all" ? required.length : rule === "any" ? Math.min(1, required.length) : rule;
  if (present >= needed) return { met: true };
  const missing = required.filter((i) => i.state !== "succeeded");
  const names = missing.map((i) => `${i.instance} ${i.state}`).join(", ");
  const blocking = missing.find((i) => i.state !== "skipped");
  const cause = sourceOf((blocking ?? missing[0]!).instance).cause;
  return {
    met: false,
    reason: `require ${rule} is not met: ${present} of ${required.length} required tails present (${names})`,
    heads: blocking ? "blocked" : "skipped",
    ...(cause ? { cause } : {}),
  };
}
