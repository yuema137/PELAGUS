/** JSON pointers (RFC 6901), the one way PELAGUS names a place inside a JSON value or a manifest. */

/** Appends keys to a JSON pointer, escaping `~` and `/` as RFC 6901 requires. */
export function pointer(base: string, ...keys: (string | number)[]): string {
  return keys.reduce<string>((at, k) => `${at}/${String(k).replaceAll("~", "~0").replaceAll("/", "~1")}`, base);
}

/** The value at a JSON pointer inside `root`; undefined when nothing is there. */
export function atPointer(root: unknown, at: string): unknown {
  if (at === "") return root;
  if (!at.startsWith("/")) return undefined;
  let value: unknown = root;
  for (const raw of at.slice(1).split("/")) {
    const key = raw.replaceAll("~1", "/").replaceAll("~0", "~");
    if (typeof value !== "object" || value === null || !Object.hasOwn(value, key)) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}
