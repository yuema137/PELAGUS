/**
 * `pelagus describe`: what a team offers a caller (`pelagus-describe/1`),
 * from its manifest: each instance with its node, its description, its
 * input and output schemas and their required fields, its attempts, the
 * hand-offs that feed it, and whether it takes a whole supplied input; each
 * hand-off with its tails, heads and rule in words; the team's boundary and
 * whether its own schedule is used. Given a run directory, the team is the
 * one the run recorded, and the supply policy the run's own.
 */
import { existsSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { CanonicalEndpoint, Describe, SchemaRef } from "@pelagus/spec";
import { UseRefused } from "../errors.js";
import { loadManifestOrThrow } from "../load/index.js";
import type { LoadedNode } from "../model.js";
import { readRunDirectory } from "../read-run.js";
import { ruleSummary } from "../view/mirrors/firing-sentences.js";
import { SUPPLY_TO_FED_INSTANCES } from "./supply.js";

export function describeTeam(target: string): Describe {
  const run = existsSync(join(target, "journal.jsonl")) ? readRunDirectory(target) : undefined;
  if (run && "notStarted" in run) throw new UseRefused(`${run.notStarted}; there is nothing to describe`);
  const manifest = resolve(run ? run.model.runStarted.lock.recorded.manifest : target);
  const teamDir = dirname(manifest);
  const node = loadManifestOrThrow(manifest);
  const team = node.team;
  if (!team) throw new UseRefused(`${node.definition.id} is a single node, not a team`);
  const fed = run ? run.model.runStarted.supply?.fed === true : SUPPLY_TO_FED_INSTANCES;
  const feeding = (id: string) => team.hyperedges.filter((h) => h.definition.to.some((head) => head.instance === id)).map((h) => h.definition.id);
  return {
    format: "pelagus-describe/1",
    team: node.definition.id,
    manifest,
    schedule: { kind: team.schedule.kind, used: false },
    boundary: { input: side(node.definition.input, node.inputSchema, teamDir, teamDir), output: side(node.definition.output, node.outputSchema, teamDir, teamDir) },
    instances: Object.fromEntries(
      Object.entries(team.instances).map(([id, instance]) => [
        id,
        {
          node: instance.node.definition.id,
          manifest: relative(teamDir, instance.node.path),
          ...(instance.node.definition.description !== undefined ? { description: instance.node.definition.description.replace(/\s+/g, " ").trim() } : {}),
          input: side(instance.node.definition.input, instance.node.inputSchema, dirname(instance.node.path), teamDir),
          output: side(instance.node.definition.output, instance.node.outputSchema, dirname(instance.node.path), teamDir),
          attempts: instance.attempts,
          fed_by: feeding(id),
          takes_supplied_input: feeding(id).length === 0 || fed,
        },
      ]),
    ),
    hyperedges: Object.fromEntries(
      team.hyperedges.map((h) => [h.definition.id, { from: h.definition.from.map(endpointName), to: h.definition.to.map(endpointName), rule: ruleSummary(h.definition), definition: h.definition }]),
    ),
  };
}

/** A schema as a caller finds it: a path made relative to the team manifest's directory (from `base`, the directory of the manifest that names it), or inline. */
function side(schema: SchemaRef, loaded: LoadedNode["inputSchema"], base: string, teamDir: string): { schema: unknown; required: string[] } {
  const required = (loaded as { required?: unknown }).required;
  const found = typeof schema === "string" && schema !== "any" && !isAbsolute(schema) ? relative(teamDir, resolve(base, schema)) : schema;
  return { schema: found, required: Array.isArray(required) ? required.filter((r): r is string => typeof r === "string") : [] };
}

/** An endpoint as a manifest writes it: `sim-a`, or `sim-a.result.score` for a field. */
function endpointName(endpoint: CanonicalEndpoint): string {
  return endpoint.field ? `${endpoint.instance}.${endpoint.field}` : endpoint.instance;
}
