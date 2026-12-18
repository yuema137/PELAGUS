/**
 * The page of one attempt of a program node: what happened, what came of
 * it, what it was given and produced, its logs and times, and its other
 * attempts. An attempt that was stopped or found unfinished, ran under a
 * definition the operator accepted, or was run again says so first.
 */
import type { FiringEntry, InterruptionDetails, InvocationEnded } from "@pelagus/spec";
import { type AttemptLines, attemptsBudget, type Line } from "../../journal/model.js";
import { annotatedValues } from "../../outcome.js";
import { chose, deliveredBy, itemUse, takenBy } from "../../provenance/relations.js";
import { labelOf, nameIn, nodeSchemas, programSources } from "../../read-run.js";
import { command, type PageContext } from "./context.js";
import { attachments, fieldsTable, type FactsContext } from "./facts.js";
import { headName } from "./firing-sentences.js";
import { acceptedNode, excludedWhy, interruptedOwn, leadingLimit, type Limit, notRecordedOfProgram, verdictLimits } from "./limits.js";
import { heading, list, nextActions, page, paragraph } from "./page.js";
import { absenceWords, blameWords, counted, everyName, failureCause, failureWords, groupSentence, missingFieldWords, names, sizeWords, span, stoppedWords, time, uncountedWhy } from "./vocabulary.js";

export function invocationPage(ctx: PageContext, attempt: AttemptLines): string {
  const all = ctx.model.invocations.get(attempt.path) ?? [attempt];
  const at = all.indexOf(attempt);
  const ended = attempt.ended;
  return page([
    heading(title(ctx, attempt, at === all.length - 1)),
    paragraph(`${identity(ctx, attempt, "node")} ${description(ctx, attempt)}`.trim()),
    leading(ctx, attempt),
    paragraph(`**What happened.** ${happened(ctx, attempt)}`),
    attemptsList(ctx, "Earlier attempts.", all.slice(0, at)),
    attemptsList(ctx, "Later attempts.", all.slice(at + 1)),
    at === all.length - 1 ? cameOf(ctx, attempt) : undefined,
    given(ctx, attempt),
    ended ? produced(ctx, attempt, ended) : undefined,
    ended ? paragraph(`**Logs.** ${logs(ended.entry)}`) : undefined,
    paragraph(`**State.** ${ended ? span(attempt.started.entry.at, ended.entry.at) : `Started ${time(attempt.started.entry.at)}; no result recorded as of ${time(ctx.last.at)}.`}`),
    paragraph(`**Not recorded.** ${notRecordedOfProgram(programSources(ctx.model, attempt.started.entry.node))}`),
    nextActions(next(ctx, attempt, at === all.length - 1)),
  ]);
}

function title(ctx: PageContext, attempt: AttemptLines, last: boolean): string {
  const name = nameIn(ctx.model, attempt.started.entry);
  const a = attempt.started.entry.attempt;
  const ended = attempt.ended?.entry;
  if (ctx.model.excluded.has(attempt.started.digest)) return `${name} (journal line ${attempt.started.line}) no longer counts: it was run again`;
  if (!ended) return `${name} started; no result recorded`;
  if (ended.state === "succeeded") return a === 1 ? `${name} finished` : `${name} finished on attempt ${a}`;
  const failure = ended.failure!;
  if (failure.class === "interrupted") {
    const stopped = (failure.details as InterruptionDetails).interruption === "stopped";
    return `${name} attempt ${a} was ${stopped ? "stopped when the run was interrupted" : "found unfinished after a crash"}`;
  }
  if (last) return `${name} ${ended.state === "refused" ? "was " : ""}${failureWords(failure, ended.state)}`;
  const n = attemptsBudget(attempt, name, ctx.store);
  return `${name} ${ended.state === "refused" ? "was not run" : "failed"} on attempt ${a} of ${n}: ${failureCause(failure)}`;
}

/** "`path`, node `id`, attempt a of n." with the budget sentence when an earlier attempt does not count. */
export function identity(ctx: PageContext, attempt: AttemptLines, kind: "node" | "team"): string {
  const name = nameIn(ctx.model, attempt.started.entry);
  const all = ctx.model.invocations.get(attempt.path) ?? [attempt];
  const n = attemptsBudget(attempt, name, ctx.store);
  const a = attempt.started.entry.attempt;
  const uncounted = all.slice(0, all.indexOf(attempt)).flatMap((e) => {
    const why = uncountedWhy(e.ended?.entry.failure, ctx.model.excluded.has(e.started.digest));
    return why ? [{ a: e.started.entry.attempt, why }] : [];
  });
  const head = `\`${attempt.path}\`, ${kind} \`${labelOf(ctx.model, attempt.path)?.id ?? name}\`, attempt ${a}`;
  if (uncounted.length === 0) return `${head} of ${n}.`;
  const reasons = [...new Set(uncounted.map((u) => u.why))].map((why) => {
    const numbers = uncounted.filter((u) => u.why === why).map((u) => String(u.a));
    return numbers.length === 1 ? `attempt ${numbers[0]} does not count, because it was ${why}` : `attempts ${everyName(numbers)} do not count, because they were ${why}`;
  });
  return `${head}. It may use ${counted(n, "attempt")}; ${reasons.join("; ")}.`;
}

/** The node's own description, on one line. */
export function description(ctx: PageContext, attempt: AttemptLines): string {
  return (labelOf(ctx.model, attempt.path)?.description ?? "").replace(/\s+/g, " ").trim();
}

function leading(ctx: PageContext, attempt: AttemptLines): string | undefined {
  const limits: Limit[] = [];
  const excluded = excludedWhy(ctx.model, attempt.started.digest, "journal line");
  if (excluded) limits.push({ full: `It no longer counts: it was ${excluded}.`, short: "It no longer counts." });
  const mark = ctx.model.earlierDefinitions.get(attempt.started.digest);
  if (mark) limits.push(acceptedNode(ctx.model, attempt, mark, "own"));
  const failure = attempt.ended?.entry.failure;
  if (failure?.class === "interrupted") limits.push({ full: interruptedOwn(failure.details as InterruptionDetails), short: interruptedOwn(failure.details as InterruptionDetails) });
  const output = attempt.ended ? ctx.model.value(attempt.ended.entry, "output") : undefined;
  const schema = nodeSchemas(ctx.model, attempt.started.entry.node).output;
  if (output !== undefined && schema) limits.push(...verdictLimits(annotatedValues(schema, output, ctx.validator), reporter(ctx, attempt)));
  const text = leadingLimit(limits);
  return text ? paragraph(`**Leading limit.** ${text}`) : undefined;
}

const reporter = (ctx: PageContext, attempt: AttemptLines) => labelOf(ctx.model, attempt.path)?.id ?? nameIn(ctx.model, attempt.started.entry);

/** What happened to an attempt, in one or two sentences. */
export function happened(ctx: PageContext, attempt: AttemptLines): string {
  const ended = attempt.ended?.entry;
  if (!ended) return `started; no result recorded as of ${time(ctx.last.at)}.`;
  if (ended.state === "succeeded") return "finished; its output matched its schema.";
  const failure = ended.failure!;
  if (failure.class === "interrupted") {
    const details = failure.details as InterruptionDetails;
    if (details.interruption === "stopped") return `${stoppedWords(failure)}.`;
    return [`${failureWords(failure, ended.state)}.`, groupSentence(details)].filter((s) => s !== undefined).join(" ");
  }
  const head = `${failureWords(failure, ended.state)} (${blameWords(failure.blame)})`;
  const reason = missingFieldWords(failure);
  const evidence = exitWords(ended.evidence);
  if (reason) return `${head}. ${evidence ? `${evidence}; ${reason}` : `${reason[0]!.toUpperCase()}${reason.slice(1)}`}.`;
  return `${head}: "${failure.message}".${evidence ? ` ${evidence}.` : ""}`;
}

function exitWords(evidence: InvocationEnded["evidence"]): string | undefined {
  if (evidence.signal) return `It was ended by ${evidence.signal}`;
  if (evidence.exit_code === 0) return "Exit code 0: the program ran to its end";
  return typeof evidence.exit_code === "number" ? `Exit code ${evidence.exit_code}` : undefined;
}

function attemptsList(ctx: PageContext, label: string, attempts: AttemptLines[]): string | undefined {
  if (attempts.length === 0) return undefined;
  const items = attempts.map((a) => {
    const gone = ctx.model.excluded.has(a.started.digest) ? " It no longer counts (run again)." : "";
    return `attempt ${a.started.entry.attempt}: ${happened(ctx, a)}${gone} ${command(ctx, "show", a.path, "--attempt", String(a.started.entry.attempt))}`;
  });
  return `**${label}**\n${list(items)}`;
}

/** What the hand-offs that took this attempt's result did with it. */
function cameOf(ctx: PageContext, attempt: AttemptLines): string | undefined {
  const ended = attempt.ended;
  if (!ended || ctx.model.excluded.has(attempt.started.digest) || ended.entry.failure?.class === "interrupted") return undefined;
  const name = nameIn(ctx.model, attempt.started.entry);
  const uses = takenBy(ctx.model, ended.digest);
  if (uses.length === 0) return paragraph(`**What came of it.** No hand-off has taken it up.`);
  const sentences = uses.map(({ firing, index }) => useSentence(ctx, firing.entry, index));
  const built = uses.some(({ firing, index }) => itemUse(firing.entry, index) === "built-on");
  return paragraph(`**What came of it.** ${sentences.join(" ")}${built ? "" : ` Nothing was built on ${name}'s work.`}`);
}

function useSentence(ctx: PageContext, f: FiringEntry, index: number): string {
  const h = nameIn(ctx.model, f);
  const item = f.items[index]!;
  switch (itemUse(f, index)) {
    case "absent":
      return `${h} counted it as absent (its source ${absenceWords(item.state)}) and ${f.outcome === "delivered" ? "went ahead without it" : "did not take place"}.`;
    case "refused":
      return `${h} refused it: ${f.admissions.find((a) => a.item === index)?.reasons.join("; ")}.`;
    case "not-fired":
      return `${h} did not take place: ${names(f.items.filter((i) => i.state !== "succeeded").map((i) => `${i.instance} ${absenceWords(i.state)}`))}.`;
    case "hand-off-failed":
      return `${h} failed: ${f.reason ?? "one of its stages stopped with an error"}.`;
    case "built-on":
      return `${h} ${chose(f) ? "chose it and " : ""}handed it on to ${everyName(f.deliveries.filter((d) => d.status === "delivered").map((d) => headName(d.head)))}.`;
    case "not-selected":
      return `${h} admitted it but chose ${everyName([...new Set(f.items.filter((_, i) => itemUse(f, i) === "built-on").map((i) => i.instance))])}.`;
  }
}

function given(ctx: PageContext, attempt: AttemptLines): string | undefined {
  const input = ctx.model.value(attempt.started.entry, "input");
  if (input === undefined) return undefined;
  const fed = deliveredBy(ctx.model, attempt.started);
  const by = fed ? `by the hand-off ${nameIn(ctx.model, fed.entry)}` : "the run's input";
  if (typeof input === "object" && input !== null && !Array.isArray(input) && Object.keys(input).length === 0) return `**What it was given** (${by}): an empty object.`;
  const schema = nodeSchemas(ctx.model, attempt.started.entry.node).input;
  const unavailable = schema ? "" : `\n\n${paragraph("Field descriptions are unavailable: the input schema is not in the run's store.")}`;
  return `**What it was given** (${by}):\n\n${fieldsTable(input, schema, facts(ctx, attempt, false))}${unavailable}`;
}

function facts(ctx: PageContext, attempt: AttemptLines, linkValues: boolean): FactsContext {
  return { model: ctx.model, validator: ctx.validator, reporter: reporter(ctx, attempt), linkValues };
}

function produced(ctx: PageContext, attempt: AttemptLines, ended: Line<InvocationEnded>): string {
  const files = attachments(ended.entry.files, ctx.model);
  const kept = files.length > 0 ? `Its attachments were kept: ${files.join("; ")}.` : "";
  if (ended.entry.state !== "succeeded") {
    const none = ended.entry.failure?.class === "interrupted" ? "No output was recorded." : "No output was accepted.";
    return paragraph(`**What it produced.** ${none}${kept ? ` ${kept}` : ""}`);
  }
  const output = ctx.model.value(ended.entry, "output");
  const schema = nodeSchemas(ctx.model, attempt.started.entry.node).output;
  return [`**What it produced.**`, fieldsTable(output, schema, facts(ctx, attempt, true)), ...(kept ? [paragraph(kept)] : [])].join("\n\n");
}

function logs(ended: InvocationEnded): string {
  const kept = [ended.logs.stdout, ended.logs.stderr].flatMap((log) => (log ? [`[${log.name}](${log.name}) (${sizeWords(log.bytes)})`] : []));
  if (kept.length > 0) return `${kept.join(", ")}.`;
  const mayRun = ended.failure?.class === "interrupted" && (ended.failure.details as InterruptionDetails).group === "may_still_run";
  return mayRun ? "Its logs were not kept: its processes may still be running." : "Nothing was printed.";
}

function next(ctx: PageContext, attempt: AttemptLines, last: boolean): string[] {
  const ended = attempt.ended;
  const record = ended ? [`[The record](record.json) (journal line ${ended.line})`] : [];
  if (!last || ctx.model.excluded.has(attempt.started.digest)) return [command(ctx, "show", attempt.path), ...record];
  if (ended?.entry.state === "succeeded") return [command(ctx, "trace", attempt.path), command(ctx, "trace", attempt.path, "--forward"), ...record];
  return [command(ctx, "trace", attempt.path, "--forward"), ...record];
}

