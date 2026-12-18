/**
 * A trace as text for people and as JSON for agents. The text is a tree:
 * each step's state starts at column 56 and its evidence at column 69 (each
 * at least two spaces after what precedes it); a detail line under a step
 * puts its evidence at column 56; free text wraps at 99 columns like a page.
 */
import type { RunModel } from "../journal/model.js";
import { pieces, wrap } from "../view/mirrors/page.js";
import type { Subject } from "./targets.js";
import type { Trace, TraceStep } from "./trace.js";

const STATE_COLUMN = 56;
const EVIDENCE_COLUMN = 69;
/** The width of a definition's label before its digest. */
const LABEL_WIDTH = 27;

export function traceText(trace: Trace): string {
  const blocks = [[trace.question], tree(trace.root, "", "", true)];
  if (trace.notFollowed.length > 0) blocks.push(wrap(pieces(`Also in this run, not followed: ${trace.notFollowed.join("; ")}.`)));
  if (trace.conclusions.length > 0) blocks.push(trace.conclusions.flatMap((c) => wrap(pieces(c))));
  if (trace.definitions.length > 0) blocks.push(["Definitions:", ...trace.definitions.map((d) => `  ${d.label.padEnd(LABEL_WIDTH)} ${d.digest}${d.since ? ` (in force since line ${d.since})` : ""}`)]);
  if (trace.notRecorded.length > 0) blocks.push(["Not recorded:", ...trace.notRecorded.map((n) => `- ${n}`)]);
  return `${blocks.map((b) => b.join("\n")).join("\n\n")}\n`;
}

/** One step and everything under it: its line, its details, then its children with their connectors. */
function tree(step: TraceStep, prefix: string, childPrefix: string, root: boolean): string[] {
  const head = place(place(`${prefix}${step.label}`, STATE_COLUMN, step.state), EVIDENCE_COLUMN, step.evidence);
  const detailPrefix = root ? "   " : childPrefix;
  const details = step.details.flatMap((d) => (d.evidence ? [place(`${detailPrefix}${d.text}`, STATE_COLUMN, d.evidence)] : wrap(d.clauses ?? pieces(d.text), detailPrefix, detailPrefix)));
  const children = step.children.flatMap((child, i) => {
    const last = i === step.children.length - 1;
    return tree(child, `${childPrefix}${last ? "└─ " : "├─ "}`, `${childPrefix}${last ? "   " : "│  "}`, false);
  });
  return [head, ...details, ...children];
}

/** `value` placed at `column`, or two spaces after `text` when the text reaches it. */
function place(text: string, column: number, value: string | undefined): string {
  return value === undefined ? text : `${text}${" ".repeat(Math.max(2, column - text.length))}${value}`;
}

/** The trace for agents: the same content, `pelagus-trace/1`. */
export function traceJson(trace: Trace, model: RunModel, subject: Subject): object {
  return {
    format: "pelagus-trace/1",
    run: model.run,
    direction: trace.direction,
    target: targetOf(subject),
    steps: trace.relations,
    not_followed: trace.notFollowed,
    definitions: Object.fromEntries(trace.definitions.map((d) => [d.label, { digest: d.digest, ...(d.since ? { since: d.since } : {}) }])),
    conclusions: trace.conclusions,
    not_recorded: trace.notRecorded,
  };
}

function targetOf(subject: Subject): object {
  switch (subject.kind) {
    case "attempt":
      return { path: subject.attempt.path, attempt: subject.attempt.started.entry.attempt, entry: subject.attempt.started.digest, line: subject.attempt.started.line };
    case "firing":
      return { path: subject.firing.entry.path, entry: subject.firing.digest, line: subject.firing.line };
    case "control":
      return { entry: subject.control.digest, line: subject.control.line };
    case "run":
      return { run: true };
  }
}
