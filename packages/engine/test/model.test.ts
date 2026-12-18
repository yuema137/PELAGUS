import { cpSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { nextAttempt } from "../src/journal/attempts.js";
import { compareProjections, DifferentialMismatch, projectModel } from "../src/journal/differential.js";
import { TeamStates } from "../src/schedule/states.js";
import { attemptsBudget, interpret, nextUsePath, readiness, type RunModel } from "../src/journal/model.js";
import { readJournal } from "../src/journal/reader.js";
import { createValidator } from "../src/validate.js";
import { deadPid, readRun, removeTempDirs, tempDir } from "./fixtures.js";
import { retried } from "./inspect-fixtures.js";
import { control, documents, ended, example, failure, firing, id, journalDir, openExample, openRoot, runStarted, started, throughSummarize, ZERO } from "./journal-fixtures.js";

afterAll(removeTempDirs);

const validator = createValidator();

describe("the run model", () => {
  it("of a journal cut while sim-b runs: hand-out fired, sim-a succeeded, sim-b open, sim-c pending", () => {
    const { j, lines } = example();
    const model = interpret(readJournal(j.file, validator), j.store, false);
    expect(model.state).toBe("interrupted");
    expect(interpret(readJournal(j.file, validator), j.store, true).state).toBe("running");
    const team = model.teams.get(lines[1]!)!;
    expect([...team.firings.keys()]).toEqual(["hand-out"]);
    expect([...team.instances].map(([k, v]) => [k, v.state, v.output])).toEqual([["sim-a", "succeeded", { uncertainty: 0.094547 }]]);
    expect(model.open.map((a) => a.path)).toEqual(["best-of-three", "best-of-three/sim-b"]);
    expect(model.pending.map((p) => p.path)).toEqual(["best-of-three/sim-c"]);
  });

  it("indexes what each entry cites and what cites it", () => {
    const { j, lines, team, files, add, sim, d } = example();
    add(ended({ path: "best-of-three/sim-b", started: lines[5]!, failure: failure("output_invalid") }));
    add(sim("sim-c"));
    add(ended({ path: "best-of-three/sim-c", started: lines[7]!, output: { uncertainty: 0.049911 } }));
    const item = (index: number, instance: string, record: string, state: string) => ({ index, instance, optional: false, state, record });
    add(firing({ id: id(2), path: "best-of-three/keep-most-precise", parent: team, hyperedge: d.hyperedge, items: [item(0, "sim-a", lines[4]!, "succeeded"), item(1, "sim-b", lines[6]!, "failed"), item(2, "sim-c", lines[8]!, "succeeded")], heads: ["summarize"] }));
    const model = interpret(readJournal(j.file, validator), j.store, false);
    const lineOf = (digest: string) => model.entry(digest)?.line ?? digest;
    expect(model.citations.cites(lines[9]!).map((c) => [c.field, lineOf(c.to)])).toEqual([
      ["/parent", 2],
      ["/hyperedge", d.hyperedge],
      ["/items/0/record", 5],
      ["/items/1/record", 7],
      ["/items/2/record", 9],
    ]);
    expect(model.citations.citedBy(lines[4]!).map((c) => lineOf(c.from))).toEqual([10]);
    expect(model.citations.citedBy(files).map((c) => lineOf(c.from))).toEqual([5]);
    expect(model.citations.citedBy(lines[3]!).map((c) => [c.field, lineOf(c.from)])).toEqual([["/started", 5]]);
  });

  it("groups a retried nested team's members by attempt", () => {
    const j = journalDir();
    const d = documents(j.store, { t: { sub: 2 }, "t/sub": { w: 1 } });
    const lines: string[] = [];
    const add = (e: Parameters<typeof j.append>[0]) => lines.push(j.append(e));
    add(runStarted({ teams: d.own }));
    add(started({ path: "t", node: d.team })); // 2
    add(firing({ id: id(3), path: "t/in", parent: lines[1]!, hyperedge: d.hyperedge, heads: ["sub"] })); // 3
    add(started({ path: "t/sub", node: d.team, parent: lines[1]!, firing: id(3) })); // 4
    add(firing({ id: id(5), path: "t/sub/in", parent: lines[3]!, hyperedge: d.hyperedge, heads: ["w"] })); // 5
    add(started({ path: "t/sub/w", node: d.leaf, parent: lines[3]!, firing: id(5) })); // 6
    add(ended({ path: "t/sub/w", started: lines[5]!, failure: failure("driver_error") })); // 7
    add(firing({ id: id(8), path: "t/sub/out", parent: lines[3]!, hyperedge: d.hyperedge, heads: ["output"], outcome: "not_fired" })); // 8
    add(ended({ path: "t/sub", started: lines[3]!, failure: failure("no_output") })); // 9
    add(started({ path: "t/sub", attempt: 2, node: d.team, parent: lines[1]!, firing: id(3) })); // 10
    add(firing({ id: id(11), path: "t/sub#2/in", parent: lines[9]!, hyperedge: d.hyperedge, heads: ["w"] })); // 11
    add(started({ path: "t/sub#2/w", node: d.leaf, parent: lines[9]!, firing: id(11) })); // 12
    add(ended({ path: "t/sub#2/w", started: lines[11]!, output: { x: 1 } })); // 13
    add(firing({ id: id(14), path: "t/sub#2/out", parent: lines[9]!, hyperedge: d.hyperedge, heads: ["output"], value: { x: 1 } })); // 14
    add(ended({ path: "t/sub", attempt: 2, started: lines[9]!, output: { x: 1 } })); // 15
    const model = interpret(readJournal(j.file, validator), j.store, false);
    expect(model.invocations.get("t/sub")!.map((a) => [a.started.line, a.ended?.line, a.ended?.entry.state])).toEqual([
      [4, 9, "failed"],
      [10, 15, "succeeded"],
    ]);
    const first = model.teams.get(lines[3]!)!;
    const second = model.teams.get(lines[9]!)!;
    expect([first.members, [...first.firings.keys()], [...first.instances].map(([k, v]) => [k, v.state])]).toEqual(["t/sub", ["in", "out"], [["w", "failed"]]]);
    expect([second.members, [...second.firings.keys()], [...second.instances].map(([k, v]) => [k, v.state]), second.output?.value, second.output?.firing.line]).toEqual(["t/sub#2", ["in", "out"], [["w", "succeeded"]], { x: 1 }, 14]);
    expect(model.teams.get(lines[1]!)!.instances.get("sub")).toMatchObject({ state: "succeeded", output: { x: 1 } });
  });

  it("leaves an instance pending while its failed attempt will be retried", () => {
    const j = journalDir();
    const d = documents(j.store, { t: { a: 2 } });
    const s = [j.append(runStarted({ teams: d.own }))];
    s.push(j.append(started({ path: "t", node: d.team })));
    s.push(j.append(firing({ id: id(1), path: "t/in", parent: s[1]!, hyperedge: d.hyperedge, heads: ["a"] })));
    s.push(j.append(started({ path: "t/a", node: d.leaf, parent: s[1]!, firing: id(1) })));
    j.append(ended({ path: "t/a", started: s[3]!, failure: failure("output_invalid") }));
    expect(interpret(readJournal(j.file, validator), j.store, false).teams.get(s[1]!)!.instances.has("a")).toBe(false);
  });

  it("refuses an end with no start", () => {
    const j = journalDir();
    j.append(runStarted());
    j.append(ended({ path: "t", started: id(9) }));
    expect(() => interpret(readJournal(j.file, validator), j.store, false)).toThrow("journal.jsonl line 2 ends an attempt that never started");
  });
});

const N1 = `sha256:${"1".repeat(64)}`;
const N2 = `sha256:${"2".repeat(64)}`;

describe("a resume's control entry in the run model", () => {
  it("with rerun excludes the firing produced under the old hyperedge and everything that depends on it", () => {
    const { j, lines, d } = throughSummarize();
    const c = j.append(control({ rerun: { "best-of-three/keep-most-precise": [d.hyperedge, N1] } }));
    const model = interpret(readJournal(j.file, validator), j.store, false);
    expect([...model.excluded]).toEqual([lines[9], lines[10], lines[11]].map((digest) => [digest, c]));
    const team = model.teams.get(lines[1]!)!;
    expect([...team.firings.keys()]).toEqual(["hand-out"]);
    expect([...team.instances.keys()].sort()).toEqual(["sim-a", "sim-b", "sim-c"]);
    expect(model.pending).toEqual([]);
    expect([model.epoch, model.inForce.hyperedges["best-of-three/keep-most-precise"], [...model.everInForce.get("best-of-three/keep-most-precise")!]]).toEqual([2, N1, [d.hyperedge, N1]]);
    expect(model.earlierDefinitions.size).toBe(0);
  });

  it("with accepted marks what was produced under the old definition and excludes nothing", () => {
    const { j, lines, d } = throughSummarize();
    const c = j.append(control({ accepted: { "best-of-three/keep-most-precise": { old: d.hyperedge, new: N1 } } }));
    const model = interpret(readJournal(j.file, validator), j.store, false);
    expect(model.excluded.size).toBe(0);
    expect([...model.earlierDefinitions]).toEqual([[lines[9], { path: "best-of-three/keep-most-precise", old: d.hyperedge, new: N1, control: c }]]);
    expect([...model.teams.get(lines[1]!)!.firings.keys()]).toEqual(["hand-out", "keep-most-precise"]);
  });

  it("with an accepted node marks each attempt's start and end, and the mark names the digest it was produced under", () => {
    const { j, lines, d } = throughSummarize();
    const c1 = j.append(control({ accepted: { "best-of-three/sim-a": { old: d.leaf, new: N1 } } }));
    const c2 = j.append(control({ epoch: 3, accepted: { "best-of-three/sim-a": { old: N1, new: N2 } } }));
    const model = interpret(readJournal(j.file, validator), j.store, false);
    const mark = { path: "best-of-three/sim-a", old: d.leaf, new: N2, control: c2 };
    expect([...model.earlierDefinitions]).toEqual([[lines[3], mark], [lines[4], mark]]);
    expect([model.epoch, model.inForce.nodes["best-of-three/sim-a"], [...model.everInForce.get("best-of-three/sim-a")!]]).toEqual([3, N2, [d.leaf, N1, N2]]);
    expect(c1).not.toBe(c2);
  });

  it("puts each change in force in journal order, and a later rerun reaches only what was produced under an earlier digest", () => {
    const { j, lines, d } = throughSummarize();
    j.append(control({ changed: { "best-of-three/hand-back": [d.hyperedge, N1] } }));
    // hand-back fires under N1 after the first resume.
    const back = j.append(firing({ id: id(3), path: "best-of-three/hand-back", parent: lines[1]!, hyperedge: N1, heads: ["output"] }));
    let model = interpret(readJournal(j.file, validator), j.store, false);
    expect([model.inForce.hyperedges["best-of-three/hand-back"], model.excluded.size]).toEqual([N1, 0]);
    const c = j.append(control({ epoch: 3, rerun: { "best-of-three/hand-back": [N1, N2] } }));
    model = interpret(readJournal(j.file, validator), j.store, false);
    expect([...model.excluded]).toEqual([[back, c]]);
    expect(model.inForce.hyperedges["best-of-three/hand-back"]).toBe(N2);
  });

  it("refuses a control entry whose old digest is not the definition in force", () => {
    const { j } = throughSummarize();
    j.append(control({ changed: { "best-of-three/sim-a": [ZERO, N1] } }));
    expect(() => interpret(readJournal(j.file, validator), j.store, false)).toThrow(`journal.jsonl line 13 records best-of-three/sim-a as changed from ${ZERO}, which is not the definition in force there`);
  });

  it("excludes a nested team attempt that ended whole when a member of it is run again, and what used its output", () => {
    const j = journalDir();
    const d = documents(j.store, { t: { sub: 1 }, "t/sub": { w: 1 } });
    const lines: string[] = [];
    const add = (e: Parameters<typeof j.append>[0]) => lines.push(j.append(e));
    add(runStarted({ teams: d.own, nodes: { "t/sub/w": d.leaf }, hyperedges: { "t/in": d.hyperedge, "t/out": d.hyperedge, "t/sub/in": d.hyperedge, "t/sub/out": d.hyperedge } })); // 1
    add(started({ path: "t", node: d.team })); // 2
    add(firing({ id: id(3), path: "t/in", parent: lines[1]!, hyperedge: d.hyperedge, heads: ["sub"] })); // 3
    add(started({ path: "t/sub", node: d.team, parent: lines[1]!, firing: id(3) })); // 4
    add(firing({ id: id(5), path: "t/sub/in", parent: lines[3]!, hyperedge: d.hyperedge, heads: ["w"] })); // 5
    add(started({ path: "t/sub/w", node: d.leaf, parent: lines[3]!, firing: id(5) })); // 6
    add(ended({ path: "t/sub/w", started: lines[5]!, output: { x: 1 } })); // 7
    add(firing({ id: id(8), path: "t/sub/out", parent: lines[3]!, hyperedge: d.hyperedge, heads: ["output"], value: { x: 1 } })); // 8
    add(ended({ path: "t/sub", started: lines[3]!, output: { x: 1 } })); // 9
    const item = { index: 0, instance: "sub", optional: false, state: "succeeded", record: lines[8]! };
    add(firing({ id: id(10), path: "t/out", parent: lines[1]!, hyperedge: d.hyperedge, items: [item], heads: ["output"], value: { x: 1 } })); // 10
    const c = j.append(control({ rerun: { "t/sub/w": [d.leaf, N1] } }));
    const model = interpret(readJournal(j.file, validator), j.store, false);
    expect([...model.excluded.keys()].map((digest) => model.entry(digest)!.line).sort((a, b) => a - b)).toEqual([4, 5, 6, 7, 8, 9, 10]);
    expect(new Set(model.excluded.values())).toEqual(new Set([c]));
    expect([...model.teams.keys()]).toEqual([lines[1]]);
    expect(model.pending.map((p) => p.path)).toEqual(["t/sub"]);
  });
});

describe("nextAttempt", () => {
  const counted = { state: "failed" as const, failure: failure("output_invalid") };
  const interrupted = { state: "failed" as const, failure: failure("interrupted", { counts_as_attempt: false, blame: "infrastructure" }) };
  const uncounted = { state: "failed" as const, failure: failure("resource", { counts_as_attempt: false }) };
  it.each([
    ["[] with attempts 1", [], 1, { done: false, attempt: 1 }],
    ["[output_invalid] with attempts 2", [counted], 2, { done: false, attempt: 2 }],
    ["[output_invalid] with attempts 1", [counted], 1, { done: true }],
    ["[interrupted, interrupted] with attempts 1", [interrupted, interrupted], 1, { done: false, attempt: 3 }],
    ["[interrupted x3] with attempts 1", [interrupted, interrupted, interrupted], 1, { done: false, attempt: 4 }],
    ["[interrupted, output_invalid] with attempts 1", [interrupted, counted], 1, { done: true }],
    ["[a failure that is not retryable] with attempts 3", [{ state: "failed" as const, failure: failure("x", { retryable: false }) }], 3, { done: true }],
    ["[succeeded]", [{ state: "succeeded" as const }], 3, { done: true }],
    ["[uncounted] with attempts 1", [uncounted], 1, { done: false, attempt: 2 }],
    ["[uncounted, uncounted] with attempts 1", [uncounted, uncounted], 1, { done: true }],
  ])("%s", (_name, history, attempts, expected) => {
    expect(nextAttempt(history, attempts)).toEqual(expected);
  });
});

describe("the differential comparison", () => {
  it("passes equal projections and fails a mismatch, naming both", () => {
    expect(() => compareProjections({ t: { fired: ["a"], instances: {} } }, { t: { fired: ["a"], instances: {} } })).not.toThrow();
    const mismatch = () => compareProjections({ t: { fired: ["a"], instances: {} } }, { t: { fired: [], instances: {} } });
    expect(mismatch).toThrow(DifferentialMismatch);
    expect(mismatch).toThrow('the state rebuilt from the journal differs from the engine\'s: journal {"t":{"fired":["a"],"instances":{}}}, engine {"t":{"fired":[],"instances":{}}}');
  });
});

describe("a journal written by the first engine of this format (frozen fixture)", () => {
  // Every later addition to the format must still read this journal, written without it.
  it("reads clean and interprets to the example's outcome", () => {
    const dir = tempDir("pelagus-v1-");
    cpSync(join(import.meta.dirname, "fixtures/journal-v1"), dir, { recursive: true });
    const { model, invocations } = readRun(dir);
    expect([model.state, model.read.lines.length, model.read.finalLine]).toEqual(["succeeded", 15, undefined]);
    expect(model.runStarted.lock.recorded).toMatchObject({ host: "host", manifest: "/work/examples/best-of-three/team.yaml" });
    expect(invocations.map((i) => [i.path, i.state])).toEqual([
      ["best-of-three", "succeeded"],
      ["best-of-three/sim-a", "succeeded"],
      ["best-of-three/sim-b", "failed"],
      ["best-of-three/sim-c", "succeeded"],
      ["best-of-three/summarize", "succeeded"],
    ]);
    expect(invocations[0]!.output).toEqual({
      estimate: 4.925098,
      uncertainty: 0.049911,
      seed: 3,
      resolution: 1,
      text: "Estimated value 4.925 ± 0.050, from the run with resolution 1 (seed 3).",
    });
  });
});

describe("what the run model exposes for pages and trace", () => {
  const resumed = (name: string) => readRun(join(import.meta.dirname, "fixtures/resumed-v1", name)).model;
  const root = (model: ReturnType<typeof resumed>) => [...model.teams.values()].find((t) => t.started.entry.parent === null)!;

  it("names the firing that handed a team attempt's output back: the example's hand-back at line 13", () => {
    const team = root(readRun(join(import.meta.dirname, "fixtures/journal-v1")).model);
    expect([team.output?.firing.line, team.output?.firing.entry.path, (team.output?.value as { seed: number }).seed]).toEqual([13, "best-of-three/hand-back", 3]);
  });

  it("names the counting hand-back after a hand-off was run again (line 15, not an excluded one)", () => {
    expect(root(resumed("rerun")).output?.firing.line).toBe(15);
  });

  it("lists the resumes' control entries in journal order", () => {
    expect(resumed("crash").controls.map((c) => [c.line, c.entry.epoch])).toEqual([[7, 2]]);
    expect(resumed("rerun").controls.map((c) => [c.line, Object.keys(c.entry.rerun ?? {})])).toEqual([[11, ["best-of-three/keep-most-precise"]]]);
    const j = journalDir();
    j.append(runStarted());
    j.append(control({ epoch: 2 }));
    j.append(control({ epoch: 3 }));
    expect(interpret(readJournal(j.file, validator), j.store, false).controls.map((c) => [c.line, c.entry.epoch])).toEqual([[2, 2], [3, 3]]);
  });

  it("exports each instance's attempt budget, read from its team's own definition in force", () => {
    const crash = readRun(join(import.meta.dirname, "fixtures/resumed-v1/crash"));
    expect(crash.model.invocations.get("best-of-three/sim-b")!.map((a) => attemptsBudget(a, "sim-b", crash.store))).toEqual([1, 1]);
    const retry = readRun(retried().dir);
    expect(retry.model.invocations.get("retry/flaky")!.map((a) => attemptsBudget(a, "flaky", retry.store))).toEqual([3, 3, 3]);
  });
});

describe("a run driven from outside", () => {
  const rootOf = (model: RunModel) => [...model.teams.values()].find((t) => t.started.entry.parent === null)!;

  it("the design's 15 lines: nothing pending, each hand-off fired once, the root's result handed back at line 13", () => {
    const { model } = readRun(openExample().dir);
    const root = rootOf(model);
    expect([model.state, model.pending, [...root.firings.keys()], root.output?.firing.line]).toEqual(["succeeded", [], ["hand-out", "keep-most-precise", "hand-back"], 13]);
    expect([...root.instances].map(([id, o]) => [id, o.state, o.ended?.line])).toEqual([
      ["sim-a", "succeeded", 5],
      ["sim-b", "failed", 7],
      ["sim-c", "succeeded", 9],
      ["summarize", "succeeded", 12],
    ]);
  });

  it("rebuilds the open root's live state without an input source, as the model projects it", () => {
    const { model } = readRun(openExample(7).dir);
    const root = rootOf(model);
    const states = TeamStates.fromModel(root, model, ["sim-a", "sim-b", "sim-c", "summarize"]);
    expect(() => states.sourceOf("input")).toThrow("tail 'input' was read before it ended");
    expect(states.project()).toEqual(projectModel(model)[root.started.digest]);
    expect(states.project()).toEqual({ fired: ["hand-out"], instances: { "sim-a": { state: "succeeded", output: { estimate: 5.143652, resolution: 2, seed: 1, uncertainty: 0.094547 } }, "sim-b": { state: "failed" } } });
  });

  it("is open between commands: after line 7, sim-c's delivery waits and keep-most-precise waits for it", () => {
    const { model } = readRun(openExample(7).dir);
    const root = rootOf(model);
    expect([model.state, model.pending.map((p) => [p.head, p.firing.line])]).toEqual(["open", [["sim-c", 3]]]);
    expect(readiness(root, "keep-most-precise", ["sim-a", "sim-b", "sim-c"])).toEqual({ ready: false, waiting: ["sim-c"] });
    expect(readiness(root, "hand-out", ["input"])).toEqual({ ready: false, waiting: [] });
    expect(readiness(rootOf(readRun(openExample(9).dir).model), "keep-most-precise", ["sim-a", "sim-b", "sim-c"])).toEqual({ ready: true, waiting: [] });
  });

  it("is interrupted when a command died: a program attempt open, a lock left by a dead holder, or the root ended without run_ended", () => {
    expect(readRun(openExample(8).dir).model.state).toBe("interrupted");
    const locked = openExample(7).dir;
    writeFileSync(join(locked, "lock"), `${deadPid()} 123 ${hostname()}\n`);
    expect(readRun(locked).model.state).toBe("interrupted");
    expect(readRun(openExample(14).dir).model.state).toBe("interrupted");
  });

  it("numbers uses with @n and takes each instance's latest use that is over: the loop, after its second round", () => {
    const j = journalDir();
    const d = documents(j.store, { study: { "sim-a": 1 } });
    const lines: string[] = [];
    const add = (e: Parameters<typeof j.append>[0]) => lines.push(j.append(e));
    add(runStarted({ teams: d.own }, "outside")); // 1
    add(openRoot("study", d.team)); // 2
    const handOut = (n: number, path: string) => firing({ id: id(n), path, parent: lines[1]!, hyperedge: d.hyperedge, items: [{ index: 0, instance: "input", optional: false, state: "succeeded", value: {} }], heads: ["sim-a"] });
    add(handOut(1, "study/hand-out")); // 3
    add(started({ path: "study/sim-a", node: d.leaf, parent: lines[1]!, firing: id(1) })); // 4
    add(ended({ path: "study/sim-a", started: lines[3]!, output: { uncertainty: 0.05 } })); // 5
    add(handOut(2, "study/hand-out@2")); // 6
    add(started({ path: "study/sim-a@2", node: d.leaf, parent: lines[1]!, firing: id(2) })); // 7
    add(ended({ path: "study/sim-a@2", started: lines[6]!, output: { uncertainty: 0.034 } })); // 8
    const model = interpret(readJournal(j.file, validator), j.store, false);
    const root = rootOf(model);
    expect([model.state, root.latestEnded.get("sim-a")?.ended?.line, root.instances.get("sim-a")?.output, root.firings.get("hand-out")?.line]).toEqual(["open", 8, { uncertainty: 0.034 }, 6]);
    expect([nextUsePath(model, root, "sim-a"), nextUsePath(model, root, "hand-out"), nextUsePath(model, root, "keep")]).toEqual(["study/sim-a@3", "study/hand-out@3", "study/keep"]);
    expect(readiness(root, "keep", ["sim-a"])).toEqual({ ready: true, waiting: [] });
  });

  it("refuses a journal where two invocations take up one delivery, naming both lines", () => {
    const j = journalDir();
    const d = documents(j.store, { study: { "sim-a": 1 } });
    j.append(runStarted({ teams: d.own }, "outside"));
    const root = j.append(openRoot("study", d.team));
    j.append(firing({ id: id(1), path: "study/hand-out", parent: root, hyperedge: d.hyperedge, heads: ["sim-a"] })); // 3
    j.append(started({ path: "study/sim-a", node: d.leaf, parent: root, firing: id(1) })); // 4
    j.append(started({ path: "study/sim-a@2", node: d.leaf, parent: root, firing: id(1) })); // 5
    expect(() => interpret(readJournal(j.file, validator), j.store, false)).toThrow("journal.jsonl line 5 takes up the delivery of line 3 to sim-a, which line 4 already took up; a delivery is taken up once");
  });

  it("refuses an @n path in a team run", () => {
    const j = journalDir();
    const d = documents(j.store, { t: { a: 1 } });
    j.append(runStarted({ teams: d.own }));
    const root = j.append(started({ path: "t", node: d.team }));
    j.append(started({ path: "t/a@2", node: d.leaf, parent: root }));
    expect(() => interpret(readJournal(j.file, validator), j.store, false)).toThrow("journal.jsonl line 3 has the path t/a@2, with @n, which only a run driven from outside has");
  });
});
