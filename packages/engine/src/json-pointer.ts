/** JSON pointers (RFC 6901), the one way PELAGUS names a place inside a JSON value or a manifest. */

/** Appends keys to a JSON pointer, escaping `~` and `/` as RFC 6901 requires. */
export function pointer(base: string, ...keys: (string | number)[]): string {
  return keys.reduce<string>((at, k) => `${at}/${String(k).replaceAll("~", "~0").replaceAll("/", "~1")}`, base);
}
