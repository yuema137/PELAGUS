/**
 * Definition identity: every definition becomes a document whose digest is
 * its identity, so a record can cite exactly what it ran under.
 *
 * - interface: the digests of the input and output schemas;
 * - implementation (a leaf only): the driver, with the digest of each source,
 *   its runtime and its extensions, defaults written out;
 * - leaf node: `{ interface, implementation }`;
 * - structure: a leaf's interface digest; for a team, its interface, each
 *   member's structure and attempts, its hyperedges and its schedule, at
 *   every level, without any leaf's driver, runtime, extensions or sources;
 * - implementations: every leaf path below a team to its implementation;
 * - team node: `{ structure, implementations }`;
 * - hyperedge: the canonical hyperedge with source digests, the digests of
 *   the schemas its admit checks and of each head's input schema;
 * - team own: what is the team's alone: interface, schedule, each instance's
 *   attempts and the hyperedge ids.
 *
 * Labels (`id`, `description`) are in no digest. So the same team under
 * other drivers keeps its structure digest, and editing a script changes the
 * implementation digests and leaves the structure alone.
 */
import { statSync } from "node:fs";
import { resolve } from "node:path";
import type { CanonicalHyperedge, Label, RunStarted } from "@pelagus/spec";
import { ignoredInSources, readTree } from "../content/tree.js";
import { digestOfFile, digestOfJson } from "../digest.js";
import { ConfigError } from "../errors.js";
import type { LoadedHyperedge, LoadedNode, LoadedTeam } from "../model.js";

export type Definitions = RunStarted["definitions"];

/** The identity of a node manifest and everything it uses. */
export interface Identity {
  /** Every identity document and schema, by digest: stored before the run records anything that cites them. */
  documents: Map<string, unknown>;
  /** Digests by definition path, and the labels. */
  definitions: Definitions;
  /** The root's structure and implementations digests: the definitions part of the identity lock. */
  root: { structure: string; implementations: string };
  /** The definition digest of a loaded node or hyperedge of this team (a node file used by several instances is one node). */
  digestOf(definition: LoadedNode | LoadedHyperedge): string;
}

interface NodeIdentity {
  node: string;
  structure: string;
  /** Leaf paths relative to this node ("" for a leaf itself) to implementation digests. */
  implementations: Record<string, string>;
}

/** Collects documents and per-path digests while one identity is computed. */
class Collector {
  readonly documents = new Map<string, unknown>();
  readonly definitions: Definitions = { nodes: {}, hyperedges: {}, teams: {}, labels: {} };
  readonly digests = new WeakMap<LoadedNode | LoadedHyperedge, string>();

  put(document: unknown): string {
    const digest = digestOfJson(document);
    this.documents.set(digest, document);
    return digest;
  }
}

export function identify(root: LoadedNode): Identity {
  const out = new Collector();
  const ids = describeNode(root, root.definition.id, out);
  const implementations = out.put({ format: "pelagus-implementations/1", implementations: ids.implementations });
  const digestOf = (definition: LoadedNode | LoadedHyperedge) => {
    const digest = out.digests.get(definition);
    if (digest === undefined) throw new Error("a definition outside this team has no digest here");
    return digest;
  };
  return { documents: out.documents, definitions: out.definitions, root: { structure: ids.structure, implementations }, digestOf };
}

function describeNode(node: LoadedNode, path: string, out: Collector): NodeIdentity {
  const label: Label = { id: node.definition.id, ...(node.definition.description !== undefined ? { description: node.definition.description } : {}) };
  out.definitions.labels[path] = label;
  const ids = node.team ? describeTeam(node, node.team, path, out) : describeLeaf(node, out);
  out.definitions.nodes[path] = ids.node;
  out.digests.set(node, ids.node);
  return ids;
}

function interfaceOf(node: LoadedNode, out: Collector): string {
  return out.put({ format: "pelagus-interface/1", input: out.put(node.inputSchema), output: out.put(node.outputSchema) });
}

function describeLeaf(node: LoadedNode, out: Collector): NodeIdentity {
  const driver = node.definition.driver;
  if (driver.kind === "team") throw new Error(`a team node at ${node.path} has no loaded team`);
  const runtime = node.definition.runtime;
  const implementation = out.put({
    format: "pelagus-implementation/1",
    driver: { kind: driver.kind, command: driver.command, sources: sourceDigests(node.sources, node.dir, node.path) },
    runtime: { where: runtime?.where ?? "local", resources: runtime?.resources ?? {} },
    extensions: node.definition.extensions ?? {},
  });
  const iface = interfaceOf(node, out);
  return { node: out.put({ format: "pelagus-node/1", interface: iface, implementation }), structure: iface, implementations: { "": implementation } };
}

function describeTeam(node: LoadedNode, team: LoadedTeam, path: string, out: Collector): NodeIdentity {
  const iface = interfaceOf(node, out);
  const members: Record<string, { structure: string; attempts: number }> = {};
  const implementations: Record<string, string> = {};
  for (const [id, instance] of Object.entries(team.instances)) {
    const member = describeNode(instance.node, `${path}/${id}`, out);
    members[id] = { structure: member.structure, attempts: instance.attempts };
    for (const [leaf, digest] of Object.entries(member.implementations)) implementations[leaf ? `${id}/${leaf}` : id] = digest;
  }
  const hyperedges: Record<string, string> = {};
  for (const h of team.hyperedges) {
    const digest = out.put(hyperedgeDocument(h, node.path, out));
    hyperedges[h.definition.id] = digest;
    out.definitions.hyperedges[`${path}/${h.definition.id}`] = digest;
    out.digests.set(h, digest);
  }
  const structure = out.put({ format: "pelagus-structure/1", interface: iface, nodes: members, hyperedges, schedule: team.schedule });
  const instances = Object.fromEntries(Object.entries(members).map(([id, m]) => [id, { attempts: m.attempts }]));
  out.definitions.teams[path] = out.put({ format: "pelagus-team-own/1", interface: iface, schedule: team.schedule, instances, hyperedges: Object.keys(hyperedges) });
  const leafImplementations = out.put({ format: "pelagus-implementations/1", implementations });
  return { node: out.put({ format: "pelagus-team-node/1", structure, implementations: leafImplementations }), structure, implementations };
}

/** A hyperedge's identity document: its canonical form with source digests, and the digests of the schemas its checks read. */
export interface HyperedgeDocument {
  format: "pelagus-hyperedge/1";
  definition: unknown;
  accepts: string[];
  heads: Record<string, string>;
}

/** The canonical hyperedge a document describes, with each program's sources named by path again. */
export function definitionOf(document: HyperedgeDocument): CanonicalHyperedge {
  const definition = document.definition as CanonicalHyperedge;
  const paths = <S extends object>(spec: S): S => (hasSources(spec) && !Array.isArray(spec.sources) ? { ...spec, sources: Object.keys(spec.sources) } : spec);
  return {
    ...definition,
    admit: { ...definition.admit, validators: definition.admit.validators.map(paths) },
    combine: paths(definition.combine),
    select: paths(definition.select),
    distribute: paths(definition.distribute),
  };
}

/** The canonical hyperedge with each program's sources as digests, and the schemas its checks read. */
function hyperedgeDocument(h: LoadedHyperedge, manifest: string, out: Collector): HyperedgeDocument {
  return {
    format: "pelagus-hyperedge/1",
    definition: withSourceDigests(h.definition, h.dir, manifest),
    accepts: h.accepts.map((schema) => out.put(schema)),
    heads: Object.fromEntries(Object.entries(h.headSchemas).map(([head, schema]) => [head, out.put(schema)])),
  };
}

function withSourceDigests(definition: CanonicalHyperedge, dir: string, manifest: string): unknown {
  const digests = <P extends { sources: string[] }>(program: P) => ({ ...program, sources: sourceDigests(program.sources, dir, manifest) });
  const stage = <S extends object>(spec: S) => (hasSources(spec) ? digests(spec) : spec);
  return {
    ...definition,
    admit: { ...definition.admit, validators: definition.admit.validators.map(digests) },
    combine: stage(definition.combine),
    select: stage(definition.select),
    distribute: stage(definition.distribute),
  };
}

/** A stage written as a program has sources (a list of paths, or in a document a map to digests); a built-in stage has none. */
function hasSources<S extends object>(spec: S): spec is S & { sources: string[] } {
  return "sources" in spec;
}

/** Each source's digest: a file's content, or a directory's tree without interpreter caches and editor leftovers. */
function sourceDigests(sources: string[], dir: string, manifest: string): Record<string, string> {
  return Object.fromEntries(sources.map((source) => [source, sourceDigest(resolve(dir, source), source, manifest)]));
}

function sourceDigest(file: string, source: string, manifest: string): string {
  try {
    return statSync(file).isDirectory() ? readTree(file, ignoredInSources).digest : digestOfFile(file);
  } catch (err) {
    const why = (err as NodeJS.ErrnoException).code ?? (err as Error).message;
    throw new ConfigError(`source ${source} of ${manifest} cannot be read: ${why}`);
  }
}
