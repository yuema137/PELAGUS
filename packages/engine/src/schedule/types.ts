/** What a scheduler is given and what it answers. */
import type { LoadedHyperedge, LoadedTeam } from "../model.js";

/** What the scheduler may ask about the run so far. */
export interface Progress {
  fired: Set<string>;
  /** True when every tail of the hyperedge has ended (readiness `all`). */
  isReady(hyperedge: LoadedHyperedge): boolean;
}

export type Next = { done: true } | { done: false; hyperedge: LoadedHyperedge } | { done: false; error: string };

export type Scheduler = (team: LoadedTeam, progress: Progress) => Next;
