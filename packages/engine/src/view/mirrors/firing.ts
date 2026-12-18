/**
 * The page of one firing of a hand-off: what it took from each tail, what it
 * decided and why, what each head received, and the rule it ran under; for
 * one asked for from outside, by whom and why (as stated), and what the
 * caller supplied or left out. A
 * firing a resume ran again says first that it no longer counts; one kept
 * under a definition the operator accepted says first what the rule was then
 * and is now.
 */
import type { CanonicalHyperedge, FiringEntry } from "@pelagus/spec";
import type { Line } from "../../journal/model.js";
import { chose, chosenItems } from "../../provenance/relations.js";
import { hyperedgeDefinition, nameIn } from "../../read-run.js";
import { command, type PageContext } from "./context.js";
import { shownValue } from "./facts.js";
import { headName, ruleClauses, ruleRows, tailName } from "./firing-sentences.js";
import { acceptedRule, excludedWhy, leadingLimit, type Limit, shortfall } from "./limits.js";
import { cell, heading, list, nextActions, page, paragraph, table } from "./page.js";
import { absenceWords, actorStated, actorWords, admissionWords, everyName, GIVEN_TO_THE_TEAM, names, ordinal, outcomeWords, sourceStateWords, time } from "./vocabulary.js";
import { actorOf, askedFor, sameContentNotes } from "./outside.js";

export function firingPage(ctx: PageContext, firing: Line<FiringEntry>): string {
  const definition = hyperedgeDefinition(ctx.model, firing.entry);
  const excluded = excludedWhy(ctx.model, firing.digest, "journal line");
  const asked = firing.entry.by === undefined ? "" : `, ${askedFor(ctx.model, firing.entry)}`;
  return page([
    heading(title(ctx, firing, excluded !== undefined)),
    paragraph(`\`${firing.entry.path}\`, a hand-off from ${ends(firing.entry, definition)}${asked}.`),
    definition ? undefined : paragraph("Its definition is not in the run's store, so its rule cannot be shown."),
    leading(ctx, firing, definition, excluded),
    decision(firing.entry, definition, excluded !== undefined),
    itemsTable(ctx, firing.entry, definition),
    sameContent(ctx, firing),
    received(firing.entry, ctx),
    delivered(ctx, firing),
    definition ? `**Rule.**\n\n${table(["Stage", "Setting", "What it does"], ruleRows(definition).map((r) => r.map(cell)))}` : undefined,
    paragraph(`**State.** ${outcomeWords(firing.entry.outcome)}${excluded ? "; it no longer counts" : ""}. Recorded at ${time(firing.entry.at)}.`),
    others(ctx, firing),
    nextActions(next(ctx, firing, excluded !== undefined)),
  ]);
}

function title(ctx: PageContext, firing: Line<FiringEntry>, excluded: boolean): string {
  const name = nameIn(ctx.model, firing.entry);
  const f = firing.entry;
  if (excluded) return `${name} (journal line ${firing.line}) no longer counts: it was run again`;
  if (f.outcome === "not_fired") return `${name} did not take place: ${names(missing(f).map((i) => `${i.instance} ${absenceWords(i.state)}`))}`;
  if (f.outcome === "rejected") return `${name} handed nothing on: nothing was admissible`;
  if (f.outcome === "failed") return `${name} failed: ${f.reason ?? "one of its stages stopped with an error"}`;
  const heads = f.deliveries.filter((d) => d.status === "delivered").map((d) => headName(d.head));
  return `${name} handed ${what(f)} to ${heads.join(", ")}`;
}

/** What was handed on: the result of the one source chosen, the team's input, or the results of several. */
function what(f: FiringEntry): string {
  const sources = [...new Set(chosenItems(f).map((i) => f.items[i]!.instance))];
  if (sources.length === 1) return sources[0] === "input" ? "the team's input" : `${sources[0]}'s result`;
  return sources.length === 0 ? "a value" : `the results of ${everyName(sources)}`;
}

const missing = (f: FiringEntry) => f.items.filter((item) => item.state !== "succeeded");

function ends(f: FiringEntry, definition: CanonicalHyperedge | undefined): string {
  const tails = definition ? definition.from.map(tailName) : [...new Set(f.items.map((i) => tailName({ instance: i.instance, optional: i.optional })))];
  const heads = definition ? definition.to.map((t) => headName(t.instance)) : f.deliveries.map((d) => headName(d.head));
  return `${tails.join(", ")} to ${heads.join(", ")}`;
}

function leading(ctx: PageContext, firing: Line<FiringEntry>, definition: CanonicalHyperedge | undefined, excluded: string | undefined): string | undefined {
  const limits: Limit[] = [];
  if (excluded) limits.push({ full: `It no longer counts: it was ${excluded}.`, short: "It no longer counts." });
  const mark = ctx.model.earlierDefinitions.get(firing.digest);
  if (mark) limits.push(acceptedRule(ctx.model, firing, mark, "own"));
  const short = shortfall(firing.entry, definition);
  if (short) limits.push({ full: short, short });
  const text = leadingLimit(limits);
  return text ? paragraph(`**Leading limit.** ${text}`) : undefined;
}

/** What a choosing hand-off decided: its rule as a sentence, and which source was chosen. */
function decision(f: FiringEntry, definition: CanonicalHyperedge | undefined, excluded: boolean): string | undefined {
  const clauses = definition ? ruleClauses(definition) : [];
  if (clauses.length === 0 || f.outcome !== "delivered") return undefined;
  const rule = clauses.join("; ");
  const field = definition?.combine.kind === "rank" ? definition.combine.field : undefined;
  const chosen = chosenItems(f).map((i) => {
    const ranked = f.combine?.ranking?.find((r) => r.item === i);
    return `${f.items[i]!.instance} was chosen${ranked && field ? `, with ${field} ${ranked.value}` : ""}`;
  });
  const label = excluded ? "What it decided before it was run again." : "Decision.";
  return paragraph(`**${label}** ${rule[0]!.toUpperCase()}${rule.slice(1)}. ${chosen.join("; ")}.`);
}

/** Supplied content of the team's input equal to content a node produced earlier, said for each file. */
function sameContent(ctx: PageContext, firing: Line<FiringEntry>): string | undefined {
  const input = firing.entry.items.find((i) => i.instance === "input" && i.record === undefined);
  const value = input && ctx.model.resolved(input).value;
  const notes = value === undefined ? [] : sameContentNotes(ctx.model, firing, value, actorWords(actorOf(ctx.model, firing.entry.by)));
  return notes.length > 0 ? paragraph(`**Same content.** ${notes.join(" ")}`) : undefined;
}

/** How an item arrived: from its source's end, or, with no record, as the team's input a caller supplied or a tail a caller left out. */
function arrivedAs(ctx: PageContext, f: FiringEntry, item: FiringEntry["items"][number]): string {
  if (item.record !== undefined || f.by === undefined) return item.instance === "input" ? GIVEN_TO_THE_TEAM : sourceStateWords(item.state, item.failure);
  const who = actorOf(ctx.model, f.by);
  if (item.instance !== "input") return `left out by ${actorWords(who)}`;
  return item.state === "succeeded" ? `supplied by ${actorStated(who)}` : `supplied by ${actorStated(who)}; ${sourceStateWords(item.state, item.failure)}`;
}

/** One row per tail: how it arrived, whether it was admitted, its rank, and whether it was chosen. */
function itemsTable(ctx: PageContext, f: FiringEntry, definition: CanonicalHyperedge | undefined): string {
  const field = definition?.combine.kind === "rank" ? definition.combine.field : "value";
  const ranking = f.combine?.ranking;
  const narrows = chose(f);
  const chosen = new Set(chosenItems(f));
  const header = ["From", "Arrived as", ...(f.admissions.length > 0 ? ["Admission"] : []), ...(ranking ? ["Rank"] : []), ...(narrows ? ["Outcome"] : [])];
  const rows = f.items.map((item) => {
    const admission = f.admissions.find((a) => a.item === item.index);
    const place = ranking?.findIndex((r) => r.item === item.index) ?? -1;
    const rank = place >= 0 ? `${ordinal(place + 1)} (${field} ${ranking![place]!.value})` : "not ranked";
    const from = item.instance === "input" ? "the team's input" : item.instance;
    const arrived = arrivedAs(ctx, f, item);
    const admitted = admission ? [admissionWords(admission.admission, item.state, admission.reasons)] : f.admissions.length > 0 ? ["not admitted"] : [];
    return [from, arrived, ...admitted, ...(ranking ? [rank] : []), ...(narrows ? [chosen.has(item.index) ? "chosen" : "not chosen"] : [])].map(cell);
  });
  return table(header, rows);
}

/** What each head received, when a hand-off gave several heads their own values. */
function received(f: FiringEntry, ctx: PageContext): string | undefined {
  const given = f.deliveries.filter((d) => d.status === "delivered");
  if (given.length < 2) return undefined;
  const facts = { model: ctx.model, validator: ctx.validator, reporter: "", linkValues: false };
  const rows = given.map((d) => [headName(d.head), shownValue(ctx.model.value(d, "value"), "", facts)].map(cell));
  return `**What each received.**\n\n${table(["To", "Value"], rows)}`;
}

/** What became of each head: took its input up, has not yet, was never reached, or was not run and why. */
function delivered(ctx: PageContext, firing: Line<FiringEntry>): string {
  const f = firing.entry;
  const taken = (head: string) => headPaths(ctx, firing, head).taken.length > 0;
  const got = f.deliveries.filter((d) => d.status === "delivered" && d.head !== "output" && taken(d.head)).map((d) => d.head);
  const out = f.deliveries.some((d) => d.status === "delivered" && d.head === "output");
  const handedBack = ctx.model.teams.get(f.parent)?.output?.firing.digest === firing.digest;
  const waiting = f.deliveries.filter((d) => d.status === "delivered" && d.head !== "output" && !taken(d.head)).map((d) => d.head);
  const skipped = f.deliveries.filter((d) => d.status === "skipped").map((d) => headName(d.head));
  const blocked = f.deliveries.filter((d) => d.status === "blocked").map((d) => headName(d.head));
  const because = names(missing(f).map((i) => `${i.instance} ${absenceWords(i.state)}`));
  const notYet = ctx.model.excluded.has(firing.digest) ? `Its delivery to ${everyName(waiting)} was never taken up.` : `${everyName(waiting)} ${waiting.length === 1 ? "has" : "have"} not started on it.`;
  const sentences = [
    got.length === 1 ? `${sentenceStart(got[0]!)} received its input.` : got.length > 1 ? `${sentenceStart(everyName(got))} each received their input.` : "",
    out ? (handedBack ? "It reached the team's output." : "Its delivery to the team's output does not count: the team's output came from another hand-off.") : "",
    waiting.length > 0 ? notYet : "",
    skipped.length > 0 ? `${sentenceStart(everyName(skipped))} ${skipped.length === 1 ? "was" : "were"} not run: nothing was handed on.` : "",
    blocked.length > 0 ? `${sentenceStart(everyName(blocked))} ${blocked.length === 1 ? "was" : "were"} not run: ${missing(f).length > 0 ? `${because} earlier` : "the hand-off failed"}.` : "",
  ];
  return paragraph(`**Delivered.** ${sentences.filter((s) => s !== "").join(" ")}`);
}

/** A name at the start of a sentence: instance ids stay as written; "the team's ..." is capitalised. */
function sentenceStart(text: string): string {
  return text.startsWith("the ") ? `T${text.slice(1)}` : text;
}

/** The invocations a head of this firing took up (their paths), as the journal has them. */
function headPaths(ctx: PageContext, firing: Line<FiringEntry>, head: string): { taken: string[] } {
  const taken = [...ctx.model.attempts.values()].filter((a) => a.started.entry.firing === firing.entry.id && nameIn(ctx.model, a.started.entry) === head).map((a) => a.path);
  return { taken: [...new Set(taken)] };
}

/** The invocation path an item's record (an attempt's end) belongs to. */
function tailPath(ctx: PageContext, record: string | undefined): string[] {
  const ended = record ? ctx.model.entry(record) : undefined;
  return ended && "path" in ended.entry ? [ended.entry.path] : [];
}

/** The other firings at the same path, each with the command that shows it. */
function others(ctx: PageContext, firing: Line<FiringEntry>): string | undefined {
  const at = ctx.model.firings.filter((f) => f.entry.path === firing.entry.path && f.digest !== firing.digest);
  if (at.length === 0) return undefined;
  const items = at.map((f) => `journal line ${f.line}: ${outcomeWords(f.entry.outcome)}${ctx.model.excluded.has(f.digest) ? "; it no longer counts" : ""}. ${command(ctx, "show", f.entry.path, "--line", String(f.line))}`);
  return `**Other firings at this path.**\n${list(items)}`;
}

function next(ctx: PageContext, firing: Line<FiringEntry>, excluded: boolean): string[] {
  const f = firing.entry;
  const record = `[The record](record.json) (journal line ${firing.line})`;
  if (excluded) return [command(ctx, "show", f.path), command(ctx, "trace", f.path, "--line", String(firing.line), "--forward"), record];
  if (f.outcome === "not_fired") return [...missing(f).flatMap((i) => tailPath(ctx, i.record)).map((path) => command(ctx, "show", path)), record];
  const team = ctx.model.teams.get(f.parent)?.started.entry.path;
  const heads = f.deliveries.filter((d) => d.status === "delivered").flatMap((d) => (d.head === "output" ? (team ? [team] : []) : headPaths(ctx, firing, d.head).taken));
  const shows = heads.map((path) => command(ctx, "show", path));
  return [...shows, ...(heads[0] ? [command(ctx, "trace", heads[0])] : []), record];
}
