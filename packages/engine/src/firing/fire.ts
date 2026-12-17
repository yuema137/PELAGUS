/**
 * Firing a hyperedge: items, require, admit, combine, select, distribute, and
 * the delivery check, committed as one `firing` entry whatever the outcome.
 * The firing id is known before any stage runs: the digest of the run, the
 * firing's path, the hyperedge's digest and the entries its tails came from,
 * so a resumed run recognises a firing it already made.
 */
import type { Admission, CombineResult, Delivery, FiringOutcome, HeadStatus, Item, ProgramRun } from "@pelagus/spec";
import { digestOfJson } from "../digest.js";
import type { Engine } from "../drivers/adapter.js";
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

/** What the stages found, for the entry. */
interface Draft {
  items: Item[];
  admissions: Admission[];
  combine?: CombineResult;
  selection?: number[];
  programs: ProgramRun[];
}

interface Conclusion {
  outcome: FiringOutcome;
  deliveries: Delivery[];
  reason?: string;
  cause?: Cause;
}

export async function fire(request: FiringRequest): Promise<FiringResult> {
  const { engine } = request;
  const startedAt = now();
  const draft: Draft = { items: buildItems(request.hyperedge.definition, request.sourceOf), admissions: [], programs: [] };
  const id = firingId(request, draft.items);
  let conclusion: Conclusion;
  let unexpected: unknown;
  try {
    conclusion = await runStages(request, draft);
  } catch (err) {
    // A stage error fails the firing. Any other error is an engine defect: it
    // is recorded the same way, then raised.
    if (!(err instanceof StageError)) unexpected = err;
    conclusion = everyHead(request, "failed", "blocked", err instanceof Error ? err.message : String(err));
  }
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
    programs: draft.programs.map(({ output, ...rest }) => ({ ...rest, ...inlineOrStored("output", output, store) })),
    deliveries: conclusion.deliveries.map((delivery) => withValueField(delivery, store)),
    outcome: conclusion.outcome,
    ...(conclusion.reason ? { reason: conclusion.reason } : {}),
  });
  engine.faults.at("after-firing-commit");
  engine.log(`${conclusion.outcome.padEnd(9)} ${request.path}${conclusion.reason ? `: ${conclusion.reason}` : ""}`);
  if (unexpected !== undefined) throw unexpected;
  return { ...conclusion, id };
}

/** The firing's identity: the run, its path, the hyperedge's digest, and each tail's state and the entry its item came from. */
function firingId(request: FiringRequest, items: Item[]): string {
  const tails = items.map((item) => ({ instance: item.instance, record: item.record ?? null, state: item.state }));
  return digestOfJson({ format: "pelagus-firing-id/1", hyperedge: request.hyperedgeDigest, path: request.path, run: request.engine.run.id, tails });
}

/** Runs the stages in order; each early ending is a conclusion, so the caller writes the record in one place. */
async function runStages(request: FiringRequest, draft: Draft): Promise<Conclusion> {
  const { hyperedge, sourceOf, engine } = request;
  const h = hyperedge.definition;
  const context: StageContext = { run: engine.run, path: request.path, dir: hyperedge.dir, validator: request.validator, groups: engine.groups, programs: draft.programs };
  const required = checkRequire(h, draft.items, sourceOf);
  if (!required.met) return everyHead(request, "not_fired", required.heads, required.reason, required.cause);

  draft.admissions = await admit(draft.items, h, hyperedge.accepts, context);
  const admissible = draft.items.filter((i) => draft.admissions[i.index]!.admission === "admissible");
  if (admissible.length === 0) return everyHead(request, "rejected", "skipped", "no item is admissible");

  const combined = await combine(h, admissible, context);
  draft.combine = combined.result;
  if (combined.shortfall) return everyHead(request, "rejected", "skipped", combined.shortfall);

  draft.selection = await select(h.select, combined.result.units, context);
  if (draft.selection.length === 0) return everyHead(request, "rejected", "skipped", "no unit is selected");

  const chosen = draft.selection.map((i) => combined.result.units[i]!);
  const keepsPosition = combineKind(h.combine.kind).keepsPosition;
  const placement = { heads: h.to.map((e) => e.instance), keepsPosition, holeReason: holeReason(draft, keepsPosition, chosen.length) };
  const distribution = await distribute(h.distribute, chosen, placement, context);
  if (!distribution.ok) return everyHead(request, "failed", "blocked", distribution.reason);
  return checkDeliveries(request, distribution.deliveries);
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
function checkDeliveries(request: FiringRequest, deliveries: Delivery[]): Conclusion {
  for (const d of deliveries.filter((d) => d.status === "delivered")) {
    const check = request.validator.check(request.hyperedge.headSchemas[d.head]!, d.value);
    if (!check.ok) return everyHead(request, "failed", "blocked", `the delivery to ${d.head} does not fit its input: ${check.errors.join("; ")}`);
  }
  if (!deliveries.some((d) => d.status === "delivered")) return everyHead(request, "rejected", "skipped", "no head has a unit");
  return { outcome: "delivered", deliveries };
}

function everyHead(request: FiringRequest, outcome: FiringOutcome, status: HeadStatus, reason: string, cause?: Cause): Conclusion {
  const deliveries = request.hyperedge.definition.to.map((e) => ({ head: e.instance, status, reason }));
  const own: Cause = { path: request.path, message: `${request.path} ${outcome}: ${reason}`, blame: "node" };
  return { outcome, deliveries, reason, cause: cause ?? own };
}
