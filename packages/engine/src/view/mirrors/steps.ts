/**
 * What lies below a team attempt, as a page counts and lists it: every
 * attempt and firing at any depth, the node invocations and hand-offs that
 * count, and the team's own steps in the order of its hand-offs, each with
 * its state. Read from the model; nothing assumes the team's scheduler chose
 * the order in which its members ran.
 */
import type { FiringEntry, InterruptionDetails } from "@pelagus/spec";
import { definitionOf, type HyperedgeDocument } from "../../identity/documents.js";
import { type AttemptLines, type Line, ownId, type TeamAttempt } from "../../journal/model.js";
import { isTeamDefinition, nameIn, storedJson } from "../../read-run.js";
import type { PageContext } from "./context.js";
import { drivenFromOutside, notAskedYet } from "./outside.js";
import { counted, failureWords, interruptionWords, ordinalWord, outcomeWords, stoppedWords, time, uncountedWhy } from "./vocabulary.js";

/** Every attempt and firing below a team attempt, at every depth, in journal order. */
export function below(ctx: PageContext, team: string): { attempts: AttemptLines[]; firings: Line<FiringEntry>[] } {
  const teams = new Set([team]);
  const attempts: AttemptLines[] = [];
  for (const attempt of ctx.model.attempts.values()) {
    if (!attempt.started.entry.parent || !teams.has(attempt.started.entry.parent)) continue;
    attempts.push(attempt);
    if (isTeamDefinition(ctx.model, attempt.started.entry.node)) teams.add(attempt.started.digest);
  }
  return { attempts, firings: ctx.model.firings.filter((f) => teams.has(f.entry.parent)) };
}

/** One node invocation below a team: its attempts at one path, the counting ones, and its last counting attempt. */
interface Invocation {
  name: string;
  counting: AttemptLines[];
  last: AttemptLines;
}

/** The program node invocations below a team attempt that have a counting attempt, and how many attempts no longer count. */
export function nodeInvocations(ctx: PageContext, team: string): { invocations: Invocation[]; excluded: number } {
  const leaves = below(ctx, team).attempts.filter((a) => !isTeamDefinition(ctx.model, a.started.entry.node));
  const paths = [...new Set(leaves.map((a) => a.path))];
  const invocations = paths.flatMap((path) => {
    const counting = leaves.filter((a) => a.path === path && !ctx.model.excluded.has(a.started.digest));
    return counting.length > 0 ? [{ name: nameIn(ctx.model, counting[0]!.started.entry), counting, last: counting.at(-1)! }] : [];
  });
  return { invocations, excluded: leaves.filter((a) => ctx.model.excluded.has(a.started.digest)).length };
}

/** "4 node invocations: 3 finished, 1 failed (sim-b). 3 hand-offs, all handed on." */
export function stepsSentence(ctx: PageContext, team: string): string {
  const { invocations, excluded } = nodeInvocations(ctx, team);
  const state = (i: Invocation) => i.last.ended?.entry.state ?? "open";
  const group = (words: string, which: Invocation[], named: boolean) => {
    if (which.length === 0) return [];
    const entries = which.flatMap((i) => (named ? [attemptNote(i) ? `${i.name}, ${attemptNote(i)}` : i.name] : attemptNote(i) ? [which.length === 1 ? attemptNote(i)! : `${i.name} ${attemptNote(i)}`] : []));
    return [`${which.length} ${words}${entries.length > 0 ? ` (${entries.join("; ")})` : ""}`];
  };
  const groups = [
    ...group("finished", invocations.filter((i) => state(i) === "succeeded"), false),
    ...group("failed", invocations.filter((i) => state(i) === "failed"), true),
    ...group("refused", invocations.filter((i) => state(i) === "refused"), true),
    ...group("not ended", invocations.filter((i) => state(i) === "open"), true),
  ];
  const gone = (n: number, what: string) => (n === 0 ? "" : `; ${n} earlier ${what}${n === 1 ? "" : "s"} no longer count${n === 1 ? "s" : ""} (run again)`);
  const nodes = `${counted(invocations.length, "node invocation")}${groups.length > 0 ? `: ${groups.join(", ")}` : ""}${gone(excluded, "attempt")}`;
  return `${nodes}. ${handOffs(ctx, team)}.`;
}

/** Why an invocation took more than one attempt: "after 3 attempts", or which attempts do not count. */
function attemptNote(invocation: Invocation): string | undefined {
  const last = invocation.last.started.entry.attempt;
  const uncounted = invocation.counting.flatMap((a) => {
    const why = uncountedWhy(a.ended?.entry.failure, false);
    return why && a !== invocation.last ? [`the ${ordinalWord(a.started.entry.attempt)} was ${why} and does not count`] : [];
  });
  if (uncounted.length > 0) return `on its ${ordinalWord(last)} attempt; ${uncounted.join("; ")}`;
  return invocation.counting.length > 1 ? `after ${invocation.counting.length} attempts` : undefined;
}

function handOffs(ctx: PageContext, team: string): string {
  const firings = below(ctx, team).firings;
  const counting = firings.filter((f) => !ctx.model.excluded.has(f.digest));
  const excluded = firings.length - counting.length;
  const outcomes = [...new Set(counting.map((f) => f.entry.outcome))];
  const gone = excluded === 0 ? "" : `; ${excluded} earlier hand-off${excluded === 1 ? "" : "s"} no longer count${excluded === 1 ? "s" : ""} (run again)`;
  if (outcomes.length === 1 && outcomes[0] === "delivered") return `${counted(counting.length, "hand-off")}, all handed on${gone}`;
  const parts = outcomes.map((o) => {
    const which = counting.filter((f) => f.entry.outcome === o);
    return `${which.length} ${outcomeWords(o)}${o === "delivered" ? "" : ` (${which.map((f) => nameIn(ctx.model, f.entry)).join(", ")})`}`;
  });
  return `${counted(counting.length, "hand-off")}${parts.length > 0 ? `: ${parts.join(", ")}` : ""}${gone}`;
}

/** A team's own steps in the order of its hand-offs: each hand-off between members, then the members it hands to. */
export function stepOrder(ctx: PageContext, team: TeamAttempt): { kind: "instance" | "hyperedge"; id: string }[] {
  const own = team.own ? (storedJson(ctx.model, team.own) as { hyperedges?: string[]; instances?: Record<string, unknown> } | undefined) : undefined;
  const node = storedJson(ctx.model, team.started.entry.node) as { structure?: string } | undefined;
  const structure = node?.structure ? (storedJson(ctx.model, node.structure) as { hyperedges?: Record<string, string> } | undefined) : undefined;
  const rows: { kind: "instance" | "hyperedge"; id: string }[] = [];
  const add = (kind: "instance" | "hyperedge", id: string) => rows.some((r) => r.kind === kind && r.id === id) || rows.push({ kind, id });
  for (const id of own?.hyperedges ?? []) {
    const document = structure?.hyperedges?.[id] ? (storedJson(ctx.model, structure.hyperedges[id]) as HyperedgeDocument | undefined) : undefined;
    const definition = document && definitionOf(document);
    if (!definition) continue;
    const boundary = definition.from.some((e) => e.instance === "input") || definition.to.some((e) => e.instance === "output");
    if (!boundary) add("hyperedge", id);
    for (const head of definition.to) if (head.instance !== "output") add("instance", head.instance);
  }
  for (const id of Object.keys(own?.instances ?? {})) add("instance", id);
  return rows;
}

/** The attempts of one member of a team attempt, and how many deliveries to it wait. */
export function memberOf(ctx: PageContext, team: TeamAttempt, id: string): { attempts: AttemptLines[]; waiting: number } {
  const attempts = [...ctx.model.attempts.values()].filter((a) => a.started.entry.parent === team.started.digest && ownId(a.path, team.members) === id);
  const waiting = ctx.model.pending.filter((p) => p.firing.entry.parent === team.started.digest && p.head === id).length;
  return { attempts, waiting };
}

/** How one step of a team stands, for the table of a run that stopped. */
export function stepState(ctx: PageContext, team: TeamAttempt, step: { kind: "instance" | "hyperedge"; id: string }): string {
  if (step.kind === "hyperedge") {
    const waiting = drivenFromOutside(ctx.model) ? notAskedYet(team, ctx.model, step.id) : undefined;
    const fired = team.firings.get(step.id);
    return waiting ?? (fired ? outcomeWords(fired.entry.outcome) : "did not take place");
  }
  const { attempts, waiting } = memberOf(ctx, team, step.id);
  const last = attempts.at(-1);
  if (!last) return waiting === 0 ? "not started" : waiting === 1 ? "not started (its input was handed to it)" : `not started; ${waiting} deliveries wait for it`;
  // From outside, an instance may be used again: deliveries waiting for it are said after how its last use stands.
  if (waiting === 0) return lastUseState(ctx, last);
  return `${lastUseState(ctx, last)}; ${waiting === 1 ? "another delivery waits" : `${waiting} more deliveries wait`} for it`;
}

/** How an instance's last attempt stands. */
function lastUseState(ctx: PageContext, last: AttemptLines): string {
  const ended = last.ended?.entry;
  if (!ended) return `started; no result recorded as of ${time(ctx.last.at)}`;
  if (ended.state === "succeeded") return "finished; its output matched its schema";
  const failure = ended.failure!;
  if (failure.class !== "interrupted") return failureWords(failure, ended.state);
  const details = failure.details as InterruptionDetails;
  if (details.interruption !== "stopped") return interruptionWords(details);
  return stoppedWords(failure);
}
