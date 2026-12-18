/**
 * `pelagus invoke`: one use of a node instance of a run driven from outside.
 * Its input is a delivery a hand-off made to it (the one waiting, or one
 * named with `--delivery`), with fields the caller may set (`--set`); or a
 * whole value the caller supplies (`--input`), for an instance no hand-off
 * feeds, or one the run's recorded policy lets take it. The use is the
 * engine's own invocation (input schema, references, attempts, output
 * schema) at the instance's next use path (`@n` from its second use), under
 * the open root. The same use asked for again (by its key, or an instance's
 * use that is not over, with the same call) is answered from the journal
 * once it is over, and continued with a new attempt while it is not.
 * Everything the caller gave is checked before anything is written.
 */
import type { CallResult, FiringEntry } from "@pelagus/spec";
import { UseRefused } from "../errors.js";
import { type Line, nextUsePath, ownId, takenUpBy } from "../journal/model.js";
import type { LoadedInstance } from "../model.js";
import { storedJson } from "../read-run.js";
import { recordedInvocation } from "../resume/start.js";
import { withFieldsSet } from "../values.js";
import { callAnswer, type Subject } from "./answer.js";
import { CALL_FORMAT, type CallIdentity, differingArgument, keyed, sameCallOrRefuse, suppliedDigest } from "./call.js";
import { storedSupplied, suppliedValue } from "./supplied.js";
import { fedBy, takesSupplied } from "./supply.js";
import { endedRefusal, type HeldRun, isOver, type UseOptions, useRun } from "./use.js";

export interface InvokeInOptions extends UseOptions {
  /** A delivery to take up, by its firing's id or journal line (default: the one waiting). */
  delivery?: string;
  /** Fields of the delivery to set: dotted path to value. */
  set?: Record<string, unknown>;
  /** A whole input to supply. */
  input?: unknown;
  /** The caller's name for this use. */
  key?: string;
  /** Why the caller asks, in its own words. */
  reason?: string;
  /** The directory `$file` paths in supplied values are relative to (the command line gives its current directory). */
  files?: string;
}

export async function invokeIn(runDir: string, instance: string, options: InvokeInOptions = {}): Promise<CallResult> {
  let before = 0;
  const subject = await useRun(runDir, options, async (held) => {
    before = held.before;
    return use(held, instance, options);
  });
  return callAnswer(runDir, "invoke", before, subject);
}

/** What the caller asked for, as it will be recorded. */
interface Call {
  member: LoadedInstance;
  identity: CallIdentity;
  supplied?: unknown;
  set?: Record<string, unknown>;
  delivery?: Line<FiringEntry>;
}

async function use(held: HeldRun, instance: string, options: InvokeInOptions): Promise<Subject> {
  const call = callOf(held, instance, options);
  const again = sameUse(held, instance, call.identity, options.key);
  if (again?.over) return { invocation: again.path, reused: true };
  if (held.ended) throw endedRefusal(held.ended);
  if (again) return continued(held, call, again.path, options);
  const { input, firing } = inputOf(held, instance, call);
  const engine = held.engine();
  const stored = storedValues(options, engine.run.store);
  const path = nextUsePath(held.model, held.root, instance);
  const request = { node: call.member.node, path, input: stored.input ?? input, attempts: call.member.attempts, firing, parent: held.root.started.digest, asked: asked(held, call, options, stored.set) };
  held.states().invoked(instance, path, await engine.invoke(request));
  return { invocation: path };
}

/** The call as the caller gave it, checked: the instance, one source of input, and supplied values with no reference to the run's content. */
function callOf(held: HeldRun, instance: string, options: InvokeInOptions): Call {
  const team = held.node.team!;
  const member = team.instances[instance];
  if (!member) throw new UseRefused(`${held.node.definition.id} has no instance ${instance}; its instances: ${Object.keys(team.instances).join(", ")}`);
  if (options.input !== undefined && options.delivery !== undefined) throw new UseRefused("give a whole input with --input, or take a delivery with --delivery, not both");
  if (options.input !== undefined && options.set) throw new UseRefused("--set changes fields of a delivery; with --input, give the whole value");
  const supplied = options.input === undefined ? undefined : suppliedValue(options.input, options.files, "--input");
  const set = options.set && Object.fromEntries(Object.entries(options.set).map(([path, value]) => [path, suppliedValue(value, options.files, `--set ${path}`)]));
  const delivery = options.delivery === undefined ? undefined : namedDelivery(held, instance, options.delivery);
  const identity: CallIdentity = { format: CALL_FORMAT, verb: "invoke", target: instance, ...(delivery ? { delivery: delivery.entry.id } : {}), ...(supplied !== undefined ? { input: suppliedDigest(supplied) } : {}), ...(set ? { set } : {}) };
  return { member, identity, ...(supplied !== undefined ? { supplied } : {}), ...(set ? { set } : {}), ...(delivery ? { delivery } : {}) };
}

/** The firing whose delivery `--delivery` names (an id or a journal line), delivered to `instance` in the open root. */
function namedDelivery(held: HeldRun, instance: string, named: string): Line<FiringEntry> {
  const firing = held.model.firings.find((f) => f.entry.parent === held.root.started.digest && (f.entry.id === named || String(f.line) === named));
  if (!firing || !firing.entry.deliveries.some((d) => d.head === instance && d.status === "delivered")) throw new UseRefused(`--delivery ${named}: no hand-off of this run delivered to ${instance} there`);
  return firing;
}

/** The use this call names again: by its key, or the instance's last use while it is not over (with the same call). */
function sameUse(held: HeldRun, instance: string, identity: CallIdentity, key: string | undefined): { path: string; over: boolean } | undefined {
  const recorded = key === undefined ? undefined : keyed(held.model, key);
  if (recorded) {
    if (recorded.line.entry.kind !== "invocation_started") throw new UseRefused(`--key ${key} names a firing (journal line ${recorded.line.line}); use another key for an invocation`);
    sameCallOrRefuse(key!, recorded, identity);
    return { path: recorded.line.entry.path, over: isOver(held, recorded.line.entry.path, instance) };
  }
  const paths = [...held.model.invocations.keys()].filter((p) => ownId(p, held.root.members) === instance);
  const last = paths.at(-1);
  if (last === undefined || isOver(held, last, instance)) return undefined;
  const lastStart = held.model.invocations.get(last)!.at(-1)!.started;
  const recordedCall = lastStart.entry.call ? (storedJson(held.model, lastStart.entry.call) as CallIdentity | undefined) : undefined;
  if (differingArgument(recordedCall, identity) === undefined) return { path: last, over: false };
  throw new UseRefused(`the use of ${instance} at journal line ${lastStart.line} is not over (its last attempt did not finish); invoke ${instance} as it was invoked then to continue it`);
}

/** A use that is not over goes on with a new attempt at its own path, on the input it recorded. */
async function continued(held: HeldRun, call: Call, path: string, options: InvokeInOptions): Promise<Subject> {
  const first = held.model.invocations.get(path)![0]!.started.entry;
  const engine = held.engine();
  const set = first.set;
  const request = {
    node: call.member.node,
    path,
    input: held.model.value(first, "input"),
    attempts: call.member.attempts,
    firing: first.firing,
    parent: held.root.started.digest,
    prior: recordedInvocation(held.model, path),
    asked: asked(held, call, options, set),
  };
  held.states().invoked(call.identity.target, path, await engine.invoke(request));
  return { invocation: path };
}

/** The input of a new use and the firing that delivered it: a supplied value the run's policy allows, or a waiting delivery with the fields set. */
function inputOf(held: HeldRun, instance: string, call: Call): { input: unknown; firing: string | null } {
  if (call.supplied !== undefined) {
    if (!takesSupplied(held.model, held.root, instance)) throw new UseRefused(fedRefusal(held, instance));
    return { input: call.supplied, firing: null };
  }
  const firing = call.delivery ?? waitingDelivery(held, instance);
  const taken = takenUpBy(held.model, firing, instance);
  if (taken.length > 0) throw new UseRefused(`the delivery of journal line ${firing.line} to ${instance} was taken up by journal line ${taken[0]!.started.line}`);
  const delivery = firing.entry.deliveries.find((d) => d.head === instance && d.status === "delivered")!;
  const value = held.model.value(delivery, "value");
  if (!call.set) return { input: value, firing: firing.entry.id };
  const changed = withFieldsSet(value, call.set);
  if (!changed.ok) throw new UseRefused(`--set ${changed.path}: ${changed.missing ? `the delivery has no field ${changed.missing} holding an object` : "the delivery is not an object"}`);
  // Checked before anything is written: an input the fields set make invalid would use up the delivery for nothing.
  const node = call.member.node;
  const check = node.validator.check(node.inputSchema, changed.value);
  if (!check.ok) {
    const fields = Object.keys(call.set).map((f) => `--set ${f}`).join(", ");
    throw new UseRefused(`${fields}: with this set, ${instance}'s input does not satisfy its input schema (${check.errors.join("; ")}); nothing was written, and the delivery of journal line ${firing.line} still waits`);
  }
  return { input: changed.value, firing: firing.entry.id };
}

/** The one delivery waiting for `instance`. */
function waitingDelivery(held: HeldRun, instance: string): Line<FiringEntry> {
  const waiting = held.model.pending.filter((p) => p.firing.entry.parent === held.root.started.digest && p.head === instance);
  if (waiting.length === 1) return waiting[0]!.firing;
  if (waiting.length > 1) throw new UseRefused(`${instance} has ${waiting.length} deliveries waiting (journal lines ${waiting.map((w) => w.firing.line).join(", ")}): name one with --delivery <line>`);
  const feeding = fedBy(held.model, held.root, instance);
  if (feeding.length === 0) throw new UseRefused(`${instance} is fed by no hand-off: give its input with --input <file>`);
  // Another command may have just taken the last one (two commands asked at once; the lock let one go first): say which line took it.
  const last = held.model.firings.filter((f) => f.entry.parent === held.root.started.digest && f.entry.deliveries.some((d) => d.head === instance && d.status === "delivered")).at(-1);
  const taker = last && takenUpBy(held.model, last, instance)[0];
  const taken = taker ? `the last delivery to it (journal line ${last.line}) was taken up by journal line ${taker.started.line}; ` : "";
  throw new UseRefused(`${instance} has no delivery waiting: ${taken}fire ${feeding.join(" or ")} first`);
}

/** The refusal of a whole input supplied to an instance a hand-off feeds, in a run whose policy does not allow it. */
function fedRefusal(held: HeldRun, instance: string): string {
  const feeding = fedBy(held.model, held.root, instance).join(" or ");
  return [
    `${instance} is fed by the hand-off ${feeding}, so its input comes from a delivery.`,
    `Fix: fire ${feeding} (choose tails with --tail, or leave one out with --without), then`,
    `invoke ${instance}; to change one field of that delivery, use --set <field>=<json>. This run does not`,
    "allow a whole input to be supplied to a step a hand-off feeds (recorded when it was opened).",
  ].join("\n");
}

/** The values the caller supplied, with their files stored: the content references the call was checked with. */
function storedValues(options: InvokeInOptions, store: Parameters<typeof storedSupplied>[2]): { input?: unknown; set?: Record<string, unknown> } {
  const input = options.input === undefined ? undefined : storedSupplied(options.input, options.files, store);
  const set = options.set && Object.fromEntries(Object.entries(options.set).map(([path, value]) => [path, storedSupplied(value, options.files, store)]));
  return { ...(input !== undefined ? { input } : {}), ...(set ? { set } : {}) };
}

/** What each attempt's start records of the call. */
function asked(held: HeldRun, call: Call, options: InvokeInOptions, set: Record<string, unknown> | undefined) {
  const identity = held.engine().run.store.putJson(call.identity).digest;
  return { by: held.by(), call: identity, ...(options.reason !== undefined ? { stated_reason: options.reason } : {}), ...(options.key !== undefined ? { key: options.key } : {}), ...(set ? { set } : {}) };
}
