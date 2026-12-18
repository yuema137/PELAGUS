/**
 * Trace: where a result came from (backward), and what was built on it
 * (forward). Each step follows one relation of the run model and its
 * citation index (`relations.ts`) and carries its evidence: `recorded` (an
 * entry says so), `derived` (a stage kind's rule makes it certain,
 * `fields.ts`), or `unknown`. Entries a resume ran again are never followed
 * as sources; they are listed as not followed. Each entry is shown once.
 */
import type { EarlierDefinition, FiringEntry, InvocationStarted } from "@pelagus/spec";
import { type AttemptLines, definitionPath, type Line, rootPath, type RunModel } from "../journal/model.js";
import { hyperedgeDefinition, isTeamDefinition, labelOf, nameIn, programSources } from "../read-run.js";
import { ruleSummary } from "../view/mirrors/firing-sentences.js";
import { acceptedRule, excludedWhy, NOT_RECORDED_TRACE } from "../view/mirrors/limits.js";
import { absenceWords, everyName, failureWords, ordinal, outcomeWords, sizeWords } from "../view/mirrors/vocabulary.js";
import { derivationOf } from "./fields.js";
import { attemptOf, chose, chosenItems, deliveredBy, itemSource, itemUse, takenBy } from "./relations.js";
import { type Subject, TargetError } from "./targets.js";

/** One step of a trace: a line with its state and evidence, lines of detail under it, and the steps it leads to. */
export interface TraceStep {
  label: string;
  state?: string;
  evidence?: string;
  /** Lines under the step; `clauses` are kept whole when wrapped. */
  details: { text: string; evidence?: string; clauses?: string[] }[];
  children: TraceStep[];
}

/** One relation followed, for agents (the JSON form). */
export interface TraceRelation {
  from: string;
  relation: "output-of" | "input-of" | "delivered-by" | "item" | "field" | "handed-back" | "defined-by" | "control";
  to: { line?: number; entry?: string; path?: string; object?: string };
  evidence: "recorded" | "derived" | "unknown";
  rule?: string;
  note?: string;
  excluded?: string;
  earlier_definition?: EarlierDefinition;
}

export interface Trace {
  direction: "back" | "forward";
  question: string;
  root: TraceStep;
  relations: TraceRelation[];
  /** Entries at the paths followed that no longer count, with why. */
  notFollowed: string[];
  /** The definitions the steps ran under: label, digest, and the journal line since which it is in force (when not since line 1). */
  definitions: { label: string; digest: string; since?: number }[];
  /** What the trace concludes, after the tree (forward). */
  conclusions: string[];
  notRecorded: string[];
}

export interface TraceOptions {
  /** How many levels of steps below the first to show; unlimited by default. */
  depth?: number;
}

/** The trace backward from a subject: what its output (or a firing's items) came from. */
export function traceBack(model: RunModel, subject: Subject, options: TraceOptions = {}): Trace {
  const walk = new Walk(model, options.depth ?? Infinity);
  const root = subject.kind === "attempt" ? walk.output(subject.attempt, 0) : subject.kind === "firing" ? walk.firingRoot(subject.firing) : walk.runRoot();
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

/** The trace forward from a subject: what was built on its output, or on a firing's deliveries. */
export function traceForward(model: RunModel, subject: Subject, options: TraceOptions = {}): Trace {
  const walk = new Walk(model, options.depth ?? Infinity);
  if (subject.kind === "firing") return forwardOfFiring(walk, subject.firing);
  const attempt = subject.kind === "attempt" ? subject.attempt : rootAttempt(model);
  const root = walk.outputLine(attempt);
  root.children = walk.uses(attempt, 1);
  const name = nameIn(model, attempt.started.entry);
  const built = root.children.some((c) => c.state === "built on");
  const files = attachmentFiles(model, attempt);
  const conclusions = [...(built ? [] : ["Nothing was built on it: no delivered value came from it."]), ...uncitedFiles(model, attempt, files)];
  const notRecorded = [files.length > 0 ? `what else read ${name}'s attachment${files.length === 1 ? "" : "s"} outside the run (nothing outside the run is recorded)` : `what read ${name}'s output outside the run (nothing outside the run is recorded)`];
  return { direction: "forward", question: `What was built on the output of ${attempt.path}?`, root, relations: walk.relations, notFollowed: [], definitions: [], conclusions, notRecorded };
}

function forwardOfFiring(walk: Walk, firing: Line<FiringEntry>): Trace {
  const model = walk.model;
  const excluded = model.excluded.has(firing.digest);
  const root: TraceStep = { label: `${firing.entry.path}  firing`, state: excluded ? "excluded" : outcomeWords(firing.entry.outcome), evidence: `recorded (line ${firing.line})`, details: [], children: [] };
  const why = excludedWhy(model, firing.digest, "line");
  if (why) root.details.push({ text: `${why}.` });
  root.children = walk.headsOf(firing, 1);
  const waiting = firing.entry.deliveries.filter((d) => d.status === "delivered" && d.head !== "output" && !walk.takenUp(firing, d.head)).map((d) => d.head);
  const conclusions =
    root.children.length > 0
      ? []
      : excluded
        ? [`Nothing was built on it: its delivery to ${everyName(waiting)} was never taken up before the run stopped, and it no longer counts.`]
        : [`Nothing was built on it: ${waiting.length > 0 ? `its delivery to ${everyName(waiting)} has not been taken up` : "it delivered nothing"}.`];
  const question = `What was built on the hand-off ${nameIn(model, firing.entry)} at journal line ${firing.line}?`;
  return { direction: "forward", question, root, relations: walk.relations, notFollowed: [], definitions: [], conclusions, notRecorded: [] };
}

/** The run's own attempt: the root's last; a run whose root never started has nothing to trace. */
function rootAttempt(model: RunModel): AttemptLines {
  const root = model.invocations.get(rootPath(model))?.at(-1);
  if (!root) throw new TargetError("the run's root never started, so there is nothing to trace");
  return root;
}

/** The files of an attempt's files/ directory, with their sizes. */
function attachmentFiles(model: RunModel, attempt: AttemptLines): { name: string; bytes?: number }[] {
  const files = attempt.ended?.entry.files;
  if (!files) return [];
  const manifest = model.object(files.$content) as { entries: Record<string, { type: string; bytes?: number }> };
  return Object.entries(manifest.entries).flatMap(([name, e]) => (e.type === "file" ? [{ name, ...(e.bytes === undefined ? {} : { bytes: e.bytes }) }] : []));
}

/** Attachments no other entry cites: nothing in the run used them. */
function uncitedFiles(model: RunModel, attempt: AttemptLines, files: { name: string; bytes?: number }[]): string[] {
  const tree = attempt.ended?.entry.files?.$content;
  if (!tree || model.citations.citedBy(tree).some((c) => c.from !== attempt.ended!.digest)) return [];
  return files.map((f) => `Its attachment file ${f.name} (${sizeWords(f.bytes)}) is cited by no other entry.`);
}

/** The state of an attempt in a step: finished, or how it failed. */
function stateOf(attempt: AttemptLines): string {
  const ended = attempt.ended?.entry;
  if (!ended) return "started";
  return ended.state === "succeeded" ? "finished" : failureWords(ended.failure!, ended.state);
}

/** One walk: the relations followed, the paths and definitions met, each entry shown once. */
class Walk {
  readonly relations: TraceRelation[] = [];
  private readonly shown = new Set<string>();
  private readonly paths = new Set<string>();
  private readonly defs = new Map<string, { label: string; digest: string; since?: number }>();

  constructor(
    readonly model: RunModel,
    private readonly depth: number,
  ) {}

  /** An attempt's output, and (backward) what it came from: a team's hand-back, or a program's input and definition. */
  output(attempt: AttemptLines, level: number, folded?: string): TraceStep {
    const step = this.outputLine(attempt, folded);
    if (this.seen(attempt.started.digest)) return { ...step, label: `${step.label} (shown above)` };
    if (level >= this.depth) return this.cut(step);
    const back = this.model.teams.get(attempt.started.digest)?.output?.firing;
    if (back) step.children = [this.firingStep(back, "output", "handed back by", level + 1, attempt.path)];
    else if (!isTeamDefinition(this.model, attempt.started.entry.node)) step.children = [this.input(attempt, level + 1), this.definedBy(attempt)];
    return step;
  }

  /** The line of an attempt's output: recorded, or folded into the hand-off whose rule made it whole. */
  outputLine(attempt: AttemptLines, folded?: string): TraceStep {
    this.paths.add(attempt.path);
    const ended = attempt.ended;
    const line = ended?.line ?? attempt.started.line;
    this.relate(attempt.path, "output-of", { entry: ended?.digest ?? attempt.started.digest, line }, "recorded");
    const evidence = folded ? `derived: ${folded} (line ${line})` : `recorded (line ${line})`;
    return { label: `${attempt.path}  output${folded ? ", whole" : ""}`, state: stateOf(attempt), evidence, details: [], children: [] };
  }

  private input(attempt: AttemptLines, level: number): TraceStep {
    const fed = deliveredBy(this.model, attempt.started);
    this.relate(attempt.path, "input-of", { entry: attempt.started.digest, line: attempt.started.line }, "recorded");
    const step: TraceStep = { label: "its input", evidence: `recorded (line ${attempt.started.line})`, details: [], children: [] };
    if (!fed) step.details.push({ text: "given as the run's input" });
    else if (level >= this.depth) return this.cut(step);
    else step.children = [this.firingStep(fed, nameIn(this.model, attempt.started.entry), "delivered by", level + 1, attempt.path)];
    return step;
  }

  private definedBy(attempt: AttemptLines): TraceStep {
    const node = attempt.started.entry.node;
    const id = labelOf(this.model, attempt.path)?.id ?? nameIn(this.model, attempt.started.entry);
    const sources = programSources(this.model, node) ?? [];
    this.relate(attempt.path, "defined-by", { object: node }, "recorded");
    this.define(`node ${id}`, node, "node", attempt.path);
    return { label: `defined by node ${id}${sources.length > 0 ? ` (sources: ${sources.join(", ")})` : ""}`, details: [], children: [] };
  }

  /** A firing that delivered to `head`: its decision, what the delivered value is made of, and the steps of its sources. */
  firingStep(firing: Line<FiringEntry>, head: string, via: "delivered by" | "handed back by", level: number, receiver: string): TraceStep {
    const name = nameIn(this.model, firing.entry);
    this.paths.add(firing.entry.path);
    this.define(`hyperedge ${name}`, firing.entry.hyperedge, "hyperedge", firing.entry.path);
    this.relate(receiver, via === "delivered by" ? "delivered-by" : "handed-back", { entry: firing.digest, line: firing.line, path: firing.entry.path }, "recorded");
    const step: TraceStep = { label: `${via} the hand-off ${name}`, state: outcomeWords(firing.entry.outcome), evidence: `recorded (line ${firing.line})`, details: [], children: [] };
    const mark = this.model.earlierDefinitions.get(firing.digest);
    if (mark) step.details.push({ text: acceptedRule(this.model, firing, mark, "step").full });
    if (this.seen(firing.digest)) return { ...step, label: `${step.label} (shown above)` };
    if (level >= this.depth) return this.cut(step);
    const definition = hyperedgeDefinition(this.model, firing.entry);
    if (definition && chose(firing.entry)) step.details.push(this.decision(firing.entry, ruleSummary(definition)));
    const derivation = definition ? derivationOf(firing.entry, definition, head) : undefined;
    if (!derivation) {
      step.details.push({ text: "its definition is not in the run's store; each item is followed whole", evidence: "unknown" });
      step.children = firing.entry.items.map((i) => this.source(firing, i.index, level + 1));
      return step;
    }
    this.derived(step, firing, head, derivation, level);
    return step;
  }

  /** The details and source steps of a delivered value, by what it is made of. */
  private derived(step: TraceStep, firing: Line<FiringEntry>, head: string, derivation: NonNullable<ReturnType<typeof derivationOf>>, level: number): void {
    const from = firing.entry.path;
    if (derivation.kind === "whole") {
      this.relate(from, "field", { path: this.sourcePath(firing, derivation.item), line: firing.line }, "derived", derivation.rule);
      if (firing.entry.items.length === 1) step.children = [this.source(firing, derivation.item, level + 1, derivation.rule)];
      else {
        step.details.push({ text: `the delivered value is ${this.sourceName(firing, derivation.item)}, whole`, evidence: `derived: ${derivation.rule}` });
        step.children = [this.source(firing, derivation.item, level + 1)];
      }
      return;
    }
    if (derivation.kind === "replicated") return this.replicated(step, firing, head, derivation, level);
    const items = derivation.kind === "mapped" ? [...new Set(derivation.fields.map((f) => f.item))] : derivation.items;
    if (derivation.kind === "collected") for (const k of items) step.details.push({ text: `/items/${items.indexOf(k)} is ${this.sourceName(firing, k)}`, evidence: `derived: ${derivation.rule}` });
    if (derivation.kind === "mapped") for (const f of derivation.fields) step.details.push({ text: `/${f.field} is ${this.sourceName(firing, f.item)}${f.path ? ` at ${f.path}` : ""}`, evidence: `derived: ${derivation.rule}` });
    if (derivation.kind === "not-recorded") step.details.push({ text: derivation.note, evidence: "unknown" });
    const rule = derivation.kind === "not-recorded" ? undefined : derivation.rule;
    for (const k of items) this.relate(from, "field", { path: this.sourcePath(firing, k), line: firing.line }, derivation.kind === "not-recorded" ? "unknown" : "derived", rule);
    step.children = items.map((k) => this.source(firing, k, level + 1));
  }

  /** replicate with `with`: the added fields from the definition, the others copied from the unit's source. */
  private replicated(step: TraceStep, firing: Line<FiringEntry>, head: string, derivation: { item: number; added: Record<string, unknown> }, level: number): void {
    const value = (this.model.resolved(firing.entry.items[derivation.item]!).value ?? {}) as Record<string, unknown>;
    const shown = (keys: string[], from: Record<string, unknown>) => keys.sort().map((k) => `/${k} = ${JSON.stringify(from[k])}`).join(", ");
    const added = Object.keys(derivation.added);
    const copied = Object.keys(value).filter((k) => !added.includes(k));
    const source = itemSource(this.model, firing, derivation.item);
    const root = source?.entry.kind === "invocation_started" && !deliveredBy(this.model, source as Line<InvocationStarted>);
    step.details.push({ text: shown(added, derivation.added), evidence: `derived: added for ${head} by the hand-off's definition (replicate with)` });
    if (copied.length > 0) step.details.push({ text: shown(copied, value), evidence: `derived: ${this.sourceName(firing, derivation.item)}, copied by replicate (line ${source?.line})` });
    this.relate(firing.entry.path, "field", { path: this.sourcePath(firing, derivation.item), line: firing.line }, "derived", "replicate copies the unit and adds the head's with fields");
    step.children = root ? [] : [this.source(firing, derivation.item, level + 1)];
  }

  /** The step of an item's source: an attempt's output, or a team's input. */
  private source(firing: Line<FiringEntry>, index: number, level: number, folded?: string): TraceStep {
    const source = itemSource(this.model, firing, index);
    this.relate(firing.entry.path, "item", source ? { entry: source.digest, line: source.line, path: this.sourcePath(firing, index) } : {}, source ? "recorded" : "unknown");
    if (!source) return { label: `${firing.entry.items[index]!.instance} (no record)`, evidence: "unknown", details: [], children: [] };
    const attempt = attemptOf(this.model, source)!;
    if (source.entry.kind === "invocation_ended") return this.output(attempt, level, folded);
    const fed = deliveredBy(this.model, attempt.started);
    const label = `${fed ? `${attempt.path}'s input` : "the team's input"}${folded ? ", whole" : ""}`;
    const step: TraceStep = { label, evidence: folded ? `derived: ${folded} (line ${source.line})` : `recorded (line ${source.line})`, details: [], children: [] };
    if (fed && level < this.depth) step.children = [this.firingStep(fed, nameIn(this.model, attempt.started.entry), "delivered by", level + 1, attempt.path)];
    return step;
  }

  private sourceName(firing: Line<FiringEntry>, index: number): string {
    const instance = firing.entry.items[index]!.instance;
    return instance === "input" ? "the team's input" : `${instance}'s output`;
  }

  private sourcePath(firing: Line<FiringEntry>, index: number): string {
    const source = itemSource(this.model, firing, index);
    const attempt = source && attemptOf(this.model, source);
    return attempt?.path ?? firing.entry.items[index]!.instance;
  }

  /** "ranked by uncertainty, smaller first, kept 1: sim-a ranked 2nd, not chosen; sim-b absent (its source failed); sim-c ranked 1st, chosen". */
  private decision(firing: FiringEntry, rule: string): { text: string; clauses: string[] } {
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

  /** Forward: each counting firing that took this attempt's result, and what it did with it. */
  uses(attempt: AttemptLines, level: number): TraceStep[] {
    const ended = attempt.ended;
    if (!ended) return [];
    return takenBy(this.model, ended.digest).map(({ firing, index }) => {
      const use = itemUse(firing.entry, index);
      const state = use === "built-on" ? "built on" : use === "not-selected" ? "used in the decision, not selected" : "nothing was built on it";
      this.relate(attempt.path, "item", { entry: firing.digest, line: firing.line, path: firing.entry.path }, "recorded");
      const step: TraceStep = { label: `item ${index} of the hand-off ${nameIn(this.model, firing.entry)}`, state, evidence: `recorded (line ${firing.line})`, details: [{ text: this.useDetail(firing.entry, index) }], children: [] };
      if (use === "built-on" && level < this.depth) step.children = this.headsOf(firing, level + 1);
      return step;
    });
  }

  /** "admitted; ranked 2nd by uncertainty (0.094547); sim-c was chosen". */
  private useDetail(firing: FiringEntry, index: number): string {
    const admission = firing.admissions.find((a) => a.item === index);
    const item = firing.items[index]!;
    const admitted = !admission ? "not admitted" : admission.admission === "admissible" ? "admitted" : admission.admission === "absent" ? `absent (its source ${absenceWords(item.state)})` : `refused at the hand-off: ${admission.reasons.join("; ")}`;
    const ranking = firing.combine?.ranking ?? [];
    const place = ranking.findIndex((r) => r.item === index);
    const definition = hyperedgeDefinition(this.model, firing);
    const field = definition?.combine.kind === "rank" ? definition.combine.field : "value";
    const ranked = place >= 0 ? [`ranked ${ordinal(place + 1)} by ${field} (${ranking[place]!.value})`] : [];
    const chosen = chosenItems(firing).filter((i) => i !== index).map((i) => firing.items[i]!.instance);
    const others = chose(firing) && chosen.length > 0 && itemUse(firing, index) !== "built-on" ? [`${everyName(chosen)} was chosen`] : [];
    return [admitted, ...ranked, ...others].join("; ");
  }

  /** Forward: the heads that took a firing's deliveries up, and what was built on each. */
  headsOf(firing: Line<FiringEntry>, level: number): TraceStep[] {
    const team = this.model.teams.get(firing.entry.parent);
    return firing.entry.deliveries.flatMap((d) => {
      if (d.status !== "delivered") return [];
      if (d.head === "output") return team ? [this.teamOutput(team.started.entry.path, firing, level)] : [];
      return this.takers(firing, d.head).map((attempt) => {
        const step = this.outputLine(attempt);
        step.label = `${attempt.path}  input, then its output`;
        if (level < this.depth) step.children = this.uses(attempt, level + 1);
        return step;
      });
    });
  }

  private teamOutput(path: string, firing: Line<FiringEntry>, level: number): TraceStep {
    const attempt = this.model.attempts.get(firing.entry.parent)!;
    const step = this.outputLine(attempt);
    step.label = `${path}  output (the team's output)`;
    if (level < this.depth) step.children = this.uses(attempt, level + 1);
    return step;
  }

  takenUp(firing: Line<FiringEntry>, head: string): boolean {
    return this.takers(firing, head).length > 0;
  }

  private takers(firing: Line<FiringEntry>, head: string): AttemptLines[] {
    return [...this.model.attempts.values()].filter((a) => a.started.entry.firing === firing.entry.id && nameIn(this.model, a.started.entry) === head);
  }

  firingRoot(firing: Line<FiringEntry>): TraceStep {
    const step = this.firingStep(firing, firing.entry.deliveries[0]?.head ?? "", "delivered by", 0, firing.entry.path);
    return { ...step, label: `${firing.entry.path}  firing` };
  }

  runRoot(): TraceStep {
    return this.output(rootAttempt(this.model), 0);
  }

  private seen(digest: string): boolean {
    if (this.shown.has(digest)) return true;
    this.shown.add(digest);
    return false;
  }

  private cut(step: TraceStep): TraceStep {
    return { ...step, children: [{ label: "… (more with a greater --depth)", details: [], children: [] }] };
  }

  private relate(from: string, relation: TraceRelation["relation"], to: TraceRelation["to"], evidence: TraceRelation["evidence"], rule?: string): void {
    const entry = to.entry;
    const excluded = entry ? this.model.excluded.get(entry) : undefined;
    const mark = entry ? this.model.earlierDefinitions.get(entry) : undefined;
    this.relations.push({ from, relation, to, evidence, ...(rule ? { rule } : {}), ...(excluded ? { excluded } : {}), ...(mark ? { earlier_definition: mark } : {}) });
  }

  private define(label: string, digest: string, kind: "node" | "hyperedge", path: string): void {
    const at = definitionPath(path);
    const since = this.model.inForceSince(kind, at);
    const inForce = (kind === "node" ? this.model.inForce.nodes : this.model.inForce.hyperedges)[at];
    this.defs.set(`${label} ${digest}`, { label, digest, ...(since > 1 && inForce === digest ? { since } : {}) });
  }

  definitions(): { label: string; digest: string; since?: number }[] {
    const kind = (d: { label: string }) => (d.label.startsWith("node ") ? 0 : 1);
    return [...this.defs.values()].sort((a, b) => kind(a) - kind(b) || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
  }

  /** Entries at the paths this trace followed that a resume ran again: not followed, with why. */
  notFollowed(): string[] {
    const firings = this.model.firings.filter((f) => this.paths.has(f.entry.path) && this.model.excluded.has(f.digest));
    const attempts = [...this.model.attempts.values()].filter((a) => this.paths.has(a.path) && this.model.excluded.has(a.started.digest));
    return [
      ...firings.map((f) => `the hand-off ${nameIn(this.model, f.entry)} at line ${f.line}, ${excludedWhy(this.model, f.digest, "line")}`),
      ...attempts.map((a) => `${a.path} attempt ${a.started.entry.attempt} at line ${a.started.line}, ${excludedWhy(this.model, a.started.digest, "line")}`),
    ];
  }
}
