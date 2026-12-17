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

/** A value field in either form: `{ field: value }` or `{ field_stored: { digest, bytes } }`. */
export type ValueField<F extends string> = Partial<Record<F, unknown> & Record<`${F}_stored`, StoredValue>>;

/** `{ [field]: value }`, or `{ [field_stored]: { digest, bytes } }` after storing the value. */
export function inlineOrStored<F extends string>(field: F, value: unknown, store: ContentStore): ValueField<F> {
  const text = Buffer.from(canonicalJson(value));
  // TypeScript cannot type an object built with a computed key; the two shapes are the two forms of ValueField.
  if (text.length <= INLINE_LIMIT) return { [field]: value } as ValueField<F>;
  const stored: StoredValue = { digest: store.putBytes(text).digest, bytes: text.length };
  return { [`${field}_stored`]: stored } as ValueField<F>;
}

/** A copy of an entry part whose `value` is written by the one rule; a part without a value is returned as it is. */
export function withValueField<P extends { value?: unknown }>(part: P, store: ContentStore): Omit<P, "value"> & ValueField<"value"> {
  const { value, ...rest } = part;
  return value === undefined ? rest : { ...rest, ...inlineOrStored("value", value, store) };
}

/** The value of `field` in an entry part, inline or stored; undefined when it has neither. */
export function valueOf(holder: object, field: string, store: ContentStore): unknown {
  if (Object.hasOwn(holder, field)) return (holder as Record<string, unknown>)[field];
  const stored = (holder as Record<string, StoredValue | undefined>)[`${field}_stored`];
  return stored === undefined ? undefined : store.readJson(stored.digest);
}

/** The inverse of `withValueField`: an entry part with its `value` read back, whichever form it was written in. */
export function withResolvedValue<P extends { value?: unknown; value_stored?: StoredValue }>(part: P, store: ContentStore): Omit<P, "value" | "value_stored"> & { value?: unknown } {
  const { value: _inline, value_stored: _stored, ...rest } = part;
  const value = valueOf(part, "value", store);
  return value === undefined ? rest : { ...rest, value };
}
