/**
 * Trace forward: what was built on an attempt's output, or on a firing's
 * deliveries. Each place it reached is "built on", "used in the decision,
 * not selected", or "nothing was built on it".
 */
import type { FiringEntry } from "@pelagus/spec";
import type { AttemptLines, Line, RunModel } from "../journal/model.js";
import { hyperedgeDefinition, nameIn } from "../read-run.js";
import { excludedMark, excludedWhy } from "../view/mirrors/limits.js";
import { absenceWords, everyName, ordinal, outcomeWords, sizeWords } from "../view/mirrors/vocabulary.js";
import { chose, chosenItems, itemUse, takenBy } from "./relations.js";
import type { Subject } from "./targets.js";
import { rootAttempt, type Trace, type TraceOptions, type TraceStep, Walk } from "./trace.js";

/** The trace forward from a subject: what was built on its output, or on a firing's deliveries. */
export function traceForward(model: RunModel, subject: Subject, options: TraceOptions = {}): Trace {
  const walk = new Walk(model, options.depth ?? Infinity);
  if (subject.kind === "firing") return forwardOfFiring(walk, subject.firing);
  const attempt = subject.kind === "attempt" ? subject.attempt : rootAttempt(model);
  const root = walk.outputLine(attempt);
  root.children = uses(walk, attempt, 1);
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
  root.children = headsOf(walk, firing, 1);
  const waiting = firing.entry.deliveries.filter((d) => d.status === "delivered" && d.head !== "output" && !takenUp(walk, firing, d.head)).map((d) => d.head);
  const allExcluded = root.children.every((c) => c.state?.includes(", excluded"));
  const conclusions =
    root.children.length > 0
      ? excluded && allExcluded
        ? ["What was built on it no longer counts either: it was run again too."]
        : []
      : excluded
        ? [`Nothing was built on it: its delivery to ${everyName(waiting)} was never taken up before the run stopped, and it no longer counts.`]
        : [`Nothing was built on it: ${waiting.length > 0 ? `its delivery to ${everyName(waiting)} has not been taken up` : "it delivered nothing"}.`];
  const question = `What was built on the hand-off ${nameIn(model, firing.entry)} at journal line ${firing.line}?`;
  return { direction: "forward", question, root, relations: walk.relations, notFollowed: [], definitions: [], conclusions, notRecorded: [] };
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

/** Forward: each counting firing that took this attempt's result, and what it did with it. */
function uses(w: Walk, attempt: AttemptLines, level: number): TraceStep[] {
  const ended = attempt.ended;
  if (!ended) return [];
  return takenBy(w.model, ended.digest, w.model.excluded.has(attempt.started.digest)).map(({ firing, index }) => {
    const use = itemUse(firing.entry, index);
    const state = marked(w, firing.digest, use === "built-on" ? "built on" : use === "not-selected" ? "used in the decision, not selected" : "nothing was built on it");
    w.relate(attempt.path, "item", { entry: firing.digest, line: firing.line, path: firing.entry.path }, "recorded");
    const step: TraceStep = { label: `item ${index} of the hand-off ${nameIn(w.model, firing.entry)}`, state, evidence: `recorded (line ${firing.line})`, details: [{ text: useDetail(w, firing.entry, index) }], children: [] };
    if (use === "built-on" && level < w.depth) step.children = headsOf(w, firing, level + 1);
    return step;
  });
}

/** "admitted; ranked 2nd by uncertainty (0.094547); sim-c was chosen". */
function useDetail(w: Walk, firing: FiringEntry, index: number): string {
  const admission = firing.admissions.find((a) => a.item === index);
  const item = firing.items[index]!;
  const admitted = !admission ? "not admitted" : admission.admission === "admissible" ? "admitted" : admission.admission === "absent" ? `absent (its source ${absenceWords(item.state)})` : `refused at the hand-off: ${admission.reasons.join("; ")}`;
  const ranking = firing.combine?.ranking ?? [];
  const place = ranking.findIndex((r) => r.item === index);
  const definition = hyperedgeDefinition(w.model, firing);
  const field = definition?.combine.kind === "rank" ? definition.combine.field : "value";
  const ranked = place >= 0 ? [`ranked ${ordinal(place + 1)} by ${field} (${ranking[place]!.value})`] : [];
  const chosen = chosenItems(firing).filter((i) => i !== index).map((i) => firing.items[i]!.instance);
  const others = chose(firing) && chosen.length > 0 && itemUse(firing, index) !== "built-on" ? [`${everyName(chosen)} was chosen`] : [];
  return [admitted, ...ranked, ...others].join("; ");
}

/** Forward: the heads that took a firing's deliveries up, and what was built on each. */
function headsOf(w: Walk, firing: Line<FiringEntry>, level: number): TraceStep[] {
  const team = w.model.teams.get(firing.entry.parent);
  return firing.entry.deliveries.flatMap((d) => {
    if (d.status !== "delivered") return [];
    // The team's output is followed only from the firing the model says handed it back, never because this one also delivered to `output`.
    if (d.head === "output") return team?.output?.firing.digest === firing.digest ? [teamOutput(w, team.started.entry.path, firing, level)] : [];
    return takers(w, firing, d.head).map((attempt) => {
      const step = w.outputLine(attempt);
      step.label = `${attempt.path}  input, then its output`;
      step.state = marked(w, attempt.started.digest, step.state!);
      if (level < w.depth) step.children = uses(w, attempt, level + 1);
      return step;
    });
  });
}

function teamOutput(w: Walk, path: string, firing: Line<FiringEntry>, level: number): TraceStep {
  const attempt = w.model.attempts.get(firing.entry.parent)!;
  const step = w.outputLine(attempt);
  step.label = `${path}  output (the team's output)`;
  step.state = marked(w, attempt.started.digest, step.state!);
  if (level < w.depth) step.children = uses(w, attempt, level + 1);
  return step;
}

/** A state, with "excluded (run again at line n)" when the entry no longer counts: excluded work is never shown as current. */
function marked(w: Walk, digest: string, state: string): string {
  const mark = excludedMark(w.model, digest);
  return mark ? `${state}, ${mark}` : state;
}

function takenUp(w: Walk, firing: Line<FiringEntry>, head: string): boolean {
  return takers(w, firing, head).length > 0;
}

function takers(w: Walk, firing: Line<FiringEntry>, head: string): AttemptLines[] {
  return [...w.model.attempts.values()].filter((a) => a.started.entry.firing === firing.entry.id && nameIn(w.model, a.started.entry) === head);
}
