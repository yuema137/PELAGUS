/**
 * The relations between a run's entries, read from the run model and its
 * citation index (nothing is folded here): which firing delivered an
 * attempt's input, which entries a firing's items came from, which firing
 * handed a team attempt's output back, and how a firing used each item.
 * Trace follows them one by one; pages use them to find what a result was
 * built from.
 */
import type { FiringEntry, InvocationEnded, InvocationStarted } from "@pelagus/spec";
import type { AttemptLines, Line, RunModel } from "../journal/model.js";

/** The firing whose delivery an attempt took up (`input-of`, then `delivered-by`); none for the root. */
export function deliveredBy(model: RunModel, started: Line<InvocationStarted>): Line<FiringEntry> | undefined {
  const cited = model.citations.cites(started.digest).find((c) => c.field === "/firing");
  return cited ? (model.entry(cited.to) as Line<FiringEntry> | undefined) : undefined;
}

/** The entry an item's value came from: an attempt's end, or a team attempt's start for the team's input. */
export function itemSource(model: RunModel, firing: Line<FiringEntry>, index: number): Line<InvocationEnded> | Line<InvocationStarted> | undefined {
  const cited = model.citations.cites(firing.digest).find((c) => c.field === `/items/${index}/record`);
  return cited ? (model.entry(cited.to) as Line<InvocationEnded> | Line<InvocationStarted> | undefined) : undefined;
}

/** The counting firing that handed a team attempt's output back (`handed-back`), from the model. */
export function handedBack(model: RunModel, teamStarted: string): Line<FiringEntry> | undefined {
  return model.teams.get(teamStarted)?.output?.firing;
}

/** The attempt an entry belongs to (an attempt's start or end). */
export function attemptOf(model: RunModel, entry: Line<InvocationEnded> | Line<InvocationStarted>): AttemptLines | undefined {
  return model.attempts.get(entry.entry.kind === "invocation_ended" ? entry.entry.started : entry.digest);
}

/** The items a firing's selected units came from (the chosen ones). */
export function chosenItems(firing: FiringEntry): number[] {
  const units = firing.combine?.units ?? [];
  return [...new Set((firing.selection ?? []).flatMap((u) => units[u]?.sources ?? []))];
}

/** Whether a firing chose among its units: it ranked them, or selected fewer than it had. */
export function chose(firing: FiringEntry): boolean {
  return firing.combine?.ranking !== undefined || (firing.selection !== undefined && firing.selection.length < (firing.combine?.units.length ?? 0));
}

/** How a firing used one of its items. */
export type ItemUse = "built-on" | "not-selected" | "absent" | "refused" | "not-fired" | "hand-off-failed";

export function itemUse(firing: FiringEntry, index: number): ItemUse {
  const admission = firing.admissions.find((a) => a.item === index)?.admission;
  if (admission === "absent") return "absent";
  if (admission === "rejected") return "refused";
  if (firing.outcome === "not_fired") return "not-fired";
  if (firing.outcome !== "delivered") return "hand-off-failed";
  return chosenItems(firing).includes(index) ? "built-on" : "not-selected";
}

/** The firings that took an entry (an attempt's end, or a team attempt's start) as an item, with the item's index: the counting ones, or with `excluded` also those a resume ran again. */
export function takenBy(model: RunModel, digest: string, excluded = false): { firing: Line<FiringEntry>; index: number }[] {
  return model.citations.citedBy(digest).flatMap((c) => {
    const index = /^\/items\/([0-9]+)\/record$/.exec(c.field)?.[1];
    const firing = index !== undefined && (excluded || !model.excluded.has(c.from)) ? (model.entry(c.from) as Line<FiringEntry> | undefined) : undefined;
    return firing ? [{ firing, index: Number(index) }] : [];
  });
}

/**
 * The firings a result was built from, nearest first: from a firing, each
 * chosen item's source; from an attempt's end, the firing that delivered its
 * input, or for a team attempt the firing that handed its output back. Each
 * entry is visited once.
 */
export function firingsUpstream(model: RunModel, start: Line<FiringEntry>): Line<FiringEntry>[] {
  const found: Line<FiringEntry>[] = [];
  const seen = new Set<string>();
  const queue: Line<FiringEntry>[] = [start];
  for (let firing = queue.shift(); firing; firing = queue.shift()) {
    if (seen.has(firing.digest)) continue;
    seen.add(firing.digest);
    found.push(firing);
    queue.push(...chosenItems(firing.entry).flatMap((i) => upstreamOfItem(model, firing!, i)));
  }
  return found;
}

/** The firings one item's value came through: the team's handed-back output, or the firing that fed the attempt. */
function upstreamOfItem(model: RunModel, firing: Line<FiringEntry>, index: number): Line<FiringEntry>[] {
  const source = itemSource(model, firing, index);
  const attempt = source && attemptOf(model, source);
  if (!attempt) return [];
  const back = source.entry.kind === "invocation_ended" ? handedBack(model, attempt.started.digest) : undefined;
  const fed = deliveredBy(model, attempt.started);
  return [...(back ? [back] : []), ...(fed ? [fed] : [])];
}
