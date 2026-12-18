/** Runs driven from outside and the processes behind them: a command killed or stopped, the lock, an end cut short, a team instance continued in place (real processes). */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { endOutside, invokeIn, statusOf } from "../src/index.js";
import { releaseLock } from "../src/journal/lock.js";
import { verifyRun } from "../src/verify/index.js";
import { deadPid, readRun, removeTempDirs } from "./fixtures.js";
import { AS_ADA, journalOf, killedUse, opened, sessionUpTo, study, waitingUse } from "./outside-fixtures.js";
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
    const answer = await invokeIn(run, "sim-c", AS_ADA);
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
    expect(await refusal(invokeIn(run, "sim-c", AS_ADA))).toMatch(/^ResumeRefused: resume refused: a definition changed that finished work depends on\.\n {2}node best-of-three\/sim-a\n/);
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
    expect(await busy(invokeIn(run, "sim-a", AS_ADA))).toEqual(["LockError", true, `the run ${run} is locked by process ${process.ppid} (start time ${start}) on host ${hostname()}: it is still running; one engine drives a run at a time`]);
    writeFileSync(join(run, "lock"), `${deadPid()} 1 ${hostname()}\n`);
    mkdirSync(join(run, "lock.takeover"));
    expect(await busy(invokeIn(run, "sim-a", AS_ADA))).toEqual(["LockError", true, `another command is taking over the run ${run}; try again`]);
    writeFileSync(join(run, "lock"), "4242 777 elsewhere\n");
    expect(await busy(invokeIn(run, "sim-a", AS_ADA))).toEqual(["LockError", false, `the run ${run} is locked by process 4242 (start time 777) on host elsewhere: a process on another host, which this host cannot check; if it has stopped, run the command again with --assume-stopped`]);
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
    const answer = await endOutside(run, AS_ADA);
    const lines = readRun(run).model.read.lines;
    expect([answer.state, answer.entries, lines.length, lines[14]!.entry.kind, journalOf(run).subarray(0, cut.length).equals(cut)]).toEqual(["succeeded", [15], 15, "run_ended", true]);
    expect((await verifyRun(run)).findings).toEqual([]);
  });
});

describe("a team instance used from outside (real processes)", () => {
  it("killed in its second simulation and invoked again: the team attempt continues in place, nothing finished runs again", async () => {
    const counter = counting();
    const run = await opened(study());
    const input = { samples: 400, truth: 5 };
    killedUse("invoke", run, "pick", [{ point: "spawned", n: 2 }], { input, reason: "let the local team pick" });
    await settled(run);
    const answer = await invokeIn(run, "pick", { ...AS_ADA, input, reason: "let the local team pick" });
    expect([answer.invocation?.state, answer.invocation?.output]).toEqual(["succeeded", { estimate: 4.925098, resolution: 1, seed: 3, uncertainty: 0.049911 }]);
    const { model } = readRun(run);
    expect([attemptsAt(model, "study/pick").map((a) => [a[0], a[1]]), attemptsAt(model, "study/pick/sim-b").map((a) => [a[0], a[2]])]).toEqual([[[1, "succeeded"]], [[1, "interrupted"], [2, "output_invalid"]]]);
    expect(counts(counter)).toEqual({ "study.pick.sim-a": 1, "study.pick.sim-b": 2, "study.pick.sim-c": 1 });
    expect((await verifyRun(run)).findings).toEqual([]);
  });
});

describe("the next command recovers the run in each case that needs it (real processes)", () => {
  it("a torn last line, as a crash in the middle of a write leaves: set aside and recorded, and the use goes on", async () => {
    counting();
    const run = await opened();
    await sessionUpTo(run, 3);
    writeFileSync(join(run, "journal.jsonl"), Buffer.concat([journalOf(run), Buffer.from('{"at":"2026-12-18T04:13:03.000Z","attempt":1,"by":"sha')]));
    const answer = await invokeIn(run, "sim-c", AS_ADA);
    const kinds = readRun(run).model.read.lines.slice(7).map((l) => l.entry.kind);
    expect([answer.invocation?.state, answer.entries, kinds]).toEqual(["succeeded", [8, 9, 10, 11], ["journal_repaired", "control", "invocation_started", "invocation_ended"]]);
    expect((await verifyRun(run)).findings).toEqual([]);
  });

  it("a lock left by a command that died with nothing else unfinished: one control entry naming who recovered it, then the use", async () => {
    counting();
    const run = await opened();
    await sessionUpTo(run, 3);
    writeFileSync(join(run, "lock"), `${deadPid()} 123 ${hostname()}\n`);
    const answer = await invokeIn(run, "sim-c", AS_ADA);
    const { model } = readRun(run);
    expect([answer.invocation?.state, answer.entries, model.controls.map((c) => [c.line, c.entry.by === model.runStarted.by])]).toEqual(["succeeded", [8, 9, 10], [[8, true]]]);
    expect((await verifyRun(run)).findings).toEqual([]);
  });

  it("a use that is not over, asked for again with another call, is refused; the same call continues it", async () => {
    counting();
    const run = await opened();
    await sessionUpTo(run, 3);
    killedUse("invoke", run, "sim-c", [{ point: "spawned", n: 1 }]);
    await settled(run);
    expect(await refusal(invokeIn(run, "sim-c", { ...AS_ADA, set: { samples: 800 } }))).toBe(
      "UseRefused: the use of sim-c at journal line 8 is not over (its last attempt did not finish); invoke sim-c as it was invoked then to continue it",
    );
    const answer = await invokeIn(run, "sim-c", AS_ADA);
    expect([answer.invocation?.state, answer.invocation?.attempts, answer.entries]).toEqual(["succeeded", 2, [11, 12]]);
  });
});
