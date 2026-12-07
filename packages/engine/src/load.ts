/** Loading node manifests and the JSON Schemas they reference. */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { NodeManifest, type SchemaRef } from "@pelagus/spec";
import { parse as parseYaml } from "yaml";
import { ConfigError } from "./errors.js";
import { validate } from "./validate.js";

/** A validated manifest with its schemas resolved and its location remembered. */
export interface LoadedNode {
  manifest: NodeManifest;
  /** Absolute path of the manifest file. */
  path: string;
  /** Directory of the manifest; relative paths and commands resolve from here. */
  dir: string;
  inputSchema: object;
  outputSchema: object;
}

const cache = new Map<string, LoadedNode>();

export function loadNode(path: string): LoadedNode {
  const abs = resolve(path);
  const hit = cache.get(abs);
  if (hit) return hit;

  const raw = parseYaml(readText(abs));
  const check = validate(NodeManifest, raw);
  if (!check.ok) {
    throw new ConfigError(`${abs} is not a valid node manifest:\n  ${check.errors.join("\n  ")}`);
  }
  const manifest = raw as NodeManifest;
  const dir = dirname(abs);
  const loaded: LoadedNode = {
    manifest,
    path: abs,
    dir,
    inputSchema: loadSchema(manifest.input, dir, `${abs} input`),
    outputSchema: loadSchema(manifest.output, dir, `${abs} output`),
  };
  if (manifest.kind === "non-leaf") checkWorkflow(loaded);
  cache.set(abs, loaded);
  return loaded;
}

export function loadSchema(ref: SchemaRef, dir: string, what: string): object {
  if (typeof ref !== "string") return ref;
  const file = resolve(dir, ref);
  try {
    return JSON.parse(readText(file)) as object;
  } catch (err) {
    throw new ConfigError(`${what}: cannot read JSON Schema ${file}: ${(err as Error).message}`);
  }
}

function readText(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch (err) {
    throw new ConfigError(`cannot read ${file}: ${(err as Error).message}`);
  }
}

/** Checks references inside a non-leaf workflow that JSON Schema cannot express. */
function checkWorkflow(node: LoadedNode): void {
  const m = node.manifest;
  if (m.kind !== "non-leaf") return;
  const where = node.path;
  const contracts = m.contracts ?? {};
  const seen = new Set<string>();
  const consumers = new Map<string, number>();

  for (const step of m.workflow.steps) {
    if (seen.has(step.id)) throw new ConfigError(`${where}: step id '${step.id}' is used twice`);
    if (!(step.call in m.nodes)) throw new ConfigError(`${where}: step '${step.id}' calls unknown node alias '${step.call}'`);
    if ("contract" in step.input) {
      const name = step.input.contract;
      const contract = contracts[name];
      if (!contract) throw new ConfigError(`${where}: step '${step.id}' reads unknown contract '${name}'`);
      for (const from of contract.from) {
        if (!seen.has(from)) {
          throw new ConfigError(`${where}: contract '${name}' reads step '${from}', which does not run before step '${step.id}'`);
        }
      }
      consumers.set(name, (consumers.get(name) ?? 0) + 1);
    }
    seen.add(step.id);
  }
  for (const name of Object.keys(contracts)) {
    const n = consumers.get(name) ?? 0;
    if (n !== 1) throw new ConfigError(`${where}: contract '${name}' must be read by exactly one step (found ${n})`);
  }
  if (!seen.has(m.workflow.output)) {
    throw new ConfigError(`${where}: workflow output '${m.workflow.output}' is not a step`);
  }
}
