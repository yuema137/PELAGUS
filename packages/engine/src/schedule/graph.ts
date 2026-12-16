/** The `graph` scheduler: among the hyperedges that are ready, the first in declared order. */
import type { LoadedTeam } from "../model.js";
import type { Next, Progress } from "./types.js";

export function graph(team: LoadedTeam, progress: Progress): Next {
  const waiting = team.hyperedges.filter((h) => !progress.fired.has(h.definition.id));
  if (waiting.length === 0) return { done: true };
  const ready = waiting.find((h) => progress.isReady(h));
  if (ready) return { done: false, hyperedge: ready };
  // The loader refuses cycles and heads without a hyperedge, so this means an engine defect.
  return { done: false, error: `no hyperedge is ready, and ${waiting.map((h) => h.definition.id).join(", ")} have not fired` };
}
