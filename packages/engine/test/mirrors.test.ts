/**
 * Pages, compared byte for byte with texts written by hand from the frozen
 * journals (test/fixtures/journal-v1, resumed-v1) and from hand-built
 * journals whose inputs these tests write. Commands name the run `<run>`,
 * as the texts in the design do.
 */
import { CanonicalCombine, CanonicalDistribute, CanonicalSelect } from "@pelagus/spec";
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { releaseLock, takeLock } from "../src/journal/lock.js";
import { readRunDirectory, type RunRead } from "../src/read-run.js";
import { firingPage, pageContext, renderPages } from "../src/view/mirrors/index.js";
import { stepsSentence } from "../src/view/mirrors/steps.js";
import { traceText } from "../src/provenance/format.js";
import { resolveTarget } from "../src/provenance/targets.js";
import { traceForward } from "../src/provenance/forward.js";
import { COMBINE, DISTRIBUTE, ruleRows, SELECT } from "../src/view/mirrors/firing-sentences.js";
import type { CanonicalHyperedge } from "@pelagus/spec";
import type { Unplaced } from "../src/journal/writer.js";
import { removeTempDirs } from "./fixtures.js";
import { ctrlC, edge, exampleCut, exampleDigest, fields, FIXTURE, handBackRunAgain, hyperedgeDoc, leafNode, nested, pair, RESUMED, retried, simAChanged, singleNode, teamNodeDocs } from "./inspect-fixtures.js";
import { AT, ended, example, failure, id, journalDir, runStarted, started } from "./journal-fixtures.js";

afterAll(removeTempDirs);

/** A run read the way the view reads it, and its pages with the run named `<run>`. */
const read = (dir: string) => readRunDirectory(dir) as RunRead;
const pages = (dir: string) => renderPages(pageContext(read(dir), "<run>"));
const firingAt = (dir: string, line: number) => {
  const run = read(dir);
  return firingPage(pageContext(run, "<run>"), run.model.firings.find((f) => f.line === line)!);
};
const lines = (...text: string[]) => `${text.join("\n")}\n`;

const RULE_HEADER = ["**Rule.**", "", "| Stage | Setting | What it does |", "| --- | --- | --- |"];
const ADMIT_ANY = "| admit | `require: any` | goes ahead when at least one source succeeded |";
const RANK = (order: "min" | "max") => `| combine | \`rank: uncertainty\`, \`order: ${order}\` | orders the accepted results by uncertainty, ${order === "min" ? "smaller" : "larger"} first |`;
const TOP_1 = "| select | `top-k`, `k: 1` | keeps the first 1 of that order |";
const SINGLE = "| distribute | `single` | hands the one result to the one receiver |";
const PASS = "| combine | `pass` | passes each accepted result on as it is |";
const ALL = "| select | `all` | keeps every result |";
const ADMIT_ALL = "| admit | `require: all` | goes ahead when every source succeeded |";
const FROM_SIMS = "`best-of-three/keep-most-precise`, a hand-off from sim-a, sim-b, sim-c to summarize.";
const SIM_B_ABSENT = "| sim-b | failed: its output did not match its schema | absent: its source failed | not ranked | not chosen |";

describe("the firing sentence table", () => {
  const kinds = (union: unknown) => (union as { anyOf: { properties: { kind: { const: string } } }[] }).anyOf.map((m) => m.properties.kind.const).sort();

  it("has an entry for every canonical kind", () => {
    expect(Object.keys(COMBINE).sort()).toEqual(kinds(CanonicalCombine));
    expect(Object.keys(SELECT).sort()).toEqual(kinds(CanonicalSelect));
    expect(Object.keys(DISTRIBUTE).sort()).toEqual(kinds(CanonicalDistribute));
  });

  it("says what each setting does, in plain words", () => {
    const rule = (stages: Parameters<typeof edge>[3]) => ruleRows(edge("h", ["a", "b"], ["c", "d"], stages)).map((r) => `${r[0]}: ${r[2]}`);
    expect(rule({ require: 2, combine: { kind: "collect" }, select: { kind: "first" }, distribute: { kind: "per-item", on_short: "skip" } })).toEqual([
      "admit: goes ahead when at least 2 sources succeeded",
      "combine: gathers every accepted result into one list",
      "select: keeps the first result",
      "distribute: hands each result to its own receiver; a receiver left without one is not run",
    ]);
    const program = { kind: "program" as const, command: ["python3", "x.py"], sources: [], wall_seconds: 60 };
    expect(rule({ select: program, distribute: program }).slice(2)).toEqual(["select: a program of the team's own chooses which results to keep", "distribute: a program of the team's own decides what each receiver gets"]);
  });
});

describe("the firing page", () => {
  it("of keep-most-precise in the example", () => {
    expect(firingAt(FIXTURE, 10)).toBe(
      lines(
        "# keep-most-precise handed sim-c's result to summarize",
        "",
        FROM_SIMS,
        "",
        "**Leading limit.** 1 of 3 results did not arrive: sim-b failed (its output did not match its",
        "schema). The choice was made among 2.",
        "",
        "**Decision.** Ranked by uncertainty, smaller first; kept 1. sim-c was chosen, with uncertainty",
        "0.049911.",
        "",
        "| From | Arrived as | Admission | Rank | Outcome |",
        "| --- | --- | --- | --- | --- |",
        "| sim-a | finished | admitted | 2nd (uncertainty 0.094547) | not chosen |",
        SIM_B_ABSENT,
        "| sim-c | finished | admitted | 1st (uncertainty 0.049911) | chosen |",
        "",
        "**Delivered.** summarize received its input.",
        "",
        ...RULE_HEADER,
        ADMIT_ANY,
        RANK("min"),
        TOP_1,
        SINGLE,
        "",
        "**State.** handed on. Recorded at 2026-12-17 00:22:35.740 UTC.",
        "",
        "**Next.** `pelagus show <run> best-of-three/summarize` ·",
        "`pelagus trace <run> best-of-three/summarize` · [The record](record.json) (journal line 10)",
      ),
    );
  });

  it("of hand-out in the example, with what each head received", () => {
    expect(firingAt(FIXTURE, 3)).toBe(
      lines(
        "# hand-out handed the team's input to sim-a, sim-b, sim-c",
        "",
        "`best-of-three/hand-out`, a hand-off from the team's input to sim-a, sim-b, sim-c.",
        "",
        "| From | Arrived as | Admission |",
        "| --- | --- | --- |",
        "| the team's input | given | admitted |",
        "",
        "**What each received.**",
        "",
        "| To | Value |",
        "| --- | --- |",
        '| sim-a | {"resolution":2,"samples":400,"seed":1,"truth":5} |',
        '| sim-b | {"inject_fault":true,"resolution":0.5,"samples":400,"seed":2,"truth":5} |',
        '| sim-c | {"resolution":1,"samples":400,"seed":3,"truth":5} |',
        "",
        "**Delivered.** sim-a, sim-b and sim-c each received their input.",
        "",
        ...RULE_HEADER,
        ADMIT_ALL,
        PASS,
        ALL,
        '| distribute | `replicate`, `with` sim-a: `{"resolution":2,"seed":1}`, sim-b: `{"inject_fault":true,"resolution":0.5,"seed":2}`, sim-c: `{"resolution":1,"seed":3}` | hands the same result to every receiver, adding each receiver\'s own settings |',
        "",
        "**State.** handed on. Recorded at 2026-12-17 00:22:35.282 UTC.",
        "",
        "**Next.** `pelagus show <run> best-of-three/sim-a` · `pelagus show <run> best-of-three/sim-b` ·",
        "`pelagus show <run> best-of-three/sim-c` · `pelagus trace <run> best-of-three/sim-a` ·",
        "[The record](record.json) (journal line 3)",
      ),
    );
  });

  it("of hand-back in the example", () => {
    expect(firingAt(FIXTURE, 13)).toBe(
      lines(
        "# hand-back handed summarize's result to the team's output",
        "",
        "`best-of-three/hand-back`, a hand-off from summarize to the team's output.",
        "",
        "| From | Arrived as | Admission |",
        "| --- | --- | --- |",
        "| summarize | finished | admitted |",
        "",
        "**Delivered.** It reached the team's output.",
        "",
        ...RULE_HEADER,
        "| admit | `require: all`, `accepts: heads` | goes ahead when every source succeeded; checks each result against what the receivers accept |",
        PASS,
        ALL,
        SINGLE,
        "",
        "**State.** handed on. Recorded at 2026-12-17 00:22:35.877 UTC.",
        "",
        "**Next.** `pelagus show <run> best-of-three` · `pelagus trace <run> best-of-three` ·",
        "[The record](record.json) (journal line 13)",
      ),
    );
  });

  it("of a hand-off that did not take place because a required source crashed", () => {
    expect(firingAt(pair().dir, 9)).toBe(
      lines(
        "# join did not take place: a failed",
        "",
        "`pair/join`, a hand-off from a, b to c.",
        "",
        "**Leading limit.** It needs all of its 2 sources; a failed: the program stopped with an error (the",
        'step\'s own fault): "the program exited with code 1: boom".',
        "",
        "| From | Arrived as |",
        "| --- | --- |",
        "| a | failed: the program stopped with an error |",
        "| b | finished |",
        "",
        "**Delivered.** c was not run: a failed earlier.",
        "",
        ...RULE_HEADER,
        ADMIT_ALL,
        "| combine | `map`: left ← a, right ← b | builds one result, each field taken from the named source |",
        ALL,
        SINGLE,
        "",
        "**State.** did not take place. Recorded at 2026-12-16 00:00:00.000 UTC.",
        "",
        "**Next.** `pelagus show <run> pair/a` · [The record](record.json) (journal line 9)",
      ),
    );
  });

  it("of a hand-off a resume ran again after its definition changed (line 10), and of its new firing (line 12)", () => {
    const table = (a: string, c: string) => ["| From | Arrived as | Admission | Rank | Outcome |", "| --- | --- | --- | --- | --- |", a, SIM_B_ABSENT, c];
    expect(firingAt(RESUMED("rerun"), 10)).toBe(
      lines(
        "# keep-most-precise (journal line 10) no longer counts: it was run again",
        "",
        FROM_SIMS,
        "",
        "**Leading limit.** It no longer counts: it was excluded when the operator resumed at journal line",
        "11 and ran it again, because its definition had changed; it was made again at journal line 12. 1 of",
        "3 results did not arrive: sim-b failed (its output did not match its schema). The choice was made",
        "among 2.",
        "",
        "**What it decided before it was run again.** Ranked by uncertainty, smaller first; kept 1. sim-c",
        "was chosen, with uncertainty 0.049911.",
        "",
        ...table("| sim-a | finished | admitted | 2nd (uncertainty 0.094547) | not chosen |", "| sim-c | finished | admitted | 1st (uncertainty 0.049911) | chosen |"),
        "",
        "**Delivered.** Its delivery to summarize was never taken up.",
        "",
        ...RULE_HEADER,
        ADMIT_ANY,
        RANK("min"),
        TOP_1,
        SINGLE,
        "",
        "**State.** handed on; it no longer counts. Recorded at 2026-12-18 00:43:42.363 UTC.",
        "",
        "**Other firings at this path.**",
        "- journal line 12: handed on. `pelagus show <run> best-of-three/keep-most-precise --line 12`",
        "",
        "**Next.** `pelagus show <run> best-of-three/keep-most-precise` ·",
        "`pelagus trace <run> best-of-three/keep-most-precise --line 10 --forward` ·",
        "[The record](record.json) (journal line 10)",
      ),
    );
    expect(firingAt(RESUMED("rerun"), 12)).toBe(
      lines(
        "# keep-most-precise handed sim-a's result to summarize",
        "",
        FROM_SIMS,
        "",
        "**Leading limit.** 1 of 3 results did not arrive: sim-b failed (its output did not match its",
        "schema). The choice was made among 2.",
        "",
        "**Decision.** Ranked by uncertainty, larger first; kept 1. sim-a was chosen, with uncertainty",
        "0.094547.",
        "",
        ...table("| sim-a | finished | admitted | 1st (uncertainty 0.094547) | chosen |", "| sim-c | finished | admitted | 2nd (uncertainty 0.049911) | not chosen |"),
        "",
        "**Delivered.** summarize received its input.",
        "",
        ...RULE_HEADER,
        ADMIT_ANY,
        RANK("max"),
        TOP_1,
        SINGLE,
        "",
        "**State.** handed on. Recorded at 2026-12-18 00:44:06.023 UTC.",
        "",
        "**Other firings at this path.**",
        "- journal line 10: handed on; it no longer counts.",
        "  `pelagus show <run> best-of-three/keep-most-precise --line 10`",
        "",
        "**Next.** `pelagus show <run> best-of-three/summarize` ·",
        "`pelagus trace <run> best-of-three/summarize` · [The record](record.json) (journal line 12)",
      ),
    );
  });

  it("of a hand-off kept under a definition the operator accepted: the rule then and now come first", () => {
    const page = firingAt(RESUMED("accept"), 10);
    expect(page.split("\n").slice(0, 10).join("\n")).toBe(
      [
        "# keep-most-precise handed sim-c's result to summarize",
        "",
        FROM_SIMS,
        "",
        "**Leading limit.** It ran under the rule in force then: ranked by uncertainty, smaller first, kept",
        "1. The definition now says: ranked by uncertainty, larger first, kept 1. When resuming at journal",
        "line 11, the operator accepted keeping its choice. 1 of 3 results did not arrive: sim-b failed (its",
        "output did not match its schema). The choice was made among 2.",
        "",
        "**Decision.** Ranked by uncertainty, smaller first; kept 1. sim-c was chosen, with uncertainty",
      ].join("\n"),
    );
    expect(page).toContain(RANK("min"));
  });
});

/** A run of team t with one firing of hyperedge h (its document stored unless `definition` is undefined), at line 3. */
function oneFiring(definition: CanonicalHyperedge | undefined, firing: object): string {
  const j = journalDir();
  const team = teamNodeDocs(j.store, {}, {}, { a: 1, b: 1, c: 1 }, ["h"]);
  const hyperedge = definition ? hyperedgeDoc(j.store, definition) : `sha256:${"e".repeat(64)}`;
  j.append(runStarted({ nodes: { t: team.node }, hyperedges: { "t/h": hyperedge }, teams: { t: team.own } }));
  const parent = j.append(started({ path: "t", node: team.node }));
  j.append({ kind: "firing", at: AT, started_at: AT, id: id(3), path: "t/h", parent, hyperedge, programs: [], ...firing } as unknown as Unplaced);
  return firingAt(j.dir, 3);
}

describe("the firing page beyond the example", () => {
  const item = (index: number, instance: string, value: unknown) => ({ index, instance, optional: false, state: "succeeded", value });
  const admitted = (item: number) => ({ item, admission: "admissible", reasons: [] });
  const STATE = (words: string) => `**State.** ${words}. Recorded at 2026-12-16 00:00:00.000 UTC.`;

  it("when nothing was admitted", () => {
    const firing = { items: [item(0, "a", { u: -1 })], admissions: [{ item: 0, admission: "rejected", reasons: ["u must be at least 0"] }], deliveries: [{ head: "b", status: "skipped", reason: "nothing admissible" }], outcome: "rejected" };
    expect(oneFiring(edge("h", ["a"], ["b"]), firing)).toBe(
      lines(
        "# h handed nothing on: nothing was admissible",
        "",
        "`t/h`, a hand-off from a to b.",
        "",
        "**Leading limit.** a was refused at the hand-off: u must be at least 0.",
        "",
        "| From | Arrived as | Admission |",
        "| --- | --- | --- |",
        "| a | finished | refused at the hand-off: u must be at least 0 |",
        "",
        "**Delivered.** b was not run: nothing was handed on.",
        "",
        ...RULE_HEADER,
        ADMIT_ALL,
        PASS,
        ALL,
        SINGLE,
        "",
        STATE("nothing could be handed on"),
        "",
        "**Next.** [The record](record.json) (journal line 3)",
      ),
    );
  });

  it("when its combine program failed", () => {
    const program = { kind: "program" as const, command: ["python3", "combine.py"], sources: [], wall_seconds: 60 };
    const firing = { items: [item(0, "a", { u: 1 })], admissions: [admitted(0)], deliveries: [{ head: "b", status: "blocked", reason: "x" }], outcome: "failed", reason: "the combine program exited with code 1: bad" };
    expect(oneFiring(edge("h", ["a"], ["b"], { combine: program }), firing)).toBe(
      lines(
        "# h failed: the combine program exited with code 1: bad",
        "",
        "`t/h`, a hand-off from a to b.",
        "",
        "| From | Arrived as | Admission |",
        "| --- | --- | --- |",
        "| a | finished | admitted |",
        "",
        "**Delivered.** b was not run: the hand-off failed.",
        "",
        ...RULE_HEADER,
        ADMIT_ALL,
        "| combine | `program`: `python3 combine.py` | a program of the team's own makes the results from the accepted ones |",
        ALL,
        SINGLE,
        "",
        STATE("the hand-off itself failed"),
        "",
        "**Next.** [The record](record.json) (journal line 3)",
      ),
    );
  });

  it("of a delivered map whose head has not started, and with its definition missing from the store", () => {
    const value = { left: { v: 1 }, right: { v: 2 } };
    const firing = {
      items: [item(0, "a", { v: 1 }), item(1, "b", { v: 2 })],
      admissions: [admitted(0), admitted(1)],
      combine: { units: [{ sources: [0, 1], value }] },
      selection: [0],
      deliveries: [{ head: "c", status: "delivered", value }],
      outcome: "delivered",
    };
    const map = edge("h", ["a", "b"], ["c"], { combine: { kind: "map", fields: { left: { tail: 0 }, right: { tail: 1, path: "v" } } } });
    const head = ["`t/h`, a hand-off from a, b to c.", "", "| From | Arrived as | Admission |", "| --- | --- | --- |", "| a | finished | admitted |", "| b | finished | admitted |", "", "**Delivered.** c has not started on it."];
    expect(oneFiring(map, firing)).toBe(
      lines(
        "# h handed the results of a and b to c",
        "",
        ...head,
        "",
        ...RULE_HEADER,
        ADMIT_ALL,
        "| combine | `map`: left ← a, right ← b.v | builds one result, each field taken from the named source |",
        ALL,
        SINGLE,
        "",
        STATE("handed on"),
        "",
        "**Next.** [The record](record.json) (journal line 3)",
      ),
    );
    expect(oneFiring(undefined, firing)).toBe(
      lines("# h handed the results of a and b to c", "", ...head.slice(0, 2), "Its definition is not in the run's store, so its rule cannot be shown.", "", ...head.slice(2), "", STATE("handed on"), "", "**Next.** [The record](record.json) (journal line 3)"),
    );
  });
});

const NOT_RECORDED_RUN = "**Not recorded.** What the programs read besides their inputs; effects outside the run directory.";
const PURPOSE = ["Run the same toy measurement with three detector resolutions, keep the most precise result, and", "summarize it."];
const SIM_B_GIVEN = [
  "**What it was given** (by the hand-off hand-out):",
  "",
  "| Field | Value | Meaning |",
  "| --- | --- | --- |",
  "| inject fault | true | Demonstration only: omit a required output field. |",
  "| resolution | 0.5 | Detector resolution: standard deviation of the smearing. |",
  "| samples | 400 | |",
  "| seed | 2 | Random seed, for reproducibility. |",
  "| truth | 5 | |",
];
const SUMMARY = [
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
const ABSORBED = [
  "**Leading limit.** sim-b failed: its output did not match its schema. The selection step,",
  "keep-most-precise, is set to continue when at least one of its 3 sources succeeds, so it chose",
  "among the other 2.",
];

describe("the run page and the pages of attempts, in the example", () => {
  it("of the run", () => {
    expect(pages(FIXTURE).run).toBe(
      lines(
        "# best-of-three finished, with 1 of 4 steps failed",
        "",
        ...PURPOSE,
        "",
        ...ABSORBED,
        "",
        ...SUMMARY,
        "",
        "**Steps.** 4 node invocations: 3 finished, 1 failed (sim-b). 3 hand-offs, all handed on.",
        "",
        "**State.** finished. Started 2026-12-17 00:22:35.263 UTC, ended 00:22:35.879 UTC (recorded times).",
        "",
        NOT_RECORDED_RUN,
        "",
        "**Next.** [Why sim-b failed](records/0007-invocation-best-of-three.sim-b/mirror.md) ·",
        "[How the result was chosen](records/0010-firing-best-of-three.keep-most-precise/mirror.md) ·",
        "[The result's record](records/0014-invocation-best-of-three/record.json) ·",
        "`pelagus trace <run> best-of-three` · `pelagus verify <run>`",
      ),
    );
  });

  it("of sim-b", () => {
    expect(pages(FIXTURE).records.get("0007-invocation-best-of-three.sim-b")).toBe(
      lines(
        "# sim-b failed: its output did not match its schema",
        "",
        "`best-of-three/sim-b`, node `simulate`, attempt 1 of 1. Draw toy events around a true value with a",
        "given resolution and estimate that value.",
        "",
        "**What happened.** failed: its output did not match its schema (the step's own fault). Exit code 0:",
        "the program ran to its end; its output was refused because the required field `uncertainty` is",
        "missing.",
        "",
        "**What came of it.** keep-most-precise counted it as absent (its source failed) and went ahead",
        "without it. Nothing was built on sim-b's work.",
        "",
        ...SIM_B_GIVEN,
        "",
        "**What it produced.** No output was accepted. Its attachments were kept: file",
        "[events.csv](files/events.csv) (3975 bytes), stored.",
        "",
        "**Logs.** Nothing was printed.",
        "",
        "**State.** Started 2026-12-17 00:22:35.445 UTC, ended 00:22:35.594 UTC (recorded times).",
        "",
        "**Not recorded.** What simulate.py read besides its input; effects outside the run directory.",
        "",
        "**Next.** `pelagus trace <run> best-of-three/sim-b --forward` ·",
        "[The record](record.json) (journal line 7)",
      ),
    );
  });

  it("of sim-a, which was ranked and not chosen, and of summarize, whose output was handed back", () => {
    const all = pages(FIXTURE).records;
    expect(all.get("0005-invocation-best-of-three.sim-a")).toContain(
      ["**What came of it.** keep-most-precise admitted it but chose sim-c. Nothing was built on sim-a's", "work."].join("\n"),
    );
    expect(all.get("0012-invocation-best-of-three.summarize")).toContain("**What came of it.** hand-back handed it on to the team's output.\n");
    expect(all.get("0012-invocation-best-of-three.summarize")).toContain("**What it was given** (by the hand-off keep-most-precise):\n");
  });
});

describe("pages of runs that were resumed", () => {
  it("killed while sim-b ran, then resumed: the run page", () => {
    expect(pages(RESUMED("crash")).run).toBe(
      lines(
        "# best-of-three finished, with 1 of 4 steps failed",
        "",
        ...PURPOSE,
        "",
        ...ABSORBED,
        "",
        ...SUMMARY,
        "",
        "**Steps.** 4 node invocations: 3 finished, 1 failed (sim-b, on its second attempt; the first was",
        "found unfinished after the engine stopped unexpectedly and does not count). 3 hand-offs, all handed",
        "on.",
        "",
        "**Resumed.** Resumed by the operator at 2026-12-18 00:44:26.231 UTC (journal line 7); no definition",
        "had changed.",
        "",
        "**State.** finished. Started 2026-12-18 00:44:22.793 UTC, ended 00:44:26.699 UTC (recorded times).",
        "",
        NOT_RECORDED_RUN,
        "",
        "**Next.** [Why sim-b failed](records/0010-invocation-best-of-three.sim-b/mirror.md) ·",
        "[How the result was chosen](records/0013-firing-best-of-three.keep-most-precise/mirror.md) ·",
        "[The result's record](records/0017-invocation-best-of-three/record.json) ·",
        "`pelagus trace <run> best-of-three` · `pelagus verify <run>`",
      ),
    );
  });

  it("killed while sim-b ran, then resumed: sim-b's last attempt and its first", () => {
    const all = pages(RESUMED("crash")).records;
    expect(all.get("0010-invocation-best-of-three.sim-b")!.split("\n").slice(0, 16).join("\n")).toBe(
      [
        "# sim-b failed: its output did not match its schema",
        "",
        "`best-of-three/sim-b`, node `simulate`, attempt 2. It may use 1 attempt; attempt 1 does not count,",
        "because it was found unfinished after the engine stopped unexpectedly. Draw toy events around a",
        "true value with a given resolution and estimate that value.",
        "",
        "**What happened.** failed: its output did not match its schema (the step's own fault). Exit code 0:",
        "the program ran to its end; its output was refused because the required field `uncertainty` is",
        "missing.",
        "",
        "**Earlier attempts.**",
        "- attempt 1: found unfinished after the engine stopped unexpectedly; it may have run to completion.",
        "  Its process group had ended. `pelagus show <run> best-of-three/sim-b --attempt 1`",
        "",
        "**What came of it.** keep-most-precise counted it as absent (its source failed) and went ahead",
        "without it. Nothing was built on sim-b's work.",
      ].join("\n"),
    );
    expect(all.get("0008-invocation-best-of-three.sim-b")).toBe(
      lines(
        "# sim-b attempt 1 was found unfinished after a crash",
        "",
        "`best-of-three/sim-b`, node `simulate`, attempt 1 of 1. Draw toy events around a true value with a",
        "given resolution and estimate that value.",
        "",
        "**Leading limit.** It was found unfinished after the engine stopped unexpectedly. Anything it did",
        "outside the run directory may have happened.",
        "",
        "**What happened.** found unfinished after the engine stopped unexpectedly; it may have run to",
        "completion. Its process group had ended.",
        "",
        "**Later attempts.**",
        "- attempt 2: failed: its output did not match its schema (the step's own fault). Exit code 0: the",
        "  program ran to its end; its output was refused because the required field `uncertainty` is",
        "  missing. `pelagus show <run> best-of-three/sim-b --attempt 2`",
        "",
        ...SIM_B_GIVEN,
        "",
        "**What it produced.** No output was recorded.",
        "",
        "**Logs.** Nothing was printed.",
        "",
        "**State.** Started 2026-12-18 00:44:22.963 UTC, ended 00:44:26.255 UTC (recorded times).",
        "",
        "**Not recorded.** What simulate.py read besides its input; effects outside the run directory.",
        "",
        "**Next.** `pelagus show <run> best-of-three/sim-b` · [The record](record.json) (journal line 8)",
      ),
    );
  });

  it("run again after an edit, and kept after an edit: the lines that say so", () => {
    const all = pages(RESUMED("rerun"));
    expect(all.records.get("0009-invocation-best-of-three.sim-c")).toContain(
      "**What came of it.** keep-most-precise admitted it but chose sim-a. Nothing was built on sim-c's\nwork.\n",
    );
    const rerun = all.run;
    expect(rerun).toContain(
      ["**Steps.** 4 node invocations: 3 finished, 1 failed (sim-b). 3 hand-offs, all handed on; 1 earlier", "hand-off no longer counts (run again)."].join("\n"),
    );
    expect(rerun).toContain(
      ["**Resumed.** Resumed by the operator at 2026-12-18 00:44:05.973 UTC (journal line 11), running", "again what depended on a changed definition: best-of-three/keep-most-precise."].join("\n"),
    );
    const accept = pages(RESUMED("accept")).run;
    expect(accept).toContain(
      [
        "**Leading limit.** The result was chosen by keep-most-precise (journal line 10) under the rule in",
        "force then: ranked by uncertainty, smaller first, kept 1. The definition now says: ranked by",
        "uncertainty, larger first, kept 1. When resuming at journal line 11, the operator accepted keeping",
        "that choice. sim-b failed: its output did not match its schema.",
      ].join("\n"),
    );
    expect(accept).toContain(
      ["**Resumed.** Resumed by the operator at 2026-12-18 00:44:06.657 UTC (journal line 11), keeping work", "done under an earlier definition of best-of-three/keep-most-precise."].join("\n"),
    );
  });

  it("an attempt run again after its script changed, and one kept", () => {
    const rerun = simAChanged("rerun");
    const pageOfSimA = (dir: string) => [...pages(dir).records].find(([id]) => id.startsWith("0005"))![1];
    expect(pageOfSimA(rerun.dir).split("\n").slice(0, 7).join("\n")).toBe(
      [
        "# sim-a (journal line 4) no longer counts: it was run again",
        "",
        "`best-of-three/sim-a`, node `simulate`, attempt 1 of 1. Draw toy events around a true value with a",
        "given resolution and estimate that value.",
        "",
        "**Leading limit.** It no longer counts: it was excluded when the operator resumed at journal line 6",
        "and ran it again, because its definition had changed.",
      ].join("\n"),
    );
    const writer = rerun.writer();
    const team = exampleDigest(2);
    const again = writer.append({ ...started({ path: "best-of-three/sim-a", attempt: 2, node: rerun.now, parent: team, firing: "sha256:9cd39a9ace89b42b6d544a8b5a8d366b315ec38251d818874f528a320d112e6c" }), at: "2026-12-17T00:22:36.000Z" }).digest;
    writer.append({ ...ended({ path: "best-of-three/sim-a", attempt: 2, started: again, output: { estimate: 5.1, resolution: 2, seed: 1, uncertainty: 0.09 } }), at: "2026-12-17T00:22:36.100Z" });
    const run = read(rerun.dir);
    expect(stepsSentence(pageContext(run, "<run>"), team)).toBe("1 node invocation: 1 finished; 1 earlier attempt no longer counts (run again). 1 hand-off, all handed on.");
    const accepted = simAChanged("accepted");
    expect(pageOfSimA(accepted.dir)).toContain(
      ["**Leading limit.** It ran under an earlier definition of best-of-three/sim-a: simulate.py changed", "since; the output was kept, as the operator accepted when resuming at journal line 6."].join("\n"),
    );
  });
});

describe("pages of the cases beyond the example", () => {
  it("(a) the page of a nested team's attempt", () => {
    expect(pages(nested().dir).records.get("0012-invocation-outer.inner")).toBe(
      lines(
        "# inner finished",
        "",
        "`outer/inner`, team `inner`, attempt 1 of 1. Double a value.",
        "",
        "**Result (the team's output).**",
        "",
        "| Field | Value |",
        "| --- | --- |",
        "| z | 8 |",
        "",
        "**Steps.** 1 node invocation: 1 finished. 2 hand-offs, all handed on.",
        "",
        "**State.** finished. Started 2026-12-16 00:00:00.000 UTC, ended 00:00:00.000 UTC (recorded times).",
        "",
        NOT_RECORDED_RUN,
        "",
        "**Next.** [work](../0010-invocation-outer.inner.work/mirror.md) ·",
        "[What it was given](../0006-firing-outer.to-inner/mirror.md) · `pelagus trace <run> outer/inner`",
      ),
    );
  });

  it("(b) a node retried three times: its last attempt, its first, and the run's steps", () => {
    const all = pages(retried().dir);
    const boom = (n: number, more: string) => [
      `- attempt ${n}: failed: the program stopped with an error (the step's own fault): "the program exited`,
      `  with code 1: boom". \`pelagus show <run> retry/flaky --attempt ${n}\`${more}`,
    ];
    const tail = (line: number) => ["**State.** Started 2026-12-16 00:00:00.000 UTC, ended 00:00:00.000 UTC (recorded times).", "", "**Not recorded.** What the program read besides its input; effects outside the run directory.", "", ...(line === 9 ? ["**Next.** `pelagus trace <run> retry/flaky` · `pelagus trace <run> retry/flaky --forward` ·", "[The record](record.json) (journal line 9)"] : [`**Next.** \`pelagus show <run> retry/flaky\` · [The record](record.json) (journal line ${line})`])];
    expect(all.records.get("0009-invocation-retry.flaky")).toBe(
      lines(
        "# flaky finished on attempt 3",
        "",
        "`retry/flaky`, node `flaky`, attempt 3 of 3. Fails twice, then succeeds.",
        "",
        "**What happened.** finished; its output matched its schema.",
        "",
        "**Earlier attempts.**",
        ...boom(1, ""),
        ...boom(2, ""),
        "",
        "**What came of it.** back handed it on to the team's output.",
        "",
        "**What it was given** (by the hand-off in): an empty object.",
        "",
        "**What it produced.**",
        "",
        "| Field | Value |",
        "| --- | --- |",
        "| ok | true |",
        "",
        "**Logs.** Nothing was printed.",
        "",
        ...tail(9),
      ),
    );
    expect(all.records.get("0005-invocation-retry.flaky")).toBe(
      lines(
        "# flaky failed on attempt 1 of 3: the program stopped with an error",
        "",
        "`retry/flaky`, node `flaky`, attempt 1 of 3. Fails twice, then succeeds.",
        "",
        "**What happened.** failed: the program stopped with an error (the step's own fault): \"the program",
        'exited with code 1: boom".',
        "",
        "**Later attempts.**",
        ...boom(2, ""),
        "- attempt 3: finished; its output matched its schema. `pelagus show <run> retry/flaky --attempt 3`",
        "",
        "**What it was given** (by the hand-off in): an empty object.",
        "",
        "**What it produced.** No output was accepted.",
        "",
        "**Logs.** [stderr.log](stderr.log) (5 bytes).",
        "",
        ...tail(5),
      ),
    );
    expect(all.run).toContain("**Steps.** 1 node invocation: 1 finished (after 3 attempts). 2 hand-offs, all handed on.\n");
  });

  it("(c) a run still being written while it is read", () => {
    const cut = exampleCut(6);
    appendFileSync(join(cut.dir, "journal.jsonl"), readFileSync(join(FIXTURE, "journal.jsonl"), "utf8").split("\n")[6]!.slice(0, 300));
    takeLock(cut.dir);
    try {
      expect(pages(cut.dir).run).toBe(
        lines(
          "# best-of-three in progress",
          "",
          ...PURPOSE,
          "",
          "**State.** in progress; last record 2026-12-17 00:22:35.445 UTC. sim-a finished. sim-b started; no",
          "result recorded as of that time. sim-c not started (its input was handed to it).",
          "",
          "**Note.** journal.jsonl line 7 is cut short (300 bytes); this page shows the entries before it. An",
          "engine may be writing it now.",
          "",
          NOT_RECORDED_RUN,
          "",
          "**Next.** `pelagus show <run>` again later · `pelagus trace <run> best-of-three/sim-a`",
        ),
      );
    } finally {
      releaseLock(cut.dir);
    }
  });

  it("(d) a run interrupted by Ctrl-C, and the same found unfinished by a resume whose group may still run", () => {
    const table = (simB: string) => [
      "| Step | State |",
      "| --- | --- |",
      "| sim-a | finished; its output matched its schema |",
      `| sim-b | ${simB} |`,
      "| sim-c | not started (its input was handed to it) |",
      "| keep-most-precise | did not take place |",
      "| summarize | not started |",
    ];
    const page = (simB: string, limit: string[]) =>
      lines(
        "# best-of-three stopped before it finished",
        "",
        ...PURPOSE,
        "",
        "**State.** stopped before it finished; its records are complete up to 2026-12-17 00:22:35.500 UTC.",
        "No result was produced.",
        "",
        ...table(simB),
        "",
        ...limit,
        "",
        NOT_RECORDED_RUN,
        "",
        "**Next.** `pelagus resume <run>` continues it from its journal; finished work is not run again.",
      );
    const stopped = pages(ctrlC().dir);
    expect(stopped.records.get("0007-invocation-best-of-three.sim-b")!.split("\n").slice(0, 12)).toEqual([
      "# sim-b attempt 1 was stopped when the run was interrupted",
      "",
      "`best-of-three/sim-b`, node `simulate`, attempt 1 of 1. Draw toy events around a true value with a",
      "given resolution and estimate that value.",
      "",
      "**Leading limit.** It was stopped while it ran. Anything it did outside the run directory may have",
      "happened.",
      "",
      "**What happened.** stopped when the run was interrupted (Ctrl-C); this attempt does not count, and",
      "a resume runs it again.",
      "",
      "**What it was given** (by the hand-off hand-out):",
    ]);
    expect(stopped.run).toBe(
      page("stopped when the run was interrupted (Ctrl-C); this attempt does not count, and a resume runs it again", [
        "**Limits.** sim-b was stopped while it ran; anything it did outside the run directory may have",
        "happened.",
      ]),
    );
    expect(pages(ctrlC({ interruption: "found_unfinished", group: "may_still_run" }).dir).run).toBe(
      page("found unfinished after the engine stopped unexpectedly; it may have run to completion; it may still be running", [
        "**Limits.** sim-b was found unfinished after the engine stopped unexpectedly; anything it did",
        "outside the run directory may have happened.",
      ]),
    );
  });

  it("(e) a run that failed because a hand-off could not take place", () => {
    expect(pages(pair().dir).run).toBe(
      lines(
        "# pair failed",
        "",
        "Join two results.",
        "",
        "**Leading limit.** pair failed: nothing reached its output. The first cause: node a failed; the",
        "program stopped with an error (the program exited with code 1: boom).",
        "",
        "**Steps.** 2 node invocations: 1 finished, 1 failed (a). 4 hand-offs: 2 handed on, 2 did not take",
        "place (join, back).",
        "",
        "**State.** failed. Started 2026-12-16 00:00:00.000 UTC, ended 00:00:00.000 UTC (recorded times).",
        "",
        NOT_RECORDED_RUN,
        "",
        "**Next.** [Why a failed](records/0005-invocation-pair.a/mirror.md) · `pelagus verify <run>`",
      ),
    );
  });

  it("a stored file in an output, and a verdict of fail leading the page", () => {
    const X = "x-pelagus-outcome";
    const report = { $content: `sha256:${"a".repeat(64)}`, media_type: "text/csv", bytes: 16, name: "table.csv" };
    const schema = { type: "object", properties: { health: { enum: ["valid", "invalid"], [X]: { kind: "verdict", pass: ["valid"], fail: ["invalid"] } }, report: { title: "the report" } } };
    const page = pages(singleNode({ health: "invalid", report }, schema).dir).records.get("0005-invocation-t.check")!;
    expect(page).toContain('**Leading limit.** /health is "invalid", as reported by check: its own verdict is fail.\n');
    expect(page).toContain(
      ["| Field | Value |", "| --- | --- |", "| health | invalid (as reported by check: fail) |", "| the report | file [table.csv](values/report/table.csv) (16 bytes, text/csv), stored |"].join("\n"),
    );
  });

  it("a root that never ended, with no output, whose members started in an order its scheduler would not choose", () => {
    const { j, add, lines: l, team, d } = example();
    add(ended({ path: "best-of-three/sim-b", started: l[5]!, failure: failure("output_invalid") })); // 7
    add(started({ path: "best-of-three/summarize", node: d.leaf, parent: team, firing: id(1) })); // 8: before sim-c, which never started
    expect(pages(j.dir).run).toBe(
      lines(
        "# best-of-three stopped before it finished",
        "",
        "**State.** stopped before it finished; its records are complete up to 2026-12-16 00:00:00.000 UTC.",
        "No result was produced.",
        "",
        "| Step | State |",
        "| --- | --- |",
        "| sim-a | finished; its output matched its schema |",
        "| sim-b | failed: its output did not match its schema |",
        "| sim-c | not started (its input was handed to it) |",
        "| summarize | started; no result recorded as of 2026-12-16 00:00:00.000 UTC |",
        "",
        "**Limits.** summarize has no recorded end; it may have run to completion, and anything it did",
        "outside the run directory may have happened.",
        "",
        NOT_RECORDED_RUN,
        "",
        "**Next.** `pelagus resume <run>` continues it from its journal; finished work is not run again.",
      ),
    );
  });
});

describe("the page of a hand-back a resume ran again", () => {
  it("does not say its delivery reached the team's output, which came from the re-run hand-back", () => {
    const all = pages(handBackRunAgain().dir).records;
    expect(all.get("0013-firing-best-of-three.hand-back")).toContain(
      "**Delivered.** Its delivery to the team's output does not count: the team's output came from\nanother hand-off.\n",
    );
    expect(all.get("0018-firing-best-of-three.hand-back")).toContain("**Delivered.** It reached the team's output.\n");
  });
});

describe("run pages of runs with no team to show", () => {
  it("a run stopped before its root started", () => {
    expect(pages(exampleCut(1).dir).run).toBe(
      lines(
        "# best-of-three stopped before it finished",
        "",
        ...PURPOSE,
        "",
        "**State.** stopped before it finished; its records are complete up to 2026-12-17 00:22:35.263 UTC.",
        "No result was produced.",
        "",
        NOT_RECORDED_RUN,
        "",
        "**Next.** `pelagus resume <run>` continues it from its journal; finished work is not run again.",
      ),
    );
  });

  it("a run whose root is one program node", () => {
    const j = journalDir();
    const node = leafNode(j.store, fields("x"), fields("x"));
    const run = runStarted({ nodes: { n: node } }) as Unplaced & { definitions: { labels: object } };
    run.definitions.labels = { n: { id: "n", description: "Copies x." } };
    j.append(run);
    const begun = j.append(started({ path: "n", node, input: { x: 1 } }));
    j.append(ended({ path: "n", started: begun, output: { x: 1 } }));
    j.append({ kind: "run_ended", at: AT, state: "succeeded" });
    expect(pages(j.dir).run).toBe(
      lines(
        "# n finished",
        "",
        "Copies x.",
        "",
        "**Result (its output).**",
        "",
        "| Field | Value |",
        "| --- | --- |",
        "| x | 1 |",
        "",
        "**State.** finished. Started 2026-12-16 00:00:00.000 UTC, ended 00:00:00.000 UTC (recorded times).",
        "",
        NOT_RECORDED_RUN,
        "",
        "**Next.** [The result's record](records/0003-invocation-n/record.json) · `pelagus trace <run> n` ·",
        "`pelagus verify <run>`",
      ),
    );
  });
});

describe("unknown is shown as unknown, never as zero or a blank", () => {
  const schema = { type: "object", properties: { count: { type: "number" }, health: { type: ["string", "null"] }, note: { type: "string" }, spare: { type: "number" } } };

  it("a null field is unknown, an empty text says so, a zero is 0, and an absent field is not listed", () => {
    const page = pages(singleNode({ count: 0, health: null, note: "" }, schema).dir).records.get("0005-invocation-t.check")!;
    expect(page).toContain(["| Field | Value |", "| --- | --- |", "| count | 0 |", "| health | unknown |", "| note | (empty text) |", "", "**Logs.**"].join("\n"));
  });

  it("an output that is null as a whole is unknown", () => {
    expect(pages(singleNode(null, {}).dir).records.get("0005-invocation-t.check")).toContain("| value | unknown |\n");
  });

  it("a size the record does not give is not recorded, on a page and in a trace", () => {
    const tree = `sha256:${createHash("sha256").update(JSON.stringify({ entries: { "a.csv": { digest: `sha256:${"a".repeat(64)}`, executable: false, type: "file" } }, format: "pelagus-tree/1" })).digest("hex")}`;
    const withTree = singleNode({ data: { $content: tree, media_type: "inode/directory", bytes: 3, name: "data" } }, { type: "object" });
    expect(withTree.store.putJson({ format: "pelagus-tree/1", entries: { "a.csv": { type: "file", digest: `sha256:${"a".repeat(64)}`, executable: false } } }).digest).toBe(tree);
    expect(pages(withTree.dir).records.get("0005-invocation-t.check")).toContain("| data | file a.csv (size not recorded), stored |\n");
    const attached = singleNode({ ok: true }, { type: "object" }, { id: "check" }, { $content: tree, media_type: "inode/directory", bytes: 3, name: "files" });
    attached.store.putJson({ format: "pelagus-tree/1", entries: { "a.csv": { type: "file", digest: `sha256:${"a".repeat(64)}`, executable: false } } });
    const m = read(attached.dir).model;
    expect(traceText(traceForward(m, resolveTarget(m, "t/check", {})))).toContain("Its attachment file a.csv (size not recorded) is cited by no other entry.\n");
    expect(pages(attached.dir).records.get("0005-invocation-t.check")).toContain("Its attachments were kept: file [a.csv](files/a.csv) (size not recorded), stored.\n");
  });

  it("without the input schema in the store, the page says the descriptions are unavailable", () => {
    const cut = exampleCut(15);
    rmSync(join(cut.dir, "store/sha256/b165202e4c732dfba380070c6cb683a80971020dd142799cded6b8c3544c617e"));
    expect(pages(cut.dir).records.get("0007-invocation-best-of-three.sim-b")).toContain(
      ["| Field | Value |", "| --- | --- |", "| inject fault | true |", "| resolution | 0.5 |", "| samples | 400 |", "| seed | 2 |", "| truth | 5 |", "", "Field descriptions are unavailable: the input schema is not in the run's store."].join("\n"),
    );
  });

  it("stored files inside a list or an object are named with their links, never shown as raw JSON", () => {
    const file = (name: string, digit: string) => ({ $content: `sha256:${digit.repeat(64)}`, media_type: "text/csv", bytes: 3, name });
    const page = pages(singleNode({ tables: [file("a.csv", "a"), file("b.csv", "b")], nested: { report: file("r.csv", "c"), n: 1 } }, { type: "object" }).dir).records.get("0005-invocation-t.check")!;
    expect(page).toContain("| tables | [file [a.csv](values/tables/0/a.csv) (3 bytes, text/csv), stored, file [b.csv](values/tables/1/b.csv) (3 bytes, text/csv), stored] |\n");
    expect(page).toContain("| nested | {n: 1, report: file [r.csv](values/nested/report/r.csv) (3 bytes, text/csv), stored} |\n");
    expect(page).not.toContain("$content");
  });
});
