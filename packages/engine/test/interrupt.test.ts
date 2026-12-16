import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { gone, pidOnceWritten, removeTempDirs, sleeperTeam, tempDir } from "./fixtures.js";

afterAll(removeTempDirs);

const repo = resolve(import.meta.dirname, "../../..");
const cli = join(repo, "packages/engine/dist/cli.js");

/** Starts `pelagus run` on a one-node team whose node records its pid and sleeps. */
function startRun() {
  const { teamFile, inputFile, pidFile } = sleeperTeam();
  const runs = tempDir("pelagus-runs-");
  const engine = spawn("node", [cli, "run", teamFile, "--input", inputFile, "--runs", runs], { stdio: "ignore" });
  const exited = new Promise<number | null>((r) => engine.once("exit", (code) => r(code)));
  return { engine, exited, pidFile, runs };
}

describe("interrupting a run (real processes)", () => {
  it.each([
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ] as const)("on %s stops the node, records the run as interrupted and exits %i", async (signal, code) => {
    const { engine, exited, pidFile, runs } = startRun();
    const node = await pidOnceWritten(pidFile);
    engine.kill(signal);
    expect(await exited).toBe(code);
    expect(await gone(node)).toBe(true);
    const [run] = readdirSync(runs);
    const record = JSON.parse(readFileSync(join(runs, run!, "run.json"), "utf8"));
    expect(record).toMatchObject({ status: "failed", error: `interrupted: ${signal}` });
    for (const id of readdirSync(join(runs, run!, "records"))) expect(existsSync(join(runs, run!, "records", id, "record.json"))).toBe(true);
  });
});
