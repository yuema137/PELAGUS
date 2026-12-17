import { cpSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { ContentStore } from "../src/content/store.js";
import { nextAttempt } from "../src/journal/attempts.js";
import { compareProjections, DifferentialMismatch } from "../src/journal/differential.js";
import { interpret } from "../src/journal/model.js";
import { readJournal } from "../src/journal/reader.js";
import { createValidator } from "../src/validate.js";
import { readRun, removeTempDirs, tempDir } from "./fixtures.js";
import { ended, failure, firing, journalDir, runStarted, started } from "./journal-fixtures.js";

afterAll(removeTempDirs);

const validator = createValidator();

/** Definition documents the model reads: which nodes are teams, and each team's attempts. */
function documents(store: ContentStore, teams: Record<string, Record<string, number>>) {
  const team = store.putJson({ format: "pelagus-team-node/1", structure: "s", implementations: "i" }).digest;
  const leaf = store.putJson({ format: "pelagus-node/1", interface: "i", implementation: "m" }).digest;
  const own = Object.fromEntries(
    Object.entries(teams).map(([path, attempts]) => [path, store.putJson({ instances: Object.fromEntries(Object.entries(attempts).map(([id, a]) => [id, { attempts: a }])) }).digest]),
  );
  const hyperedge = store.putJson({ format: "pelagus-hyperedge/1" }).digest;
  return { team, leaf, own, hyperedge };
}

const id = (n: number) => `sha256:${String(n).padStart(64, "f")}`;

/** The first ten lines of the example's journal, with the given ending for sim-b. */
function example() {
  const j = journalDir();
  const d = documents(j.store, { "best-of-three": { "sim-a": 1, "sim-b": 1, "sim-c": 1, summarize: 1 } });
  const files = j.store.putJson({ format: "pelagus-tree/1", entries: {} }).digest;
  const lines: string[] = [];
  const add = (e: Parameters<typeof j.append>[0]) => lines.push(j.append(e));
  add(runStarted({ teams: d.own }));
  add(started({ path: "best-of-three", node: d.team, input: { samples: 400, truth: 5 } }));
  const team = lines[1]!;
  add(firing({ id: id(1), path: "best-of-three/hand-out", parent: team, hyperedge: d.hyperedge, items: [{ index: 0, instance: "input", optional: false, state: "succeeded", record: team, value: {} }], heads: ["sim-a", "sim-b", "sim-c"] }));
  const sim = (name: string) => started({ path: `best-of-three/${name}`, node: d.leaf, parent: team, firing: id(1) });
  add(sim("sim-a"));
  add({ ...ended({ path: "best-of-three/sim-a", started: lines[3]!, output: { uncertainty: 0.094547 } }), files: { $content: files, media_type: "inode/directory", bytes: 0, name: "files" } });
  add(sim("sim-b"));
  return { j, d, lines, team, files, add, sim };
}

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
    expect([second.members, [...second.firings.keys()], [...second.instances].map(([k, v]) => [k, v.state]), second.output]).toEqual(["t/sub#2", ["in", "out"], [["w", "succeeded"]], { value: { x: 1 } }]);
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
