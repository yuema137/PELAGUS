/**
 * Pages, compared byte for byte with texts written by hand from the frozen
 * journals (test/fixtures/journal-v1, resumed-v1) and from hand-built
 * journals whose inputs these tests write. Commands name the run `<run>`,
 * as the texts in the design do.
 */
import { CanonicalCombine, CanonicalDistribute, CanonicalSelect, Combine, Distribute, Select } from "@pelagus/spec";
import { afterAll, describe, expect, it } from "vitest";
import type { RunModel } from "../src/journal/model.js";
import { createValidator } from "../src/validate.js";
import { firingPage } from "../src/view/mirrors/firing.js";
import { COMBINE, described, DISTRIBUTE, SELECT } from "../src/view/mirrors/firing-sentences.js";
import type { CanonicalHyperedge } from "@pelagus/spec";
import type { Unplaced } from "../src/journal/writer.js";
import { readRun, removeTempDirs } from "./fixtures.js";
import { edge, FIXTURE, hyperedgeDoc, pair, RESUMED, teamNodeDocs } from "./inspect-fixtures.js";
import { AT, id, journalDir, runStarted, started } from "./journal-fixtures.js";

afterAll(removeTempDirs);

const validator = createValidator();
const context = (model: RunModel) => ({ model, validator, run: "<run>" });
const firingAt = (dir: string, line: number) => {
  const { model } = readRun(dir);
  return firingPage(context(model), model.firings.find((f) => f.line === line)!);
};
const lines = (...text: string[]) => `${text.join("\n")}\n`;

const RULE_HEADER = ["**Rule.**", "", "| Stage | Setting | What the setting means |", "| --- | --- | --- |"];
const ADMIT_ANY = "| admit | `require: any` | all, any, or a minimum number of present tails |";
const RANK = (order: "min" | "max") =>
  `| combine | \`rank: uncertainty\`, \`order: ${order}\` | One unit per item, ordered by a numeric field; ties keep declared order. min: lowest first. max: highest first. |`;
const TOP_1 = "| select | `top-k`, `k: 1` | The first k units of a ranking. |";
const SINGLE = "| distribute | `single` | The one unit to the one head. |";
const PASS = "| combine | `pass` | One unit per admissible item, in declared order. |";
const ALL = "| select | `all` | Every unit. |";
const FROM_SIMS = "`best-of-three/keep-most-precise`, a hand-off from sim-a, sim-b, sim-c to summarize.";
const SIM_B_ABSENT = "| sim-b | failed: its output did not match its schema | absent: its source failed | not ranked | not chosen |";

describe("the firing sentence table", () => {
  const kinds = (union: unknown) => (union as { anyOf: { properties: { kind: { const: string } } }[] }).anyOf.map((m) => m.properties.kind.const);

  it("has a setting for every canonical kind, and the spec describes each", () => {
    for (const [canonical, table, authored] of [
      [CanonicalCombine, COMBINE, Combine],
      [CanonicalSelect, SELECT, Select],
      [CanonicalDistribute, DISTRIBUTE, Distribute],
    ] as const) {
      for (const kind of kinds(canonical)) {
        expect(Object.keys(table), kind).toContain(kind);
        expect(described(authored, kind), kind).not.toBe("");
      }
      expect(Object.keys(table).sort()).toEqual(kinds(canonical).sort());
    }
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
        "| admit | `require: all` | all, any, or a minimum number of present tails |",
        PASS,
        ALL,
        '| distribute | `replicate`, `with` sim-a: `{"resolution":2,"seed":1}`, sim-b: `{"inject_fault":true,"resolution":0.5,"seed":2}`, sim-c: `{"resolution":1,"seed":3}` | The one unit to every head. |',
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
        "| admit | `require: all`, `accepts: heads` | all, any, or a minimum number of present tails |",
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
        "| admit | `require: all` | all, any, or a minimum number of present tails |",
        "| combine | `map`: left ← a, right ← b | One unit assembled field by field from named tails. |",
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
        "",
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
        "",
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
        "| admit | `require: all` | all, any, or a minimum number of present tails |",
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
        "| admit | `require: all` | all, any, or a minimum number of present tails |",
        "| combine | `program`: `python3 combine.py` | A program that computes the stage; it reads PELAGUS_INPUT and writes PELAGUS_OUTPUT. |",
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
        "| admit | `require: all` | all, any, or a minimum number of present tails |",
        "| combine | `map`: left ← a, right ← b.v | One unit assembled field by field from named tails. |",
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
