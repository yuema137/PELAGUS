/**
 * Recomputing a firing offline: its items as recorded, its hyperedge as the
 * document it cites says, and each program's output as the firing recorded
 * it. The engine's own stage code runs (`concludeStages`), so no stage rule
 * is written twice; the program runner here replays and never starts one.
 */
import { isDeepStrictEqual } from "node:util";
import type { FiringEntry, Item, ProgramRun, Verdict } from "@pelagus/spec";
import { concludeStages, type Draft, firingId, type StageRun } from "../firing/fire.js";
import { VERDICT } from "../firing/stage-program.js";
import { type OutputForm, type ProgramRunner, StageError } from "../firing/types.js";
import { definitionOf, type HyperedgeDocument } from "../identity/documents.js";
import type { Line, RunModel } from "../journal/model.js";
import type { LoadedHyperedge } from "../model.js";
import type { SchemaValidator } from "../validate.js";

/** A program the recomputation asked for that the firing did not record. */
class NotRecorded extends Error {
  override name = "NotRecorded";
}

export interface Report {
  findings: string[];
  information: string[];
}

/** Checks one firing entry against its recomputation; adds what differs to `report`. */
export async function recomputeFiring(line: Line<FiringEntry>, model: RunModel, validator: SchemaValidator, report: Report): Promise<void> {
  const entry = line.entry;
  const at = `journal.jsonl line ${line.line}: firing ${entry.path}`;
  const items: Item[] = entry.items.map((item) => model.resolved(item));
  if (firingId(model.run, entry.path, entry.hyperedge, items) !== entry.id) report.findings.push(`${at}: its id does not follow from its run, path, hyperedge and tails`);
  const programs = entry.programs.map((p) => ({ ...p, output: model.value(p, "output") }));
  const replay = replayingRunner(programs, validator);
  const run: StageRun = { hyperedge: loadedHyperedge(entry, model), path: entry.path, sourceOf: (instance) => ({ state: items.find((i) => i.instance === instance)?.state ?? "succeeded" }), context: { path: entry.path, validator, programs: replay.runner } };
  const draft: Draft = { items, admissions: [] };
  const { conclusion, unexpected } = await concludeStages(run, draft);
  if (unexpected instanceof NotRecorded) {
    if (entry.outcome === "failed") report.information.push(`${at}: it failed in a program whose output was not recorded (${entry.reason}); its stages are not recomputed past it`);
    else report.findings.push(`${at}: ${unexpected.message}`);
    return;
  }
  const recorded = recordedResult(entry, model);
  const recomputed = { admissions: draft.admissions, combine: draft.combine, selection: draft.selection, deliveries: conclusion.deliveries, outcome: conclusion.outcome, reason: conclusion.reason };
  for (const key of Object.keys(recorded) as (keyof typeof recorded)[]) {
    if (!isDeepStrictEqual(recorded[key], recomputed[key])) report.findings.push(`${at}: the recorded ${key} differs from the recomputation: recorded ${JSON.stringify(recorded[key])}, recomputed ${JSON.stringify(recomputed[key])}`);
  }
  for (const unused of replay.unused()) report.findings.push(`${at}: it records ${describe(unused)}, which the recomputation did not use`);
}

/** The hyperedge as its document says, with the schemas its checks read. */
function loadedHyperedge(entry: FiringEntry, model: RunModel): LoadedHyperedge {
  const document = model.hyperedgeOf(entry) as HyperedgeDocument;
  const headSchemas = Object.fromEntries(Object.entries(document.heads).map(([head, digest]) => [head, model.object(digest) as object]));
  return { definition: definitionOf(document), accepts: document.accepts.map((d) => model.object(d) as object), headSchemas, dir: "" };
}

/** The entry's results with values resolved, in the shape the stages produce. */
function recordedResult(entry: FiringEntry, model: RunModel) {
  return {
    admissions: entry.admissions,
    combine: entry.combine && { ...entry.combine, units: entry.combine.units.map((unit) => model.resolved(unit)) },
    selection: entry.selection,
    deliveries: entry.deliveries.map((delivery) => model.resolved(delivery)),
    outcome: entry.outcome,
    reason: entry.reason,
  };
}

/** Answers each program request with the next unused matching record, checked against its form; never runs a program. */
function replayingRunner(records: ProgramRun[], validator: SchemaValidator): { runner: ProgramRunner; unused(): ProgramRun[] } {
  const used = new Set<number>();
  const take = (what: string, matches: (r: ProgramRun) => boolean, form: OutputForm): unknown => {
    const index = records.findIndex((r, k) => !used.has(k) && matches(r));
    if (index < 0) throw new NotRecorded(`the recomputation needs ${what}, which the firing did not record`);
    used.add(index);
    const output = records[index]!.output;
    if (!validator.check(form.schema, output).ok) throw new StageError(`the recorded output of ${what} does not have its form; expected ${form.expected}`);
    return output;
  };
  const runner: ProgramRunner = {
    verdict: async (v, item) => take(`the verdict of validator ${v.id} on item ${item.index}`, (r) => r.stage === "validator" && r.validator === v.id && r.item === item.index, VERDICT) as Verdict,
    output: async (stage, _program, _input, form) => take(`the ${stage} program's output`, (r) => r.stage === stage, form),
  };
  return { runner, unused: () => records.filter((_, k) => !used.has(k)) };
}

function describe(run: ProgramRun): string {
  return run.stage === "validator" ? `a verdict of validator ${run.validator} on item ${run.item}` : `an output of its ${run.stage} program`;
}
