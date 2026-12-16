/** Reading values by dotted path, and finding the tail a stage names. */
import type { CanonicalEndpoint, CanonicalHyperedge } from "@pelagus/spec";

export type Lookup = { found: true; value: unknown } | { found: false };

/** The value at a dotted path, e.g. `metrics.score`, or not found. */
export function valueAt(value: unknown, path: string): Lookup {
  let current = value;
  for (const key of path.split(".")) {
    if (typeof current !== "object" || current === null || Array.isArray(current) || !(key in current)) return { found: false };
    current = (current as Record<string, unknown>)[key];
  }
  return { found: true, value: current };
}

/** The tail a stage means by `name`: the tail with that role, else the tail of that instance without a role. */
export function tailNamed(hyperedge: CanonicalHyperedge, name: string): CanonicalEndpoint | undefined {
  return hyperedge.from.find((t) => t.role === name) ?? hyperedge.from.find((t) => t.instance === name && !t.role);
}
