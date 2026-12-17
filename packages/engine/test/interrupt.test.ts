import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { gone, pidOnceWritten, readRun, removeTempDirs, sleeperTeam, tempDir } from "./fixtures.js";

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
  ] as const)("on %s stops the node, records its attempt as interrupted, writes no run end and exits %i", async (signal, code) => {
    const { engine, exited, pidFile, runs } = startRun();
    const node = await pidOnceWritten(pidFile);
    engine.kill(signal);
    expect(await exited).toBe(code);
    expect(await gone(node)).toBe(true);
    const dir = join(runs, readdirSync(runs)[0]!);
    expect(JSON.parse(readFileSync(join(dir, "run.json"), "utf8"))).toMatchObject({ status: "interrupted", node: "t" });
    expect(readdirSync(join(dir, "records"))).toEqual(["0003-firing-t.in", "0005-invocation-t.s"]);
    const { model, invocations } = readRun(dir);
    expect(model.state).toBe("interrupted");
    expect(model.read.lines.some((l) => l.entry.kind === "run_ended")).toBe(false);
    const stopped = invocations.filter((i) => i.failure?.class === "interrupted");
    expect(stopped.map((i) => [i.path, i.failure!.message, i.failure!.details])).toEqual([["t/s", `stopped by the engine: ${signal}`, { interruption: "stopped", group: "gone" }]]);
    expect(model.open.map((a) => a.path)).toEqual(["t"]);
  });
});
