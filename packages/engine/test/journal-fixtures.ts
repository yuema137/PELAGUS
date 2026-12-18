/**
 * Hand-built journals for tests of the reader and the run model. These build
 * test inputs; every expected value in the tests is written by hand.
 */
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Failure, InvocationEnded, InvocationStarted, Item } from "@pelagus/spec";
import { ContentStore } from "../src/content/store.js";
import { canonicalJson, digestOfBytes } from "../src/digest.js";
import { firingId } from "../src/firing/fire.js";
import { idempotencyKey } from "../src/invoke.js";
import { JournalWriter, type Unplaced } from "../src/journal/writer.js";
import { tempDir } from "./fixtures.js";

export const ZERO = `sha256:${"0".repeat(64)}`;
export const AT = "2026-12-16T00:00:00.000Z";

export function runStarted(definitions: { teams?: Record<string, string>; nodes?: Record<string, string>; hyperedges?: Record<string, string> } = {}, schedule: "serial" | "outside" = "serial"): Unplaced {
  return {
    kind: "run_started",
    at: AT,
    journal: "pelagus-journal/1",
    run: "r1",
    lock: {
      compared: { context: null, schedule, seed: null, retention: {} },
      definitions: { team: ZERO, implementations: ZERO },
      recorded: { engine: "0.0.0", host: "h", manifest: "/m", node: "v24", platform: "linux-x64" },
    },
    definitions: { nodes: definitions.nodes ?? {}, hyperedges: definitions.hyperedges ?? {}, teams: definitions.teams ?? {}, labels: {} },
  };
}

export function started(fields: { path: string; attempt?: number; node: string; parent?: string | null; firing?: string | null; input?: unknown }): Unplaced<InvocationStarted> {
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

/** The root team attempt of a run driven from outside: no input of its own. */
export function openRoot(path: string, node: string): Unplaced<InvocationStarted> {
  const { input: _none, ...root } = started({ path, node });
  return root;
}

export function ended(fields: { path: string; attempt?: number; started: string; output?: unknown; failure?: Failure }): Unplaced<InvocationEnded> {
  const outcome = fields.failure ? { state: "failed" as const, failure: fields.failure } : { state: "succeeded" as const, output: fields.output === undefined ? {} : fields.output };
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

/** A resume's control entry; `rerun_changed` follows `rerun`. */
export function control(fields: { epoch?: number; changed?: Record<string, string[]>; accepted?: Record<string, { old: string; new: string }>; rerun?: Record<string, string[]> } = {}): Unplaced {
  const accepted = Object.fromEntries(Object.entries(fields.accepted ?? {}).map(([p, a]) => [p, { ...a, note: "accepted without re-running" }]));
  const rerun = fields.rerun ?? {};
  return { kind: "control", at: AT, verb: "resume", epoch: fields.epoch ?? 2, changed: fields.changed ?? {}, accepted, rerun, notes: [], rerun_changed: Object.keys(rerun).length > 0, assume_stopped: false };
}

/** Definition documents the model reads: which nodes are teams, and each team's attempts. */
export function documents(store: ContentStore, teams: Record<string, Record<string, number>>) {
  const team = store.putJson({ format: "pelagus-team-node/1", structure: "s", implementations: "i" }).digest;
  const leaf = store.putJson({ format: "pelagus-node/1", interface: "i", implementation: "m" }).digest;
  const own = Object.fromEntries(
    Object.entries(teams).map(([path, attempts]) => [path, store.putJson({ instances: Object.fromEntries(Object.entries(attempts).map(([id, a]) => [id, { attempts: a }])) }).digest]),
  );
  const hyperedge = store.putJson({ format: "pelagus-hyperedge/1" }).digest;
  return { team, leaf, own, hyperedge };
}

export const id = (n: number) => `sha256:${String(n).padStart(64, "f")}`;

/** The first ten lines of the example's journal, with the given ending for sim-b. */
export function example() {
  const j = journalDir();
  const d = documents(j.store, { "best-of-three": { "sim-a": 1, "sim-b": 1, "sim-c": 1, summarize: 1 } });
  const files = j.store.putJson({ format: "pelagus-tree/1", entries: {} }).digest;
  const lines: string[] = [];
  const add = (e: Parameters<typeof j.append>[0]) => lines.push(j.append(e));
  const leaves = Object.fromEntries(["sim-a", "sim-b", "sim-c", "summarize"].map((n) => [`best-of-three/${n}`, d.leaf]));
  const hyperedges = Object.fromEntries(["hand-out", "keep-most-precise", "hand-back"].map((h) => [`best-of-three/${h}`, d.hyperedge]));
  add(runStarted({ teams: d.own, nodes: { "best-of-three": d.team, ...leaves }, hyperedges }));
  add(started({ path: "best-of-three", node: d.team, input: { samples: 400, truth: 5 } }));
  const team = lines[1]!;
  add(firing({ id: id(1), path: "best-of-three/hand-out", parent: team, hyperedge: d.hyperedge, items: [{ index: 0, instance: "input", optional: false, state: "succeeded", record: team, value: {} }], heads: ["sim-a", "sim-b", "sim-c"] }));
  const sim = (name: string) => started({ path: `best-of-three/${name}`, node: d.leaf, parent: team, firing: id(1) });
  add(sim("sim-a"));
  add({ ...ended({ path: "best-of-three/sim-a", started: lines[3]!, output: { uncertainty: 0.094547 } }), files: { $content: files, media_type: "inode/directory", bytes: 0, name: "files" } });
  add(sim("sim-b"));
  return { j, d, lines, team, files, add, sim };
}

/** The example's journal through summarize's end (line 12): keep-most-precise fired at line 10 and delivered to summarize. */
export function throughSummarize() {
  const e = example();
  const { add, lines, team, sim, d } = e;
  add(ended({ path: "best-of-three/sim-b", started: lines[5]!, failure: failure("output_invalid") })); // 7
  add(sim("sim-c")); // 8
  add(ended({ path: "best-of-three/sim-c", started: lines[7]!, output: { uncertainty: 0.049911 } })); // 9
  const item = (index: number, instance: string, record: string, state: string) => ({ index, instance, optional: false, state, record });
  add(firing({ id: id(2), path: "best-of-three/keep-most-precise", parent: team, hyperedge: d.hyperedge, items: [item(0, "sim-a", lines[4]!, "succeeded"), item(1, "sim-b", lines[6]!, "failed"), item(2, "sim-c", lines[8]!, "succeeded")], heads: ["summarize"] })); // 10
  add(started({ path: "best-of-three/summarize", node: d.leaf, parent: team, firing: id(2) })); // 11
  add(ended({ path: "best-of-three/summarize", started: lines[10]!, output: { text: "x" } })); // 12
  return e;
}


/**
 * Rewrites the journal `file` after `edit` changed some of its entries, so
 * that nothing but the edit is left for verify to find: every line written
 * canonically again and chained to the one before, each firing's id
 * recomputed from its tails, each attempt's idempotency key from its firing,
 * and every later mention of a digest or a firing id that changed made to
 * follow it. Values must be inline (none stored).
 */
export function rechain(file: string, edit: (entries: Record<string, any>[]) => void): void {
  const lines = readFileSync(file, "utf8").trim().split("\n");
  const entries = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
  edit(entries);
  const renamed = new Map<string, string>();
  let prev: string | null = null;
  const out = entries.map((original, n) => {
    const entry = renamedIn(original, renamed) as Record<string, unknown>;
    entry.prev = prev;
    if (entry.kind === "firing") {
      const id = firingId(entries[0]!.run as string, entry.path as string, entry.hyperedge as string, entry.items as Item[]);
      if (id !== entry.id) renamed.set(entry.id as string, id);
      entry.id = id;
    }
    if (entry.kind === "invocation_started") entry.idempotency_key = idempotencyKey(entry.firing as string | null, entry.path as string, entry.node as string);
    const text = canonicalJson(entry);
    prev = digestOfBytes(text);
    if (prev !== digestOfBytes(lines[n]!)) renamed.set(digestOfBytes(lines[n]!), prev);
    return text;
  });
  writeFileSync(file, `${out.join("\n")}\n`);
}

/** A copy of a JSON value with every string that `renamed` maps replaced. */
function renamedIn(value: unknown, renamed: Map<string, string>): unknown {
  if (typeof value === "string") return renamed.get(value) ?? value;
  if (Array.isArray(value)) return value.map((v) => renamedIn(v, renamed));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, renamedIn(v, renamed)]));
}

/** The actor document of the examples of runs driven from outside: a person who says she is Ada. */
export const ADA = { format: "pelagus-actor/1", kind: "person", name: "Ada", stated: {} };

/**
 * The example's frozen journal (`fixtures/journal-v1`) as a run driven from
 * outside writes it, the design's 15 lines: opened by person Ada with the
 * default supply policy; the root given no input of its own; hand-out's
 * input item supplied (no record) with a stated reason; every entry a
 * command writes for Ada names her; keep-most-precise and the end with their
 * stated reasons. Cut to its first `lines` lines. Returns the run directory
 * and the actor's digest.
 */
export function openExample(lines = 15): { dir: string; by: string } {
  const dir = tempDir("pelagus-open-");
  cpSync(join(import.meta.dirname, "fixtures/journal-v1"), dir, { recursive: true });
  const by = ContentStore.create(dir).putJson(ADA).digest;
  rechain(join(dir, "journal.jsonl"), (e) => {
    e[0]!.lock.compared.schedule = "outside";
    Object.assign(e[0]!, { supply: { fed: false }, by });
    delete e[1]!.input;
    delete e[2]!.items[0].record;
    for (const n of [1, 2, 3, 5, 7, 9, 10, 12, 14]) e[n]!.by = by;
    e[2]!.stated_reason = "one study at three resolutions";
    e[9]!.stated_reason = "two of three succeeded; keep the most precise";
    e[14]!.stated_reason = "summary delivered";
    e.splice(lines);
  });
  return { dir, by };
}
