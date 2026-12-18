/**
 * What a page says of a run driven from outside, read from the run model:
 * that no scheduler of ours chose its steps; who asked for each step and the
 * reason it stated, labelled as stated (an actor that stated nothing is "not
 * stated", never left out); that the root was given no input of its own;
 * values supplied or set by a caller; and what the run offers next. A team
 * run has none of this, and its pages are unchanged.
 */
import type { Actor, FiringEntry, InvocationStarted } from "@pelagus/spec";
import { isKind, type Line, ownId, readiness, rootPath, type RunModel, type TeamAttempt } from "../../journal/model.js";
import type { JournalLine } from "../../journal/reader.js";
import { nameIn, producedEarlier, storedJson, teamHyperedges } from "../../read-run.js";
import { contentReferences } from "../../content/references.js";
import { command, type PageContext } from "./context.js";
import { headName } from "./firing-sentences.js";
import { cell, paragraph, table } from "./page.js";
import { actorStated, actorWords, everyName, failureWords, outcomeWords, statedReason } from "./vocabulary.js";

/** A caller's stated reason is cut to this many characters in a table cell; the record holds it whole. */
const REASON_CELL = 120;

export function drivenFromOutside(model: RunModel): boolean {
  return model.runStarted.lock.compared.schedule === "outside";
}

/** The actor document an entry names, as stored (undefined when missing). */
export function actorOf(model: RunModel, by: string | undefined): Actor | undefined {
  return by === undefined ? undefined : (storedJson(model, by) as Actor | undefined);
}

/** "asked for by person Ada (stated reason: one study at three resolutions)", or "(stated)" with no reason; a script's reason joins what is said of it. */
export function askedFor(model: RunModel, entry: { by?: string; stated_reason?: string }): string {
  const who = actorStated(actorOf(model, entry.by));
  const reason = entry.stated_reason;
  if (reason === undefined) return `asked for by ${who}`;
  if (who.endsWith(" (stated)")) return `asked for by ${who.slice(0, -" (stated)".length)} (${statedReason(reason)})`;
  if (who.endsWith(")")) return `asked for by ${who.slice(0, -1)}; ${statedReason(reason)})`;
  return `asked for by ${who} (${statedReason(reason)})`;
}

/** The "Driven from outside" section: who acted, how often, and one row per step asked for, in journal order. */
export function whoActed(ctx: PageContext): string {
  const opener = actorOf(ctx.model, ctx.model.runStarted.by);
  const rows = [{ line: 1, step: "opened the run", by: actorWords(opener), stated: opener?.kind !== "unknown", reason: "", outcome: "opened" }, ...askedSteps(ctx)];
  const acts = new Map<string, number>();
  for (const row of rows) acts.set(row.by, (acts.get(row.by) ?? 0) + 1);
  const who = [...acts].map(([by, n]) => `${by}, ${n} step${n === 1 ? "" : "s"}`).join("; ");
  const stated = rows.filter((r) => r.stated).length;
  const said = stated === rows.length ? ", who said who it was" : stated === 0 ? ", none of whom said who it was" : "; not every caller said who it was";
  const head = paragraph(
    `**Driven from outside.** No scheduler of PELAGUS chose these steps; each was asked for by a caller${said}. Who acted (as each stated it): ${who}. Reasons are the caller's own words; nothing checks them.`,
  );
  return `${head}\n\n${table(["Line", "Step", "Asked for by", "Stated reason", "Outcome"], rows.map((r) => [String(r.line), r.step, r.by, r.reason, r.outcome].map(cell)))}`;
}

interface AskedStep {
  line: number;
  step: string;
  by: string;
  /** Whether the caller said who it was (its actor is not `unknown`). */
  stated: boolean;
  reason: string;
  outcome: string;
}

/** Every step a caller asked for after the opening (which has its own row): each firing, each attempt it started, and the end. */
function askedSteps(ctx: PageContext): AskedStep[] {
  const model = ctx.model;
  return model.read.lines.flatMap((line): AskedStep[] => {
    const entry = line.entry as { by?: string; stated_reason?: string };
    if (line.line <= 2 || entry.by === undefined || line.entry.kind === "control") return [];
    const actor = actorOf(model, entry.by);
    const by = actorWords(actor);
    const reason = entry.stated_reason === undefined ? "" : entry.stated_reason.length > REASON_CELL ? `${entry.stated_reason.slice(0, REASON_CELL - 1)}…` : entry.stated_reason;
    const what = stepOf(model, line);
    return what ? [{ by, stated: actor?.kind !== "unknown", reason, ...what, line: what.line ?? line.line }] : [];
  });
}

/** A step and its outcome; the end is numbered by the root's end, the first line `end` writes. */
function stepOf(model: RunModel, line: JournalLine): { step: string; outcome: string; line?: number } | undefined {
  if (isKind(line, "firing")) return firingStep(model, line);
  if (isKind(line, "invocation_started")) return attemptStep(model, line);
  if (!isKind(line, "run_ended")) return undefined;
  const rootEnd = model.invocations.get(rootPath(model))?.[0]?.ended;
  return { step: "ended the run", outcome: line.entry.state === "succeeded" ? "finished" : "failed", ...(rootEnd ? { line: rootEnd.line } : {}) };
}

function firingStep(model: RunModel, line: Line<FiringEntry>): { step: string; outcome: string } {
  const f = line.entry;
  const supplied = f.items.some((i) => i.instance === "input" && i.record === undefined);
  const heads = f.deliveries.filter((d) => d.status === "delivered").map((d) => headName(d.head));
  const outcome = f.outcome === "delivered" ? `handed on to ${heads.join(", ")}` : outcomeWords(f.outcome);
  return { step: `${nameIn(model, f)}${supplied ? ", with the team's input supplied" : ""}`, outcome };
}

function attemptStep(model: RunModel, line: Line<InvocationStarted>): { step: string; outcome: string } {
  const e = line.entry;
  const with_ = e.firing === null ? ", with its input supplied" : e.set ? `, with ${everyName(Object.keys(e.set))} set` : "";
  const step = `${nameIn(model, e)}${e.attempt > 1 ? ` (attempt ${e.attempt})` : ""}${with_}`;
  const ended = model.attempts.get(line.digest)?.ended?.entry;
  const outcome = !ended ? "started; no result recorded" : ended.state === "succeeded" ? "finished" : failureWords(ended.failure!, ended.state);
  return { step, outcome };
}

/** The open root's "What it was given": nothing of its own, and the hand-offs from the team's input that brought its values. */
export function rootGiven(ctx: PageContext, root: TeamAttempt): string {
  const fromInput = ctx.model.firings.filter((f) => f.entry.parent === root.started.digest && f.entry.items.some((i) => i.instance === "input"));
  const where = fromInput.length === 0 ? "none has been made yet" : fromInput.map((f) => `${nameIn(ctx.model, f.entry)}, journal line ${f.line}`).join("; ");
  return paragraph(`**What it was given.** No input of its own: its values arrived with each hand-off from the team's input (${where}).`);
}

/** Supplied content equal to content a node produced earlier: what it equals, said for each file. */
export function sameContentNotes(model: RunModel, line: JournalLine, value: unknown, supplier: string): string[] {
  const found = contentReferences(value);
  if (!found.ok) return [];
  return found.value.flatMap(({ at, reference }) => {
    const produced = producedEarlier(model, reference.$content, line.line);
    return produced ? [`${at || "/"}: supplied by ${supplier}; the same content as ${produced.what} (line ${produced.line}), not handed on by a hand-off (equal bytes).`] : [];
  });
}

/** How a hand-off of a run driven from outside stands while it waits to be asked for: ready, or waiting for its tails; undefined once it has fired and is not ready again. */
export function notAskedYet(team: TeamAttempt, model: RunModel, id: string): string | undefined {
  const hyperedge = teamHyperedges(model, team).find((h) => h.id === id);
  if (!hyperedge) return undefined;
  const { ready, waiting } = readiness(team, id, [...new Set(hyperedge.definition.from.map((t) => t.instance))]);
  if (ready) return "ready: all its sources have ended; not asked for yet";
  if (team.firings.has(id)) return undefined;
  return waiting.length > 0 ? `not asked for yet; waiting for ${everyName(waiting)}` : "not asked for yet; it takes the team's input from the caller";
}

/** What an open run offers next: the deliveries waiting, the hand-offs ready, its status, and how to end it. */
export function openNext(ctx: PageContext, root: TeamAttempt): string[] {
  const pending = ctx.model.pending.filter((p) => p.firing.entry.parent === root.started.digest);
  const heads = [...new Set(pending.map((p) => p.head))];
  // One delivery waiting: invoke takes it. Several: invoke refuses without --delivery, so each is offered by its line.
  const invoke = heads.flatMap((head) => {
    const lines = pending.filter((p) => p.head === head).map((p) => p.firing.line);
    return lines.length === 1 ? [command(ctx, "invoke", head)] : lines.map((line) => command(ctx, "invoke", head, "--delivery", String(line)));
  });
  const ready = teamHyperedges(ctx.model, root).filter((h) => readiness(root, h.id, [...new Set(h.definition.from.map((t) => t.instance))]).ready).map((h) => h.id);
  return [...invoke, ...ready.map((id) => command(ctx, "fire", id)), command(ctx, "status"), `${command(ctx, "end", '--failed "<why>"')}`];
}

/** The instance an attempt's start is a use of, in the team attempt it belongs to (its own segment without `@n`). */
export function instanceOf(model: RunModel, entry: Pick<InvocationStarted, "path" | "parent">): string {
  const team = entry.parent === null ? undefined : model.teams.get(entry.parent);
  return (team && ownId(entry.path, team.members)) ?? nameIn(model, entry);
}
