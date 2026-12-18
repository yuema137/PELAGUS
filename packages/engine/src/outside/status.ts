/**
 * How a run driven from outside stands (`pelagus status`, `pelagus-status/1`),
 * and what it offers next, read from the journal through the run model. It
 * takes no lock and writes nothing, so it answers while a command works on
 * the run.
 */
import { resolve } from "node:path";
import type { Actor, Status } from "@pelagus/spec";
import { UseRefused } from "../errors.js";
import { type AttemptLines, countedAttempts, ownId, readiness, rootPath, type RunModel, type TeamAttempt } from "../journal/model.js";
import { readRunDirectory, rootTeam, storedJson, teamHyperedges } from "../read-run.js";
import { actorNamed } from "../view/mirrors/vocabulary.js";

/** What the run offers next: instances with a delivery waiting, hand-offs ready, and each hand-off's firings and the tails it waits for. */
export interface Progress {
  pending: { instance: string; firing: string; line: number }[];
  ready: string[];
  hyperedges: Status["hyperedges"];
}

export function progressOf(model: RunModel, root: TeamAttempt): Progress {
  const pending = model.pending.filter((p) => p.firing.entry.parent === root.started.digest).map((p) => ({ instance: p.head, firing: p.firing.entry.id, line: p.firing.line }));
  const hyperedges: Status["hyperedges"] = {};
  const ready: string[] = [];
  for (const { id, definition } of teamHyperedges(model, root)) {
    const fired = model.firings.filter((f) => f.entry.parent === root.started.digest && !model.excluded.has(f.digest) && ownId(f.entry.path, root.members) === id).length;
    const tails = [...new Set(definition.from.map((t) => t.instance))];
    const { ready: isReady, waiting } = readiness(root, id, tails);
    hyperedges[id] = { fired, ...(waiting.length > 0 ? { waiting_for: waiting } : {}) };
    if (isReady) ready.push(id);
  }
  return { pending, ready, hyperedges };
}

/** The status of the run in `runDir`. */
export function statusOf(runDir: string): Status {
  const read = readRunDirectory(runDir);
  if ("notStarted" in read) throw new UseRefused(`${read.notStarted}; there is nothing to show`);
  const { model } = read;
  const root = rootTeam(model);
  if (!root) throw new UseRefused("the run's root never started; there is nothing to show");
  const rootEnd = model.invocations.get(rootPath(model))?.[0]?.ended?.entry;
  const closing = rootEnd && !model.read.lines.some((l) => l.entry.kind === "run_ended") ? [`the run has ended (${rootEnd.state}); its closing entry will be added by the next command`] : [];
  const { pending, ready, hyperedges } = progressOf(model, root);
  return {
    format: "pelagus-status/1",
    run: resolve(runDir),
    state: model.state,
    team: model.runStarted.definitions.labels[rootPath(model)]?.id ?? rootPath(model),
    ...(closing.length > 0 ? { notes: closing } : {}),
    invocations: [...model.invocations.entries()].filter(([path]) => path !== rootPath(model)).map(([path, all]) => invocationStatus(model, path, all)),
    pending,
    ready,
    hyperedges,
    open_attempts: model.open.filter((a) => !model.teams.has(a.started.digest)).map((a) => ({ path: a.path, attempt: a.started.entry.attempt, line: a.started.line })),
  };
}

function invocationStatus(model: RunModel, path: string, all: AttemptLines[]): Status["invocations"][number] {
  const last = (countedAttempts(all, model).at(-1) ?? all.at(-1))!;
  const ended = last.ended?.entry;
  return {
    path,
    state: ended ? ended.state : "started",
    attempts: all.length,
    line: (last.ended ?? last.started).line,
    by: askedBy(model, last),
    actor: askingActor(model, last),
    ...(ended?.failure ? { failure: ended.failure.class } : {}),
  };
}

/** Who asked for an attempt, in words: its own `by`, or for a member of a team instance that instance's caller. */
export function askedBy(model: RunModel, attempt: AttemptLines): string {
  return actorNamed(askingActor(model, attempt) ?? undefined);
}

/** Who asked for an attempt, as its actor document: its own `by`, or that of the team instance it is a member of; null when the document is missing from the store. */
function askingActor(model: RunModel, attempt: AttemptLines): Actor | null {
  for (let a: AttemptLines | undefined = attempt; a; a = a.started.entry.parent ? model.attempts.get(a.started.entry.parent) : undefined) {
    if (a.started.entry.by) return (storedJson(model, a.started.entry.by) as Actor | undefined) ?? null;
  }
  return { format: "pelagus-actor/1", kind: "unknown", stated: {} };
}
