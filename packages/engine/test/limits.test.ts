import type { FiringEntry } from "@pelagus/spec";
import { afterAll, describe, expect, it } from "vitest";
import type { Line, RunModel } from "../src/journal/model.js";
import { annotatedValues } from "../src/outcome.js";
import { createValidator } from "../src/validate.js";
import { failedStep, finalFailures, firstCause, interruptedOwn, interruptedStep, leadingLimit, shortfall, verdictLimits } from "../src/view/mirrors/limits.js";
import { readRun, removeTempDirs } from "./fixtures.js";
import { edge, FIXTURE, pair, RESUMED } from "./inspect-fixtures.js";
import { failure } from "./journal-fixtures.js";

afterAll(removeTempDirs);

const firingAt = (model: RunModel, line: number) => model.firings.find((f) => f.line === line)!;
const definitionOf = (model: RunModel, f: Line<FiringEntry>) => (model.hyperedgeOf(f.entry) as { definition: Parameters<typeof shortfall>[1] }).definition;

describe("the leading limit of the example", () => {
  const ABSORBED =
    "sim-b failed: its output did not match its schema. The selection step, keep-most-precise, is set to continue when at least one of its 3 sources succeeds, so it chose among the other 2.";

  it("on the run: sim-b failed, and the selection step went on with the other two", () => {
    const { model } = readRun(FIXTURE);
    expect(finalFailures(model).map((a) => a.ended!.line)).toEqual([7]);
    expect(leadingLimit(finalFailures(model).map((a) => failedStep(model, a)))).toBe(ABSORBED);
  });

  it("on the run resumed after a crash: the same, from sim-b's second attempt (line 10)", () => {
    const { model } = readRun(RESUMED("crash"));
    expect(finalFailures(model).map((a) => a.ended!.line)).toEqual([10]);
    expect(leadingLimit(finalFailures(model).map((a) => failedStep(model, a)))).toBe(ABSORBED);
  });

  it("on keep-most-precise: one of three results did not arrive", () => {
    const { model } = readRun(FIXTURE);
    const f = firingAt(model, 10);
    expect(shortfall(f.entry, definitionOf(model, f))).toBe("1 of 3 results did not arrive: sim-b failed (its output did not match its schema). The choice was made among 2.");
    expect(shortfall(firingAt(model, 3).entry, definitionOf(model, firingAt(model, 3)))).toBeUndefined();
  });

  it("states the first limit in full and each other in one sentence", () => {
    expect(leadingLimit([{ full: "A. Why A.", short: "A." }, { full: "B. Why B.", short: "B." }])).toBe("A. Why A. B.");
    expect(leadingLimit([])).toBeUndefined();
  });
});

describe("limits beyond the example", () => {
  it("a hand-off that did not take place, and the run that failed for it", () => {
    const { model } = readRun(pair().dir);
    const join = firingAt(model, 9);
    expect(shortfall(join.entry, definitionOf(model, join))).toBe('It needs all of its 2 sources; a failed: the program stopped with an error (the step\'s own fault): "the program exited with code 1: boom".');
    const root = model.invocations.get("pair")![0]!;
    expect(firstCause(model, root)).toBe("pair failed: nothing reached its output. The first cause: node a failed; the program stopped with an error (the program exited with code 1: boom).");
  });

  it("twelve sources that did not arrive: two named and the count of the others", () => {
    const items = Array.from({ length: 13 }, (_, i) => ({ index: i, instance: `s${i + 1}`, optional: false, state: i < 12 ? "failed" : "succeeded", ...(i < 12 ? { failure: failure("output_invalid") } : {}) }));
    const admissions = items.map((item) => ({ item: item.index, admission: item.index < 12 ? "absent" : "admissible", reasons: [] }));
    const firing = { items, admissions, outcome: "delivered" } as unknown as FiringEntry;
    const rank = edge("pick", ["a"], ["b"], { require: "any", combine: { kind: "rank", field: "u", order: "min" }, select: { kind: "top-k", k: 1 } });
    expect(shortfall(firing, rank)).toBe("12 of 13 results did not arrive: s1 failed (its output did not match its schema), s2 failed (its output did not match its schema) and 10 more. The choice was made among 1.");
    expect(shortfall(firing, edge("all", ["a"], ["b"], { require: "any" }))).toMatch(/and 10 more\. It went ahead with 1\.$/);
  });

  it("an attempt stopped while it ran, on the run page and on its own", () => {
    expect(interruptedStep("sim-b", { interruption: "stopped", group: "gone" })).toBe("sim-b was stopped while it ran; anything it did outside the run directory may have happened.");
    expect(interruptedOwn({ interruption: "found_unfinished", group: "gone" })).toBe("It was found unfinished after the engine stopped unexpectedly. Anything it did outside the run directory may have happened.");
  });

  it("a node's own verdict of fail, and a standing that is unknown", () => {
    const X = "x-pelagus-outcome";
    const schema = {
      properties: {
        health: { additionalProperties: { properties: { validity: { [X]: { kind: "verdict", pass: ["valid"], fail: ["invalid"] } } } } },
        best: { anyOf: [{ type: "number", [X]: { kind: "score", metric: "m", standing: "validated" } }, { type: "integer", [X]: { kind: "score", metric: "m", standing: "unvalidated" } }] },
      },
    };
    const output = { health: { exp_1: { validity: "valid" }, exp_2: { validity: "invalid" }, exp_3: { validity: null } }, best: 3 };
    expect(verdictLimits(annotatedValues(schema, output, createValidator()), "tune").map((l) => l.full)).toEqual([
      '/health/exp_2/validity is "invalid", as reported by tune: its own verdict is fail.',
      "/health/exp_3/validity is null, as reported by tune: its own verdict is unknown.",
      "/best: whether this is a verdict or a validated score is unknown (its schema gives different meanings in different branches).",
    ]);
  });
});
