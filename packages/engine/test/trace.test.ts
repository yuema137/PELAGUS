/**
 * Traces, compared with trees written by hand from the frozen journals and
 * from hand-built journals whose inputs these tests write. Digests of
 * journal lines are recomputed here from the fixture's bytes.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CanonicalCombine, CanonicalDistribute } from "@pelagus/spec";
import { afterAll, describe, expect, it } from "vitest";
import { COMBINE_FIELDS, DISTRIBUTE_UNIT } from "../src/provenance/fields.js";
import { traceJson, traceText } from "../src/provenance/format.js";
import { resolveTarget, TargetError } from "../src/provenance/targets.js";
import { traceBack } from "../src/provenance/backward.js";
import { traceForward } from "../src/provenance/forward.js";
import { readRunDirectory, type RunRead } from "../src/read-run.js";
import { removeTempDirs } from "./fixtures.js";
import { FIXTURE, handBackRunAgain, nested, RESUMED, summarizeRunAgain } from "./inspect-fixtures.js";
import { documents, ended, failure, firing, id, journalDir, runStarted, started } from "./journal-fixtures.js";

afterAll(removeTempDirs);

const model = (dir: string) => (readRunDirectory(dir) as RunRead).model;
const back = (dir: string, target: string, options: { line?: number; depth?: number } = {}) => {
  const m = model(dir);
  return traceText(traceBack(m, resolveTarget(m, target, options), options));
};
const forward = (dir: string, target: string, options: { line?: number } = {}) => {
  const m = model(dir);
  return traceText(traceForward(m, resolveTarget(m, target, options)));
};
const lines = (...text: string[]) => `${text.join("\n")}\n`;
const NOT_RECORDED = ["Not recorded:", "- which input fields each program used for each output field", "- what the programs read besides their input, and effects outside the run directory"];
const SIMULATE = "sha256:8dffebb8f36697b19eaeca46f66b57253b88639a4e84533c618361bc48b3cec0";
const SUMMARIZE = "sha256:69bc90ba1795f76e404856be7c79773ba4aa19eabc86850a2541ba6c6f9ffe88";
const HAND_OUT = "sha256:5763a3d39a2d426b9fa55212065e31da2f7024ccb820f8ae3b273dd778fd43f8";
const KEEP_MIN = "sha256:80ec915091a428cef194b07f07971e47494cbc3046aa907df580cd1040f33210";
const KEEP_MAX = "sha256:e4023d669159dfe314dc1b9ae455df7564a83019431d2b1577ca880a4edd034a";

describe("the digests these tests write", () => {
  it("are the digests of the stored documents", () => {
    for (const [dir, digest] of [[FIXTURE, SIMULATE], [FIXTURE, SUMMARIZE], [FIXTURE, HAND_OUT], [FIXTURE, KEEP_MIN], [RESUMED("rerun"), KEEP_MAX]] as const) {
      const hex = digest.slice("sha256:".length);
      expect(createHash("sha256").update(readFileSync(join(dir, "store/sha256", hex))).digest("hex")).toBe(hex);
    }
  });
});

describe("trace backward", () => {
  it("of summarize in the example", () => {
    expect(back(FIXTURE, "best-of-three/summarize")).toBe(
      lines(
        "Where did the output of best-of-three/summarize come from?",
        "",
        "best-of-three/summarize  output                         finished     recorded (line 12)",
        "├─ its input                                                         recorded (line 11)",
        "│  └─ delivered by the hand-off keep-most-precise       handed on    recorded (line 10)",
        "│     ranked by uncertainty, smaller first, kept 1: sim-a ranked 2nd, not chosen;",
        "│     sim-b absent (its source failed); sim-c ranked 1st, chosen",
        "│     the delivered value is sim-c's output, whole      derived: rank and single keep a value whole",
        "│     └─ best-of-three/sim-c  output                    finished     recorded (line 9)",
        "│        ├─ its input                                                recorded (line 8)",
        "│        │  └─ delivered by the hand-off hand-out       handed on    recorded (line 3)",
        "│        │     /resolution = 1, /seed = 3               derived: added for sim-c by the hand-off's definition (replicate with)",
        "│        │     /samples = 400, /truth = 5               derived: the team's input, copied by replicate (line 2)",
        "│        └─ defined by node simulate (sources: simulate.py)",
        "└─ defined by node summarize (sources: summarize.py)",
        "",
        "Definitions:",
        `  node simulate               ${SIMULATE}`,
        `  node summarize              ${SUMMARIZE}`,
        `  hyperedge hand-out          ${HAND_OUT}`,
        `  hyperedge keep-most-precise ${KEEP_MIN}`,
        "",
        ...NOT_RECORDED,
      ),
    );
  });

  it("of a nested team, through its hand-back and its member", () => {
    const run = nested();
    const d = (path: keyof typeof run.hyperedges) => run.hyperedges[path];
    expect(back(run.dir, "outer")).toBe(
      lines(
        "Where did the output of outer come from?",
        "",
        "outer  output                                           finished     recorded (line 14)",
        "└─ handed back by the hand-off back                     handed on    recorded (line 13)",
        "   └─ outer/inner  output, whole                        finished     derived: pass and single keep a value whole (line 12)",
        "      └─ handed back by the hand-off out                handed on    recorded (line 11)",
        "         └─ outer/inner/work  output, whole             finished     derived: pass and single keep a value whole (line 10)",
        "            ├─ its input                                             recorded (line 9)",
        "            │  └─ delivered by the hand-off in          handed on    recorded (line 8)",
        "            │     └─ outer/inner's input, whole                      derived: pass and single keep a value whole (line 7)",
        "            │        └─ delivered by the hand-off to-inner  handed on  recorded (line 6)",
        "            │           └─ outer/prep  output, whole    finished     derived: pass and single keep a value whole (line 5)",
        "            │              ├─ its input                              recorded (line 4)",
        "            │              │  └─ delivered by the hand-off to-prep  handed on  recorded (line 3)",
        "            │              │     └─ the team's input, whole          derived: pass and single keep a value whole (line 2)",
        "            │              └─ defined by node prep",
        "            └─ defined by node work",
        "",
        "Definitions:",
        `  node prep                   ${run.nodes.prep}`,
        `  node work                   ${run.nodes.work}`,
        `  hyperedge back              ${d("outer/back")}`,
        `  hyperedge in                ${d("outer/inner/in")}`,
        `  hyperedge out               ${d("outer/inner/out")}`,
        `  hyperedge to-inner          ${d("outer/to-inner")}`,
        `  hyperedge to-prep           ${d("outer/to-prep")}`,
        "",
        ...NOT_RECORDED,
      ),
    );
  });

  it("after a hand-off was run again: the new firing is followed, the excluded one is named, the new definition is in force since the resume", () => {
    expect(back(RESUMED("rerun"), "best-of-three/summarize")).toBe(
      lines(
        "Where did the output of best-of-three/summarize come from?",
        "",
        "best-of-three/summarize  output                         finished     recorded (line 14)",
        "├─ its input                                                         recorded (line 13)",
        "│  └─ delivered by the hand-off keep-most-precise       handed on    recorded (line 12)",
        "│     ranked by uncertainty, larger first, kept 1: sim-a ranked 1st, chosen;",
        "│     sim-b absent (its source failed); sim-c ranked 2nd, not chosen",
        "│     the delivered value is sim-a's output, whole      derived: rank and single keep a value whole",
        "│     └─ best-of-three/sim-a  output                    finished     recorded (line 5)",
        "│        ├─ its input                                                recorded (line 4)",
        "│        │  └─ delivered by the hand-off hand-out       handed on    recorded (line 3)",
        "│        │     /resolution = 2, /seed = 1               derived: added for sim-a by the hand-off's definition (replicate with)",
        "│        │     /samples = 400, /truth = 5               derived: the team's input, copied by replicate (line 2)",
        "│        └─ defined by node simulate (sources: simulate.py)",
        "└─ defined by node summarize (sources: summarize.py)",
        "",
        "Also in this run, not followed: the hand-off keep-most-precise at line 10, excluded when the",
        "operator resumed at line 11 and ran it again, because its definition had changed; it was made again",
        "at line 12.",
        "",
        "Definitions:",
        `  node simulate               ${SIMULATE}`,
        `  node summarize              ${SUMMARIZE}`,
        `  hyperedge hand-out          ${HAND_OUT}`,
        `  hyperedge keep-most-precise ${KEEP_MAX} (in force since line 11)`,
        "",
        ...NOT_RECORDED,
      ),
    );
  });

  it("after a changed definition was accepted: the step says it was kept under the earlier rule", () => {
    expect(back(RESUMED("accept"), "best-of-three/summarize")).toContain(
      [
        "│  └─ delivered by the hand-off keep-most-precise       handed on    recorded (line 10)",
        "│     chosen by the earlier rule (ranked by uncertainty, smaller first, kept 1); the definition now",
        "│     says ranked by uncertainty, larger first, kept 1; kept by the operator at line 11",
      ].join("\n"),
    );
  });

  it("stops at --depth, and says so", () => {
    expect(back(FIXTURE, "best-of-three/summarize", { depth: 1 }).split("\n").slice(2, 7)).toEqual([
      "best-of-three/summarize  output                         finished     recorded (line 12)",
      "├─ its input                                                         recorded (line 11)",
      "│  └─ … (more with a greater --depth)",
      "└─ defined by node summarize (sources: summarize.py)",
      "",
    ]);
  });

  it("as JSON, the relations it followed", () => {
    const m = model(FIXTURE);
    const text = readFileSync(join(FIXTURE, "journal.jsonl"), "utf8").split("\n");
    const line = (n: number) => `sha256:${createHash("sha256").update(text[n - 1]!).digest("hex")}`;
    const subject = resolveTarget(m, "best-of-three/summarize", {});
    expect(traceJson(traceBack(m, subject), m, subject)).toEqual({
      format: "pelagus-trace/1",
      run: "2026-12-17T00-22-35-242Z-5bf0",
      direction: "back",
      target: { path: "best-of-three/summarize", attempt: 1, entry: line(11), line: 11 },
      steps: [
        { from: "best-of-three/summarize", relation: "output-of", to: { entry: line(12), line: 12 }, evidence: "recorded" },
        { from: "best-of-three/summarize", relation: "input-of", to: { entry: line(11), line: 11 }, evidence: "recorded" },
        { from: "best-of-three/summarize", relation: "delivered-by", to: { entry: line(10), line: 10, path: "best-of-three/keep-most-precise" }, evidence: "recorded" },
        { from: "best-of-three/keep-most-precise", relation: "field", to: { path: "best-of-three/sim-c", line: 10 }, evidence: "derived", rule: "rank and single keep a value whole" },
        { from: "best-of-three/keep-most-precise", relation: "item", to: { entry: line(9), line: 9, path: "best-of-three/sim-c" }, evidence: "recorded" },
        { from: "best-of-three/sim-c", relation: "output-of", to: { entry: line(9), line: 9 }, evidence: "recorded" },
        { from: "best-of-three/sim-c", relation: "input-of", to: { entry: line(8), line: 8 }, evidence: "recorded" },
        { from: "best-of-three/sim-c", relation: "delivered-by", to: { entry: line(3), line: 3, path: "best-of-three/hand-out" }, evidence: "recorded" },
        { from: "best-of-three/hand-out", relation: "field", to: { path: "best-of-three", line: 3 }, evidence: "derived", rule: "replicate copies the unit and adds the head's with fields" },
        { from: "best-of-three/sim-c", relation: "defined-by", to: { object: SIMULATE }, evidence: "recorded" },
        { from: "best-of-three/summarize", relation: "defined-by", to: { object: SUMMARIZE }, evidence: "recorded" },
      ],
      not_followed: [],
      definitions: { "node simulate": { digest: SIMULATE }, "node summarize": { digest: SUMMARIZE }, "hyperedge hand-out": { digest: HAND_OUT }, "hyperedge keep-most-precise": { digest: KEEP_MIN } },
      conclusions: [],
      not_recorded: ["which input fields each program used for each output field", "what the programs read besides their input, and effects outside the run directory"],
    });
  });
});

describe("trace forward", () => {
  it("of sim-a in the example: used in the decision, not selected", () => {
    expect(forward(FIXTURE, "best-of-three/sim-a")).toBe(
      lines(
        "What was built on the output of best-of-three/sim-a?",
        "",
        "best-of-three/sim-a  output                             finished     recorded (line 5)",
        "└─ item 0 of the hand-off keep-most-precise             used in the decision, not selected  recorded (line 10)",
        "   admitted; ranked 2nd by uncertainty (0.094547); sim-c was chosen",
        "",
        "Nothing was built on it: no delivered value came from it.",
        "Its attachment file events.csv (3966 bytes) is cited by no other entry.",
        "",
        "Not recorded:",
        "- what else read sim-a's attachment outside the run (nothing outside the run is recorded)",
      ),
    );
  });

  it("of sim-c in the example: built on, through summarize, to the team's output", () => {
    expect(forward(FIXTURE, "best-of-three/sim-c").split("\n").slice(2, 9)).toEqual([
      "best-of-three/sim-c  output                             finished     recorded (line 9)",
      "└─ item 2 of the hand-off keep-most-precise             built on     recorded (line 10)",
      "   admitted; ranked 1st by uncertainty (0.049911)",
      "   └─ best-of-three/summarize  input, then its output   finished     recorded (line 12)",
      "      └─ item 0 of the hand-off hand-back               built on     recorded (line 13)",
      "         admitted",
      "         └─ best-of-three  output (the team's output)   finished     recorded (line 14)",
    ]);
  });

  it("of a hand-off a resume ran again, chosen by its journal line", () => {
    expect(forward(RESUMED("rerun"), "best-of-three/keep-most-precise", { line: 10 })).toBe(
      lines(
        "What was built on the hand-off keep-most-precise at journal line 10?",
        "",
        "best-of-three/keep-most-precise  firing                 excluded     recorded (line 10)",
        "   excluded when the operator resumed at line 11 and ran it again, because its definition had",
        "   changed; it was made again at line 12.",
        "",
        "Nothing was built on it: its delivery to summarize was never taken up before the run stopped, and",
        "it no longer counts.",
      ),
    );
  });

  it("from a hand-off a resume ran again after a head had used it: that work is marked excluded, with where it was done again", () => {
    expect(forward(summarizeRunAgain().dir, "best-of-three/keep-most-precise", { line: 10 })).toBe(
      lines(
        "What was built on the hand-off keep-most-precise at journal line 10?",
        "",
        "best-of-three/keep-most-precise  firing                 excluded     recorded (line 10)",
        "   excluded when the operator resumed at line 13 and ran it again, because its definition had",
        "   changed; it was made again at line 14.",
        "└─ best-of-three/summarize  input, then its output      finished, excluded (run again at line 15)  recorded (line 12)",
        "",
        "What was built on it no longer counts either: it was run again too.",
      ),
    );
  });
});

describe("trace forward after a resume ran a hand-back again", () => {
  it("does not hang the team's output under the excluded hand-back: the re-run one delivered it", () => {
    expect(forward(handBackRunAgain().dir, "best-of-three/keep-most-precise", { line: 10 })).toBe(
      lines(
        "What was built on the hand-off keep-most-precise at journal line 10?",
        "",
        "best-of-three/keep-most-precise  firing                 excluded     recorded (line 10)",
        "   excluded when the operator resumed at line 14 and ran it again, because its definition had",
        "   changed; it was made again at line 15.",
        "└─ best-of-three/summarize  input, then its output      finished, excluded (run again at line 16)  recorded (line 12)",
        "   └─ item 0 of the hand-off hand-back                  built on, excluded (run again at line 18)  recorded (line 13)",
        "      admitted",
        "",
        "What was built on it no longer counts either: it was run again too.",
      ),
    );
  });
});

describe("targets", () => {
  it("are found as written, by path, attempt, line or digest", () => {
    const m = model(FIXTURE);
    const text = readFileSync(join(FIXTURE, "journal.jsonl"), "utf8").split("\n");
    const lineDigest = `sha256:${createHash("sha256").update(text[8]!).digest("hex")}`;
    expect(resolveTarget(m, lineDigest, {})).toMatchObject({ kind: "attempt", attempt: { path: "best-of-three/sim-c" } });
    expect(resolveTarget(m, undefined, { line: 10 })).toMatchObject({ kind: "firing", firing: { line: 10 } });
    expect(resolveTarget(m, "run", {})).toEqual({ kind: "run" });
    const events = "sha256:b8f81abd298028dd43c7c772e2c7037bcfc7a3df952e411b1174c33e05256afa";
    expect(resolveTarget(m, events, {})).toMatchObject({ kind: "attempt", attempt: { path: "best-of-three/sim-a" } });
  });

  it("with a team attempt's #2 in the path, as the journal writes it", () => {
    const j = journalDir();
    const d = documents(j.store, { t: { sub: 2 }, "t/sub": { w: 1 } });
    const l: string[] = [];
    const add = (e: Parameters<typeof j.append>[0]) => l.push(j.append(e));
    add(runStarted({ teams: d.own }));
    add(started({ path: "t", node: d.team }));
    add(firing({ id: id(3), path: "t/in", parent: l[1]!, hyperedge: d.hyperedge, heads: ["sub"] }));
    add(started({ path: "t/sub", node: d.team, parent: l[1]!, firing: id(3) }));
    add(ended({ path: "t/sub", started: l[3]!, failure: failure("no_output") }));
    add(started({ path: "t/sub", attempt: 2, node: d.team, parent: l[1]!, firing: id(3) }));
    add(firing({ id: id(7), path: "t/sub#2/in", parent: l[5]!, hyperedge: d.hyperedge, heads: ["w"] }));
    add(started({ path: "t/sub#2/w", node: d.leaf, parent: l[5]!, firing: id(7) }));
    expect(resolveTarget(model(j.dir), "t/sub#2/w", {})).toMatchObject({ kind: "attempt", attempt: { path: "t/sub#2/w" } });
    expect(resolveTarget(model(j.dir), "t/sub", { attempt: 2 })).toMatchObject({ kind: "attempt", attempt: { started: { line: 6 } } });
  });

  it("that name nothing, or do not fit their options, are refused with what to give instead", () => {
    const m = model(FIXTURE);
    const refused = (target: string | undefined, options: { attempt?: number; line?: number }) => {
      try {
        resolveTarget(m, target, options);
      } catch (err) {
        expect(err).toBeInstanceOf(TargetError);
        return (err as Error).message;
      }
      return "accepted";
    };
    expect(refused("best-of-three/sim-d", {})).toBe(
      "no invocation or hand-off best-of-three/sim-d in this run; nearest: best-of-three/sim-a, best-of-three/sim-b, best-of-three/sim-c, best-of-three, best-of-three/hand-out, best-of-three/summarize, best-of-three/hand-back, best-of-three/keep-most-precise",
    );
    expect(refused("best-of-three/sim-b#2", {})).toBe(
      "no invocation or hand-off best-of-three/sim-b#2 in this run; nearest: best-of-three/sim-b, best-of-three/sim-a, best-of-three/sim-c, best-of-three/hand-back, best-of-three/hand-out, best-of-three/summarize, best-of-three, best-of-three/keep-most-precise; # marks an attempt of a team, as in team#2/member: to see an earlier attempt of a node, give its path and --attempt <n>",
    );
    expect(refused("best-of-three/sim-b", { attempt: 4 })).toBe("best-of-three/sim-b has no attempt 4; its attempts are 1");
    expect(refused("best-of-three/keep-most-precise", { attempt: 1 })).toBe("best-of-three/keep-most-precise is a hand-off, which has no attempts; choose one of its firings with --line");
    expect(refused("best-of-three/sim-a", { line: 10 })).toBe("journal line 10 is an entry of best-of-three/keep-most-precise, not of best-of-three/sim-a");
    expect(refused("best-of-three/sim-a", { line: 16 })).toBe("the journal has no line 16; it has 15 lines");
    expect(refused("best-of-three/sim-a", { attempt: 1, line: 5 })).toBe("give --attempt or --line, not both");
  });
});

describe("the field table", () => {
  it("has a rule for every canonical combine and distribute kind", () => {
    const kinds = (union: unknown) => (union as { anyOf: { properties: { kind: { const: string } } }[] }).anyOf.map((m) => m.properties.kind.const).sort();
    expect(Object.keys(COMBINE_FIELDS).sort()).toEqual(kinds(CanonicalCombine));
    expect(Object.keys(DISTRIBUTE_UNIT).sort()).toEqual(kinds(CanonicalDistribute));
  });
});
