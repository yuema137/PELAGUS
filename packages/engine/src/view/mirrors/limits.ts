/**
 * What limits the meaning of a result, by rule over the run model: a source
 * that failed, was refused or did not arrive; work stopped while it ran; a
 * node's own verdict of fail or of unknown standing; and what is never
 * recorded. One owner, so every page and trace states the same limits.
 *
 * The leading limit: a page whose result holds although something failed
 * states that first, before the result. When there are several, the first is
 * said in full and the others in one sentence each.
 */
import type { CanonicalHyperedge, FiringEntry, InterruptionDetails } from "@pelagus/spec";
import type { AttemptLines, Line, RunModel } from "../../journal/model.js";
import { judged, type AnnotatedValue } from "../../outcome.js";
import { hyperedgeDefinition, nameIn } from "../../read-run.js";
import { absenceWords, blameWords, failureCause, failureWords, names, sourceStateWords } from "./vocabulary.js";

/** What every run, team and trace says is not recorded (today the same for every program node). */
export const NOT_RECORDED_RUN = "What the programs read besides their inputs; effects outside the run directory.";
export const NOT_RECORDED_TRACE = ["which input fields each program used for each output field", "what the programs read besides their input, and effects outside the run directory"];

/** What a program node's page says is not recorded, naming its program's source files when known. */
export function notRecordedOfProgram(sources: string[] | undefined): string {
  return `What ${sources && sources.length > 0 ? sources.join(", ") : "the program"} read besides its input; effects outside the run directory.`;
}

/** A limit, in full and in one sentence. */
export interface Limit {
  full: string;
  short: string;
}

/** The leading limit of a page: the first limit in full, then each other one in its one sentence. */
export function leadingLimit(limits: Limit[]): string | undefined {
  if (limits.length === 0) return undefined;
  return [limits[0]!.full, ...limits.slice(1).map((l) => l.short)].join(" ");
}

/** An attempt that ended failed or refused, and, when a hand-off went on without it, why the result still came. */
export function failedStep(model: RunModel, attempt: AttemptLines): Limit {
  const ended = attempt.ended!.entry;
  const name = nameIn(model, attempt.started.entry);
  const short = `${name} ${ended.state === "refused" ? "was " : ""}${failureWords(ended.failure!, ended.state as "failed" | "refused")}.`;
  const absorbed = wentOnWithout(model, attempt.ended!.digest, name);
  return { full: absorbed ? `${short} ${absorbed}` : short, short };
}

/** How the counting hand-off that took an ended attempt as an item went on without it, if it did. */
function wentOnWithout(model: RunModel, ended: string, name: string): string | undefined {
  const firing = takenBy(model, ended);
  const definition = firing && hyperedgeDefinition(model, firing.entry);
  if (!firing || !definition || firing.entry.outcome !== "delivered") return undefined;
  const hyperedge = nameIn(model, firing.entry);
  const sources = firing.entry.items.length;
  const others = firing.entry.admissions.filter((a) => a.admission === "admissible").length;
  const require = definition.admit.require;
  if (require === "all") return `${name} is an optional source of ${hyperedge}, which went ahead without it.`;
  const enough = require === "any" ? `at least one of its ${sources} sources succeeds` : `at least ${require} of its ${sources} sources succeed`;
  const step = selects(definition) ? "The selection step" : "The hand-off";
  return `${step}, ${hyperedge}, is set to continue when ${enough}, so it ${selects(definition) ? "chose among" : "went ahead with"} the other ${others}.`;
}

/** The counting firing whose items took the entry `ended` (an attempt's end). */
export function takenBy(model: RunModel, ended: string): Line<FiringEntry> | undefined {
  const firings = model.citations.citedBy(ended).filter((c) => /^\/items\/[0-9]+\/record$/.test(c.field) && !model.excluded.has(c.from));
  const first = firings[0] && model.entry(firings[0].from);
  return first as Line<FiringEntry> | undefined;
}

/** Whether a hand-off chooses among its items (it ranks, or selects fewer than all). */
export function selects(definition: CanonicalHyperedge): boolean {
  return definition.combine.kind === "rank" || definition.select.kind !== "all";
}

/** A firing page's leading limit: what did not arrive, or why it did not take place. */
export function shortfall(firing: FiringEntry, definition: CanonicalHyperedge | undefined): string | undefined {
  if (firing.outcome === "not_fired") return notFired(firing, definition);
  const missing = firing.admissions.filter((a) => a.admission === "absent").map((a) => firing.items[a.item]!);
  const refused = firing.admissions.filter((a) => a.admission === "rejected").map((a) => `${firing.items[a.item]!.instance} was refused at the hand-off: ${a.reasons.join("; ")}.`);
  if (missing.length === 0 && refused.length === 0) return undefined;
  const arrived = firing.admissions.filter((a) => a.admission === "admissible").length;
  const lost = missing.map((item) => `${item.instance} ${absenceWords(item.state)}${item.failure ? ` (${failureCause(item.failure)})` : ""}`);
  const notArrived = missing.length > 0 ? [`${missing.length} of ${firing.items.length} results did not arrive: ${names(lost)}.`] : [];
  const went = firing.outcome === "delivered" ? [definition && selects(definition) ? `The choice was made among ${arrived}.` : `It went ahead with ${arrived}.`] : [];
  return [...notArrived, ...refused, ...went].join(" ");
}

function notFired(firing: FiringEntry, definition: CanonicalHyperedge | undefined): string {
  const require = definition?.admit.require;
  const sources = firing.items.length;
  const needs = require === "all" ? `all of its ${sources} sources` : require === "any" ? `at least one of its ${sources} sources` : require === undefined ? `its sources` : `at least ${require} of its ${sources} sources`;
  const missing = firing.items.filter((item) => item.state !== "succeeded");
  const why = missing.map((item) => (item.failure && item.state !== "skipped" && item.state !== "blocked" ? `${item.instance} ${failureWords(item.failure, item.state as "failed" | "refused")} (${blameWords(item.failure.blame)}): "${item.failure.message}"` : `${item.instance} ${sourceStateWords(item.state)}`));
  return `It needs ${needs}; ${names(why)}.`;
}

/** An attempt stopped while it ran, as a run page states it. */
export function interruptedStep(name: string, details: InterruptionDetails): string {
  const how = details.interruption === "stopped" ? "was stopped while it ran" : "was found unfinished after the engine stopped unexpectedly";
  return `${name} ${how}; anything it did outside the run directory may have happened.`;
}

/** The same, on the attempt's own page. */
export function interruptedOwn(details: InterruptionDetails): string {
  const how = details.interruption === "stopped" ? "It was stopped while it ran." : "It was found unfinished after the engine stopped unexpectedly.";
  return `${how} Anything it did outside the run directory may have happened.`;
}

/** A node's own verdicts of fail, and values whose standing is unknown, in an output: each a limit. */
export function verdictLimits(values: AnnotatedValue[], reporter: string): Limit[] {
  return values.flatMap(({ path, value, outcome }) => {
    const place = `/${path.join("/")}`;
    if ("unknown" in outcome) {
      const sentence = `${place}: whether this is a verdict or a validated score is unknown (${outcome.unknown}).`;
      return [{ full: sentence, short: sentence }];
    }
    const annotation = outcome.annotation;
    if (annotation.kind !== "verdict") return [];
    const verdict = judged(annotation, value);
    if (verdict === "pass") return [];
    const sentence = `${place} is ${JSON.stringify(value)}, as reported by ${reporter}: its own verdict is ${verdict}.`;
    return [{ full: sentence, short: sentence }];
  });
}

/** The last attempts of instances that ended failed or refused, in every counting team attempt, in journal order. */
export function finalFailures(model: RunModel): AttemptLines[] {
  const ends = [...model.teams.values()].flatMap((team) => [...team.instances.values()]).flatMap((o) => (o.ended && (o.state === "failed" || o.state === "refused") ? [o.ended] : []));
  return ends.sort((a, b) => a.line - b.line).map((end) => model.attempts.get(end.entry.started)!);
}

/** Why a run failed: its root's words, then the first instance that failed or was refused on its own account. */
export function firstCause(model: RunModel, root: AttemptLines): string {
  const ended = root.ended?.entry;
  const head = `${nameIn(model, root.started.entry)} ${ended?.failure ? failureWords(ended.failure, ended.state as "failed" | "refused") : "failed"}.`;
  const first = finalFailures(model).find((a) => a.ended!.entry.failure?.class !== "no_output");
  if (!first) return ended?.failure ? `${head} The engine's note: "${ended.failure.message}".` : head;
  const failure = first.ended!.entry.failure!;
  return `${head} The first cause: ${nameIn(model, first.started.entry)} ${failureWords(failure, first.ended!.entry.state as "failed" | "refused")} (${blameWords(failure.blame)}).`;
}
