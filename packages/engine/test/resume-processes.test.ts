/** Resume and the processes a dead engine left: a live orphan, Ctrl-C during a run and a resume, a nested team, a program that can no longer start (real processes). */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stringify } from "yaml";
import { afterAll, describe, expect, it } from "vitest";
import { runTeam } from "../src/index.js";
import { numbers, programNode, readRun, removeTempDirs, teamNode, tempDir, waitFor, writeFiles } from "./fixtures.js";
import { cli, counting, counts, killed, liveGroups, settled, resumed, byTeamPath, attemptsAt, sleepyTeam, SUMMARY, waitingAt } from "./resume-fixtures.js";

afterAll(removeTempDirs);

describe("an attempt still running when its engine died (real processes)", () => {
  it("has its group stopped, its logs kept, and runs again", async () => {
    const counter = counting();
    const dir = killed([{ point: "spawned", n: 1 }], counter, { manifest: sleepyTeam(1), input: '{"x": 0}' });
    await waitFor(() => existsSync(join(counter, "t.s")));
    expect(liveGroups(dir).length).toBeGreaterThan(0);
    const { result, model } = await resumed(dir);
    expect(result.outcome.output).toEqual({ x: 2 });
    const first = model.invocations.get("t/s")![0]!.ended!.entry;
    expect(first.failure!.message).toMatch(/Its process group [0-9]+ was still running and was stopped\.$/);
    expect(first.failure!.details).toEqual({ interruption: "found_unfinished", group: "gone" });
    // sha256 of "started\n" (computed with sha256sum).
    expect(first.logs.stderr).toEqual({ $content: "sha256:eff64b343dcb2b1dc113648e7089b9ce9f8a7f6c7808a03a2cffb4ad7302f606", media_type: "text/plain", bytes: 8, name: "stderr.log" });
    expect(liveGroups(dir)).toEqual([]);
  });

  it("stopped by Ctrl-C, and again during a resume: each resume goes on from the last stopped attempt", async () => {
    counting();
    const runs = tempDir("pelagus-runs-");
    const interrupt = async (args: string[]) => {
      const engine = spawn("node", [cli, ...args], { stdio: ["ignore", "pipe", "ignore"] });
      let out = "";
      engine.stdout.on("data", (d) => (out += d));
      const exited = new Promise<number | null>((r) => engine.once("exit", (code) => r(code)));
      await waitFor(() => /run {3}t\/s/.test(out));
      await new Promise((r) => setTimeout(r, 300));
      engine.kill("SIGINT");
      return { code: await exited, out };
    };
    const first = await interrupt(["run", sleepyTeam(2), "--input", writeFiles({ "i.json": { x: 0 } }) + "/i.json", "--runs", runs]);
    const dir = join(runs, readdirSync(runs)[0]!);
    expect([first.code, first.out]).toEqual([130, expect.stringContaining(`interrupted: SIGINT; resume with: pelagus resume ${dir}`)]);
    const second = await interrupt(["resume", dir]);
    expect(second.code).toBe(130);
    expect(readRun(dir).model.read.lines.some((l) => l.entry.kind === "run_ended")).toBe(false);
    const { result, model } = await resumed(dir);
    expect(result.outcome.output).toEqual({ x: 3 });
    expect(attemptsAt(model, "t/s").map((a) => [a[0], a[2], a[3]])).toEqual([
      [1, "interrupted", { interruption: "stopped", group: "gone" }],
      [2, "interrupted", { interruption: "stopped", group: "gone" }],
      [3, undefined, undefined],
    ]);
  });
});

describe("a signal while a resume takes up the run (real processes)", () => {
  it("before anything is written: the resume lets go of the lock and exits 143, the journal unchanged; a later resume goes on", async () => {
    const counter = counting();
    const dir = killed([{ point: "spawned", n: 2 }], counter, {});
    await settled(dir);
    const before = readFileSync(join(dir, "journal.jsonl"));
    const { child, exited } = await waitingAt({ point: "take-up-locked", n: 1 }, dir, { exitOnSignal: true });
    expect(readFileSync(join(dir, "lock"), "utf8")).toMatch(new RegExp(`^${child.pid} `));
    child.kill("SIGTERM");
    expect(await exited).toBe(143);
    expect([existsSync(join(dir, "lock")), readFileSync(join(dir, "journal.jsonl")).equals(before)]).toEqual([false, true]);
    const { result } = await resumed(dir);
    expect(result.outcome.output).toEqual(SUMMARY);
  });
});

describe("a nested team (real processes)", () => {
  it("killed while its member runs continues in place, at both levels", async () => {
    counting();
    const code = "import json,os\nopen(os.environ['PELAGUS_OUTPUT'],'w').write(json.dumps({'x': 1}))";
    const dir = writeFiles({
      "x.json": numbers("x"),
      "w.yaml": programNode("w", "x.json", "x.json", ["python3", "-c", code]),
      "sub.yaml": teamNode("sub", "x.json", "x.json", { w: "w.yaml" }, { in: { from: "input", to: "w" }, out: { from: "w", to: "output" } }),
      "team.yaml": teamNode("t", "x.json", "x.json", { sub: "sub.yaml" }, { in: { from: "input", to: "sub" }, out: { from: "sub", to: "output" } }),
    });
    const team = join(dir, "team.yaml");
    const whole = byTeamPath(readRun((await runTeam(team, { x: 0 }, { runsDir: tempDir("pelagus-runs-"), differential: true })).dir).model);
    const counter = counting();
    const run = killed([{ point: "spawned", n: 1 }], counter, { manifest: team, input: '{"x": 0}' });
    await settled(run);
    const { result, model, log } = await resumed(run);
    expect(result.outcome.output).toEqual({ x: 1 });
    expect(log.filter((l) => l.startsWith("continue"))).toEqual(["continue t (t, attempt 1)", "continue t/sub (sub, attempt 1)"]);
    expect(attemptsAt(model, "t/sub").map((a) => [a[0], a[1]])).toEqual([[1, "succeeded"]]);
    expect(attemptsAt(model, "t/sub/w").map((a) => [a[0], a[2]])).toEqual([
      [1, "interrupted"],
      [2, undefined],
    ]);
    expect(counts(counter)).toEqual({ "t.sub.w": 2 });
    expect(byTeamPath(model)).toEqual(whole);
  });

  it("whose member failed, resumed after the nested team ended: the team's failure names the member, as an uninterrupted run's does", async () => {
    const counter = counting();
    const dir = writeFiles({
      "x.json": numbers("x"),
      "w.yaml": programNode("w", "x.json", "x.json", ["python3", "-c", "import sys; sys.exit(3)"]),
      "sub.yaml": teamNode("sub", "x.json", "x.json", { w: "w.yaml" }, { in: { from: "input", to: "w" }, out: { from: "w", to: "output" } }),
      "team.yaml": teamNode("t", "x.json", "x.json", { sub: "sub.yaml" }, { in: { from: "input", to: "sub" }, out: { from: "sub", to: "output" } }),
    });
    const team = join(dir, "team.yaml");
    const whole = (await runTeam(team, { x: 0 }, { runsDir: tempDir("pelagus-runs-") })).outcome.failure!.message;
    // Firings: t/in, t/sub/in, t/sub/out (did not fire), then t/out, before whose commit the engine is killed.
    const run = killed([{ point: "before-firing-commit", n: 4 }], counter, { manifest: team, input: '{"x": 0}' });
    const { result } = await resumed(run);
    const message = "nothing was delivered to the output: t/sub/w failed: driver_error: the program exited with code 3: no output on stderr or stdout";
    expect([whole, result.outcome.failure!.message]).toEqual([message, message]);
  });
});

describe("a program that can no longer be started", () => {
  it("fails its new attempt as in any run", async () => {
    const counter = counting();
    const dir = writeFiles({ "x.json": numbers("x"), "run.sh": "#!/bin/sh\nsleep 300\n", "s.yaml": { ...(programNode("s", "x.json", "x.json", ["./run.sh"]) as object), driver: { kind: "program", command: ["./run.sh"], sources: [] } } });
    spawnSync("chmod", ["+x", join(dir, "run.sh")]);
    writeFileSync(join(dir, "team.yaml"), stringify(teamNode("t", "x.json", "x.json", { s: "s.yaml" }, { in: { from: "input", to: "s" }, back: { from: "s", to: "output" } })));
    const run = killed([{ point: "spawned", n: 1 }], counter, { manifest: join(dir, "team.yaml"), input: '{"x": 0}' });
    spawnSync("rm", [join(dir, "run.sh")]);
    const { result, model } = await resumed(run);
    expect(result.run.status).toBe("failed");
    expect(attemptsAt(model, "t/s").map((a) => [a[0], a[2]])).toEqual([
      [1, "interrupted"],
      [2, "driver_error"],
    ]);
    expect(model.invocations.get("t/s")![1]!.ended!.entry.failure!.message).toContain("cannot start './run.sh'");
    expect(liveGroups(run)).toEqual([]);
  });
});
