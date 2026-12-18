/**
 * What `verify` checks of a run driven from outside, beyond what holds for
 * every run:
 *
 * - A whole input supplied to an instance a hand-off feeds is allowed by the
 *   supply policy the run recorded (no policy recorded: no check).
 * - A supplied input, or a delivery with fields set, met its node's input
 *   schema unless the attempt was refused (the check before the attempt).
 * - An item with no `record` is the team's input as supplied (succeeded and
 *   meeting the team's input schema, or refused, with no value) or a tail
 *   left out (skipped).
 * - A key names one use; each entry's call identity (stored, cited by
 *   `call`) follows from the entry: verb, target, the delivery or supplied
 *   value, the fields set, the tails named and those left out.
 * - Supplied content that equals content a node of the run produced earlier
 *   is information: equal bytes, not handed on by a hand-off.
 */
import { isDeepStrictEqual } from "node:util";
import type { FiringEntry, InvocationStarted, Item } from "@pelagus/spec";
import { contentReferences } from "../content/references.js";
import type { TreeManifest } from "../content/tree.js";
import { digestOfJson } from "../digest.js";
import { isKind, type Line, ownId, type RunModel } from "../journal/model.js";
import type { JournalLine } from "../journal/reader.js";
import { nameIn, nodeSchemas, storedJson, teamHyperedges } from "../read-run.js";
import type { SchemaValidator } from "../validate.js";
import type { CallIdentity } from "../outside/call.js";
import type { Report } from "./recompute.js";

/** Checks one entry of a run driven from outside. */
export function checkOutsideEntry(line: JournalLine, model: RunModel, validator: SchemaValidator, report: Report): void {
  if (isKind(line, "invocation_started")) checkUse(line, model, validator, report);
  else if (isKind(line, "firing")) checkFiring(line, model, validator, report);
}

function checkUse(line: Line<InvocationStarted>, model: RunModel, validator: SchemaValidator, report: Report): void {
  const entry = line.entry;
  const at = `journal.jsonl line ${line.line}: attempt ${entry.attempt} of ${entry.path}`;
  const team = entry.parent ? model.teams.get(entry.parent) : undefined;
  const instance = team && ownId(entry.path, team.members);
  if (!team || instance === undefined) return;
  const supplied = entry.firing === null;
  const feeding = teamHyperedges(model, team).filter((h) => h.definition.to.some((head) => head.instance === instance)).map((h) => h.id);
  if (supplied && feeding.length > 0 && model.runStarted.supply?.fed === false) {
    report.findings.push(`${at}: a whole input was supplied to ${instance}, which the hand-off ${feeding.join(", ")} feeds; the run's policy (recorded at line 1) does not allow it`);
  }
  if ((supplied || entry.set) && !refused(model, line)) {
    const schema = nodeSchemas(model, entry.node).input;
    const check = schema && validator.check(schema, model.value(entry, "input"));
    if (check && !check.ok) report.findings.push(`${at}: its input does not satisfy its node's input schema, yet the attempt ran: ${check.errors.join("; ")}`);
  }
  if (supplied) sameContent(model, line, model.value(entry, "input"), report);
  for (const [path, value] of Object.entries(entry.set ?? {})) sameContent(model, line, value, report, path);
  const call = callOf(model, entry.call);
  if (call) callProblems(call, instance, entry, model).forEach((p) => report.findings.push(`${at}: its call identity ${p}`));
}

function refused(model: RunModel, line: Line<InvocationStarted>): boolean {
  return model.attempts.get(line.digest)?.ended?.entry.state === "refused";
}

function checkFiring(line: Line<FiringEntry>, model: RunModel, validator: SchemaValidator, report: Report): void {
  const at = `journal.jsonl line ${line.line}: firing ${line.entry.path}`;
  const items = line.entry.items.map((item) => model.resolved(item) as Item);
  for (const item of items.filter((i) => i.record === undefined)) {
    const problem = unrecordedProblem(item, line, model, validator);
    if (problem) report.findings.push(`${at}: item ${item.index} (${item.instance}) ${problem}`);
    if (item.instance === "input" && item.value !== undefined) sameContent(model, line, item.value, report);
  }
  const call = callOf(model, line.entry.call);
  const team = model.teams.get(line.entry.parent);
  if (!call || !team) return;
  const problems = [
    ...(call.verb !== "fire" ? [`is a call to ${call.verb}`] : []),
    ...(call.target !== ownId(line.entry.path, team.members) ? [`names ${call.target}`] : []),
    ...firingCallProblems(call, items, model),
  ];
  problems.forEach((p) => report.findings.push(`${at}: its call identity ${p}`));
}

/** Why an item with no record should not be there: only the team's input as supplied, or a tail left out, has none. */
function unrecordedProblem(item: Item, firing: Line<FiringEntry>, model: RunModel, validator: SchemaValidator): string | undefined {
  if (item.instance !== "input") return item.state === "skipped" && item.value === undefined ? undefined : "has no record, and is not a tail left out (skipped, with no value)";
  const root = model.teams.get(firing.entry.parent);
  const schema = root && nodeSchemas(model, root.started.entry.node).input;
  if (item.state === "refused") return item.value === undefined && item.failure?.class === "input_invalid" ? undefined : "is a refused team's input, which has an input_invalid failure and no value";
  if (item.state !== "succeeded") return `is the team's input supplied, which is succeeded or refused, not ${item.state}`;
  const check = schema && validator.check(schema, item.value);
  return check && !check.ok ? `is the team's input supplied as succeeded, yet does not satisfy the team's input schema: ${check.errors.join("; ")}` : undefined;
}

function callOf(model: RunModel, digest: string | undefined): CallIdentity | undefined {
  return digest === undefined ? undefined : (storedJson(model, digest) as CallIdentity | undefined);
}

/** How an invocation's start does not follow from its call. */
function callProblems(call: CallIdentity, instance: string, entry: InvocationStarted, model: RunModel): string[] {
  return [
    ...(call.verb !== "invoke" ? [`is a call to ${call.verb}`] : []),
    ...(call.target !== instance ? [`names ${call.target}`] : []),
    ...(call.delivery !== undefined && call.delivery !== entry.firing ? ["names another delivery than the one taken up"] : []),
    ...(call.input !== undefined && (entry.firing !== null || call.input !== digestOfJson(model.value(entry, "input"))) ? ["names another supplied input than the one recorded"] : []),
    ...(!isDeepStrictEqual(call.set ?? {}, entry.set ?? {}) ? ["names other fields set than the ones recorded"] : []),
  ];
}

/** How a firing's items do not follow from its call: the supplied input, the tails left out, the tails named. */
function firingCallProblems(call: CallIdentity, items: Item[], model: RunModel): string[] {
  const input = items.find((i) => i.instance === "input");
  const skipped = items.filter((i) => i.state === "skipped" && i.record === undefined).map((i) => i.instance).sort();
  const misnamed = Object.entries(call.tails ?? {}).filter(([instance, path]) => {
    const record = items.find((i) => i.instance === instance)?.record;
    return !record || (model.entry(record)?.entry as { path?: string } | undefined)?.path !== path;
  });
  return [
    // A supplied input that failed the team's input schema is a refused item with no value: there is nothing to compare.
    ...(call.input !== undefined && input?.state !== "refused" && (input?.value === undefined || call.input !== digestOfJson(input.value)) ? ["names another supplied input than the one recorded"] : []),
    ...(!isDeepStrictEqual(call.without ?? [], skipped) ? ["leaves out other tails than the ones recorded as skipped"] : []),
    ...misnamed.map(([instance, path]) => `names ${path} for ${instance}, whose item cites another use`),
  ];
}

/** Each key names one use: the attempts of one invocation, or one firing. */
export function checkKeys(model: RunModel, report: Report): void {
  const uses = new Map<string, { path: string; kind: string; line: number }>();
  for (const line of model.read.lines) {
    const entry = line.entry as { kind: string; key?: string; path?: string };
    if (entry.key === undefined || (entry.kind !== "invocation_started" && entry.kind !== "firing")) continue;
    const first = uses.get(entry.key);
    if (!first) uses.set(entry.key, { path: entry.path!, kind: entry.kind, line: line.line });
    else if (first.kind === "firing" || first.kind !== entry.kind || first.path !== entry.path) report.findings.push(`journal.jsonl line ${line.line}: the key ${entry.key} names another use than at line ${first.line}`);
  }
}

/** Supplied content equal to content a node of the run produced earlier: information, with what it equals. */
function sameContent(model: RunModel, line: JournalLine, value: unknown, report: Report, field?: string): void {
  const found = contentReferences(value);
  if (!found.ok) return;
  for (const { at, reference } of found.value) {
    const produced = producedEarlier(model, reference.$content, line.line);
    const place = field ? `the field ${field} set` : "the value supplied";
    if (produced) report.information.push(`journal.jsonl line ${line.line}: ${place} at ${at || "/"} is the same content as ${produced.what} (line ${produced.line}), not handed on by a hand-off (equal bytes; evidence: consistent)`);
  }
}

/** The earliest end of an attempt before `before` that produced content `digest`: in its files, or as a reference in its output. */
function producedEarlier(model: RunModel, digest: string, before: number): { what: string; line: number } | undefined {
  for (const line of model.read.lines.slice(0, before - 1)) {
    if (!isKind(line, "invocation_ended")) continue;
    const name = nameIn(model, model.attempts.get(line.entry.started)!.started.entry);
    const files = line.entry.files ? (storedJson(model, line.entry.files.$content) as TreeManifest | undefined) : undefined;
    const file = Object.entries(files?.entries ?? {}).find(([, e]) => e.type === "file" && e.digest === digest)?.[0];
    if (file) return { what: `${name}'s ${file}`, line: line.line };
    const outputs = contentReferences(model.value(line.entry, "output"));
    if (outputs.ok && outputs.value.some((r) => r.reference.$content === digest)) return { what: `${name}'s output`, line: line.line };
  }
  return undefined;
}
