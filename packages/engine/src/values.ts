/** Reading and setting values by dotted path. */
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

/**
 * `value` with the field at each dotted path replaced by its given value
 * (paths in sorted order). A path's last field may be new; a field on the
 * way to it must exist and hold an object, and is never created: otherwise
 * `missing` names the first part that does not ("study", or "study.inner").
 */
export function withFieldsSet(value: unknown, set: Record<string, unknown>): { ok: true; value: unknown } | { ok: false; path: string; missing: string } {
  const copy = structuredClone(value);
  for (const path of Object.keys(set).sort()) {
    const parts = path.split(".");
    let holder: unknown = copy;
    for (let i = 0; i < parts.length - 1; i++) {
      holder = isObject(holder) && Object.hasOwn(holder, parts[i]!) ? holder[parts[i]!] : undefined;
      if (!isObject(holder)) return { ok: false, path, missing: parts.slice(0, i + 1).join(".") };
    }
    if (!isObject(holder)) return { ok: false, path, missing: "" };
    holder[parts.at(-1)!] = set[path];
  }
  return { ok: true, value: copy };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
