import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { numbers, programNode, removeTempDirs, teamNode, tempDir, writeFiles } from "./fixtures.js";

afterAll(removeTempDirs);

const repo = resolve(import.meta.dirname, "../../..");
const cli = join(repo, "packages/engine/dist/cli.js");

/** Starts `pelagus run` on a one-node team whose node records its pid and sleeps. */
function startRun() {
  const pidFile = join(tempDir("pelagus-pid-"), "pid");
  const sleeper = ["python3", "-c", `import os,time; open('${pidFile}','w').write(str(os.getpid())); time.sleep(100)`];
  const dir = writeFiles({
    "x.json": numbers("x"),
    "input.json": { x: 1 },
    "sleep.yaml": programNode("sleep", "x.json", "x.json", sleeper),
    "team.yaml": teamNode("t", "x.json", "x.json", { s: "sleep.yaml" }, { in: { from: "input", to: "s" }, back: { from: "s", to: "output" } }),
  });
  const runs = tempDir("pelagus-runs-");
  const engine = spawn("node", [cli, "run", join(dir, "team.yaml"), "--input", join(dir, "input.json"), "--runs", runs], { stdio: "ignore" });
  const exited = new Promise<number | null>((r) => engine.once("exit", (code) => r(code)));
  return { engine, exited, pidFile, runs };
}

async function waitFor(check: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 50));
  if (!check()) throw new Error("timed out waiting");
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("interrupting a run (real processes)", () => {
  it.each([
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ] as const)("on %s stops the node, records the run as interrupted and exits %i", async (signal, code) => {
    const { engine, exited, pidFile, runs } = startRun();
    await waitFor(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").length > 0);
    const node = Number(readFileSync(pidFile, "utf8"));
    engine.kill(signal);
    expect(await exited).toBe(code);
    await waitFor(() => !alive(node));
    const [run] = readdirSync(runs);
    const record = JSON.parse(readFileSync(join(runs, run!, "run.json"), "utf8"));
    expect(record).toMatchObject({ status: "failed", error: `interrupted by ${signal}` });
    for (const id of readdirSync(join(runs, run!, "records"))) expect(existsSync(join(runs, run!, "records", id, "record.json"))).toBe(true);
  });
});
