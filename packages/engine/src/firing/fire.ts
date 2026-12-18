/**
 * Firing a hyperedge: items, require, admit, combine, select, distribute, and
 * the delivery check, committed as one `firing` entry whatever the outcome.
 * The firing id is known before any stage runs: the digest of the run, the
 * firing's path, the hyperedge's digest and the entries its tails came from,
 * so a resumed run recognises a firing it already made.
 */
import type { Admission, CombineResult, Delivery, FiringOutcome, HeadStatus, Item, ProgramRun } from "@pelagus/spec";
import { digestOfJson } from "../digest.js";
import type { Asked, Engine } from "../drivers/adapter.js";
import { now } from "../engine.js";
import { throwIfStopping } from "../interrupt.js";
import { inlineOrStored, withValueField } from "../journal/values.js";
import type { LoadedHyperedge } from "../model.js";
import type { SchemaValidator } from "../validate.js";
import { admit } from "./admit.js";
import { combine, combineKind } from "./combine.js";
import { distribute } from "./distribute.js";
import { buildItems, checkRequire } from "./items.js";
import { select } from "./select.js";
import { startingRunner } from "./stage-program.js";
import { type Cause, type Source, type StageContext, StageError } from "./types.js";

export interface FiringRequest {
  hyperedge: LoadedHyperedge;
  hyperedgeDigest: string;
  /** Firing path: the team's members path and the hyperedge id, e.g. best-of-three/keep-most-precise. */
  path: string;
  /** Token of the team attempt that fires it. */
  parent: string;
  sourceOf(instance: string): Source;
  validator: SchemaValidator;
  engine: Engine;
  /** For a firing asked for from outside: what its entry records of the call. */
  asked?: Omit<Asked, "set">;
}

export interface FiringResult {
  outcome: FiringOutcome;
  /** Per head: delivered with a value, skipped or blocked with a reason. */
  deliveries: Delivery[];
  reason?: string;
  /** For an outcome other than delivered: the first cause, for a team's failure message. */
  cause?: Cause;
  /** The firing id. */
  id: string;
}

/** What the stages need, whoever runs them: the engine on live values, or verification on recorded ones. */
export interface StageRun {
  hyperedge: LoadedHyperedge;
  path: string;
  sourceOf(instance: string): Source;
  context: StageContext;
}

/** What the stages found. */
export interface Draft {
  items: Item[];
  admissions: Admission[];
  combine?: CombineResult;
  selection?: number[];
}

export interface Conclusion {
  outcome: FiringOutcome;
  deliveries: Delivery[];
  reason?: string;
  cause?: Cause;
}

export async function fire(request: FiringRequest): Promise<FiringResult> {
  const { engine } = request;
  const startedAt = now();
  const recorded: ProgramRun[] = [];
  const programs = startingRunner({ run: engine.run, path: request.path, dir: request.hyperedge.dir, groups: engine.groups, validator: request.validator, recorded });
  const stages: StageRun = { hyperedge: request.hyperedge, path: request.path, sourceOf: request.sourceOf, context: { path: request.path, validator: request.validator, programs } };
  const draft: Draft = { items: buildItems(request.hyperedge.definition, request.sourceOf), admissions: [] };
  const id = firingId(engine.run.id, request.path, request.hyperedgeDigest, draft.items);
  const { conclusion, unexpected } = await concludeStages(stages, draft);
  // A firing whose stage was stopped with the run is not committed; it is made again when the run continues.
  throwIfStopping(engine.stop);
  engine.faults.at("before-firing-commit");
  const store = engine.run.store;
  engine.run.append({
    kind: "firing",
    at: now(),
    started_at: startedAt,
    id,
    path: request.path,
    hyperedge: request.hyperedgeDigest,
    parent: request.parent,
    items: draft.items.map((item) => withValueField(item, store)),
    admissions: draft.admissions,
    ...(draft.combine ? { combine: { ...draft.combine, units: draft.combine.units.map((unit) => withValueField(unit, store)) } } : {}),
    ...(draft.selection ? { selection: draft.selection } : {}),
    programs: recorded.map(({ output, ...rest }) => ({ ...rest, ...inlineOrStored("output", output, store) })),
    deliveries: conclusion.deliveries.map((delivery) => withValueField(delivery, store)),
    outcome: conclusion.outcome,
    ...(conclusion.reason ? { reason: conclusion.reason } : {}),
    ...request.asked,
  });
  engine.faults.at("after-firing-commit");
  engine.log(firingLine(request.path, conclusion));
  if (unexpected !== undefined) throw unexpected;
  return { ...conclusion, id };
}

/** How a firing is said in one line: `delivered <path>`, `not_fired <path>: <reason>`. */
export function firingLine(path: string, conclusion: Pick<Conclusion, "outcome" | "reason">): string {
  return `${conclusion.outcome.padEnd(9)} ${path}${conclusion.reason ? `: ${conclusion.reason}` : ""}`;
}

/** The firing's identity: the run, its path, the hyperedge's digest, and each tail's state and the entry its item came from. */
export function firingId(run: string, path: string, hyperedge: string, items: Item[]): string {
  const tails = items.map((item) => ({ instance: item.instance, record: item.record ?? null, state: item.state }));
  return digestOfJson({ format: "pelagus-firing-id/1", hyperedge, path, run, tails });
}

/**
 * Runs the stages to a conclusion. A stage error fails the firing. Any other
 * error is an engine defect: it fails the firing the same way, and the caller
 * raises it once the firing is recorded.
 */
export async function concludeStages(run: StageRun, draft: Draft): Promise<{ conclusion: Conclusion; unexpected?: unknown }> {
  try {
    return { conclusion: await runStages(run, draft) };
  } catch (err) {
    const conclusion = everyHead(run, "failed", "blocked", err instanceof Error ? err.message : String(err));
    return err instanceof StageError ? { conclusion } : { conclusion, unexpected: err };
  }
}

/** Runs the stages in order; each early ending is a conclusion, so the caller writes the entry in one place. */
async function runStages(run: StageRun, draft: Draft): Promise<Conclusion> {
  const { hyperedge, sourceOf, context } = run;
  const h = hyperedge.definition;
  const required = checkRequire(h, draft.items, sourceOf);
  if (!required.met) return everyHead(run, "not_fired", required.heads, required.reason, required.cause);

  draft.admissions = await admit(draft.items, h, hyperedge.accepts, context);
  const admissible = draft.items.filter((i) => draft.admissions[i.index]!.admission === "admissible");
  if (admissible.length === 0) return everyHead(run, "rejected", "skipped", "no item is admissible");

  const combined = await combine(h, admissible, context);
  draft.combine = combined.result;
  if (combined.shortfall) return everyHead(run, "rejected", "skipped", combined.shortfall);

  draft.selection = await select(h.select, combined.result.units, context);
  if (draft.selection.length === 0) return everyHead(run, "rejected", "skipped", "no unit is selected");

  const chosen = draft.selection.map((i) => combined.result.units[i]!);
  const keepsPosition = combineKind(h.combine.kind).keepsPosition;
  const placement = { heads: h.to.map((e) => e.instance), keepsPosition, holeReason: holeReason(draft, keepsPosition, chosen.length) };
  const distribution = await distribute(h.distribute, chosen, placement, context);
  if (!distribution.ok) return everyHead(run, "failed", "blocked", distribution.reason);
  return checkDeliveries(run, distribution.deliveries);
}

/** Why head k got no unit: the cause at its own tail when units keep position, else too few units. */
function holeReason(draft: Draft, keepsPosition: boolean, units: number): (k: number) => string {
  return (k) => {
    const item = draft.items[k];
    if (!keepsPosition || !item) return `only ${units} unit(s) for this head's position ${k + 1}`;
    const admission = draft.admissions[k]!;
    if (item.state !== "succeeded") return `tail ${item.instance} ${item.state}${item.failure ? `: ${item.failure.class}: ${item.failure.message}` : ""}`;
    if (admission.admission === "rejected") return `tail ${item.instance} rejected: ${admission.reasons.join("; ")}`;
    return `tail ${item.instance} was not selected`;
  };
}

/** Every delivery must fit its head's input schema; one that does not fails the firing and nothing is delivered. */
function checkDeliveries(run: StageRun, deliveries: Delivery[]): Conclusion {
  for (const d of deliveries.filter((d) => d.status === "delivered")) {
    const check = run.context.validator.check(run.hyperedge.headSchemas[d.head]!, d.value);
    if (!check.ok) return everyHead(run, "failed", "blocked", `the delivery to ${d.head} does not fit its input: ${check.errors.join("; ")}`);
  }
  if (!deliveries.some((d) => d.status === "delivered")) return everyHead(run, "rejected", "skipped", "no head has a unit");
  return { outcome: "delivered", deliveries };
}

function everyHead(run: StageRun, outcome: FiringOutcome, status: HeadStatus, reason: string, cause?: Cause): Conclusion {
  const deliveries = run.hyperedge.definition.to.map((e) => ({ head: e.instance, status, reason }));
  const own: Cause = { path: run.path, message: `${run.path} ${outcome}: ${reason}`, blame: "node" };
  return { outcome, deliveries, reason, cause: cause ?? own };
}
