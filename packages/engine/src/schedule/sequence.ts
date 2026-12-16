/** The `sequence` scheduler: the listed order; a hyperedge that is not ready at its turn stops the team. */
import type { LoadedTeam } from "../model.js";
import type { Next, Progress } from "./types.js";

export function sequence(team: LoadedTeam, progress: Progress): Next {
  if (team.schedule.kind !== "sequence") throw new Error("sequence scheduler given another schedule");
  const id = team.schedule.order.find((h) => !progress.fired.has(h));
  if (id === undefined) return { done: true };
  const hyperedge = team.hyperedges.find((h) => h.definition.id === id)!;
  if (!progress.isReady(hyperedge)) return { done: false, error: `hyperedge '${id}' is not ready at its turn in the sequence` };
  return { done: false, hyperedge };
}
