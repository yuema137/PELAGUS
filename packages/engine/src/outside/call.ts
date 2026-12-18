/**
 * Calls and their keys. A call's identity is what decides what a use takes,
 * as the caller gave it: the verb and the target, and for `invoke` the
 * delivery named (`--delivery`), the digest of a supplied input and the
 * fields set (`--set`); for `fire` the digest of a supplied input, the tails
 * named (`--tail`) and those left out (`--without`). The stated reason and
 * who asks are not part of it. The identity is stored as a document, and
 * every entry of the use cites it (`call`), so `verify` can check that it
 * follows from the entry.
 *
 * A key (`--key`) names a use in the caller's own terms: the same key with
 * the same call is the same use (answered from the journal once it is over,
 * continued while it is not); the same key with another call is refused,
 * naming the line and the argument that differs.
 */
import type { FiringEntry, InvocationStarted } from "@pelagus/spec";
import { digestOfJson } from "../digest.js";
import { UseRefused } from "../errors.js";
import { isKind, type Line, type RunModel } from "../journal/model.js";
import { storedJson } from "../read-run.js";

export const CALL_FORMAT = "pelagus-call-identity/1";

/** A call's identity: what decides what its use takes. Optional fields are left out when not given. */
export interface CallIdentity {
  format: typeof CALL_FORMAT;
  verb: "invoke" | "fire";
  target: string;
  /** invoke: the firing id of the delivery named with --delivery. */
  delivery?: string;
  /** The digest of the supplied value's canonical JSON, its `$file`s as the content they name. */
  input?: string;
  /** invoke: the fields set, dotted path to value. */
  set?: Record<string, unknown>;
  /** fire: each tail named with --tail, instance to the invocation path of its use. */
  tails?: Record<string, string>;
  /** fire: the tails left out, sorted. */
  without?: string[];
}

/** The digest of a supplied value, as a call's identity holds it. */
export function suppliedDigest(value: unknown): string {
  return digestOfJson(value);
}

/** The arguments a field of the identity comes from, as a refusal names them. */
const ARGUMENTS: Record<Exclude<keyof CallIdentity, "format">, string> = { verb: "the verb", target: "the target", delivery: "--delivery", input: "--input", set: "--set", tails: "--tail", without: "--without" };

/** An entry of a use, with the identity of the call it was made under. */
export interface Keyed {
  line: Line<InvocationStarted> | Line<FiringEntry>;
  identity: CallIdentity | undefined;
}

/** The use the run recorded under `key` (the last entry that carries it), if any. */
export function keyed(model: RunModel, key: string): Keyed | undefined {
  const line = model.read.lines.findLast((l) => (isKind(l, "invocation_started") || isKind(l, "firing")) && l.entry.key === key) as Keyed["line"] | undefined;
  if (!line) return undefined;
  const call = line.entry.call;
  return { line, identity: call ? (storedJson(model, call) as CallIdentity | undefined) : undefined };
}

/** The argument by which `identity` differs from a recorded call, as a refusal names it; undefined when they are the same call. */
export function differingArgument(recorded: CallIdentity | undefined, identity: CallIdentity): string | undefined {
  const field = (Object.keys(ARGUMENTS) as (keyof typeof ARGUMENTS)[]).find((f) => digestOfJson(recorded?.[f] ?? null) !== digestOfJson(identity[f] ?? null));
  return field && ARGUMENTS[field];
}

/** Refuses when the call recorded under `key` is not `identity`, naming the line and the first argument that differs. */
export function sameCallOrRefuse(key: string, recorded: Keyed, identity: CallIdentity): void {
  const differs = differingArgument(recorded.identity, identity);
  if (differs) throw new UseRefused(`--key ${key} names the use at journal line ${recorded.line.line}, which was another call: ${differs} differs; use another key for another call`);
}
