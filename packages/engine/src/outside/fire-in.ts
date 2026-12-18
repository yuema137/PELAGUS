/**
 * `pelagus fire`: one firing of a declared hyperedge of a run driven from
 * outside, through the engine's own stages (`fire.ts`), at the hyperedge's
 * next use path (`@n` from its second firing), under the open root. It does
 * not invoke the heads: each delivery waits until an `invoke` takes it up.
 *
 * Each tail is, unless the caller says otherwise, the latest use of its
 * instance that is over, whoever made it; `--tail <instance>=<path or line>`
 * names another use of it, and `--without <instance>` leaves it out (its
 * item is `skipped`, and the hyperedge's `require` decides). A tail from the
 * team's input takes the value the caller supplies (`--input`), checked
 * against the team's input schema first: one that fails is a `refused` item
 * (`input_invalid`), and the hyperedge does not fire. A firing asked for
 * again with the same key and call is answered from the journal.
 */
import type { CallResult } from "@pelagus/spec";
import { UseRefused } from "../errors.js";
import { nearest } from "../provenance/targets.js";
import { failures } from "../failures.js";
import { fire } from "../firing/fire.js";
import type { Source } from "../firing/types.js";
import { type InstanceOutcome, nextUsePath, ownId } from "../journal/model.js";
import { BOUNDARY, type LoadedHyperedge } from "../model.js";
import { sourceFrom } from "../schedule/states.js";
import { callAnswer, type Subject } from "./answer.js";
import { CALL_FORMAT, type CallIdentity, keyed, sameCallOrRefuse, suppliedDigest } from "./call.js";
import { storedSupplied, suppliedValue } from "./supplied.js";
import { endedRefusal, type HeldRun, isOver, type UseOptions, useRun } from "./use.js";

export interface FireInOptions extends UseOptions {
  /** The team's input, for a hyperedge from it. */
  input?: unknown;
  /** Tails to take from another use than the latest: instance to an invocation path or a journal line. */
  tails?: Record<string, string>;
  /** Tails to leave out. */
  without?: string[];
  /** The caller's name for this firing. */
  key?: string;
  /** Why the caller asks, in its own words. */
  reason?: string;
  /** The directory `$file` paths in a supplied value are relative to. */
  files?: string;
}

export async function fireIn(runDir: string, hyperedge: string, options: FireInOptions = {}): Promise<CallResult> {
  let before = 0;
  const subject = await useRun(runDir, options, async (held) => {
    before = held.before;
    return use(held, hyperedge, options);
  });
  return callAnswer(runDir, "fire", before, subject);
}

async function use(held: HeldRun, id: string, options: FireInOptions): Promise<Subject> {
  const team = held.node.team!;
  const hyperedge = team.hyperedges.find((h) => h.definition.id === id);
  if (!hyperedge) throw new UseRefused(`${held.node.definition.id} has no hyperedge ${id}; its hyperedges: ${team.hyperedges.map((h) => h.definition.id).join(", ")}`);
  const tails = [...new Set(hyperedge.definition.from.map((t) => t.instance))];
  const supplied = suppliedInput(hyperedge, tails, options);
  const chosen = chosenTails(held, tails, options);
  const identity: CallIdentity = { format: CALL_FORMAT, verb: "fire", target: id, ...(supplied !== undefined ? { input: suppliedDigest(supplied) } : {}), tails: chosen.named, without: [...(options.without ?? [])].sort() };
  const recorded = options.key === undefined ? undefined : keyed(held.model, options.key);
  if (recorded) {
    if (recorded.line.entry.kind !== "firing") throw new UseRefused(`--key ${options.key} names an invocation (journal line ${recorded.line.line}); use another key for a firing`);
    sameCallOrRefuse(options.key!, recorded, identity);
    return { firing: recorded.line.entry.path, reused: true };
  }
  if (held.ended) throw endedRefusal(held.ended);
  const engine = held.engine();
  const input = options.input === undefined ? undefined : storedSupplied(options.input, options.files, engine.run.store);
  const sources = new Map<string, Source>([...chosen.sources, ...(input === undefined ? [] : [[BOUNDARY.input, inputSource(held, input)] as const])]);
  const path = nextUsePath(held.model, held.root, id);
  const asked = { by: held.by(), call: engine.run.store.putJson(identity).digest, ...(options.reason !== undefined ? { stated_reason: options.reason } : {}), ...(options.key !== undefined ? { key: options.key } : {}) };
  const firing = await fire({ hyperedge, hyperedgeDigest: engine.identity.digestOf(hyperedge), path, parent: held.root.started.digest, sourceOf: (instance) => sources.get(instance)!, validator: held.node.validator, engine, asked });
  held.states().recordFiring(id, firing);
  return { firing: path };
}

/** The supplied value of the team's input: given exactly when a tail is the team's input, with no reference to the run's content. */
function suppliedInput(hyperedge: LoadedHyperedge, tails: string[], options: FireInOptions): unknown {
  const id = hyperedge.definition.id;
  if (tails.includes(BOUNDARY.input) && options.input === undefined) throw new UseRefused(`${id} takes the team's input: give it with --input <file>`);
  if (!tails.includes(BOUNDARY.input) && options.input !== undefined) throw new UseRefused(`${id} does not take the team's input; --input is for a hand-off from the team's input`);
  return options.input === undefined ? undefined : suppliedValue(options.input, options.files, "--input");
}

/** Each tail's source (the input aside), and the tails the caller named, by the invocation path of the use named. */
function chosenTails(held: HeldRun, tails: string[], options: FireInOptions): { sources: Map<string, Source>; named: Record<string, string> } {
  const named: Record<string, string> = {};
  const sources = new Map<string, Source>();
  for (const [instance, use] of Object.entries(options.tails ?? {})) {
    if (!tails.includes(instance) || instance === BOUNDARY.input) throw new UseRefused(`--tail ${instance}=${use}: ${instance} is not a tail of this hand-off from a node; its tails: ${tails.join(", ")}`);
    if (options.without?.includes(instance)) throw new UseRefused(`${instance} is both named with --tail and left out with --without`);
    const outcome = namedUse(held, instance, use);
    named[instance] = outcome.ended!.entry.path;
    sources.set(instance, sourceFrom(outcome, held.root, held.model));
  }
  for (const instance of options.without ?? []) {
    if (!tails.includes(instance) || instance === BOUNDARY.input) throw new UseRefused(`--without ${instance}: ${instance} is not a tail of this hand-off from a node; its tails: ${tails.join(", ")}`);
    sources.set(instance, { state: "skipped" });
  }
  for (const instance of tails.filter((t) => t !== BOUNDARY.input && !sources.has(t))) {
    const latest = held.root.latestEnded.get(instance);
    if (!latest) throw new UseRefused(`${instance} has no use that is over: invoke it first, or leave it out with --without ${instance}`);
    sources.set(instance, sourceFrom(latest, held.root, held.model));
  }
  return { sources, named };
}

/** The use of `instance` that `use` names (its invocation path, or a journal line of one of its entries), which must be over. */
function namedUse(held: HeldRun, instance: string, use: string): InstanceOutcome {
  const line = /^[0-9]+$/.test(use) ? held.model.read.lines[Number(use) - 1] : undefined;
  const path = line && "path" in line.entry ? line.entry.path : use;
  const end = held.model.invocations.get(path)?.at(-1)?.ended;
  const ours = ownId(path, held.root.members) === instance && end?.entry.path === path;
  if (!end || !ours || !isOver(held, path, instance)) {
    const near = nearest(held.model, path.includes("/") ? path : `${held.root.members}/${path}`);
    throw new UseRefused(`--tail ${instance}=${use}: that is not a use of ${instance} in this run that is over; nearest: ${near.join(", ")}`);
  }
  return { state: end.entry.state, ended: end, ...(end.entry.state === "succeeded" ? { output: held.model.value(end.entry, "output") } : {}) };
}

/** The team's input as a source: the supplied value when it meets the team's input schema, else a refused item. */
function inputSource(held: HeldRun, value: unknown): Source {
  const check = held.node.validator.check(held.node.inputSchema, value);
  if (check.ok) return { state: "succeeded", value };
  return { state: "refused", failure: failures.inputInvalid(`the team's input does not satisfy its input schema: ${check.errors.join("; ")}`) };
}
