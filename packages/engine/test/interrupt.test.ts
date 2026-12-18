import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ContentStore } from "../src/content/store.js";
import { openRun, stoppable } from "../src/engine.js";
import { invoke } from "../src/invoke.js";
import { loadManifestOrThrow } from "../src/load/index.js";
import type { GroupFate } from "../src/process.js";
import { gone, numbers, pidOnceWritten, programNode, readRun, removeTempDirs, sleeperTeam, tempDir, writeFiles } from "./fixtures.js";
import { started } from "./journal-fixtures.js";

afterAll(removeTempDirs);

const repo = resolve(import.meta.dirname, "../../..");
const cli = join(repo, "packages/engine/dist/cli.js");

/** Starts `pelagus run` on a one-node team whose node records its pid and sleeps. */
function startRun() {
  const { teamFile, inputFile, pidFile } = sleeperTeam();
  const runs = tempDir("pelagus-runs-");
  const engine = spawn("node", [cli, "run", teamFile, "--input", inputFile, "--runs", runs], { stdio: ["ignore", "pipe", "ignore"] });
  let stdout = "";
  engine.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
  const exited = new Promise<number | null>((r) => engine.once("close", (code) => r(code)));
  return { engine, exited, pidFile, runs, stdout: () => stdout };
}

describe("interrupting a run (real processes)", () => {
  it.each([
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ] as const)("on %s stops the node, records its attempt as interrupted, writes no run end and exits %i", async (signal, code) => {
    const { engine, exited, pidFile, runs, stdout } = startRun();
    const node = await pidOnceWritten(pidFile);
    engine.kill(signal);
    expect(await exited).toBe(code);
    expect(await gone(node)).toBe(true);
    const dir = join(runs, readdirSync(runs)[0]!);
    expect(JSON.parse(readFileSync(join(dir, "run.json"), "utf8"))).toMatchObject({ status: "interrupted", node: "t" });
    expect(stdout().trimEnd().split("\n").slice(-2)).toEqual([`interrupted: ${signal}; resume with: pelagus resume ${dir}`, `page: ${join(dir, "run.md")}`]);
    const page = readFileSync(join(dir, "run.md"), "utf8");
    expect(page.split("\n")[0]).toBe("# t stopped before it finished");
    expect(page).toContain(`**Next.** \`pelagus resume ${dir}\` continues it from its journal; finished work is not run again.\n`);
    expect(readdirSync(join(dir, "records"))).toEqual(["0003-firing-t.in", "0005-invocation-t.s"]);
    const { model, invocations } = readRun(dir);
    expect(model.state).toBe("interrupted");
    expect(model.read.lines.some((l) => l.entry.kind === "run_ended")).toBe(false);
    const stopped = invocations.filter((i) => i.failure?.class === "interrupted");
    expect(stopped.map((i) => [i.path, i.failure!.message, i.failure!.details])).toEqual([["t/s", `stopped by the engine: ${signal}`, { interruption: "stopped", group: "gone" }]]);
    expect(model.open.map((a) => a.path)).toEqual(["t"]);
    // The group is gone, so its logs are kept: the sleeper wrote "started\n" to stderr.
    expect(stopped[0]!.logs).toEqual({ stdout: null, stderr: { $content: STARTED, media_type: "text/plain", bytes: 8, name: "stderr.log" } });
    expect(readFileSync(new ContentStore(dir).pathOf(STARTED), "utf8")).toBe("started\n");
  });
});

describe("recording a stop", () => {
  /** A run with one open leaf attempt whose work directory holds a stderr log; returns what the stop recorded for it. */
  function stopWith(fate: GroupFate) {
    const dir = writeFiles({ "x.json": numbers("x"), "n.yaml": programNode("n", "x.json", "x.json") });
    const node = loadManifestOrThrow(join(dir, "n.yaml"));
    const engine = openRun(node, { runsDir: tempDir("pelagus-runs-") }, invoke);
    const work = engine.run.workDir("n", 1);
    writeFileSync(join(work, "stderr.log"), "started\n");
    const token = engine.run.append(started({ path: "n", node: engine.identity.digestOf(node) })).digest;
    engine.running.set(token, { path: "n", attempt: 1, work });
    stoppable(engine).record("test", new Map([[token, fate]]));
    const end = readRun(engine.run.dir).invocations[0]!;
    return { end, work };
  }

  it("keeps the logs of an attempt whose group is gone", () => {
    const { end, work } = stopWith("gone");
    expect(end.logs!.stderr).toEqual({ $content: STARTED, media_type: "text/plain", bytes: 8, name: "stderr.log" });
    expect(existsSync(join(work, "stderr.log"))).toBe(false);
  });

  it("keeps no log of an attempt whose group may still run, since a live process may still write it", () => {
    const { end, work } = stopWith("may_still_run");
    expect([end.failure!.details, end.logs]).toEqual([{ interruption: "stopped", group: "may_still_run" }, { stdout: null, stderr: null }]);
    expect(readFileSync(join(work, "stderr.log"), "utf8")).toBe("started\n");
  });
});

/** sha256 of "started\n" (computed with sha256sum). */
const STARTED = "sha256:eff64b343dcb2b1dc113648e7089b9ce9f8a7f6c7808a03a2cffb4ad7302f606";
