/**
 * Reading JSON written by a node (its output or its result file) without
 * silent loss. Plain JSON.parse rounds an integer it cannot hold exactly
 * (9007199254740993 becomes 9007199254740992), so the node's answer would be
 * recorded changed. Here such an integer is reported with its place and its
 * text, and the node is told to send it as a string.
 */
import { escapePointer } from "./digest.js";

export type NodeJson = { ok: true; value: unknown } | { ok: false; problem: string };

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
    return { ok: false, problem: `not JSON: ${(err as Error).message}` };
  }
  const unsafe = findUnsafe(value, "");
  if (!unsafe) return { ok: true, value };
  return {
    ok: false,
    problem: `the integer at ${unsafe.pointer || "/"} is ${unsafe.text}, which this engine cannot hold exactly; send it as a string`,
  };
}

function findUnsafe(value: unknown, pointer: string): { pointer: string; text: string } | undefined {
  if (value instanceof UnsafeInteger) return { pointer, text: value.text };
  if (typeof value !== "object" || value === null) return undefined;
  const entries = Array.isArray(value) ? value.map((v, i) => [String(i), v] as const) : Object.entries(value);
  for (const [key, child] of entries) {
    const found = findUnsafe(child, `${pointer}/${escapePointer(key)}`);
    if (found) return found;
  }
  return undefined;
}
