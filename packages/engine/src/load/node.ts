/** Loading one node definition, and through its team driver, every node it uses. */
import { dirname, resolve } from "node:path";
import { keyedById, NodeDefinition, NodeInstance } from "@pelagus/spec";
import type { LoadedNode } from "../model.js";
import type { LoadContext, Reference } from "./context.js";
import { pointer } from "../json-pointer.js";
import type { Findings } from "./problems.js";
import { listUnannotatedVerdicts } from "./outcome-annotation.js";
import { readManifest, resolveSchema } from "./read.js";
import { reportSchemaProblems } from "./schema-problems.js";
import { effectiveSources } from "./sources.js";
import { loadTeam } from "./team.js";

export function loadNodeFile(path: string, ctx: LoadContext, ref?: Reference): LoadedNode | undefined {
  const file = resolve(path);
  if (ctx.stack.includes(file)) {
    const chain = [...ctx.stack.slice(ctx.stack.indexOf(file)), file].join(" -> ");
    const where = ref ?? { file, at: "/" };
    ctx.findings.problem(where.file, where.at, `a team uses itself: ${chain}`, "break the cycle; a team cannot contain itself");
    return undefined;
  }
  if (ctx.cache.has(file)) return ctx.cache.get(file);
  const loaded = loadUncached(file, ctx, ref);
  ctx.cache.set(file, loaded);
  return loaded;
}

function loadUncached(file: string, ctx: LoadContext, ref?: Reference): LoadedNode | undefined {
  const raw = readManifest(file, ref, ctx.findings);
  if (raw === undefined) return undefined;
  const dir = dirname(file);
  if (!reportSchemaProblems(NodeDefinition, raw, file, ctx.findings, ctx.validator)) {
    loadMembersForProblems(raw, file, dir, ctx);
    return undefined;
  }
  const definition = raw as NodeDefinition;
  refuseExtensions(definition, file, ctx.findings);
  const inputSchema = interfaceSchema(definition, "input", dir, file, ctx);
  const outputSchema = interfaceSchema(definition, "output", dir, file, ctx);
  // A schema that failed to load is replaced by the empty one, so the team is
  // still checked; the empty schema can only make the static checks unknown.
  const driver = definition.driver;
  const sources = driver.kind === "program" ? effectiveSources(driver.command, driver.sources, { file, at: "/driver", dir }, ctx.findings) : [];
  const node: LoadedNode = { definition, path: file, dir, inputSchema: inputSchema ?? {}, outputSchema: outputSchema ?? {}, validator: ctx.validator, sources };
  if (definition.driver.kind === "team") {
    ctx.stack.push(file);
    const team = loadTeam(definition.driver, node, ctx);
    ctx.stack.pop();
    if (team) node.team = team;
  }
  const complete = inputSchema && outputSchema && (definition.driver.kind !== "team" || node.team);
  return complete ? node : undefined;
}

const TeamMembers = keyedById(NodeInstance);

/** A team file with structural mistakes still has its members loaded, so their problems are reported too. */
function loadMembersForProblems(raw: unknown, file: string, dir: string, ctx: LoadContext): void {
  const driver = (raw as { driver?: { kind?: unknown; nodes?: unknown } } | null)?.driver;
  if (driver?.kind !== "team" || !ctx.validator.check(TeamMembers, driver.nodes).ok) return;
  ctx.stack.push(file);
  for (const [id, instance] of Object.entries(driver.nodes as Record<string, NodeInstance>)) {
    ctx.loadNode(resolve(dir, instance.use), { file, at: pointer("/driver/nodes", id, "use") });
  }
  ctx.stack.pop();
}

function interfaceSchema(definition: NodeDefinition, side: "input" | "output", dir: string, file: string, ctx: LoadContext): object | undefined {
  const ref = definition[side];
  if (ref === "any") ctx.findings.loosePoint(file, `/${side}`, `${side}: any (no schema)`);
  const schema = resolveSchema(ref, dir, { file, at: `/${side}` }, ctx);
  if (schema && side === "output") {
    const inFile = typeof ref === "string" && ref !== "any";
    listUnannotatedVerdicts(schema, inFile ? resolve(dir, ref) : file, inFile ? "" : "/output", ctx.findings);
  }
  return schema;
}

/**
 * A driver that cannot honour a declared extension makes the node fail to
 * load. No driver of this version honours any extension.
 */
function refuseExtensions(definition: NodeDefinition, file: string, findings: Findings): void {
  for (const name of Object.keys(definition.extensions ?? {})) {
    findings.problem(
      file,
      pointer("/extensions", name),
      `driver '${definition.driver.kind}' cannot honour extension '${name}'; no driver supports extensions yet`,
      "remove the extension",
    );
  }
}
