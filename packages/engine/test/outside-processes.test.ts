/** Runs driven from outside and the processes behind them: a command killed or stopped, the lock, an end cut short, a team instance continued in place (real processes). */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { stringify } from "yaml";
import { afterAll, describe, expect, it, vi } from "vitest";
import { endOutside, invokeIn, statusOf } from "../src/index.js";
import { releaseLock } from "../src/journal/lock.js";
import { verifyRun } from "../src/verify/index.js";
import { deadPid, readRun, removeTempDirs } from "./fixtures.js";
import { AS_YUE, journalOf, killedUse, opened, sessionUpTo, waitingUse } from "./outside-fixtures.js";
import { attemptsAt, counting, counts, exampleCopy, settled } from "./resume-fixtures.js";

vi.mock(import("../src/journal/lock.js"), async (original) => {
  const lock = await original();
  return { ...lock, releaseLock: vi.fn(lock.releaseLock) };
});

afterAll(removeTempDirs);

const refusal = (promise: Promise<unknown>) => promise.then(() => "it was not refused", (err: Error) => `${err.name}: ${err.message}`);

describe("a command killed while its node runs (real processes)", () => {
  it("is recovered by the next command: one control entry naming who recovered it, and the node runs again as its next attempt", async () => {
    const counter = counting();
    const run = await opened();
    await sessionUpTo(run, 3);
    killedUse("invoke", run, "sim-c", [{ point: "spawned", n: 1 }]);
    await settled(run);
    expect(statusOf(run).state).toBe("interrupted");
    const answer = await invokeIn(run, "sim-c", AS_YUE);
    const { model } = readRun(run);
    const controls = model.controls.map((c) => [c.line, c.entry.by === model.runStarted.by]);
    expect([answer.invocation?.state, answer.entries, controls]).toEqual(["succeeded", [9, 10, 11, 12], [[9, true]]]);
    expect(attemptsAt(model, "best-of-three/sim-c").map((a) => [a[0], a[1], a[2]])).toEqual([
      [1, "failed", "interrupted"],
      [2, "succeeded", undefined],
    ]);
    expect(counts(counter)).toEqual({ "best-of-three.sim-a": 1, "best-of-three.sim-b": 1, "best-of-three.sim-c": 2 });
    expect([statusOf(run).state, (await verifyRun(run)).findings]).toEqual(["open", []]);
  });

  it("refuses to recover when a definition changed that finished work depends on: nothing written, the lock let go once, by the take-up", async () => {
    counting();
    const copy = exampleCopy();
    const run = await opened(copy.team);
    await sessionUpTo(run, 3);
    killedUse("invoke", run, "sim-c", [{ point: "spawned", n: 1 }]);
    await settled(run);
    copy.edit("nodes/simulate.py", "\n", "\n# a comment\n");
    const before = journalOf(run);
    vi.mocked(releaseLock).mockClear();
    expect(await refusal(invokeIn(run, "sim-c", AS_YUE))).toMatch(/^ResumeRefused: resume refused: a definition changed that finished work depends on\.\n {2}node best-of-three\/sim-a\n/);
    expect([journalOf(run).equals(before), existsSync(join(run, "lock")), vi.mocked(releaseLock).mock.calls.length]).toEqual([true, false, 1]);
  });

  it("stopped by SIGTERM right after it took the lock: exits 143, lets go of the lock, the journal unchanged", async () => {
    counting();
    const run = await opened();
    await sessionUpTo(run, 1);
    const before = journalOf(run);
    const { child, exited } = await waitingUse("invoke", run, "sim-a", { point: "outside-locked", n: 1 }, { exitOnSignal: true });
    expect(readFileSync(join(run, "lock"), "utf8")).toMatch(new RegExp(`^${child.pid} `));
    child.kill("SIGTERM");
    expect(await exited).toBe(143);
    expect([existsSync(join(run, "lock")), journalOf(run).equals(before)]).toEqual([false, true]);
  });
});

describe("the lock of a run driven from outside", () => {
  it("held by a live process, or being taken over, is busy; held on another host is not taken over unless the operator says it stopped", async () => {
    counting();
    const run = await opened();
    const busy = (promise: Promise<unknown>) => promise.then(() => "it was not refused", (err: Error & { busy?: boolean }) => [err.name, err.busy, err.message]);
    const start = readFileSync(`/proc/${process.ppid}/stat`, "utf8").split(") ")[1]!.split(" ")[19];
    writeFileSync(join(run, "lock"), `${process.ppid} ${start} ${hostname()}\n`);
    expect(await busy(invokeIn(run, "sim-a", AS_YUE))).toEqual(["LockError", true, `the run ${run} is locked by process ${process.ppid} (start time ${start}) on host ${hostname()}: it is still running; one engine drives a run at a time`]);
    writeFileSync(join(run, "lock"), `${deadPid()} 1 ${hostname()}\n`);
    mkdirSync(join(run, "lock.takeover"));
    expect(await busy(invokeIn(run, "sim-a", AS_YUE))).toEqual(["LockError", true, `another command is taking over the run ${run}; try again`]);
    writeFileSync(join(run, "lock"), "4242 777 elsewhere\n");
    expect(await busy(invokeIn(run, "sim-a", AS_YUE))).toEqual(["LockError", false, `the run ${run} is locked by process 4242 (start time 777) on host elsewhere: a process on another host, which this host cannot check; if it has stopped, run the command again with --assume-stopped`]);
  });
});

describe("an end cut short between the root's end and run_ended (real processes)", () => {
  it("is shown as ended by status, which writes nothing; the next end adds only run_ended", async () => {
    counting();
    const run = await opened();
    await sessionUpTo(run, 7);
    killedUse("end", run, "", [{ point: "before-open-run-ended", n: 1 }], { reason: "summary delivered" });
    const cut = journalOf(run);
    const status = statusOf(run);
    expect([status.state, status.notes, journalOf(run).equals(cut)]).toEqual(["interrupted", ["the run has ended (succeeded); its closing entry will be added by the next command"], true]);
    const answer = await endOutside(run, AS_YUE);
    const lines = readRun(run).model.read.lines;
    expect([answer.state, answer.entries, lines.length, lines[14]!.entry.kind, journalOf(run).subarray(0, cut.length).equals(cut)]).toEqual(["succeeded", [15], 15, "run_ended", true]);
    expect((await verifyRun(run)).findings).toEqual([]);
  });
});

describe("a team instance used from outside (real processes)", () => {
  /** The design's study: an open team whose instance pick is a scheduled team that runs the three simulations. */
  function study(): string {
    const copy = exampleCopy();
    const pickBest = {
      pelagus: "v1alpha",
      id: "pick-best",
      description: "Run the toy measurement at three resolutions and return the most precise result.",
      input: "../schemas/study.json",
      output: "../schemas/simulation-result.json",
      driver: {
        kind: "team",
        nodes: { "sim-a": { use: "../nodes/simulate.yaml" }, "sim-b": { use: "../nodes/simulate.yaml" }, "sim-c": { use: "../nodes/simulate.yaml" } },
        hyperedges: {
          "hand-out": { from: "input", to: ["sim-a", "sim-b", "sim-c"], with: { "sim-a": { seed: 1, resolution: 2.0 }, "sim-b": { seed: 2, resolution: 0.5, inject_fault: true }, "sim-c": { seed: 3, resolution: 1.0 } } },
          "keep-most-precise": { from: ["sim-a", "sim-b", "sim-c"], to: "output", require: "any", rank: "uncertainty", order: "min", keep: 1 },
        },
      },
    };
    const studyTeam = {
      pelagus: "v1alpha",
      id: "study",
      input: "schemas/study.json",
      output: "schemas/summary.json",
      driver: { kind: "team", schedule: { kind: "none" }, nodes: { pick: { use: "teams/pick-best.yaml" }, summarize: { use: "nodes/summarize.yaml" } }, hyperedges: { "summarize-best": { from: "pick", to: "summarize" }, "hand-back": { from: "summarize", to: "output" } } },
    };
    mkdirSync(join(copy.dir, "teams"));
    writeFileSync(join(copy.dir, "teams/pick-best.yaml"), stringify(pickBest));
    writeFileSync(join(copy.dir, "study.yaml"), stringify(studyTeam));
    return join(copy.dir, "study.yaml");
  }

  it("killed in its second simulation and invoked again: the team attempt continues in place, nothing finished runs again", async () => {
    const counter = counting();
    const run = await opened(study());
    const input = { samples: 400, truth: 5 };
    killedUse("invoke", run, "pick", [{ point: "spawned", n: 2 }], { input, reason: "let the local team pick" });
    await settled(run);
    const answer = await invokeIn(run, "pick", { ...AS_YUE, input, reason: "let the local team pick" });
    expect([answer.invocation?.state, answer.invocation?.output]).toEqual(["succeeded", { estimate: 4.925098, resolution: 1, seed: 3, uncertainty: 0.049911 }]);
    const { model } = readRun(run);
    expect([attemptsAt(model, "study/pick").map((a) => [a[0], a[1]]), attemptsAt(model, "study/pick/sim-b").map((a) => [a[0], a[2]])]).toEqual([[[1, "succeeded"]], [[1, "interrupted"], [2, "output_invalid"]]]);
    expect(counts(counter)).toEqual({ "study.pick.sim-a": 1, "study.pick.sim-b": 2, "study.pick.sim-c": 1 });
    expect((await verifyRun(run)).findings).toEqual([]);
  });
});
