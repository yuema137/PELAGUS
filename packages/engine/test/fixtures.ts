/** Builders for small teams written to a temporary directory, reading a run back through its run model, and waits on real processes. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { FiringEntry, InvocationEnded, InvocationStarted } from "@pelagus/spec";
import { stringify } from "yaml";
import { ContentStore } from "../src/content/store.js";
import { lockState } from "../src/journal/lock.js";
import { interpret, type RunModel } from "../src/journal/model.js";
import { readJournal } from "../src/journal/reader.js";
import { createValidator } from "../src/validate.js";

const created: string[] = [];

/** A new temporary directory, removed by `removeTempDirs`. */
export function tempDir(prefix = "pelagus-test-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  created.push(dir);
  return dir;
}

/** Removes every directory made by `tempDir` in this test file; call it from `afterAll`. */
export function removeTempDirs(): void {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
}

/** Writes `files` (path -> text, or an object written as YAML or JSON by extension) and returns the directory. */
export function writeFiles(files: Record<string, unknown>): string {
  const dir = tempDir();
  for (const [path, content] of Object.entries(files)) {
    const file = join(dir, path);
    mkdirSync(dirname(file), { recursive: true });
    const text = typeof content === "string" ? content : path.endsWith(".json") ? JSON.stringify(content) : stringify(content);
    writeFileSync(file, text);
  }
  return dir;
}

/** A closed schema with the given required number fields. */
export function numbers(...fields: string[]): object {
  return {
    type: "object",
    required: fields,
    properties: Object.fromEntries(fields.map((f) => [f, { type: "number" }])),
    additionalProperties: false,
  };
}

/** A program node manifest. */
export function programNode(id: string, input: string, output: string, command: string[] = ["true"]): object {
  return { pelagus: "v1alpha", id, input, output, driver: { kind: "program", command } };
}

/** A team manifest with the given instances (id -> node file) and hyperedges. */
export function teamNode(id: string, input: string, output: string, nodes: Record<string, string>, hyperedges: object, extra: object = {}): object {
  const instances = Object.fromEntries(Object.entries(nodes).map(([k, use]) => [k, { use }]));
  return { pelagus: "v1alpha", id, input, output, driver: { kind: "team", nodes: instances, hyperedges, ...extra } };
}

/** A one-node team whose node writes "started" to stderr, then its pid to `pidFile`, and sleeps, for tests that stop a run. */
export function sleeperTeam(): { teamFile: string; inputFile: string; pidFile: string } {
  const pidFile = join(tempDir("pelagus-pid-"), "pid");
  const sleeper = ["python3", "-c", `import os,sys,time; sys.stderr.write('started\\n'); sys.stderr.flush(); open('${pidFile}','w').write(str(os.getpid())); time.sleep(100)`];
  const dir = writeFiles({
    "x.json": numbers("x"),
    "input.json": { x: 1 },
    "sleep.yaml": programNode("sleep", "x.json", "x.json", sleeper),
    "team.yaml": teamNode("t", "x.json", "x.json", { s: "sleep.yaml" }, { in: { from: "input", to: "s" }, back: { from: "s", to: "output" } }),
  });
  return { teamFile: join(dir, "team.yaml"), inputFile: join(dir, "input.json"), pidFile };
}

/** The pid a sleeper wrote, once it has written it (polls for up to five seconds). */
export async function pidOnceWritten(pidFile: string): Promise<number> {
  await waitFor(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").length > 0);
  return Number(readFileSync(pidFile, "utf8"));
}

/** Polls `check` every 50 ms for up to `ms` (five seconds by default). */
export async function waitFor(check: () => boolean, ms = 5000): Promise<void> {
  for (let i = 0; i < ms / 50 && !check(); i++) await new Promise((r) => setTimeout(r, 50));
  if (!check()) throw new Error("timed out waiting");
}

/** True once `pid` no longer exists (polls for up to two seconds). */
export async function gone(pid: number): Promise<boolean> {
  for (let i = 0; i < 20; i++) {
    if (!alive(pid)) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** One attempt as a test reads it: its started and ended entries side by side, values resolved, and both digests. */
export type AttemptRead = Omit<InvocationStarted, "kind" | "seq" | "prev" | "at" | "input" | "input_stored"> &
  Partial<Pick<InvocationEnded, "state" | "failure" | "evidence" | "files" | "logs">> & { input: unknown; output?: unknown; started: string; record?: string };

/** A firing entry as a test reads it, with its digest. */
export type FiringRead = FiringEntry & { digest: string };

/** A run read back through the run model, the way every consumer reads it. */
export function readRun(dir: string): { model: RunModel; store: ContentStore; invocations: AttemptRead[]; firings: FiringRead[] } {
  const store = new ContentStore(dir);
  const lock = lockState(dir);
  const model = interpret(readJournal(join(dir, "journal.jsonl"), createValidator()), store, lock === "held", lock === "stale");
  const invocations = [...model.attempts.values()].map((a): AttemptRead => {
    const { kind: _k, seq: _s, prev: _p, at: _a, input: _i, input_stored: _is, ...started } = a.started.entry;
    const read: AttemptRead = { ...started, input: model.value(a.started.entry, "input"), started: a.started.digest };
    if (!a.ended) return read;
    const e = a.ended.entry;
    const output = model.value(e, "output");
    return { ...read, state: e.state, evidence: e.evidence, files: e.files, logs: e.logs, record: a.ended.digest, ...(e.failure ? { failure: e.failure } : {}), ...(output !== undefined ? { output } : {}) };
  });
  return { model, store, invocations, firings: model.firings.map((f) => ({ ...f.entry, digest: f.digest })) };
}

/** The names of the files in a stored tree reference. */
export function treeFiles(store: ContentStore, reference: { $content: string } | null | undefined): string[] {
  if (!reference) return [];
  const manifest = store.readJson(reference.$content) as { entries: Record<string, { type: string }> };
  return Object.entries(manifest.entries).flatMap(([path, e]) => (e.type === "file" ? [path] : []));
}

/** A pid that no process has now. */
export function deadPid(): number {
  for (let pid = 4_000_000; ; pid--) {
    try {
      process.kill(pid, 0);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ESRCH") return pid;
    }
  }
}
