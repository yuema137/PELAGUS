import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readJournal } from "../src/journal/reader.js";
import { createValidator } from "../src/validate.js";
import { verifyRun } from "../src/verify/index.js";
import { gone, readRun, removeTempDirs, sleeperTeam, tempDir } from "./fixtures.js";

afterAll(removeTempDirs);

const repo = resolve(import.meta.dirname, "../../..");
const fixture = join(import.meta.dirname, "fixtures/engine-with-faults.mjs");
const cli = join(repo, "packages/engine/dist/cli.js");
const example = join(repo, "examples/best-of-three");
const exampleInput = readFileSync(join(example, "input.json"), "utf8");

/** Runs the fault fixture to its own SIGKILL; returns the run directory it left. */
function killedAt(faults: object[], manifest = join(example, "team.yaml"), input = exampleInput): string {
  const runs = tempDir("pelagus-runs-");
  const ended = spawnSync("node", [fixture, manifest, input, runs, JSON.stringify(faults)], {
    env: { ...process.env, PYTHONPATH: join(repo, "packages/sdk-python/src") },
    encoding: "utf8",
  });
  expect([ended.signal, ended.stderr]).toEqual(["SIGKILL", ""]);
  return join(runs, readdirSync(runs)[0]!);
}

/** The live members of process group `pgid`, each with its PELAGUS_ATTEMPT, from /proc in one scan. */
function groupMembers(pgid: number): { pid: number; token: string | undefined }[] {
  const members: { pid: number; token: string | undefined }[] = [];
  for (const name of readdirSync("/proc").filter((n) => /^[0-9]+$/.test(n))) {
    try {
      const stat = readFileSync(`/proc/${name}/stat`, "utf8");
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      if (Number(fields[2]) !== pgid || fields[0] === "Z") continue;
      const token = readFileSync(`/proc/${name}/environ`, "utf8").split("\0").find((v) => v.startsWith("PELAGUS_ATTEMPT="));
      members.push({ pid: Number(name), token: token?.slice("PELAGUS_ATTEMPT=".length) });
    } catch {
      // The process ended while it was read.
    }
  }
  return members;
}

describe("a hard kill of the engine (fault injection, real processes)", () => {
  it("right after a program started leaves its group on record, with the attempt's token in every member", async () => {
    const { teamFile } = sleeperTeam();
    const dir = killedAt([{ point: "spawned", n: 1 }], teamFile, '{"x": 1}');
    const { model } = readRun(dir);
    expect(model.state).toBe("interrupted");
    const [attempt] = model.open.filter((a) => a.path === "t/s");
    const pgid = Number(readFileSync(join(dir, attempt!.started.entry.work!, "pgid"), "utf8"));
    try {
      for (let i = 0; i < 100 && groupMembers(pgid).length === 0; i++) await new Promise((r) => setTimeout(r, 50));
      // The leader is the program the wrapper became; any other member is a child it started (on some hosts python3 is a shell shim).
      const members = groupMembers(pgid);
      expect(members.map((m) => m.pid)).toContain(pgid);
      expect(new Set(members.map((m) => m.token))).toEqual(new Set([attempt!.started.digest]));
    } finally {
      process.kill(-pgid, "SIGKILL");
    }
    expect(await gone(pgid)).toBe(true);
  });

  it("before the second firing's commit leaves no entry for that firing", () => {
    const { model } = readRun(killedAt([{ point: "before-firing-commit", n: 2 }]));
    expect(model.firings.map((f) => f.entry.path)).toEqual(["best-of-three/hand-out"]);
    expect([model.state, model.open.map((a) => a.path)]).toEqual(["interrupted", ["best-of-three"]]);
  });

  it("after the second firing's commit leaves its delivery pending", () => {
    const { model } = readRun(killedAt([{ point: "after-firing-commit", n: 2 }]));
    expect(model.firings.map((f) => f.entry.path)).toEqual(["best-of-three/hand-out", "best-of-three/keep-most-precise"]);
    expect(model.pending.map((p) => p.path)).toEqual(["best-of-three/summarize"]);
  });

  it("in the middle of line 7 leaves that line cut short after 300 bytes", () => {
    const read = readJournal(join(killedAt([{ point: "torn-entry", n: 7 }]), "journal.jsonl"), createValidator());
    expect([read.lines.length, read.finalLine]).toEqual([6, { line: 7, shape: "cut", bytes: 300, why: "it has no newline" }]);
  });

  it("after a damaged line 7 leaves a complete but invalid final line, which verify finds once no engine holds the run", async () => {
    const dir = killedAt([{ point: "corrupt-entry", n: 7 }]);
    const read = readJournal(join(dir, "journal.jsonl"), createValidator());
    expect([read.lines.length, read.finalLine?.line, read.finalLine?.shape, read.finalLine?.why]).toEqual([6, 7, "invalid", "it is not JSON"]);
    expect((await verifyRun(dir)).findings).toEqual(["journal.jsonl line 7 is not a valid entry (it is not JSON), and no engine holds the run to be writing it"]);
  });

  it("after the first object leaves that object and an empty journal: verify and view say the run never started", async () => {
    const dir = killedAt([{ point: "after-object", n: 1 }]);
    expect(readFileSync(join(dir, "journal.jsonl"), "utf8")).toBe("");
    expect(readdirSync(join(dir, "store/sha256"))).toHaveLength(1);
    expect(await verifyRun(dir)).toEqual({ findings: [], information: ["the run never started: its journal has no entry"] });
    const verify = spawnSync("node", [cli, "verify", dir], { encoding: "utf8" });
    expect([verify.status, verify.stdout]).toEqual([0, `verify ${dir}: no findings\ninformation: the run never started: its journal has no entry\n`]);
    const view = spawnSync("node", [cli, "view", dir], { encoding: "utf8" });
    expect([view.status, view.stdout, existsSync(join(dir, "views"))]).toEqual([0, "information: the run never started: its journal has no entry; there is nothing to show\n", false]);
  });
});
