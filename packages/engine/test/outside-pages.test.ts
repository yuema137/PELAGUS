/**
 * Pages and trace of runs driven from outside, compared byte for byte with
 * the texts the design wrote by hand, from two frozen runs
 * (test/fixtures/open-v1: the design's session, and a run with a set field,
 * a recovery and second uses). The run is named by the design's own path, so
 * the texts wrap as written; only the recorded times are the fixtures'.
 */
import { spawnSync } from "node:child_process";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { traceJson, traceText } from "../src/provenance/format.js";
import { traceBack } from "../src/provenance/backward.js";
import { traceForward } from "../src/provenance/forward.js";
import { resolveTarget, TargetError } from "../src/provenance/targets.js";
import { readRunDirectory, type RunRead } from "../src/read-run.js";
import { attemptPage, firingPage, pageContext, renderPages, runPage } from "../src/view/mirrors/index.js";
import { ContentStore } from "../src/content/store.js";
import { fireIn, invokeIn, openOutside } from "../src/index.js";
import { removeTempDirs, tempDir } from "./fixtures.js";
import { rechain } from "./journal-fixtures.js";
import { study } from "./outside-fixtures.js";
import { cli, counting } from "./resume-fixtures.js";

afterAll(removeTempDirs);

const R = "/work/study/runs/2026-12-18T04-00-00-000Z-a1b2";
const SESSION = join(import.meta.dirname, "fixtures/open-v1/session");
const ROUNDS = join(import.meta.dirname, "fixtures/open-v1/rounds");
const read = (dir: string) => readRunDirectory(dir) as RunRead;
const ctx = (dir: string) => pageContext(read(dir), R);
const lines = (...text: string[]) => `${text.join("\n")}\n`;
const attemptAt = (dir: string, path: string, n = 0) => read(dir).model.invocations.get(path)![n]!;

/** A copy of a frozen run, its journal cut to `n` lines (or edited). */
function copyOf(dir: string, n?: number): string {
  const copy = tempDir("pelagus-open-pages-");
  cpSync(dir, copy, { recursive: true });
  if (n !== undefined) writeFileSync(join(copy, "journal.jsonl"), `${readFileSync(join(copy, "journal.jsonl"), "utf8").split("\n").slice(0, n).join("\n")}\n`);
  return copy;
}

const LEADING_FINISHED = [
  "**Leading limit.** sim-b failed: its output did not match its schema. The selection step,",
  "keep-most-precise, is set to continue when at least one of its 3 sources succeeds, so it chose",
  "among the other 2.",
];
const RESULT = [
  "**Result (the team's output).**",
  "",
  "| Field | Value |",
  "| --- | --- |",
  "| estimate | 4.925098 |",
  "| resolution | 1 |",
  "| seed | 3 |",
  "| text | Estimated value 4.925 ± 0.050, from the run with resolution 1 (seed 3). |",
  "| uncertainty | 0.049911 |",
  "",
  "Values are as recorded. Text fields are the node's own words; nothing checks them against the other",
  "values.",
];
const NOT_RECORDED = ["**Not recorded.** What the programs read besides their inputs; effects outside the run directory;", "why the caller chose these steps beyond its stated reasons."];

describe("the run page of a run driven from outside", () => {
  it("is the design's: driven from outside, who asked for each step and why, as stated", () => {
    expect(runPage(ctx(SESSION))).toBe(
      lines(
        "# best-of-three finished, driven from outside, with 1 of 4 steps failed",
        "",
        "Run the same toy measurement with three detector resolutions, keep the most precise result, and",
        "summarize it.",
        "",
        ...LEADING_FINISHED,
        "",
        ...RESULT,
        "",
        "**Driven from outside.** No scheduler of PELAGUS chose these steps; each was asked for by a caller,",
        "who said who it was. Who acted (as each stated it): person Ada, 9 steps. Reasons are the caller's",
        "own words; nothing checks them.",
        "",
        "| Line | Step | Asked for by | Stated reason | Outcome |",
        "| --- | --- | --- | --- | --- |",
        "| 1 | opened the run | person Ada | | opened |",
        "| 3 | hand-out, with the team's input supplied | person Ada | one study at three resolutions | handed on to sim-a, sim-b, sim-c |",
        "| 4 | sim-a | person Ada | | finished |",
        "| 6 | sim-b | person Ada | | failed: its output did not match its schema |",
        "| 8 | sim-c | person Ada | | finished |",
        "| 10 | keep-most-precise | person Ada | two of three succeeded; keep the most precise | handed on to summarize |",
        "| 11 | summarize | person Ada | | finished |",
        "| 13 | hand-back | person Ada | | handed on to the team's output |",
        "| 14 | ended the run | person Ada | summary delivered | finished |",
        "",
        "**Steps.** 4 node invocations: 3 finished, 1 failed (sim-b). 3 hand-offs, all handed on.",
        "",
        "**State.** finished. Started 2026-12-18 04:13:02.000 UTC, ended 04:13:03.360 UTC (recorded times).",
        "",
        ...NOT_RECORDED,
        "",
        "**Next.** [Why sim-b failed](records/0007-invocation-best-of-three.sim-b/mirror.md) ·",
        "[How the result was chosen](records/0010-firing-best-of-three.keep-most-precise/mirror.md) ·",
        "[The result's record](records/0014-invocation-best-of-three/record.json) ·",
        "`pelagus trace /work/study/runs/2026-12-18T04-00-00-000Z-a1b2 best-of-three` ·",
        "`pelagus verify /work/study/runs/2026-12-18T04-00-00-000Z-a1b2`",
      ),
    );
  });

  it("of a run that is idle says it is open, what each step stands at, and what can be asked for next", () => {
    expect(runPage(ctx(copyOf(SESSION, 9)))).toBe(
      lines(
        "# best-of-three is open, driven from outside",
        "",
        "Run the same toy measurement with three detector resolutions, keep the most precise result, and",
        "summarize it.",
        "",
        "**Leading limit.** sim-b failed: its output did not match its schema. The selection step,",
        "keep-most-precise, goes ahead when at least one of its 3 sources succeeded, so it can still choose",
        "among the other 2.",
        "",
        "**Driven from outside.** No scheduler of PELAGUS chose these steps; each was asked for by a caller,",
        "who said who it was. Who acted (as each stated it): person Ada, 5 steps. Reasons are the caller's",
        "own words; nothing checks them.",
        "",
        "| Line | Step | Asked for by | Stated reason | Outcome |",
        "| --- | --- | --- | --- | --- |",
        "| 1 | opened the run | person Ada | | opened |",
        "| 3 | hand-out, with the team's input supplied | person Ada | one study at three resolutions | handed on to sim-a, sim-b, sim-c |",
        "| 4 | sim-a | person Ada | | finished |",
        "| 6 | sim-b | person Ada | | failed: its output did not match its schema |",
        "| 8 | sim-c | person Ada | | finished |",
        "",
        "**State.** open: no command is working on it and it has not ended. Its records are complete up to",
        "2026-12-18 04:13:02.854 UTC.",
        "",
        "| Step | State |",
        "| --- | --- |",
        "| sim-a | finished; its output matched its schema |",
        "| sim-b | failed: its output did not match its schema |",
        "| sim-c | finished; its output matched its schema |",
        "| keep-most-precise | ready: all its sources have ended; not asked for yet |",
        "| summarize | not started |",
        "",
        ...NOT_RECORDED,
        "",
        "**Next.** `pelagus fire /work/study/runs/2026-12-18T04-00-00-000Z-a1b2 keep-most-precise` ·",
        "`pelagus status /work/study/runs/2026-12-18T04-00-00-000Z-a1b2` ·",
        '`pelagus end /work/study/runs/2026-12-18T04-00-00-000Z-a1b2 --failed "<why>"`',
      ),
    );
  });

  it("says who recovered a run after a command stopped, as stated, and that an actor stated nothing when it did not", () => {
    const resumed = "**Resumed.** Resumed by person Ada (stated) at 2026-12-18 04:13:05.845 UTC (journal line 9), after\na command stopped unexpectedly; no definition had changed.";
    expect(runPage(ctx(ROUNDS))).toContain(resumed);
    const copy = copyOf(ROUNDS);
    const unknown = ContentStore.create(copy).putJson({ format: "pelagus-actor/1", kind: "unknown", stated: {} }).digest;
    rechain(join(copy, "journal.jsonl"), (e) => (e[8]!.by = unknown));
    expect(runPage(ctx(copy))).toContain("**Resumed.** Resumed by a caller that did not state who it was at 2026-12-18 04:13:05.845 UTC");
  });

  it("cuts a long stated reason in its table, which the record keeps whole", () => {
    const copy = copyOf(SESSION);
    rechain(join(copy, "journal.jsonl"), (e) => (e[2]!.stated_reason = "r".repeat(150)));
    expect(runPage(ctx(copy))).toContain(`| 3 | hand-out, with the team's input supplied | person Ada | ${"r".repeat(119)}… | handed on to sim-a, sim-b, sim-c |`);
  });
});

describe("the pages of the steps of a run driven from outside", () => {
  it("the root's: opened by whom, given no input of its own", () => {
    expect(attemptPage(ctx(SESSION), attemptAt(SESSION, "best-of-three"))).toBe(
      lines(
        "# best-of-three finished, driven from outside, with 1 of 4 steps failed",
        "",
        "`best-of-three`, team `best-of-three`, attempt 1 of 1, opened by person Ada (stated). Run the same",
        "toy measurement with three detector resolutions, keep the most precise result, and summarize it.",
        "",
        ...LEADING_FINISHED,
        "",
        ...RESULT,
        "",
        "**What it was given.** No input of its own: its values arrived with each hand-off from the team's",
        "input (hand-out, journal line 3).",
        "",
        "**Steps.** 4 node invocations: 3 finished, 1 failed (sim-b). 3 hand-offs, all handed on.",
        "",
        "**State.** finished. Started 2026-12-18 04:13:02.001 UTC, ended 04:13:03.360 UTC (recorded times).",
        "",
        ...NOT_RECORDED,
        "",
        // The design wrote this on one line of 116 characters; the one wrap rule (99 columns, between actions) splits it.
        "**Next.** [The run](../../run.md) ·",
        "`pelagus trace /work/study/runs/2026-12-18T04-00-00-000Z-a1b2 best-of-three`",
      ),
    );
  });

  it("hand-out's: asked for by whom and why, the team's input supplied by whom", () => {
    const run = read(SESSION);
    const page = firingPage(pageContext(run, R), run.model.firings[0]!);
    expect(page.split("\n").slice(0, 8).join("\n")).toBe(
      [
        "# hand-out handed the team's input to sim-a, sim-b, sim-c",
        "",
        "`best-of-three/hand-out`, a hand-off from the team's input to sim-a, sim-b, sim-c, asked for by",
        "person Ada (stated reason: one study at three resolutions).",
        "",
        "| From | Arrived as | Admission |",
        "| --- | --- | --- |",
        "| the team's input | supplied by person Ada (stated) | admitted |",
      ].join("\n"),
    );
  });

  it("sim-a's after a field was set on its delivery: by the hand-off, with that field set by whom, and what the hand-off gave", () => {
    const page = attemptPage(ctx(ROUNDS), attemptAt(ROUNDS, "best-of-three/sim-a"));
    const start = page.indexOf("**What it was given**");
    expect(page.slice(start, page.indexOf("\n\n**What it produced.**"))).toBe(
      [
        "**What it was given** (by the hand-off hand-out, with samples set by person Ada; stated reason:",
        "first look with more events):",
        "",
        "| Field | Value | Meaning |",
        "| --- | --- | --- |",
        "| resolution | 2 | Detector resolution: standard deviation of the smearing. |",
        "| samples | 800 (set by person Ada; the hand-off gave 400) | |",
        "| seed | 1 | Random seed, for reproducibility. |",
        "| truth | 5 | |",
      ].join("\n"),
    );
  });

  it("no page says undefined, says a supplied value was given, or names the operator for a caller who stated a name", () => {
    for (const dir of [SESSION, ROUNDS]) {
      const { run, records } = renderPages(ctx(dir));
      for (const page of [run, ...records.values()]) {
        expect(page).not.toContain("undefined");
        expect(page).not.toContain("| the team's input | given |");
        expect(page).not.toContain("by the operator");
      }
    }
  });
});

describe("trace of a run driven from outside", () => {
  it("follows the team's input to the caller who supplied it, recorded, who stated", () => {
    const model = read(SESSION).model;
    const text = traceText(traceBack(model, resolveTarget(model, "best-of-three", {})));
    const start = text.indexOf("      │        │  └─ delivered by the hand-off hand-out");
    // The evidence of the last line is at column 69, as the column rule places every evidence that fits.
    expect(text.slice(start).split("\n").slice(0, 4)).toEqual([
      "      │        │  └─ delivered by the hand-off hand-out  handed on   recorded (line 3)",
      "      │        │     /resolution = 1, /seed = 3         derived: added for sim-c by the hand-off's definition (replicate with)",
      "      │        │     /samples = 400, /truth = 5         derived: the team's input, copied by replicate (line 3)",
      "      │        │     └─ the team's input, supplied by person Ada     recorded (line 3); who: stated",
    ]);
    const json = traceJson(traceBack(model, resolveTarget(model, "best-of-three", {})), model, { kind: "run" }) as { steps: { relation: string; to: { line?: number }; evidence: string; note?: string }[] };
    expect(json.steps.filter((s) => s.relation === "supplied-by")).toEqual([{ from: "best-of-three/hand-out", relation: "supplied-by", to: { entry: model.firings[0]!.digest, line: 3 }, evidence: "recorded", note: "who: stated" }]);
  });

  it("names a field a caller set, recorded, who stated; the other fields follow the delivery", () => {
    const model = read(ROUNDS).model;
    const text = traceText(traceBack(model, resolveTarget(model, "best-of-three/sim-a", {})));
    expect(text.split("\n").slice(2, 5)).toEqual([
      "best-of-three/sim-a  output                             finished     recorded (line 5)",
      "├─ its input                                                         recorded (line 4)",
      "│  /samples = 800, set by person Ada                    recorded (line 4); who: stated",
    ]);
  });

  it("says a second use took a delivery: hand-out@2's page and its forward trace name sim-a@2", () => {
    const model = read(ROUNDS).model;
    const target = resolveTarget(model, "best-of-three/hand-out@2", {});
    if (target.kind !== "firing") throw new Error("hand-out@2 is not a firing");
    const page = firingPage(ctx(ROUNDS), target.firing);
    expect(page).toContain(lines("**Delivered.** sim-a received its input. sim-b and sim-c have not started on it."));
    expect(page).toContain(
      lines(
        `**Next.** \`pelagus show ${R} best-of-three/sim-a@2\` ·`,
        `\`pelagus trace ${R} best-of-three/sim-a@2\` ·`,
        "[The record](record.json) (journal line 13)",
      ),
    );
    expect(traceText(traceForward(model, target))).toBe(
      lines(
        "What was built on the hand-off hand-out@2 at journal line 13?",
        "",
        "best-of-three/hand-out@2  firing                        handed on    recorded (line 13)",
        "└─ best-of-three/sim-a@2  input, then its output        finished     recorded (line 15)",
      ),
    );
  });

  it("takes @n targets whole, and says what @n means when one names nothing", () => {
    const model = read(ROUNDS).model;
    const second = resolveTarget(model, "best-of-three/sim-a@2", { attempt: 1 });
    expect(second.kind === "attempt" && [second.attempt.path, second.attempt.started.line]).toEqual(["best-of-three/sim-a@2", 14]);
    const firing = resolveTarget(model, "best-of-three/hand-out@2", {});
    expect(firing.kind === "firing" && firing.firing.line).toBe(13);
    expect(() => resolveTarget(model, "best-of-three/sim-a@9", {})).toThrow(
      new TargetError(
        "no invocation or hand-off best-of-three/sim-a@9 in this run; nearest: best-of-three/sim-a, best-of-three/sim-a@2; @n marks the n-th use of a step in a run driven from outside, # an attempt of a team: to see an earlier attempt of a node, give its path and --attempt <n>",
      ),
    );
  });
});

describe("an input supplied by a script to an instance no hand-off feeds (real programs)", () => {
  it("says the engine hashed the script's file, and that it asked is only stated", async () => {
    counting();
    const script = join(tempDir("pelagus-script-"), "orchestrate.py");
    writeFileSync(script, "print('orchestrate')\n");
    const actor = { kind: "program", program: script };
    const run = (await openOutside(study(), { runsDir: tempDir("pelagus-runs-"), actor })).run;
    await invokeIn(run, "pick", { actor, input: { samples: 400, truth: 5 }, reason: "let the local team pick" });
    // sha256 of "print('orchestrate')\n", computed with sha256sum: 64dfe26b…5549.
    expect(attemptPage(pageContext(read(run), R), attemptAt(run, "study/pick"))).toContain(
      [
        "**What it was given** (supplied by script orchestrate.py, sha256:64df…5549 (the engine hashed the",
        "file; that this script asked for it is stated; stated reason: let the local team pick); no hand-off",
        "delivered it):",
      ].join("\n"),
    );
  });
});

describe("the commands a page of a run driven from outside prints", () => {
  it("that read a run work when pasted, from another directory", () => {
    for (const fixture of [SESSION, ROUNDS]) {
      const dir = copyOf(fixture);
      const { run, records } = renderPages(pageContext(read(dir), dir));
      const commands = [...new Set([run, ...records.values()].flatMap((page) => [...page.matchAll(/`pelagus ((?:show|trace|verify) [^`]+)`/g)].map((m) => m[1]!)))];
      expect(commands.length).toBeGreaterThan(3);
      for (const command of commands) {
        const ran = spawnSync("node", [cli, ...command.split(" ")], { cwd: tempDir("pelagus-elsewhere-"), encoding: "utf8" });
        expect([command, ran.status, ran.stderr]).toEqual([command, 0, ""]);
      }
    }
  });
});

describe("a run page with several deliveries waiting for one node, and a caller that stated nothing (real programs)", () => {
  it("offers one invoke per waiting delivery, counts them in the state table, and says not every caller said who it was", async () => {
    counting();
    const ada = { actor: { kind: "person", name: "Ada" } };
    const run = (await openOutside(join(import.meta.dirname, "../../../examples/best-of-three/team.yaml"), { runsDir: tempDir("pelagus-runs-"), ...ada })).run;
    await fireIn(run, "hand-out", { ...ada, input: { samples: 400, truth: 5 } });
    await fireIn(run, "hand-out", { input: { samples: 800, truth: 5 } });
    await invokeIn(run, "sim-a", { ...ada, delivery: "3" });
    await invokeIn(run, "sim-b", { ...ada, delivery: "3" });
    await fireIn(run, "keep-most-precise", { ...ada, without: ["sim-c"] });
    const page = runPage(pageContext(read(run), R));
    expect(page).toContain(
      lines(
        "**Leading limit.** sim-b failed: its output did not match its schema. The selection step,",
        "keep-most-precise, is set to continue when at least one of its 3 sources succeeds, so it chose",
        "among the other one.",
        "",
        "**Driven from outside.** No scheduler of PELAGUS chose these steps; each was asked for by a caller;",
        "not every caller said who it was. Who acted (as each stated it): person Ada, 5 steps; not stated, 1",
        "step. Reasons are the caller's own words; nothing checks them.",
        "",
        "| Line | Step | Asked for by | Stated reason | Outcome |",
        "| --- | --- | --- | --- | --- |",
        "| 1 | opened the run | person Ada | | opened |",
        "| 3 | hand-out, with the team's input supplied | person Ada | | handed on to sim-a, sim-b, sim-c |",
        "| 4 | hand-out@2, with the team's input supplied | not stated | | handed on to sim-a, sim-b, sim-c |",
        "| 5 | sim-a | person Ada | | finished |",
        "| 7 | sim-b | person Ada | | failed: its output did not match its schema |",
        "| 9 | keep-most-precise | person Ada | | handed on to summarize |",
      ),
    );
    expect(page).toContain(
      lines(
        "| Step | State |",
        "| --- | --- |",
        "| sim-a | finished; its output matched its schema; another delivery waits for it |",
        "| sim-b | failed: its output did not match its schema; another delivery waits for it |",
        "| sim-c | not started; 2 deliveries wait for it |",
        "| keep-most-precise | handed on |",
        "| summarize | not started (its input was handed to it) |",
      ),
    );
    expect(page).toContain(
      lines(
        `**Next.** \`pelagus invoke ${R} sim-c --delivery 3\` ·`,
        `\`pelagus invoke ${R} sim-c --delivery 4\` ·`,
        `\`pelagus invoke ${R} sim-a\` ·`,
        `\`pelagus invoke ${R} sim-b\` ·`,
      ),
    );
    // The command the page offers works when pasted (with the run's own directory).
    const offered = await invokeIn(run, "sim-c", { ...ada, delivery: "4" });
    expect([offered.invocation?.state, offered.invocation?.input_from]).toEqual(["succeeded", { firing: "best-of-three/hand-out@2", line: 4, set: {} }]);
  });
});
