/**
 * The run's page and the page of a team attempt. Both lead with what limits
 * the result, then the result (the team attempt's output, when one was handed
 * back), the steps below it, and its state. The run page adds what resumes
 * did, a note on a bad final line, and, for a run that stopped or is open,
 * each step's state; for a run driven from outside, who asked for each step
 * (`outside.ts`). Built from every team attempt and invocation of the model, never
 * from an assumed order of work: a root attempt with no output or no end, or
 * members started in any order, read the same way.
 */
import type { InterruptionDetails } from "@pelagus/spec";
import { type AttemptLines, rootPath, type TeamAttempt } from "../../journal/model.js";
import { annotatedValues } from "../../outcome.js";
import { attemptOf, chose, chosenItems, deliveredBy, firingsUpstream, itemSource } from "../../provenance/relations.js";
import { labelOf, nameIn, nodeSchemas } from "../../read-run.js";
import { command, type PageContext, recordLink } from "./context.js";
import { fieldsTable } from "./facts.js";
import { description, givenFrom, identity } from "./invocation.js";
import { acceptedNode, acceptedRule, AS_RECORDED, failedStep, finalFailures, firstCause, interruptedStep, leadingLimit, type Limit, notRecordedOfRun, verdictLimits } from "./limits.js";
import { actorOf, drivenFromOutside, openNext, rootGiven, whoActed } from "./outside.js";
import { heading, nextActions, page, paragraph, table } from "./page.js";
import { below, memberOf, nodeInvocations, stepOrder, stepsSentence, stepState } from "./steps.js";
import { actorStated, finalLineNote, runStateWords, runTitleWords, span, time } from "./vocabulary.js";

/** The page of the run: `run.md`. */
export function runPage(ctx: PageContext): string {
  const root = rootAttempt(ctx);
  const team = root && ctx.model.teams.get(root.started.digest);
  const state = ctx.model.state;
  const ended = state === "succeeded" || state === "failed";
  const purpose = (labelOf(ctx.model, rootPath(ctx.model))?.description ?? "").replace(/\s+/g, " ").trim();
  return page([
    heading(root ? teamTitle(ctx, root, runTitleWords(state)) : `${rootPath(ctx.model)} ${runStateWords(state)}`),
    purpose ? paragraph(purpose) : undefined,
    root ? leading(ctx, root, team) : undefined,
    root ? result(ctx, root, team) : undefined,
    drivenFromOutside(ctx.model) && root ? whoActed(ctx) : undefined,
    ended && root && team ? paragraph(`**Steps.** ${stepsSentence(ctx, root.started.digest)}`) : undefined,
    ...ctx.model.controls.map((c) => paragraph(`**Resumed.** ${resumed(ctx, c.line)}`)),
    runState(ctx, team),
    ctx.finalLine ? paragraph(`**Note.** ${finalLineNote(ctx.finalLine, "page")}.${state === "running" ? " An engine may be writing it now." : ""}`) : undefined,
    state === "interrupted" && root ? stoppedLimits(ctx, root) : undefined,
    paragraph(`**Not recorded.** ${notRecordedOfRun(ctx.model)}`),
    nextActions(runNext(ctx, root, team)),
  ]);
}

/** The page of one team attempt (the root's own record, or a nested team's). */
export function teamPage(ctx: PageContext, attempt: AttemptLines): string {
  const team = ctx.model.teams.get(attempt.started.digest);
  const ended = attempt.ended?.entry;
  const opened = openRoot(ctx, attempt);
  const words = !ended ? (opened ? "is open" : "started; no result recorded") : ended.state === "succeeded" ? "finished" : "failed";
  const fed = deliveredBy(ctx.model, attempt.started);
  const by = opened ? `opened by ${actorStated(actorOf(ctx.model, attempt.started.entry.by))}` : undefined;
  return page([
    heading(teamTitle(ctx, attempt, words)),
    paragraph(`${identity(ctx, attempt, "team", by)} ${description(ctx, attempt)}`.trim()),
    leading(ctx, attempt, team),
    result(ctx, attempt, team),
    fed ? undefined : opened && team ? rootGiven(ctx, team) : teamInput(ctx, attempt),
    ended ? paragraph(`**Steps.** ${stepsSentence(ctx, attempt.started.digest)}`) : undefined,
    paragraph(`**State.** ${ended ? `${words}. ${span(attempt.started.entry.at, ended.at)}` : `started ${time(attempt.started.entry.at)}; no result recorded as of ${time(ctx.last.at)}.`}`),
    paragraph(`**Not recorded.** ${notRecordedOfRun(ctx.model)}`),
    nextActions(opened ? [`[The run](../../run.md)`, command(ctx, "trace", attempt.path)] : teamNext(ctx, attempt, fed?.entry.id)),
  ]);
}

/** Whether `attempt` is the root of a run driven from outside, which `pelagus open` started. */
function openRoot(ctx: PageContext, attempt: AttemptLines): boolean {
  return drivenFromOutside(ctx.model) && attempt.started.entry.parent === null;
}

/** The root's counting attempt: the run's own; none before the root started. */
function rootAttempt(ctx: PageContext): AttemptLines | undefined {
  const all = ctx.model.invocations.get(rootPath(ctx.model)) ?? [];
  return all.filter((a) => !ctx.model.excluded.has(a.started.digest)).at(-1) ?? all.at(-1);
}

/** "best-of-three finished, with 1 of 4 steps failed"; the root of a run driven from outside says so: "best-of-three is open, driven from outside". */
function teamTitle(ctx: PageContext, attempt: AttemptLines, words: string): string {
  const name = nameIn(ctx.model, attempt.started.entry);
  const failed = failuresBelow(ctx, attempt).length;
  const steps = nodeInvocations(ctx, attempt.started.digest).invocations.length;
  const outside = openRoot(ctx, attempt) ? ", driven from outside" : "";
  return words === "finished" && failed > 0 ? `${name} finished${outside}, with ${failed} of ${steps} steps failed` : `${name} ${words}${outside}`;
}

function failuresBelow(ctx: PageContext, attempt: AttemptLines): AttemptLines[] {
  const inside = new Set(below(ctx, attempt.started.digest).attempts);
  return finalFailures(ctx.model).filter((a) => inside.has(a));
}

/** What limits a team attempt's result: work kept under an accepted definition it was built from, its own verdicts, the steps that failed; or, when it failed, why. */
function leading(ctx: PageContext, attempt: AttemptLines, team: TeamAttempt | undefined): string | undefined {
  const ended = attempt.ended?.entry;
  if (ended && ended.state !== "succeeded") return paragraph(`**Leading limit.** ${firstCause(ctx.model, attempt)}`);
  const output = outputOf(ctx, attempt, team);
  // An open run's root has no result yet; what failed so far limits what it can still give.
  if (!output && !(openRoot(ctx, attempt) && !ended)) return undefined;
  const upstream = output && team?.output ? acceptedUpstream(ctx, team) : [];
  const limits: Limit[] = [...upstream, ...(output ? verdicts(ctx, attempt, output.value) : []), ...failuresBelow(ctx, attempt).map((a) => failedStep(ctx.model, a))];
  const text = leadingLimit(limits);
  return text ? paragraph(`**Leading limit.** ${text}`) : undefined;
}

/** Hand-offs and attempts the result was built from that were kept under a definition the operator accepted. */
function acceptedUpstream(ctx: PageContext, team: TeamAttempt): Limit[] {
  return firingsUpstream(ctx.model, team.output!.firing).flatMap((firing) => {
    const own = ctx.model.earlierDefinitions.get(firing.digest);
    const sources = chosenItems(firing.entry).flatMap((i) => {
      const source = itemSource(ctx.model, firing, i);
      const attempt = source && attemptOf(ctx.model, source);
      const mark = attempt && ctx.model.earlierDefinitions.get(attempt.started.digest);
      return attempt && mark ? [acceptedNode(ctx.model, attempt, mark, "result")] : [];
    });
    return [...(own ? [acceptedRule(ctx.model, firing, own, "result")] : []), ...sources];
  });
}

function verdicts(ctx: PageContext, attempt: AttemptLines, value: unknown): Limit[] {
  const schema = nodeSchemas(ctx.model, attempt.started.entry.node).output;
  return schema ? verdictLimits(annotatedValues(schema, value, ctx.validator), nameIn(ctx.model, attempt.started.entry)) : [];
}

/** What an attempt's result is: a team's output handed back, or a program node's own output (a run whose root is one node). */
function outputOf(ctx: PageContext, attempt: AttemptLines, team: TeamAttempt | undefined): { value: unknown; label: string } | undefined {
  if (team) return team.output ? { value: team.output.value, label: "Result (the team's output)." } : undefined;
  const ended = attempt.ended?.entry;
  return ended?.state === "succeeded" ? { value: ctx.model.value(ended, "output"), label: "Result (its output)." } : undefined;
}

/** The result as a table of its fields, and, when it holds text, that text is the node's own words. */
function result(ctx: PageContext, attempt: AttemptLines, team: TeamAttempt | undefined): string | undefined {
  const output = outputOf(ctx, attempt, team);
  if (!output) return undefined;
  const schema = nodeSchemas(ctx.model, attempt.started.entry.node).output;
  const facts = { model: ctx.model, validator: ctx.validator, reporter: nameIn(ctx.model, attempt.started.entry), linkValues: false };
  const text = typeof output.value === "object" && output.value !== null && Object.values(output.value).some((v) => typeof v === "string");
  return [`**${output.label}**`, fieldsTable(output.value, schema, facts), ...(text ? [paragraph(AS_RECORDED)] : [])].join("\n\n");
}

/** What a team attempt no hand-off fed was given: the run's input, or (from outside) a value a caller supplied. */
function teamInput(ctx: PageContext, attempt: AttemptLines): string | undefined {
  const input = ctx.model.value(attempt.started.entry, "input");
  if (input === undefined) return undefined;
  const facts = { model: ctx.model, validator: ctx.validator, reporter: nameIn(ctx.model, attempt.started.entry), linkValues: false };
  return `${paragraph(`**What it was given** (${givenFrom(ctx, attempt, undefined)}):`)}\n\n${fieldsTable(input, nodeSchemas(ctx.model, attempt.started.entry.node).input, facts)}`;
}

/** "Resumed by the operator at <time> (journal line n), ..." for the control entry at `line`; who took up a run driven from outside, as it stated. */
function resumed(ctx: PageContext, line: number): string {
  const control = ctx.model.controls.find((c) => c.line === line)!.entry;
  const outside = drivenFromOutside(ctx.model);
  const what = [
    ...(Object.keys(control.rerun ?? {}).length > 0 ? [`running again what depended on a changed definition: ${Object.keys(control.rerun!).join(", ")}`] : []),
    ...(Object.keys(control.accepted).length > 0 ? [`keeping work done under an earlier definition of ${Object.keys(control.accepted).join(", ")}`] : []),
    ...(Object.keys(control.changed).length > 0 ? [`taking changed definitions nothing finished depended on: ${Object.keys(control.changed).join(", ")}`] : []),
  ];
  const who = control.by === undefined ? "the operator" : actorStated(actorOf(ctx.model, control.by));
  const head = `Resumed by ${who} at ${time(control.at)} (journal line ${line})`;
  if (what.length > 0) return `${head}, ${what.join("; ")}.`;
  return outside ? `${head}, after a command stopped unexpectedly; no definition had changed.` : `${head}; no definition had changed.`;
}

/** The run's state: finished or failed with its times; in progress with what has happened; stopped, with each step's state. */
function runState(ctx: PageContext, team: TeamAttempt | undefined): string {
  const state = ctx.model.state;
  if (state === "succeeded" || state === "failed") return paragraph(`**State.** ${runStateWords(state)}. ${span(ctx.model.runStarted.at, ctx.last.at)}`);
  if (state === "running") return paragraph(`**State.** in progress; last record ${time(ctx.last.at)}.${team ? frontier(ctx, team) : ""}`);
  const head =
    state === "open"
      ? paragraph(`**State.** ${runStateWords(state)}. Its records are complete up to ${time(ctx.last.at)}.`)
      : paragraph(`**State.** stopped before it finished; its records are complete up to ${time(ctx.last.at)}. No result was produced.`);
  if (!team) return head;
  const rows = stepOrder(ctx, team).map((step) => [step.id, stepState(ctx, team, step)]);
  return `${head}\n\n${table(["Step", "State"], rows)}`;
}

/** In a running run: each member that has started or has its input waiting, as of the last record. */
function frontier(ctx: PageContext, team: TeamAttempt): string {
  const sentences = stepOrder(ctx, team).flatMap((step) => {
    if (step.kind !== "instance") return [];
    const { attempts, waiting } = memberOf(ctx, team, step.id);
    const last = attempts.at(-1);
    if (!last) return waiting > 0 ? [`${step.id} not started (its input was handed to it).`] : [];
    if (!last.ended) return [`${step.id} started; no result recorded as of that time.`];
    return [`${step.id} ${last.ended.entry.state === "succeeded" ? "finished" : stepState(ctx, team, step)}.`];
  });
  return sentences.map((s) => ` ${s}`).join("");
}

/** What a stopped run may have left outside its records. */
function stoppedLimits(ctx: PageContext, root: AttemptLines): string | undefined {
  const sentences = below(ctx, root.started.digest).attempts.flatMap((a) => {
    const failure = a.ended?.entry.failure;
    const name = nameIn(ctx.model, a.started.entry);
    if (!a.ended) return [`${name} has no recorded end; it may have run to completion, and anything it did outside the run directory may have happened.`];
    return failure?.class === "interrupted" && a === ctx.model.invocations.get(a.path)!.at(-1) ? [interruptedStep(name, failure.details as InterruptionDetails)] : [];
  });
  return sentences.length > 0 ? paragraph(`**Limits.** ${sentences.join(" ")}`) : undefined;
}

function runNext(ctx: PageContext, root: AttemptLines | undefined, team: TeamAttempt | undefined): string[] {
  const state = ctx.model.state;
  if (state === "open" && team) return openNext(ctx, team);
  if (state === "interrupted" && drivenFromOutside(ctx.model)) return [`${command(ctx, "resume")} recovers it after a command stopped unexpectedly; nothing finished runs again.`, command(ctx, "status")];
  if (state === "interrupted") return [`${command(ctx, "resume")} continues it from its journal; finished work is not run again.`];
  if (state === "running") {
    const done = root && below(ctx, root.started.digest).attempts.filter((a) => a.ended?.entry.state === "succeeded").at(-1);
    return [`${command(ctx, "show")} again later`, ...(done ? [command(ctx, "trace", done.path)] : [])];
  }
  if (!root) return [command(ctx, "verify")];
  const rootName = nameIn(ctx.model, root.started.entry);
  const failed = failuresBelow(ctx, root)[0];
  const why = failed ? [`[Why ${nameIn(ctx.model, failed.started.entry)} failed](${recordLink(ctx.ids.ofEntry.get(failed.ended!.digest)!, "mirror.md", "run")})`] : [];
  if (!outputOf(ctx, root, team)) return [...why, command(ctx, "verify")];
  const chosen = team?.output ? firingsUpstream(ctx.model, team.output.firing).find((f) => chose(f.entry)) : undefined;
  const how = chosen ? [`[How the result was chosen](${recordLink(ctx.ids.ofFiring.get(chosen.entry.id)!, "mirror.md", "run")})`] : [];
  const record = root.ended ? [`[The result's record](${recordLink(ctx.ids.ofEntry.get(root.ended.digest)!, "record.json", "run")})`] : [];
  return [...why, ...how, ...record, command(ctx, "trace", rootName), command(ctx, "verify")];
}

function teamNext(ctx: PageContext, attempt: AttemptLines, fed: string | undefined): string[] {
  const members = [...ctx.model.attempts.values()].filter((a) => a.started.entry.parent === attempt.started.digest && a.ended);
  const latest = [...new Map(members.map((a) => [a.path, a])).values()];
  const links = latest.map((a) => `[${nameIn(ctx.model, a.started.entry)}](${recordLink(ctx.ids.ofEntry.get(a.ended!.digest)!, "mirror.md", "record")})`);
  const given = fed ? [`[What it was given](${recordLink(ctx.ids.ofFiring.get(fed)!, "mirror.md", "record")})`] : [];
  return [...links, ...given, command(ctx, "trace", attempt.path)];
}

