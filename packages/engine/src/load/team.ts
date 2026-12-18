/** Loading a team driver: its node instances, its hyperedges in canonical form, and their checks. */
import { resolve } from "node:path";
import type { CanonicalHyperedge, TeamDriver } from "@pelagus/spec";
import { BOUNDARY, type LoadedHyperedge, type LoadedInstance, type LoadedNode, type LoadedTeam } from "../model.js";
import { canonicalHyperedge, endpointList } from "./canonical.js";
import { checkGraph, type GraphEdge } from "./check-graph.js";
import { checkStages } from "./check-stages.js";
import type { LoadContext } from "./context.js";
import { pointer } from "../json-pointer.js";
import { resolveSchema } from "./read.js";

const RESERVED = new Set<string>([BOUNDARY.input, BOUNDARY.output, "state"]);

export function loadTeam(driver: TeamDriver, owner: LoadedNode, ctx: LoadContext): LoadedTeam | undefined {
  const before = ctx.findings.problems.length;
  const file = owner.path;
  const instances = loadInstances(driver, owner, ctx);
  const inputOf = (head: string) => (head === BOUNDARY.output ? owner.outputSchema : instances[head]?.node.inputSchema);
  const facts = { headTakesList: (head: string) => takesList(inputOf(head)) };

  const graph: GraphEdge[] = [];
  const canonical: CanonicalHyperedge[] = [];
  for (const [id, entry] of Object.entries(driver.hyperedges)) {
    const at = pointer("/driver/hyperedges", id);
    graph.push({ id, at, from: endpointList(entry.from), to: endpointList(entry.to) });
    const definition = canonicalHyperedge(id, entry, facts, { file, at, dir: owner.dir, findings: ctx.findings });
    if (definition) canonical.push(definition);
  }
  const schedule = driver.schedule ?? { kind: "graph" as const };
  checkGraph({ file, instances: Object.keys(driver.nodes), edges: graph, schedule }, ctx.findings);

  const outputOf = (tail: string) => (tail === BOUNDARY.input ? owner.inputSchema : instances[tail]?.node.outputSchema);
  const hyperedges = canonical.map((definition) => loadHyperedge(definition, owner, inputOf, ctx));
  for (const h of hyperedges) checkStages(h, { file, at: pointer("/driver/hyperedges", h.definition.id), outputOf }, ctx.findings);

  if (ctx.findings.problems.length > before) return undefined;
  return { instances, hyperedges, schedule };
}

function loadInstances(driver: TeamDriver, owner: LoadedNode, ctx: LoadContext): Record<string, LoadedInstance> {
  const instances: Record<string, LoadedInstance> = {};
  for (const [id, instance] of Object.entries(driver.nodes)) {
    const at = pointer("/driver/nodes", id);
    if (RESERVED.has(id)) {
      ctx.findings.problem(owner.path, at, `'${id}' is a reserved name for the team boundary`, "choose another instance id");
      continue;
    }
    const node = ctx.loadNode(resolve(owner.dir, instance.use), { file: owner.path, at: pointer(at, "use") });
    if (node?.team?.schedule.kind === "none") {
      const why = `'${id}' uses the team ${node.definition.id}, which has no scheduler of ours (schedule: none), so it cannot be invoked as a node`;
      ctx.findings.problem(owner.path, pointer(at, "use"), why, `give ${node.definition.id} a schedule ({ kind: graph }), or drive it from outside with pelagus open`);
    } else if (node) instances[id] = { id, node, attempts: instance.attempts ?? 1 };
  }
  return instances;
}

function loadHyperedge(
  definition: CanonicalHyperedge,
  owner: LoadedNode,
  inputOf: (head: string) => object | undefined,
  ctx: LoadContext,
): LoadedHyperedge {
  const headSchemas: Record<string, object> = {};
  for (const head of definition.to) {
    const schema = inputOf(head.instance);
    if (schema) headSchemas[head.instance] = schema;
  }
  const at = pointer("/driver/hyperedges", definition.id, "admit", "accepts");
  const accepts = definition.admit.accepts;
  let schemas: object[] = [];
  if (accepts === "heads") schemas = Object.values(headSchemas);
  else if (accepts !== "none") {
    const schema = resolveSchema(accepts, owner.dir, { file: owner.path, at }, ctx);
    if (accepts === "any") ctx.findings.loosePoint(owner.path, at, "accepts: any (no schema check before combine)");
    if (schema) schemas = [schema];
  }
  return { definition, accepts: schemas, headSchemas, dir: owner.dir };
}

/** A head takes a collection when its input schema has an `items` list. */
function takesList(schema: object | undefined): boolean {
  const items = (schema as { properties?: { items?: { type?: unknown } } } | undefined)?.properties?.items;
  return items?.type === "array";
}
