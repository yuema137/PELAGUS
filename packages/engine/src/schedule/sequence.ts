/**
 * The `sequence` scheduler: the listed order. The loader has already checked
 * that each hyperedge comes after those that deliver to its tails, so each is
 * ready at its turn.
 */
import type { LoadedTeam } from "../model.js";
import type { Next, Progress } from "./types.js";

export function sequence(team: LoadedTeam, progress: Progress): Next {
  if (team.schedule.kind !== "sequence") throw new Error("sequence scheduler given another schedule");
  const id = team.schedule.order.find((h) => !progress.fired.has(h));
  if (id === undefined) return { done: true };
  return { done: false, hyperedge: team.hyperedges.find((h) => h.definition.id === id)! };
}
