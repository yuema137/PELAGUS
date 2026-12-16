/**
 * How a value or a file becomes a digest: the one owner of canonical JSON
 * (RFC 8785, the JSON Canonicalization Scheme) and of the `sha256:<hex>` form.
 *
 * Canonical JSON: object keys sorted by UTF-16 code units, numbers as
 * ECMAScript prints them, strings escaped as JSON.stringify does, no
 * whitespace, UTF-8. A value that has no canonical form is an error that
 * names its JSON pointer, never a silent change: a non-finite number, a
 * string with a lone surrogate, `undefined`, or anything that is not plain
 * JSON data.
 */
import { createHash, type Hash } from "node:crypto";
import { closeSync, openSync, readSync } from "node:fs";

/** A value that cannot be written canonically; `pointer` says where in the value. */
export class EncodingError extends Error {
  override name = "EncodingError";
  constructor(
    readonly pointer: string,
    readonly problem: string,
  ) {
    super(`the value at ${pointer || "/"} ${problem}`);
  }
}

/** The RFC 8785 encoding of `value`. Throws EncodingError naming the place of a value that has none. */
export function canonicalJson(value: unknown): string {
  return encode(value, "");
}

/** `sha256:<hex>` of the canonical encoding of `value`. */
export function digestOfJson(value: unknown): string {
  return digestOfBytes(canonicalJson(value));
}

/** `sha256:<hex>` of bytes (a string is taken as UTF-8). */
export function digestOfBytes(bytes: string | Uint8Array): string {
  return formatDigest(createHash("sha256").update(bytes));
}

const CHUNK = 1024 * 1024;

/** `sha256:<hex>` of a file's content, read in 1 MiB chunks. */
export function digestOfFile(file: string): string {
  const hash = createHash("sha256");
  const buffer = Buffer.alloc(CHUNK);
  const fd = openSync(file, "r");
  try {
    for (let read = readSync(fd, buffer, 0, CHUNK, null); read > 0; read = readSync(fd, buffer, 0, CHUNK, null)) {
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    closeSync(fd);
  }
  return formatDigest(hash);
}

/** The form of every digest PELAGUS writes. */
export const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;

/** The 64 hex characters of a digest, as used in store file names. */
export function digestHex(digest: string): string {
  if (!DIGEST_PATTERN.test(digest)) throw new Error(`'${digest}' is not a digest of the form sha256:<64 hex>`);
  return digest.slice("sha256:".length);
}

function formatDigest(hash: Hash): string {
  return `sha256:${hash.digest("hex")}`;
}

function encode(value: unknown, pointer: string): string {
  if (value === null || typeof value === "boolean") return String(value);
  if (typeof value === "number") return encodeNumber(value, pointer);
  if (typeof value === "string") return encodeString(value, pointer);
  if (Array.isArray(value)) return `[${value.map((item, i) => encode(item, `${pointer}/${i}`)).join(",")}]`;
  if (isPlainObject(value)) return encodeObject(value, pointer);
  throw new EncodingError(pointer, `is ${describe(value)}, which is not JSON`);
}

function encodeNumber(value: number, pointer: string): string {
  if (!Number.isFinite(value)) throw new EncodingError(pointer, `is ${value}, which JSON cannot represent`);
  // ECMAScript's Number-to-string is the number form RFC 8785 requires; -0 prints as 0.
  return JSON.stringify(value);
}

/** A lone surrogate: in `u` mode a paired one is part of one code point and does not match. */
const LONE_SURROGATE = /\p{Cs}/u;

function encodeString(value: string, pointer: string): string {
  if (LONE_SURROGATE.test(value)) throw new EncodingError(pointer, "is a string with a lone surrogate, which has no UTF-8 form");
  return JSON.stringify(value);
}

function encodeObject(value: Record<string, unknown>, pointer: string): string {
  // The default sort compares UTF-16 code units, which is the order RFC 8785 requires.
  const keys = Object.keys(value).sort();
  const members = keys.map((key) => {
    const at = `${pointer}/${escapePointer(key)}`;
    return `${encodeString(key, at)}:${encode(value[key], at)}`;
  });
  return `{${members.join(",")}}`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function describe(value: unknown): string {
  if (value === undefined) return "undefined";
  if (typeof value === "object") return `an object of type ${value?.constructor?.name ?? "unknown"}`;
  return `a ${typeof value}`;
}

/** JSON pointer escaping of one key (RFC 6901). */
export function escapePointer(key: string): string {
  return key.replaceAll("~", "~0").replaceAll("/", "~1");
}
