/** Reading values by dotted path. */
export type Lookup = { found: true; value: unknown } | { found: false };

/** The value at a dotted path, e.g. `metrics.score`, or not found. */
export function valueAt(value: unknown, path: string): Lookup {
  let current = value;
  for (const key of path.split(".")) {
    // Own properties only, so a path such as `constructor` never resolves to something inherited.
    if (typeof current !== "object" || current === null || Array.isArray(current) || !Object.hasOwn(current, key)) return { found: false };
    current = (current as Record<string, unknown>)[key];
  }
  return { found: true, value: current };
}
