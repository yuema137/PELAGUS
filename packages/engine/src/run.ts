/** Running a node manifest: load and check it, invoke it once on the given input, and record the run. */
import type { RunRecord } from "@pelagus/spec";
import type { Engine, InvocationOutcome } from "./drivers/adapter.js";
import { type StopSources, type StopState, throwIfStopping, withStopSources } from "./interrupt.js";
import { invoke } from "./invoke.js";
import { loadManifestOrThrow } from "./load/index.js";
import { createProcessGroups } from "./process.js";
import { RunStore } from "./store.js";

export interface RunOptions extends StopSources {
  /** Directory that receives one sub-directory per run. */
  runsDir: string;
  /** Receives one line per event; defaults to no output. */
  log?: (line: string) => void;
}

export interface RunResult {
  run: RunRecord;
  /** Directory of this run. */
  dir: string;
  /** How the invocation of the node ended; `outcome.record` is the id of its record. */
  outcome: InvocationOutcome;
}

/**
 * Runs the node in `manifestPath` (usually a team) on `input` and records
 * everything under `options.runsDir`. A manifest with load problems throws a
 * ConfigError before anything runs.
 */
export async function runTeam(manifestPath: string, input: unknown, options: RunOptions): Promise<RunResult> {
  const node = loadManifestOrThrow(manifestPath);
  const store = new RunStore(options.runsDir);
  const stop: StopState = { reason: undefined };
  const engine: Engine = { store, groups: createProcessGroups(), stop, log: options.log ?? (() => {}), invoke: (request) => invoke(request, engine) };
  const run: RunRecord = { id: store.id, node: node.definition.id, manifest: node.path, status: "running", startedAt: new Date().toISOString() };
  store.writeRun(run);
  const end = (fields: Partial<RunRecord>) => {
    Object.assign(run, { endedAt: new Date().toISOString() }, fields);
    store.writeRun(run);
  };
  const stoppable = { stop, groups: engine.groups, record: (reason: string) => end({ status: "failed", error: `interrupted: ${reason}` }) };
  const outcome = await withStopSources(stoppable, options, async () => {
    const outcome = await invoke({ node, path: node.definition.id, input, attempts: 1 }, engine);
    throwIfStopping(stop);
    end({ status: outcome.state === "succeeded" ? "succeeded" : "failed", output: outcome.record, ...(outcome.failure ? { error: `${outcome.failure.class}: ${outcome.failure.message}` } : {}) });
    return outcome;
  });
  return { run, dir: store.dir, outcome };
}
