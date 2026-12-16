/**
 * The one rule for a stored value, everywhere in the journal: a JSON value
 * whose canonical encoding is over 1024 bytes is stored once, and the entry
 * field `<field>` is written `<field>_stored: { digest, bytes }` instead. A
 * value of 1024 bytes or less stays inline. The resolver reads both forms.
 */
import type { StoredValue } from "@pelagus/spec";
import type { ContentStore } from "../content/store.js";
import { canonicalJson } from "../digest.js";

/** Values whose canonical encoding is longer than this many bytes are stored. */
export const INLINE_LIMIT = 1024;

/** `{ [field]: value }`, or `{ [field_stored]: { digest, bytes } }` after storing the value. */
export function inlineOrStored(field: string, value: unknown, store: ContentStore): Record<string, unknown> {
  const text = Buffer.from(canonicalJson(value));
  if (text.length <= INLINE_LIMIT) return { [field]: value };
  const stored: StoredValue = { digest: store.putBytes(text).digest, bytes: text.length };
  return { [`${field}_stored`]: stored };
}

/** The value of `field` in an entry part, inline or stored; undefined when it has neither. */
export function valueOf(holder: object, field: string, store: ContentStore): unknown {
  if (Object.hasOwn(holder, field)) return (holder as Record<string, unknown>)[field];
  const stored = (holder as Record<string, StoredValue | undefined>)[`${field}_stored`];
  return stored === undefined ? undefined : store.readJson(stored.digest);
}
