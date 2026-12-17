/**
 * Reading JSON written by a node (its output or its result file, or a stage
 * program's file) within a size bound and without silent loss. Plain
 * JSON.parse rounds an integer it cannot hold exactly (9007199254740993
 * becomes 9007199254740992), so the node's answer would be recorded changed.
 * Here such an integer is reported with its place and its text, and the node
 * is told to send it as a string.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename } from "node:path";
import { pointer } from "./json-pointer.js";

/** Why node JSON cannot be used: not JSON at all, a number it cannot hold exactly, or over the size bound. */
export type NodeJsonCause = "syntax" | "exactness" | "size";

export type NodeJson = { ok: true; value: unknown } | { ok: false; problem: string; cause: NodeJsonCause };

/** A node JSON file: absent, or read (with a problem when it cannot be used). */
export type NodeJsonFile = { present: false } | ({ present: true } & NodeJson);

/** Node JSON files are bounded; larger content is written under files/ and handed on with `$file`. */
export const MAX_NODE_JSON_BYTES = 4 * 1024 * 1024;

/** Reads a JSON file a node wrote: within the size bound, and without silent loss. */
export function readNodeJsonFile(file: string): NodeJsonFile {
  if (!existsSync(file)) return { present: false };
  const size = statSync(file).size;
  if (size > MAX_NODE_JSON_BYTES) {
    return {
      present: true,
      ok: false,
      cause: "size",
      problem: `${basename(file)} is ${size} bytes, over the 4 MiB bound for node JSON; write large content under files/ and return it as {"$file": "<path>"}`,
    };
  }
  return { present: true, ...parseNodeJson(readFileSync(file, "utf8")) };
}

/** An integer literal whose value JavaScript cannot hold exactly; replaced after parsing by its place. */
class UnsafeInteger {
  constructor(readonly text: string) {}
}

const INTEGER_LITERAL = /^-?(0|[1-9][0-9]*)$/;

/** Parses node JSON; an integer literal that is not a safe integer is a problem naming its JSON pointer. */
export function parseNodeJson(text: string): NodeJson {
  let value: unknown;
  try {
    value = JSON.parse(text, (_key: string, parsed: unknown, context?: { source?: string }) => {
      const source = context?.source;
      if (typeof parsed === "number" && source !== undefined && INTEGER_LITERAL.test(source) && !Number.isSafeInteger(parsed)) return new UnsafeInteger(source);
      return parsed;
    });
  } catch (err) {
    return { ok: false, cause: "syntax", problem: `not JSON: ${(err as Error).message}` };
  }
  const unsafe = findUnsafe(value, "");
  if (!unsafe) return { ok: true, value };
  return {
    ok: false,
    cause: "exactness",
    problem: `the integer at ${unsafe.at || "/"} is ${unsafe.text}, which this engine cannot hold exactly; send it as a string`,
  };
}

function findUnsafe(value: unknown, at: string): { at: string; text: string } | undefined {
  if (value instanceof UnsafeInteger) return { at, text: value.text };
  if (typeof value !== "object" || value === null) return undefined;
  const entries = Array.isArray(value) ? value.map((v, i) => [String(i), v] as const) : Object.entries(value);
  for (const [key, child] of entries) {
    const found = findUnsafe(child, pointer(at, key));
    if (found) return found;
  }
  return undefined;
}
