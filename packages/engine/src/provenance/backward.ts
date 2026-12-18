/**
 * Trace backward: where an attempt's output, or a firing's items, came from.
 * From an output: a team's hand-back, or a program's input (the hand-off
 * that delivered it, with any field a caller set on it, or the caller who
 * supplied it) and its definition; from a hand-off: its decision, what the
 * delivered value is made of (`fields.ts`), and the sources it took (or the
 * team's input a caller supplied).
 */
import type { FiringEntry, InvocationStarted } from "@pelagus/spec";
import { type AttemptLines, definitionPath, type Line, type RunModel } from "../journal/model.js";
import { hyperedgeDefinition, isTeamDefinition, labelOf, nameIn, programSources } from "../read-run.js";
import { ruleSummary } from "../view/mirrors/firing-sentences.js";
import { acceptedRule, NOT_RECORDED_TRACE } from "../view/mirrors/limits.js";
import { actorOf, instanceOf } from "../view/mirrors/outside.js";
import { absenceWords, actorNamed, ordinal, outcomeWords } from "../view/mirrors/vocabulary.js";
import { derivationOf } from "./fields.js";
import { attemptOf, chose, chosenItems, deliveredBy, itemSource, itemUse } from "./relations.js";
import type { Subject } from "./targets.js";
import { rootAttempt, type Trace, type TraceOptions, type TraceStep, Walk } from "./trace.js";

/** The trace backward from a subject: what its output (or a firing's items) came from. */
export function traceBack(model: RunModel, subject: Subject, options: TraceOptions = {}): Trace {
  const walk = new Walk(model, options.depth ?? Infinity);
  const root = subject.kind === "attempt" ? output(walk, subject.attempt, 0) : subject.kind === "firing" ? firingRoot(walk, subject.firing) : runRoot(walk);
  const question =
    subject.kind === "attempt"
      ? subject.attempt.ended?.entry.state === "succeeded"
        ? `Where did the output of ${subject.attempt.path} come from?`
        : `What did ${subject.attempt.path} (attempt ${subject.attempt.started.entry.attempt}) run on?`
      : subject.kind === "firing"
        ? `Where did the hand-off ${nameIn(model, subject.firing.entry)} at journal line ${subject.firing.line} take its items from?`
        : `Where did the result of the run come from?`;
  return { direction: "back", question, root, relations: walk.relations, notFollowed: walk.notFollowed(), definitions: walk.definitions(), conclusions: [], notRecorded: NOT_RECORDED_TRACE };
}

/** An attempt's output, and (backward) what it came from: a team's hand-back, or a program's input and definition. */
function output(w: Walk, attempt: AttemptLines, level: number, folded?: string): TraceStep {
  const step = w.outputLine(attempt, folded);
  if (w.seen(attempt.started.digest)) return { ...step, label: `${step.label} (shown above)` };
  if (level >= w.depth) return w.cut(step);
  const back = w.model.teams.get(attempt.started.digest)?.output?.firing;
  if (back) step.children = [firingStep(w, back, "output", "handed back by", level + 1, attempt.path)];
  else if (!isTeamDefinition(w.model, attempt.started.entry.node)) step.children = [input(w, attempt, level + 1), definedBy(w, attempt)];
  return step;
}

function input(w: Walk, attempt: AttemptLines, level: number): TraceStep {
  const started = attempt.started;
  const fed = deliveredBy(w.model, started);
  w.relate(attempt.path, "input-of", { entry: started.digest, line: started.line }, "recorded");
  const step: TraceStep = { label: "its input", evidence: `recorded (line ${started.line})`, details: [], children: [] };
  if (!fed && started.entry.parent !== null) step.children = [supplied(w, attempt.path, started.line, started.digest, started.entry.by, "its input")];
  else if (!fed) step.details.push({ text: "given as the run's input" });
  else if (level >= w.depth) return w.cut(step);
  else {
    for (const [path, value] of Object.entries(started.entry.set ?? {})) step.details.push(setField(w, attempt, path, value));
    step.children = [firingStep(w, fed, instanceOf(w.model, started.entry), "delivered by", level + 1, attempt.path)];
  }
  return step;
}

/** A value a caller supplied: recorded where it was given, who gave it stated. */
function supplied(w: Walk, from: string, line: number, entry: string, by: string | undefined, what: string): TraceStep {
  w.relate(from, "supplied-by", { entry, line }, "recorded", undefined, "who: stated");
  return { label: `${what}, supplied by ${actorNamed(actorOf(w.model, by))}`, evidence: `recorded (line ${line}); who: stated`, details: [], children: [] };
}

/** A field a caller set on a delivery: its value recorded, who set it stated; the other fields follow the delivery. */
function setField(w: Walk, attempt: AttemptLines, path: string, value: unknown): { text: string; evidence: string } {
  const started = attempt.started;
  w.relate(attempt.path, "set-by", { entry: started.digest, line: started.line }, "recorded", undefined, `/${path.replaceAll(".", "/")}; who: stated`);
  return { text: `/${path.replaceAll(".", "/")} = ${JSON.stringify(value)}, set by ${actorNamed(actorOf(w.model, started.entry.by))}`, evidence: `recorded (line ${started.line}); who: stated` };
}

function definedBy(w: Walk, attempt: AttemptLines): TraceStep {
  const node = attempt.started.entry.node;
  const id = labelOf(w.model, attempt.path)?.id ?? definitionPath(nameIn(w.model, attempt.started.entry));
  const sources = programSources(w.model, node) ?? [];
  w.relate(attempt.path, "defined-by", { object: node }, "recorded");
  w.define(`node ${id}`, node, "node", attempt.path);
  return { label: `defined by node ${id}${sources.length > 0 ? ` (sources: ${sources.join(", ")})` : ""}`, details: [], children: [] };
}

/** A firing that delivered to `head`: its decision, what the delivered value is made of, and the steps of its sources. */
function firingStep(w: Walk, firing: Line<FiringEntry>, head: string, via: "delivered by" | "handed back by", level: number, receiver: string): TraceStep {
  const name = nameIn(w.model, firing.entry);
  w.paths.add(firing.entry.path);
  // A definition, not a use: hand-out@2 ran under the hyperedge hand-out.
  w.define(`hyperedge ${definitionPath(name)}`, firing.entry.hyperedge, "hyperedge", firing.entry.path);
  w.relate(receiver, via === "delivered by" ? "delivered-by" : "handed-back", { entry: firing.digest, line: firing.line, path: firing.entry.path }, "recorded");
  const step: TraceStep = { label: `${via} the hand-off ${name}`, state: outcomeWords(firing.entry.outcome), evidence: `recorded (line ${firing.line})`, details: [], children: [] };
  const mark = w.model.earlierDefinitions.get(firing.digest);
  if (mark) step.details.push({ text: acceptedRule(w.model, firing, mark, "step").full });
  if (w.seen(firing.digest)) return { ...step, label: `${step.label} (shown above)` };
  if (level >= w.depth) return w.cut(step);
  const definition = hyperedgeDefinition(w.model, firing.entry);
  if (definition && chose(firing.entry)) step.details.push(decision(firing.entry, ruleSummary(definition)));
  const derivation = definition ? derivationOf(firing.entry, definition, head) : undefined;
  if (!derivation) {
    step.details.push({ text: "its definition is not in the run's store; each item is followed whole", evidence: "unknown" });
    step.children = firing.entry.items.map((i) => sourceStep(w, firing, i.index, level + 1));
    return step;
  }
  derived(w, step, firing, head, derivation, level);
  return step;
}

/** The details and source steps of a delivered value, by what it is made of. */
function derived(w: Walk, step: TraceStep, firing: Line<FiringEntry>, head: string, derivation: NonNullable<ReturnType<typeof derivationOf>>, level: number): void {
  const from = firing.entry.path;
  if (derivation.kind === "whole") {
    w.relate(from, "field", { path: sourcePath(w, firing, derivation.item), line: firing.line }, "derived", derivation.rule);
    if (firing.entry.items.length === 1) step.children = [sourceStep(w, firing, derivation.item, level + 1, derivation.rule)];
    else {
      step.details.push({ text: `the delivered value is ${sourceName(firing, derivation.item)}, whole`, evidence: `derived: ${derivation.rule}` });
      step.children = [sourceStep(w, firing, derivation.item, level + 1)];
    }
    return;
  }
  if (derivation.kind === "replicated") return replicated(w, step, firing, head, derivation, level);
  const items = derivation.kind === "mapped" ? [...new Set(derivation.fields.map((f) => f.item))] : derivation.items;
  if (derivation.kind === "collected") for (const k of items) step.details.push({ text: `/items/${items.indexOf(k)} is ${sourceName(firing, k)}`, evidence: `derived: ${derivation.rule}` });
  if (derivation.kind === "mapped") for (const f of derivation.fields) step.details.push({ text: `/${f.field} is ${sourceName(firing, f.item)}${f.path ? ` at ${f.path}` : ""}`, evidence: `derived: ${derivation.rule}` });
  if (derivation.kind === "not-recorded") step.details.push({ text: derivation.note, evidence: "unknown" });
  const rule = derivation.kind === "not-recorded" ? undefined : derivation.rule;
  for (const k of items) w.relate(from, "field", { path: sourcePath(w, firing, k), line: firing.line }, derivation.kind === "not-recorded" ? "unknown" : "derived", rule);
  step.children = items.map((k) => sourceStep(w, firing, k, level + 1));
}

/** replicate with `with`: the added fields from the definition, the others copied from the unit's source. */
function replicated(w: Walk, step: TraceStep, firing: Line<FiringEntry>, head: string, derivation: { item: number; added: Record<string, unknown> }, level: number): void {
  const value = (w.model.resolved(firing.entry.items[derivation.item]!).value ?? {}) as Record<string, unknown>;
  const shown = (keys: string[], from: Record<string, unknown>) => keys.sort().map((k) => `/${k} = ${JSON.stringify(from[k])}`).join(", ");
  const added = Object.keys(derivation.added);
  const copied = Object.keys(value).filter((k) => !added.includes(k));
  const source = itemSource(w.model, firing, derivation.item);
  const root = source?.entry.kind === "invocation_started" && !deliveredBy(w.model, source as Line<InvocationStarted>);
  step.details.push({ text: shown(added, derivation.added), evidence: `derived: added for ${head} by the hand-off's definition (replicate with)` });
  // A value supplied at the firing has no source entry: it was given at the firing's own line.
  if (copied.length > 0) step.details.push({ text: shown(copied, value), evidence: `derived: ${sourceName(firing, derivation.item)}, copied by replicate (line ${source?.line ?? firing.line})` });
  w.relate(firing.entry.path, "field", { path: sourcePath(w, firing, derivation.item), line: firing.line }, "derived", "replicate copies the unit and adds the head's with fields");
  step.children = root ? [] : [sourceStep(w, firing, derivation.item, level + 1)];
}

/** The step of an item's source: an attempt's output, or a team's input. */
function sourceStep(w: Walk, firing: Line<FiringEntry>, index: number, level: number, folded?: string): TraceStep {
  const source = itemSource(w.model, firing, index);
  const item = firing.entry.items[index]!;
  if (!source && item.record === undefined && firing.entry.by !== undefined) return unrecorded(w, firing, item.instance);
  w.relate(firing.entry.path, "item", source ? { entry: source.digest, line: source.line, path: sourcePath(w, firing, index) } : {}, source ? "recorded" : "unknown");
  if (!source) return { label: `${item.instance} (no record)`, evidence: "unknown", details: [], children: [] };
  const attempt = attemptOf(w.model, source)!;
  if (source.entry.kind === "invocation_ended") return output(w, attempt, level, folded);
  const fed = deliveredBy(w.model, attempt.started);
  const label = `${fed ? `${attempt.path}'s input` : "the team's input"}${folded ? ", whole" : ""}`;
  const step: TraceStep = { label, evidence: folded ? `derived: ${folded} (line ${source.line})` : `recorded (line ${source.line})`, details: [], children: [] };
  if (fed && level < w.depth) step.children = [firingStep(w, fed, nameIn(w.model, attempt.started.entry), "delivered by", level + 1, attempt.path)];
  return step;
}

/** An item a caller gave a firing from outside with no source entry: the team's input it supplied, or a tail it left out. */
function unrecorded(w: Walk, firing: Line<FiringEntry>, instance: string): TraceStep {
  if (instance === "input") return supplied(w, firing.entry.path, firing.line, firing.digest, firing.entry.by, "the team's input");
  const who = actorNamed(actorOf(w.model, firing.entry.by));
  return { label: `${instance}, left out by ${who}`, evidence: `recorded (line ${firing.line}); who: stated`, details: [], children: [] };
}

function sourceName(firing: Line<FiringEntry>, index: number): string {
  const instance = firing.entry.items[index]!.instance;
  return instance === "input" ? "the team's input" : `${instance}'s output`;
}

function sourcePath(w: Walk, firing: Line<FiringEntry>, index: number): string {
  const source = itemSource(w.model, firing, index);
  const attempt = source && attemptOf(w.model, source);
  return attempt?.path ?? firing.entry.items[index]!.instance;
}

/** "ranked by uncertainty, smaller first, kept 1: sim-a ranked 2nd, not chosen; sim-b absent (its source failed); sim-c ranked 1st, chosen". */
function decision(firing: FiringEntry, rule: string): { text: string; clauses: string[] } {
  const ranking = firing.combine?.ranking ?? [];
  const items = firing.items.map((item, i) => {
    const use = itemUse(firing, i);
    const rank = ranking.findIndex((r) => r.item === i);
    if (use === "absent") return `${item.instance} absent (its source ${absenceWords(item.state)})`;
    if (use === "refused") return `${item.instance} refused at the hand-off`;
    const place = rank >= 0 ? ` ranked ${ordinal(rank + 1)},` : "";
    return `${item.instance}${place} ${chosenItems(firing).includes(i) ? "chosen" : "not chosen"}`;
  });
  const clauses = items.map((c, i) => `${i === 0 ? `${rule}: ` : ""}${c}${i < items.length - 1 ? ";" : ""}`);
  return { text: clauses.join(" "), clauses };
}

function firingRoot(w: Walk, firing: Line<FiringEntry>): TraceStep {
  const step = firingStep(w, firing, firing.entry.deliveries[0]?.head ?? "", "delivered by", 0, firing.entry.path);
  return { ...step, label: `${firing.entry.path}  firing` };
}

function runRoot(w: Walk): TraceStep {
  return output(w, rootAttempt(w.model), 0);
}
