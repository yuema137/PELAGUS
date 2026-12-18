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
import type { CanonicalHyperedge, Control, EarlierDefinition, FiringEntry, InterruptionDetails } from "@pelagus/spec";
import { definitionOf, type HyperedgeDocument } from "../../identity/documents.js";
import { type AttemptLines, type Line, ownId, type RunModel } from "../../journal/model.js";
import { judged, type AnnotatedValue } from "../../outcome.js";
import { takenBy } from "../../provenance/relations.js";
import { hyperedgeDefinition, nameIn, storedJson, teamHyperedges } from "../../read-run.js";
import { ruleRows, ruleSummary } from "./firing-sentences.js";
import { drivenFromOutside } from "./outside.js";
import { absenceWords, blameWords, everyName, failureCause, failureWords, names, sourceStateWords } from "./vocabulary.js";

/** What a result table says of its values. */
export const AS_RECORDED = "Values are as recorded. Text fields are the node's own words; nothing checks them against the other values.";

/** What every run, team and trace says is not recorded (today the same for every program node). */
export const NOT_RECORDED_RUN = "What the programs read besides their inputs; effects outside the run directory.";

/** What a run driven from outside adds to what is not recorded. */
const NOT_RECORDED_OUTSIDE = "why the caller chose these steps beyond its stated reasons";

/** What a run's or a team's page says is not recorded: for a run driven from outside, also why its caller chose its steps. */
export function notRecordedOfRun(model: RunModel): string {
  return drivenFromOutside(model) ? NOT_RECORDED_RUN.replace(/\.$/, `; ${NOT_RECORDED_OUTSIDE}.`) : NOT_RECORDED_RUN;
}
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
  const absorbed = wentOnWithout(model, attempt.ended!.digest, name) ?? mayStillGoOn(model, attempt);
  return { full: absorbed ? `${short} ${absorbed}` : short, short };
}

/** How many of a hand-off's sources must succeed, as a sentence ends it: "at least one of its 3 sources succeeds" (or "succeeded"). */
function enoughSources(require: number | "any", sources: number, tense: "now" | "then"): string {
  const verb = tense === "then" ? "succeeded" : require === "any" ? "succeeds" : "succeed";
  return require === "any" ? `at least one of its ${sources} sources ${verb}` : `at least ${require} of its ${sources} sources ${verb}`;
}

/**
 * In a run driven from outside, a hand-off that takes the failed attempt's
 * instance and has not fired since: whether it can still go ahead without it,
 * and among how many of the others.
 */
function mayStillGoOn(model: RunModel, attempt: AttemptLines): string | undefined {
  const team = attempt.started.entry.parent === null ? undefined : model.teams.get(attempt.started.entry.parent);
  if (!team || !drivenFromOutside(model)) return undefined;
  const instance = ownId(attempt.path, team.members);
  const later = (id: string) => (team.firings.get(id)?.line ?? 0) < attempt.ended!.line;
  const hyperedge = teamHyperedges(model, team).find((h) => h.definition.from.some((t) => t.instance === instance) && later(h.id));
  const require = hyperedge?.definition.admit.require;
  if (!hyperedge || require === undefined || require === "all") return undefined;
  const others = hyperedge.definition.from.filter((t) => t.instance !== instance && !["failed", "refused"].includes(team.instances.get(t.instance)?.state ?? "")).length;
  const chooses = selects(hyperedge.definition);
  return `${chooses ? "The selection step" : "The hand-off"}, ${hyperedge.id}, goes ahead when ${enoughSources(require, hyperedge.definition.from.length, "then")}, so it can still ${chooses ? "choose among" : "go ahead with"} the other ${others}.`;
}

/** How the counting hand-off that took an ended attempt as an item went on without it, if it did. */
function wentOnWithout(model: RunModel, ended: string, name: string): string | undefined {
  const firing = takenBy(model, ended)[0]?.firing;
  const definition = firing && hyperedgeDefinition(model, firing.entry);
  if (!firing || !definition || firing.entry.outcome !== "delivered") return undefined;
  const hyperedge = nameIn(model, firing.entry);
  const sources = firing.entry.items.length;
  const others = firing.entry.admissions.filter((a) => a.admission === "admissible").length;
  const require = definition.admit.require;
  if (require === "all") return `${name} is an optional source of ${hyperedge}, which went ahead without it.`;
  const step = selects(definition) ? "The selection step" : "The hand-off";
  return `${step}, ${hyperedge}, is set to continue when ${enoughSources(require, sources, "now")}, so it ${selects(definition) ? "chose among" : "went ahead with"} ${others === 1 ? "the other one" : `the other ${others}`}.`;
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
  const what = first.ended!.entry.state === "refused" ? "was not run" : "failed";
  return `${head} The first cause: node ${nameIn(model, first.started.entry)} ${what}; ${failureCause(failure)} (${failure.message}).`;
}

/**
 * A hand-off kept under a definition the operator accepted when resuming:
 * the rule it ran under and the rule now, from the two stored documents the
 * mark names. `subject` says whether a run page (the result was chosen by it),
 * its own page, or a step of a trace tells it.
 */
export function acceptedRule(model: RunModel, firing: Line<FiringEntry>, mark: EarlierDefinition, subject: "result" | "own" | "step"): Limit {
  const name = nameIn(model, firing.entry);
  const control = model.entry(mark.control)?.line;
  const then = ruleOf(model, mark.old);
  const now = ruleOf(model, mark.new);
  if (subject === "step") {
    const sentence = then && now && then.summary !== now.summary ? `chosen by the earlier rule (${then.summary}); the definition now says ${now.summary}` : `made under an earlier definition${differs(then, now)}`;
    return { full: `${sentence}; kept by the operator at line ${control}`, short: `kept by the operator at line ${control}` };
  }
  const rules = then && now && then.summary !== now.summary ? `under the rule in force then: ${then.summary}. The definition now says: ${now.summary}.` : `under an earlier definition${differs(then, now)}.`;
  const kept = `When resuming at journal line ${control}, the operator accepted keeping ${subject === "result" ? "that" : "its"} choice.`;
  const lead = subject === "result" ? `The result was chosen by ${name} (journal line ${firing.line}) ${rules}` : `It ran ${rules}`;
  return { full: `${lead} ${kept}`, short: `${subject === "result" ? `The result was chosen by ${name} (journal line ${firing.line})` : "It ran"} under an earlier definition, kept by the operator at journal line ${control}.` };
}

function ruleOf(model: RunModel, digest: string): { summary: string; rows: string[][] } | undefined {
  const document = storedJson(model, digest) as HyperedgeDocument | undefined;
  if (!document) return undefined;
  const definition = definitionOf(document);
  return { summary: ruleSummary(definition), rows: ruleRows(definition) };
}

/** Which stages of a hand-off's rule differ between two definitions, when both are known. */
function differs(then: { rows: string[][] } | undefined, now: { rows: string[][] } | undefined): string {
  if (!then || !now) return "";
  const changed = now.rows.filter((row, i) => row[1] !== then.rows[i]?.[1]).map((row) => `${row[0]} is now ${row[1]}`);
  return changed.length > 0 ? ` (${changed.join("; ")})` : " (its tails, heads or schemas changed)";
}

/**
 * Why an entry no longer counts: excluded when the operator resumed and ran
 * again a changed definition it was produced under, or work it was built on;
 * and where the same work was made again, if it was. `line` is how a line is
 * named ("line" in a trace, "journal line" on a page).
 */
export function excludedWhy(model: RunModel, digest: string, line: "line" | "journal line"): string | undefined {
  const exclusion = exclusionOf(model, digest);
  if (!exclusion) return undefined;
  const { control, because, again } = exclusion;
  return `excluded when the operator resumed at ${line} ${control} and ran it again, ${because}${again ? `; it was made again at ${line} ${again}` : ""}`;
}

/** An entry that no longer counts, in a few words beside its state: "excluded (run again at line 16)". */
export function excludedMark(model: RunModel, digest: string): string | undefined {
  const exclusion = exclusionOf(model, digest);
  if (!exclusion) return undefined;
  return exclusion.again ? `excluded (run again at line ${exclusion.again})` : `excluded (at line ${exclusion.control})`;
}

/** The control entry's line that excluded an entry, why, and the line where the same work was made again. */
function exclusionOf(model: RunModel, digest: string): { control: number; because: string; again?: number } | undefined {
  const by = model.excluded.get(digest);
  const control = by ? (model.entry(by) as Line<Control> | undefined) : undefined;
  if (!control) return undefined;
  const use = model.producedUnder.get(digest);
  const pair = use ? control.entry.rerun?.[use.path] : undefined;
  const because = pair && pair[0] === use?.digest ? "because its definition had changed" : "because work it was built on was run again";
  const again = madeAgain(model, digest, control.line);
  return { control: control.line, because, ...(again ? { again } : {}) };
}

/** The first counting entry of the same kind at the same path after the control entry at `after`. */
function madeAgain(model: RunModel, digest: string, after: number): number | undefined {
  const entry = model.entry(digest);
  if (!entry || !("path" in entry.entry)) return undefined;
  const path = entry.entry.path;
  const later = entry.entry.kind === "firing" ? model.firings.filter((f) => f.entry.path === path).map((f) => ({ digest: f.digest, line: f.line })) : (model.invocations.get(path) ?? []).map((a) => ({ digest: a.started.digest, line: a.started.line }));
  return later.find((e) => e.line > after && !model.excluded.has(e.digest))?.line;
}

/**
 * An attempt kept under a node or team definition the operator accepted when
 * resuming: what differed between the two stored documents the mark names
 * (source files, interface, driver, runtime, or a team's attempts).
 */
export function acceptedNode(model: RunModel, attempt: AttemptLines, mark: EarlierDefinition, subject: "result" | "own"): Limit {
  const who = subject === "own" ? "It" : nameIn(model, attempt.started.entry);
  const control = model.entry(mark.control)?.line;
  const kept = `the output was kept, as the operator accepted when resuming at journal line ${control}`;
  return { full: `${who} ran under an earlier definition of ${mark.path}: ${changesBetween(model, mark.old, mark.new)}; ${kept}.`, short: `${who} ran under an earlier definition, kept by the operator at journal line ${control}.` };
}

interface NodeDocument {
  format?: string;
  interface?: string;
  implementation?: string;
  instances?: Record<string, { attempts: number }>;
  driver?: { kind?: string; command?: string[]; sources?: Record<string, string> };
  runtime?: unknown;
}

/** What differs between two stored definition documents, in words. */
function changesBetween(model: RunModel, old: string, now: string): string {
  const then = storedJson(model, old) as NodeDocument | undefined;
  const current = storedJson(model, now) as NodeDocument | undefined;
  if (!then || !current) return "its definition changed since";
  const parts = then.instances ? attemptsChanged(then, current) : [...(then.interface !== current.interface ? ["its interface"] : []), ...implementationChanges(model, then, current)];
  return parts.length > 0 ? `${everyName(parts)} changed since` : "its definition changed since";
}

function attemptsChanged(then: NodeDocument, current: NodeDocument): string[] {
  const ids = Object.keys({ ...then.instances, ...current.instances }).filter((id) => then.instances?.[id]?.attempts !== current.instances?.[id]?.attempts);
  return ids.length > 0 ? [`the attempts of ${everyName(ids)}`] : [];
}

function implementationChanges(model: RunModel, then: NodeDocument, current: NodeDocument): string[] {
  if (then.implementation === current.implementation) return [];
  const a = storedJson(model, then.implementation ?? "") as NodeDocument | undefined;
  const b = storedJson(model, current.implementation ?? "") as NodeDocument | undefined;
  if (!a || !b) return ["its program"];
  const sources = Object.keys({ ...a.driver?.sources, ...b.driver?.sources }).filter((f) => a.driver?.sources?.[f] !== b.driver?.sources?.[f]);
  const driver = a.driver?.kind !== b.driver?.kind || JSON.stringify(a.driver?.command) !== JSON.stringify(b.driver?.command) ? ["its driver"] : [];
  const runtime = JSON.stringify(a.runtime) !== JSON.stringify(b.runtime) ? ["its runtime"] : [];
  return [...sources, ...driver, ...runtime];
}
