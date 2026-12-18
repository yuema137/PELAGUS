/**
 * `pelagus open`: a run of a team, opened to be driven from outside. The
 * team is loaded with every check that applies to it (a team with a
 * scheduler may be opened too: its schedule is recorded with its
 * definitions and not used). The run records its mode, its supply policy and
 * who opened it, then the root team attempt, which has no input of its own:
 * each value at the team's boundary arrives with the firing that takes it.
 */
import { UseRefused } from "../errors.js";
import { now, type OpenOptions, openRun } from "../engine.js";
import { idempotencyKey, invoke } from "../invoke.js";
import { loadManifestOrThrow } from "../load/index.js";
import { letGo } from "../run.js";
import { createValidator } from "../validate.js";
import { actorDocument } from "./actor.js";
import { callAnswer } from "./answer.js";
import { SUPPLY_TO_FED_INSTANCES } from "./supply.js";
import type { CallResult } from "@pelagus/spec";

export interface OpenOutsideOptions extends OpenOptions {
  /** What the caller states about itself; absent: it stated nothing. */
  actor?: unknown;
  /** For tests only: open with the other supply policy, to check that every reader takes the run's own. */
  supplyToFed?: boolean;
}

export async function openOutside(manifest: string, options: OpenOutsideOptions): Promise<CallResult> {
  const node = loadManifestOrThrow(manifest);
  if (!node.team) throw new UseRefused(`${node.definition.id} is a single node, not a team; run it with pelagus run, or open a team that uses it`);
  const actor = actorDocument(options.actor, createValidator());
  const engine = openRun(node, options, invoke, undefined, { supply: { fed: options.supplyToFed ?? SUPPLY_TO_FED_INSTANCES }, actor });
  const path = node.definition.id;
  const definition = engine.identity.digestOf(node);
  const by = engine.run.store.putJson(actor).digest;
  engine.run.append({ kind: "invocation_started", at: now(), path, attempt: 1, node: definition, firing: null, parent: null, idempotency_key: idempotencyKey(null, path, definition), work: null, by });
  letGo(engine);
  return callAnswer(engine.run.dir, "open", 0);
}
