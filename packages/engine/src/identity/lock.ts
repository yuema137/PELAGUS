/**
 * The identity lock a run records when it starts, and the rule that tells
 * which definitions changed between two recorded sets. The lock has three
 * parts: what a resume compares (context, scheduling mode, seed, retention
 * switches; a difference refuses it), the definition digests (the root's
 * structure and implementations), and what is only recorded (engine, host,
 * root manifest, Node.js version, platform).
 */
import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import { isDeepStrictEqual } from "node:util";
import type { IdentityLock } from "@pelagus/spec";
import type { Definitions, Identity } from "./documents.js";

const ENGINE_VERSION: string = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;

/** How a run is scheduled: by a scheduler of ours (`serial`), or from outside, one use at a time (`outside`). A property of the run, not of its team. */
export type ScheduleMode = IdentityLock["compared"]["schedule"];

export function computeLock(identity: Identity, manifest: string, mode: ScheduleMode): IdentityLock {
  return {
    compared: { context: null, schedule: mode, seed: null, retention: {} },
    definitions: { team: identity.root.structure, implementations: identity.root.implementations },
    recorded: { engine: ENGINE_VERSION, host: hostname(), manifest, node: process.version, platform: `${process.platform}-${process.arch}` },
  };
}

export type DefinitionKind = "node" | "hyperedge" | "team";

export interface DefinitionChanges {
  /** Same path, another digest. */
  changed: { kind: DefinitionKind; path: string; old: string; new: string }[];
  /** A path in one set only: an instance or hyperedge was added or removed. */
  topology: { kind: DefinitionKind; path: string; change: "added" | "removed" }[];
  /** A label that changed: a note, never a reason to refuse. */
  labels: { path: string; old: unknown; new: unknown }[];
}

/** Each kind of definition and the map of `Definitions` that holds it. */
export const DEFINITION_KINDS: [DefinitionKind, "nodes" | "hyperedges" | "teams"][] = [
  ["node", "nodes"],
  ["hyperedge", "hyperedges"],
  ["team", "teams"],
];

/** What differs between the definitions a run recorded and the ones computed now. Pure. */
export function changedDefinitions(recorded: Definitions, current: Definitions): DefinitionChanges {
  const changes: DefinitionChanges = { changed: [], topology: [], labels: [] };
  for (const [kind, key] of DEFINITION_KINDS) {
    const before = recorded[key];
    const after = current[key];
    for (const path of union(before, after)) {
      const old = Object.hasOwn(before, path) ? before[path] : undefined;
      const now = Object.hasOwn(after, path) ? after[path] : undefined;
      if (old === undefined || now === undefined) changes.topology.push({ kind, path, change: old === undefined ? "added" : "removed" });
      else if (old !== now) changes.changed.push({ kind, path, old, new: now });
    }
  }
  for (const path of union(recorded.labels, current.labels)) {
    const old = recorded.labels[path];
    const now = current.labels[path];
    if (old !== undefined && now !== undefined && !isDeepStrictEqual(old, now)) changes.labels.push({ path, old, new: now });
  }
  return changes;
}

function union(a: object, b: object): string[] {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
}
