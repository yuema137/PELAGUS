/** Resuming the example after a hard kill at each named point, and the refusals (real processes; see resume-fixtures.ts). */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PROC, processInfo } from "../src/process.js";
import { resumeRun, runTeam } from "../src/index.js";
import { numbers, programNode, readRun, removeTempDirs, teamNode, tempDir, writeFiles } from "./fixtures.js";
import { example, exampleTeam, exampleInput, cli, SUMMARY, counting, counts, killed, liveGroups, settled, resumed, byTeamPath, attemptsAt, firingPaths, uninterruptedExample } from "./resume-fixtures.js";

afterAll(removeTempDirs);

let uninterrupted: Record<string, unknown>;

beforeAll(async () => {
  uninterrupted = await uninterruptedExample();
});

describe("the program-start counter", () => {
  it("counts one start per attempt, not the Python children a program starts", async () => {
    const counter = counting();
    const child = "import subprocess,sys; subprocess.run([sys.executable,'-c','pass'],check=True)";
    const code = `${child}; import json,os; open(os.environ['PELAGUS_OUTPUT'],'w').write(json.dumps({'x': 1}))`;
    const dir = writeFiles({ "x.json": numbers("x"), "n.yaml": programNode("n", "x.json", "x.json", ["python3", "-c", code]), "team.yaml": teamNode("t", "x.json", "x.json", { n: "n.yaml" }, { in: { from: "input", to: "n" }, back: { from: "n", to: "output" } }) });
    await runTeam(join(dir, "team.yaml"), { x: 1 }, { runsDir: tempDir("pelagus-runs-") });
    expect(counts(counter)).toEqual({ "t.n": 1 });
  });
});

describe("resuming the example (real processes)", () => {
  it("killed while sim-b runs: sim-b runs again, nothing finished runs again, and the run ends as an uninterrupted one", async () => {
    const counter = counting();
    const dir = killed([{ point: "spawned", n: 2 }], counter, {});
    await settled(dir);
    const { result, model, log } = await resumed(dir);
    expect([result.run.status, result.outcome.output]).toEqual(["succeeded", SUMMARY]);
    expect(counts(counter)).toEqual({ "best-of-three.sim-a": 1, "best-of-three.sim-b": 2, "best-of-three.sim-c": 1, "best-of-three.summarize": 1 });
    expect(firingPaths(model)).toEqual(["best-of-three/hand-out", "best-of-three/keep-most-precise", "best-of-three/hand-back"]);
    expect(attemptsAt(model, "best-of-three/sim-b")).toEqual([
      [1, "failed", "interrupted", { interruption: "found_unfinished", group: "gone" }],
      [2, "failed", "output_invalid", undefined],
    ]);
    expect(model.invocations.get("best-of-three/sim-b")![0]!.ended!.entry.failure!.message).toMatch(/^the engine stopped while this attempt was running; it may have run to completion\. Its process group [0-9]+ had already ended\.$/);
    expect(model.read.lines.map((l) => l.entry.kind).slice(6, 8)).toEqual(["control", "invocation_ended"]);
    expect(model.read.lines[6]!.entry).toMatchObject({ verb: "resume", epoch: 2, changed: {}, accepted: {}, rerun: {}, notes: [], rerun_changed: false, assume_stopped: false });
    expect(log.slice(0, 3)).toEqual([expect.stringMatching(/^resume: run .*, epoch 2; no definition changed$/), expect.stringMatching(/^closed best-of-three\/sim-b attempt 1: found unfinished\./), "continue best-of-three (best-of-three, attempt 1)"]);
    expect(byTeamPath(model)).toEqual(uninterrupted);
    expect(liveGroups(dir)).toEqual([]);
  });

  it("killed before the selecting firing's commit: the firing is made once, and no simulation runs again", async () => {
    const counter = counting();
    const dir = killed([{ point: "before-firing-commit", n: 2 }], counter, {});
    const { result, model } = await resumed(dir);
    expect([result.outcome.output, counts(counter)]).toEqual([SUMMARY, { "best-of-three.sim-a": 1, "best-of-three.sim-b": 1, "best-of-three.sim-c": 1, "best-of-three.summarize": 1 }]);
    expect(firingPaths(model)).toEqual(["best-of-three/hand-out", "best-of-three/keep-most-precise", "best-of-three/hand-back"]);
    expect(byTeamPath(model)).toEqual(uninterrupted);
  });

  it("killed after the selecting firing committed: summarize runs from the recorded delivery, and the firing's validator does not run again", async () => {
    const counter = counting();
    const copy = tempDir("pelagus-example-");
    spawnSync("cp", ["-r", `${example}/.`, copy]);
    const team = readFileSync(join(copy, "team.yaml"), "utf8");
    const validator = `import pelagus_sdk\nopen('${join(counter, "validator")}','a').write('x\\n')\npelagus_sdk.accept()`;
    writeFileSync(join(copy, "team.yaml"), team.replace("keep-most-precise:", `keep-most-precise:\n      admit: { validators: [{ id: count, command: [python3, -c, ${JSON.stringify(validator)}] }] }`));
    const dir = killed([{ point: "after-firing-commit", n: 2 }], counter, { manifest: join(copy, "team.yaml") });
    expect(counts(counter)).toMatchObject({ validator: 2, "best-of-three.sim-a": 1 });
    const { result, model } = await resumed(dir);
    expect([result.outcome.output, counts(counter)]).toEqual([SUMMARY, { validator: 2, "best-of-three.sim-a": 1, "best-of-three.sim-b": 1, "best-of-three.sim-c": 1, "best-of-three.summarize": 1 }]);
    expect(firingPaths(model).filter((p) => p.endsWith("keep-most-precise"))).toHaveLength(1);
  });

  it("killed in the middle of line 7: view and verify leave the file alone; resume sets the cut line aside and goes on", async () => {
    const counter = counting();
    const dir = killed([{ point: "torn-entry", n: 7 }], counter, {});
    await settled(dir);
    const file = join(dir, "journal.jsonl");
    const before = readFileSync(file);
    const torn = before.subarray(before.lastIndexOf(0x0a) + 1);
    expect(torn.length).toBe(300);
    expect(spawnSync("node", [cli, "verify", dir], { encoding: "utf8" }).stdout).toContain("information: journal.jsonl line 7 is cut short (it has no newline); it is not verified");
    spawnSync("node", [cli, "view", dir]);
    expect(readFileSync(file).equals(before)).toBe(true);
    const { result, model } = await resumed(dir);
    const dropped = `sha256:${createHash("sha256").update(torn).digest("hex")}`;
    expect(model.read.lines[6]!.entry).toMatchObject({ kind: "journal_repaired", after_seq: 6, dropped, dropped_bytes: 300, shape: "cut" });
    expect(readFileSync(join(dir, "store/sha256", dropped.slice(7))).equals(torn)).toBe(true);
    expect([result.outcome.output, counts(counter)["best-of-three.sim-b"]]).toEqual([SUMMARY, 2]);
    expect(byTeamPath(model)).toEqual(uninterrupted);
  });

  it("killed after a damaged line 7: resume sets it aside as invalid; the same damage on a middle line refuses, writing nothing", async () => {
    const counter = counting();
    const dir = killed([{ point: "corrupt-entry", n: 7 }], counter, {});
    await settled(dir);
    const middle = tempDir("pelagus-middle-");
    spawnSync("cp", ["-r", `${dir}/.`, middle]);
    const { model } = await resumed(dir);
    expect(model.read.lines[6]!.entry).toMatchObject({ kind: "journal_repaired", after_seq: 6, shape: "invalid" });
    const lines = readFileSync(join(middle, "journal.jsonl"), "utf8").split("\n");
    writeFileSync(join(middle, "journal.jsonl"), [...lines.slice(0, 3), lines[6], ...lines.slice(3, 6), ""].join("\n"));
    const before = readFileSync(join(middle, "journal.jsonl"));
    const lock = readFileSync(join(middle, "lock"), "utf8");
    const refused = spawnSync("node", [cli, "resume", middle], { encoding: "utf8" });
    expect([refused.status, refused.stderr]).toEqual([2, "journal error: journal.jsonl line 4 is not a valid entry: it is not JSON. The history cannot be read.\n"]);
    expect(readFileSync(join(middle, "journal.jsonl")).equals(before)).toBe(true);
    expect(readFileSync(join(middle, "lock"), "utf8")).toBe(lock);
  });

  it("killed three times while sim-b runs: four attempts in four work directories, the budget untouched", async () => {
    const counter = counting();
    const dir = killed([{ point: "spawned", n: 2 }], counter, {});
    for (let i = 0; i < 2; i++) {
      await settled(dir);
      killed([{ point: "spawned", n: 1 }], counter, { resume: dir });
    }
    await settled(dir);
    const { result, model } = await resumed(dir);
    expect(result.outcome.output).toEqual(SUMMARY);
    const simB = model.invocations.get("best-of-three/sim-b")!;
    expect(simB.map((a) => [a.started.entry.attempt, a.ended!.entry.failure!.class])).toEqual([
      [1, "interrupted"],
      [2, "interrupted"],
      [3, "interrupted"],
      [4, "output_invalid"],
    ]);
    expect(new Set(simB.map((a) => a.started.entry.work)).size).toBe(4);
    expect(counts(counter)).toEqual({ "best-of-three.sim-a": 1, "best-of-three.sim-b": 4, "best-of-three.sim-c": 1, "best-of-three.summarize": 1 });
    expect(model.epoch).toBe(4);
    expect(byTeamPath(model)).toEqual(uninterrupted);
  });

  it("killed between the root's end and run_ended: resume records only the end", async () => {
    const counter = counting();
    const dir = killed([{ point: "before-run-ended", n: 1 }], counter, {});
    const before = readRun(dir).model.read.lines.length;
    const { result, model } = await resumed(dir);
    expect([result.run.status, result.outcome.output]).toEqual(["succeeded", SUMMARY]);
    expect(model.read.lines.slice(before).map((l) => l.entry.kind)).toEqual(["control", "run_ended"]);
    expect(counts(counter)).toEqual({ "best-of-three.sim-a": 1, "best-of-three.sim-b": 1, "best-of-three.sim-c": 1, "best-of-three.summarize": 1 });
  });

  it("after an edit nothing finished was produced under: proceeds, records it, and runs under the new definition", async () => {
    const counter = counting();
    const copy = tempDir("pelagus-example-");
    spawnSync("cp", ["-r", `${example}/.`, copy]);
    const dir = killed([{ point: "before-firing-commit", n: 2 }], counter, { manifest: join(copy, "team.yaml") });
    const team = join(copy, "team.yaml");
    writeFileSync(team, readFileSync(team, "utf8").replace("order: min", "order: max"));
    const { result, model } = await resumed(dir);
    expect(Object.keys((model.read.lines.find((l) => l.entry.kind === "control")!.entry as { changed: object }).changed)).toEqual(["best-of-three/keep-most-precise"]);
    expect(result.outcome.output).toMatchObject({ seed: 1, resolution: 2 });
  });

  it("after the same edit once the firing committed: refused naming its line, the journal byte-identical", async () => {
    const counter = counting();
    const copy = tempDir("pelagus-example-");
    spawnSync("cp", ["-r", `${example}/.`, copy]);
    const dir = killed([{ point: "after-firing-commit", n: 2 }], counter, { manifest: join(copy, "team.yaml") });
    const team = join(copy, "team.yaml");
    writeFileSync(team, readFileSync(team, "utf8").replace("order: min", "order: max"));
    const before = readFileSync(join(dir, "journal.jsonl"));
    const inForce = readRun(dir).model.inForce.hyperedges["best-of-three/keep-most-precise"]!;
    const stored = `store/sha256/${inForce.slice("sha256:".length)}`;
    const refused = spawnSync("node", [cli, "resume", dir], { encoding: "utf8" });
    expect(refused.status).toBe(2);
    expect(refused.stderr.split("\n").slice(0, 9)).toEqual([
      "resume refused: a definition changed that finished work depends on.",
      "  hyperedge best-of-three/keep-most-precise",
      `    in force: ${inForce} (since journal line 1)`,
      `    stored:   ${stored} in the run directory (pelagus-hyperedge/1)`,
      expect.stringMatching(/^ {4}now: {6}sha256:[0-9a-f]{64}$/),
      "    produced under it: journal line 10",
      "Restore the definition in force to continue this run, resume with --rerun-changed",
      "to run again everything that depends on it, or resume with --accept-changed best-of-three/keep-most-precise",
      "to keep the finished work as it is.",
    ]);
    expect(readFileSync(join(dir, "journal.jsonl")).equals(before)).toBe(true);
    expect(existsSync(join(dir, "lock"))).toBe(false);
    expect(JSON.parse(readFileSync(join(dir, stored), "utf8")).format).toBe("pelagus-hyperedge/1");
  });
});

describe("refusals (nothing is written)", () => {
  it("of a run a live engine holds, naming it", async () => {
    const counter = counting();
    const dir = killed([{ point: "before-firing-commit", n: 2 }], counter, {});
    const parent = processInfo(process.ppid, PROC)!;
    writeFileSync(join(dir, "lock"), `${process.ppid} ${parent.startTime} ${hostname()}\n`);
    const before = readFileSync(join(dir, "journal.jsonl"));
    await expect(resumeRun(dir)).rejects.toThrow(`is locked by process ${process.ppid} (start time ${parent.startTime})`);
    expect(readFileSync(join(dir, "journal.jsonl")).equals(before)).toBe(true);
  });

  it("of a run that ended, and of a run that never started", async () => {
    const counter = counting();
    const ended = (await runTeam(exampleTeam, JSON.parse(exampleInput), { runsDir: tempDir("pelagus-runs-") })).dir;
    await expect(resumeRun(ended)).rejects.toThrow("resume refused: the run already ended (succeeded); there is nothing to resume");
    const never = killed([{ point: "after-object", n: 1 }], counter, {});
    // The killed engine's lock stays; the refusal comes before the lock is taken.
    const lock = readFileSync(join(never, "lock"), "utf8");
    await expect(resumeRun(never)).rejects.toThrow("resume refused: the run never started: its journal has no entry; start a new run");
    expect([readFileSync(join(never, "journal.jsonl"), "utf8"), readFileSync(join(never, "lock"), "utf8"), existsSync(join(ended, "lock"))]).toEqual(["", lock, false]);
  });

  it("of a run whose recorded manifest is gone, naming --manifest; with --manifest it resumes", async () => {
    const counter = counting();
    const copy = tempDir("pelagus-example-");
    spawnSync("cp", ["-r", `${example}/.`, copy]);
    const dir = killed([{ point: "before-firing-commit", n: 2 }], counter, { manifest: join(copy, "team.yaml") });
    const moved = tempDir("pelagus-example-");
    spawnSync("cp", ["-r", `${copy}/.`, moved]);
    spawnSync("rm", ["-r", copy]);
    await expect(resumeRun(dir)).rejects.toThrow(`resume refused: the team's manifest ${join(copy, "team.yaml")} does not exist; give it with --manifest <path>`);
    expect((await resumed(dir, { manifest: join(moved, "team.yaml") })).result.outcome.output).toEqual(SUMMARY);
  });
});
