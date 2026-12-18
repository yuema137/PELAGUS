/** Resuming after an edit that finished work depends on: --rerun-changed, --accept-changed, and definitions changed across resumes (real processes). */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { verifyRun } from "../src/verify/index.js";
import { resumeRun } from "../src/index.js";
import { readRun, removeTempDirs } from "./fixtures.js";
import { SUMMARY, counting, counts, killed, settled, resumed, attemptsAt, firingPaths, exampleCopy, controlOf, lineOf } from "./resume-fixtures.js";

afterAll(removeTempDirs);

describe("resuming after an edit that finished work depends on (real processes)", () => {
  it("--rerun-changed runs again the firing made under the old definition and what depends on it", async () => {
    const counter = counting();
    const copy = exampleCopy();
    const dir = killed([{ point: "after-firing-commit", n: 3 }], counter, { manifest: copy.team });
    copy.edit("team.yaml", "order: min", "order: max");
    const { result, model } = await resumed(dir, { rerunChanged: true });
    const control = controlOf(model);
    expect([Object.keys(control.rerun as object), control.rerun_changed]).toEqual([["best-of-three/keep-most-precise"], true]);
    expect(result.outcome.output).toMatchObject({ seed: 1, resolution: 2 });
    const excludedLines = [...model.excluded.keys()].map((d) => model.entry(d)!.line).sort((a, b) => a - b);
    expect(excludedLines).toEqual([10, 11, 12, 13]);
    expect(firingPaths(model).filter((p) => p.endsWith("keep-most-precise"))).toHaveLength(2);
    expect(attemptsAt(model, "best-of-three/summarize").map((a) => [a[0], a[1]])).toEqual([
      [1, "succeeded"],
      [2, "succeeded"],
    ]);
    expect(counts(counter)).toEqual({ "best-of-three.sim-a": 1, "best-of-three.sim-b": 1, "best-of-three.sim-c": 1, "best-of-three.summarize": 2 });
    expect(JSON.parse(readFileSync(join(dir, "records", "0010-firing-best-of-three.keep-most-precise", "record.json"), "utf8")).excluded_by).toBe(model.read.lines[13]!.digest);
    expect(await verifyRun(dir)).toEqual({ findings: [], information: [] });
  });

  it("--accept-changed keeps the finished firing, marks it, and verify reports the change as information", async () => {
    const counter = counting();
    const copy = exampleCopy();
    const dir = killed([{ point: "after-firing-commit", n: 2 }], counter, { manifest: copy.team });
    const keepBefore = readRun(dir).model.inForce.hyperedges["best-of-three/keep-most-precise"]!;
    copy.edit("team.yaml", "order: min", "order: max");
    const { result, model } = await resumed(dir, { acceptChanged: ["best-of-three/keep-most-precise"] });
    expect(result.outcome.output).toEqual(SUMMARY);
    const control = model.read.lines.find((l) => l.entry.kind === "control")!;
    const keepAfter = model.inForce.hyperedges["best-of-three/keep-most-precise"]!;
    expect((control.entry as unknown as { accepted: object }).accepted).toEqual({ "best-of-three/keep-most-precise": { old: keepBefore, new: keepAfter, note: "accepted without re-running" } });
    const record = JSON.parse(readFileSync(join(dir, "records", "0010-firing-best-of-three.keep-most-precise", "record.json"), "utf8"));
    expect(record.produced_under_earlier_definition).toEqual({ path: "best-of-three/keep-most-precise", old: keepBefore, new: keepAfter, control: control.digest });
    expect(await verifyRun(dir)).toEqual({ findings: [], information: [`journal.jsonl line ${control.line}: the change of best-of-three/keep-most-precise from ${keepBefore} to ${keepAfter} was accepted (accepted without re-running)`] });
    expect(counts(counter)["best-of-three.summarize"]).toBe(1);
  });

  it("a script edited after sim-a ran: refused; accepting sim-a alone still refuses naming sim-b; accepting both keeps them, marked", async () => {
    const counter = counting();
    const copy = exampleCopy();
    const dir = killed([{ point: "spawned", n: 2 }], counter, { manifest: copy.team });
    await settled(dir);
    copy.edit("nodes/simulate.py", "\n", "\n# a comment\n");
    const before = readFileSync(join(dir, "journal.jsonl"));
    await expect(resumeRun(dir)).rejects.toThrow(/ {2}node best-of-three\/sim-a\n.*\n.*\n.*\n {4}produced under it: journal line 4\n {2}node best-of-three\/sim-b\n.*\n.*\n.*\n {4}produced under it: journal line 6\n/);
    await expect(resumeRun(dir, { acceptChanged: ["best-of-three/sim-a"] })).rejects.toThrow(/^resume refused: a definition changed that finished work depends on\.\n {2}node best-of-three\/sim-b\n/);
    expect(readFileSync(join(dir, "journal.jsonl")).equals(before)).toBe(true);
    const { result, model } = await resumed(dir, { acceptChanged: ["best-of-three/sim-a", "best-of-three/sim-b"] });
    expect(result.outcome.output).toEqual(SUMMARY);
    const control = controlOf(model);
    expect([Object.keys(control.accepted as object).sort(), Object.keys(control.changed as object)]).toEqual([["best-of-three/sim-a", "best-of-three/sim-b"], ["best-of-three/sim-c"]]);
    const marked = [...model.earlierDefinitions.keys()].map((d) => model.entry(d)!.line).sort((a, b) => a - b);
    // sim-a's start and end, sim-b's first start and the end the resume wrote for it.
    expect(marked).toEqual([4, 5, 6, 8]);
    const simB2 = model.invocations.get("best-of-three/sim-b")![1]!.started.entry;
    expect(simB2.node).toBe(model.inForce.nodes["best-of-three/sim-b"]);
    expect(simB2.idempotency_key).not.toBe(model.invocations.get("best-of-three/sim-b")![0]!.started.entry.idempotency_key);
  });

  it("naming a path that did not change is refused; naming a changed path nothing was produced under is a note", async () => {
    const counter = counting();
    const copy = exampleCopy();
    const dir = killed([{ point: "before-firing-commit", n: 2 }], counter, { manifest: copy.team });
    await expect(resumeRun(dir, { acceptChanged: ["best-of-three/sim-a"] })).rejects.toThrow("resume refused: --accept-changed best-of-three/sim-a: best-of-three/sim-a did not change");
    copy.edit("team.yaml", "order: min", "order: max");
    const { model, log } = await resumed(dir, { acceptChanged: ["best-of-three/keep-most-precise"] });
    const note = "--accept-changed was not needed for best-of-three/keep-most-precise: nothing finished was produced under its earlier definition";
    expect([controlOf(model).notes, log]).toEqual([[note], expect.arrayContaining([`note: ${note}`])]);
  });

  it("an accepted path and --rerun-changed together: the named one kept, the other run again", async () => {
    const counter = counting();
    const copy = exampleCopy();
    const dir = killed([{ point: "after-firing-commit", n: 3 }], counter, { manifest: copy.team });
    copy.edit("team.yaml", "order: min", "order: max");
    copy.edit("nodes/summarize.py", "\n", "\n# a comment\n");
    const { result, model } = await resumed(dir, { acceptChanged: ["best-of-three/keep-most-precise"], rerunChanged: true });
    const control = controlOf(model);
    expect([Object.keys(control.accepted as object), Object.keys(control.rerun as object)]).toEqual([["best-of-three/keep-most-precise"], ["best-of-three/summarize"]]);
    expect(result.outcome.output).toEqual(SUMMARY);
    expect(counts(counter)["best-of-three.summarize"]).toBe(2);
    expect(firingPaths(model).filter((p) => p.endsWith("keep-most-precise"))).toHaveLength(1);
  });

  it("an accepted script change, work under it, and a second change: every earlier digest counts, and each mark names its own", async () => {
    const counter = counting();
    const copy = exampleCopy();
    const sims = ["best-of-three/sim-a", "best-of-three/sim-b", "best-of-three/sim-c"];
    const dir = killed([{ point: "spawned", n: 2 }], counter, { manifest: copy.team });
    await settled(dir);
    const o = readRun(dir).model.inForce.nodes["best-of-three/sim-a"]!;
    copy.edit("nodes/simulate.py", "\n", "\n# first comment\n");
    killed([{ point: "spawned", n: 1 }], counter, { resume: dir, options: { acceptChanged: ["best-of-three/sim-a", "best-of-three/sim-b"] } });
    await settled(dir);
    const n1 = readRun(dir).model.inForce.nodes["best-of-three/sim-b"]!;
    copy.edit("nodes/simulate.py", "# first comment", "# second comment");
    const refusal = await resumeRun(dir).then(() => "it was not refused", (err: Error) => err.message);
    // sim-b's second start (line 9) ran under n1, in force since the first resume's control (line 7); its first start (line 6) ran under o and was kept.
    const stored = `    stored:   store/sha256/${n1.slice("sha256:".length)} in the run directory (pelagus-node/1; its sources: simulate.py)`;
    expect(refusal.split("\n").slice(1, 9)).toEqual([
      "  node best-of-three/sim-a",
      `    in force: ${n1} (since journal line 7)`,
      stored,
      expect.stringMatching(/^ {4}now: {6}sha256:[0-9a-f]{64}$/),
      "    kept under it: journal line 4",
      "  node best-of-three/sim-b",
      `    in force: ${n1} (since journal line 7)`,
      stored,
    ]);
    expect(refusal.split("\n").slice(10, 12)).toEqual(["    produced under it: journal line 9", "    kept under it: journal line 6"]);
    const { result, model } = await resumed(dir, { acceptChanged: sims.slice(0, 2) });
    expect(result.outcome.output).toEqual(SUMMARY);
    const markOf = (line: number) => model.earlierDefinitions.get(model.read.lines[line - 1]!.digest);
    // sim-a's start (line 4) and sim-b's first start (line 6) ran under the first digest, sim-b's second start (line 9) under the accepted one.
    expect([markOf(4)?.old, markOf(6)?.old, markOf(9)?.old]).toEqual([o, o, n1]);
    expect(new Set([markOf(4)?.new, markOf(9)?.new])).toEqual(new Set([model.inForce.nodes["best-of-three/sim-b"]]));
  });

  it("accepting a team's own change keeps its finished members under the old budget and marks the team attempt", async () => {
    const counter = counting();
    const copy = exampleCopy();
    const dir = killed([{ point: "before-firing-commit", n: 2 }], counter, { manifest: copy.team });
    copy.edit("team.yaml", "sim-b: { use: nodes/simulate.yaml }", "sim-b: { use: nodes/simulate.yaml, attempts: 3 }");
    await expect(resumeRun(dir)).rejects.toThrow(/ {2}team best-of-three\n {4}in force: .* \(since journal line 1\)\n {4}stored: {3}store\/sha256\/[0-9a-f]{64} in the run directory \(pelagus-team-own\/1\)\n.*\n {4}produced under it: journal line 2\n/);
    const { result, model } = await resumed(dir, { acceptChanged: ["best-of-three", "best-of-three"] });
    expect(result.outcome.output).toEqual(SUMMARY);
    expect(attemptsAt(model, "best-of-three/sim-b").map((a) => a[2])).toEqual(["output_invalid"]);
    const team = model.invocations.get("best-of-three")![0]!;
    expect([model.earlierDefinitions.has(team.started.digest), model.earlierDefinitions.has(team.ended!.digest)]).toEqual([true, true]);
    expect(counts(counter)["best-of-three.sim-b"]).toBe(1);
  });

  it("compares with the definitions in force: an uncited change, then work under it, then another change of it", async () => {
    const counter = counting();
    const copy = exampleCopy();
    const dir = killed([{ point: "before-firing-commit", n: 2 }], counter, { manifest: copy.team });
    copy.edit("team.yaml", "hand-back: { from: summarize, to: output }", "hand-back: { from: summarize, to: output, require: any }");
    killed([{ point: "after-firing-commit", n: 2 }], counter, { resume: dir });
    let model = readRun(dir).model;
    const n1 = model.inForce.hyperedges["best-of-three/hand-back"]!;
    expect(Object.keys(controlOf(model).changed as object)).toEqual(["best-of-three/hand-back"]);
    const backLine = lineOf(model, "firing", "best-of-three/hand-back").line;
    copy.edit("team.yaml", "require: any }", 'require: any, admit: { validators: [{ id: v, command: [python3, -c, "import pelagus_sdk; pelagus_sdk.accept()"] }] } }');
    const changedAt = model.read.lines.find((l) => l.entry.kind === "control")!.line;
    await expect(resumeRun(dir)).rejects.toThrow(new RegExp(`hyperedge best-of-three/hand-back\\n {4}in force: ${n1} \\(since journal line ${changedAt}\\)\\n {4}stored: {3}store/sha256/${n1.slice("sha256:".length)} in the run directory \\(pelagus-hyperedge/1\\)\\n.*\\n {4}produced under it: journal line ${backLine}\\n`));
    const accepted = await resumed(dir, { acceptChanged: ["best-of-three/hand-back"] });
    model = accepted.model;
    const mark = model.earlierDefinitions.get(lineOf(model, "firing", "best-of-three/hand-back").digest)!;
    expect([mark.old, mark.new]).toEqual([n1, model.inForce.hyperedges["best-of-three/hand-back"]]);
    expect(accepted.result.outcome.output).toEqual(SUMMARY);
  });
});
