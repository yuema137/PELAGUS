/** Builders for small teams written to a temporary directory, and waits on real processes. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { stringify } from "yaml";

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

/** A one-node team whose node writes its pid to `pidFile` and sleeps, for tests that stop a run. */
export function sleeperTeam(): { teamFile: string; inputFile: string; pidFile: string } {
  const pidFile = join(tempDir("pelagus-pid-"), "pid");
  const sleeper = ["python3", "-c", `import os,time; open('${pidFile}','w').write(str(os.getpid())); time.sleep(100)`];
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

/** Polls `check` every 50 ms for up to five seconds. */
export async function waitFor(check: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 50));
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
