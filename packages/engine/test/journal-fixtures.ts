/**
 * Hand-built journals for tests of the reader and the run model. These build
 * test inputs; every expected value in the tests is written by hand.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Failure } from "@pelagus/spec";
import { ContentStore } from "../src/content/store.js";
import { JournalWriter, type Unplaced } from "../src/journal/writer.js";
import { tempDir } from "./fixtures.js";

export const ZERO = `sha256:${"0".repeat(64)}`;
export const AT = "2026-12-16T00:00:00.000Z";

export function runStarted(definitions: { teams?: Record<string, string> } = {}): Unplaced {
  return {
    kind: "run_started",
    at: AT,
    journal: "pelagus-journal/1",
    run: "r1",
    lock: {
      compared: { context: null, schedule: "serial", seed: null, retention: {} },
      definitions: { team: ZERO, implementations: ZERO },
      recorded: { engine: "0.0.0", host: "h", manifest: "/m", node: "v24", platform: "linux-x64" },
    },
    definitions: { nodes: {}, hyperedges: {}, teams: definitions.teams ?? {}, labels: {} },
  };
}

export function started(fields: { path: string; attempt?: number; node: string; parent?: string | null; firing?: string | null; input?: unknown }): Unplaced {
  return {
    kind: "invocation_started",
    at: AT,
    path: fields.path,
    attempt: fields.attempt ?? 1,
    node: fields.node,
    firing: fields.firing ?? null,
    parent: fields.parent ?? null,
    idempotency_key: ZERO,
    work: `work/${fields.path}`,
    input: fields.input ?? {},
  };
}

export function ended(fields: { path: string; attempt?: number; started: string; output?: unknown; failure?: Failure }): Unplaced {
  const outcome = fields.failure ? { state: "failed" as const, failure: fields.failure } : { state: "succeeded" as const, output: fields.output ?? {} };
  return { kind: "invocation_ended", at: AT, path: fields.path, attempt: fields.attempt ?? 1, started: fields.started, ...outcome, evidence: { notes: [] }, files: null, logs: { stdout: null, stderr: null } };
}

/** A firing that delivered `value` to each head (or, with `outcome`, did not fire). */
export function firing(fields: { id: string; path: string; parent: string; hyperedge: string; items?: unknown[]; heads: string[]; value?: unknown; outcome?: "not_fired" }): Unplaced {
  const delivered = fields.outcome === undefined;
  return {
    kind: "firing",
    at: AT,
    started_at: AT,
    id: fields.id,
    path: fields.path,
    parent: fields.parent,
    hyperedge: fields.hyperedge,
    items: (fields.items ?? []) as never,
    admissions: [],
    programs: [],
    deliveries: fields.heads.map((head) => (delivered ? { head, status: "delivered" as const, value: fields.value ?? {} } : { head, status: "blocked" as const, reason: "x" })),
    outcome: fields.outcome ?? "delivered",
  };
}

export const failure = (cls: string, extra: Partial<Failure> = {}): Failure => ({ class: cls, blame: "node", retryable: true, counts_as_attempt: true, message: cls, ...extra });

/** A run directory with a store and an empty journal; `append` commits entries and returns their digests. */
export function journalDir() {
  const dir = tempDir("pelagus-journal-");
  const file = join(dir, "journal.jsonl");
  writeFileSync(file, "");
  const store = ContentStore.create(dir);
  const writer = JournalWriter.create(file);
  return { dir, file, store, append: (entry: Unplaced) => writer.append(entry).digest };
}
