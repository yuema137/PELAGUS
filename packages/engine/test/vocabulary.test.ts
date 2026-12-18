import { Admission, Failure, FiringOutcome, HeadStatus, InterruptionDetails, InvocationState, RankOrder, RunRecord, SourceState } from "@pelagus/spec";
import { describe, expect, it } from "vitest";
import type { RunState } from "../src/journal/model.js";
import * as words from "../src/view/mirrors/vocabulary.js";
import { failure } from "./journal-fixtures.js";

/** The literal values of a union schema, as the spec declares them. */
const literals = (schema: unknown): string[] => (schema as { anyOf: { const: string }[] }).anyOf.map((s) => s.const);

describe("the vocabulary has words for every value the spec declares", () => {
  // A value added to the spec without words makes its function throw, and this test fail.
  const axes: [string, string[], (v: string) => string | undefined][] = [
    ["invocation state", literals(InvocationState), (v) => (v === "succeeded" ? "finished" : words.failureWords(failure("x"), v as "failed" | "refused"))],
    ["source state", literals(SourceState), (v) => words.sourceStateWords(v as never, failure("x"))],
    ["absence", literals(SourceState), (v) => words.absenceWords(v as never)],
    ["head status", literals(HeadStatus), (v) => words.headWords(v as never)],
    ["firing outcome", literals(FiringOutcome), (v) => words.outcomeWords(v as never)],
    ["admission", literals(Admission.properties.admission), (v) => words.admissionWords(v as never, "failed", ["r"])],
    ["run status", literals(RunRecord.properties.status), (v) => words.runStateWords(v as RunState)],
    ["blame", literals(Failure.properties.blame), (v) => words.blameWords(v as never)],
    ["rank order", literals(RankOrder), (v) => words.orderWords(v as never)],
    ["interruption", literals(InterruptionDetails.properties.interruption), (v) => words.interruptionWords({ interruption: v as never, group: "gone" })],
    ["process group", literals(InterruptionDetails.properties.group), (v) => words.groupSentence({ interruption: "found_unfinished", group: v as never }) ?? "none"],
  ];
  for (const [axis, values, say] of axes) {
    it(`for ${axis}: ${values.join(", ")}`, () => {
      for (const v of values) expect(say(v), `${axis} ${v}`).toMatch(/^[A-Za-z]/);
    });
  }

  it("throws for a value it does not know, rather than guessing", () => {
    expect(() => words.runStateWords("halted" as RunState)).toThrow('the vocabulary has no words for run state "halted"');
  });
});

describe("the words", () => {
  it("for failures by class, with the blame apart", () => {
    const say = (cls: string, extra: object = {}) => words.failureWords(failure(cls, extra), "failed");
    expect([say("output_invalid"), say("timeout"), say("driver_error"), say("driver_error", { blame: "environment", retryable: false }), say("resource"), say("no_output"), say("calibration_drift")]).toEqual([
      "failed: its output did not match its schema",
      "failed: it ran past its time limit",
      "failed: the program stopped with an error",
      "failed: it could not be started",
      "failed: a resource ran out",
      "failed: nothing reached its output",
      "failed: calibration_drift",
    ]);
    expect([words.failureWords(failure("input_invalid"), "refused"), words.failureWords(failure("reference_mismatch"), "refused")]).toEqual([
      "not run: its input did not match its schema",
      "not run: a file it was given had changed since it was recorded",
    ]);
    expect(["node", "environment", "infrastructure"].map((b) => words.blameWords(b as never))).toEqual(["the step's own fault", "a problem in its environment", "a problem in PELAGUS or the machine"]);
  });

  it("for the two interruptions, told apart by the journal's details", () => {
    const interrupted = (interruption: string, group: string) => words.failureWords(failure("interrupted", { details: { interruption, group } }), "failed");
    expect(interrupted("stopped", "gone")).toBe("stopped by the engine");
    expect(interrupted("found_unfinished", "gone")).toBe("found unfinished after the engine stopped unexpectedly; it may have run to completion");
    expect(interrupted("found_unfinished", "may_still_run")).toBe("found unfinished after the engine stopped unexpectedly; it may have run to completion; it may still be running");
    expect(words.groupSentence({ interruption: "found_unfinished", group: "gone" })).toBe("Its process group had ended.");
    expect(words.groupSentence({ interruption: "stopped", group: "gone" })).toBeUndefined();
  });

  it("for admissions, outcomes and heads", () => {
    expect([words.admissionWords("admissible", "succeeded", []), words.admissionWords("absent", "failed", ["source failed"]), words.admissionWords("rejected", "succeeded", ["too wide", "no seed"])]).toEqual([
      "admitted",
      "absent: its source failed",
      "refused at the hand-off: too wide; no seed",
    ]);
    expect(["delivered", "rejected", "failed", "not_fired"].map((o) => words.outcomeWords(o as never))).toEqual(["handed on", "nothing could be handed on", "the hand-off itself failed", "did not take place"]);
  });

  it("for ordinals, counts, lists of names and recorded times", () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 101, 111].map(words.ordinal)).toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "101st", "111th"]);
    expect([1, 2, 10, 11].map(words.ordinalWord)).toEqual(["first", "second", "tenth", "11th"]);
    expect([words.counted(1, "attempt"), words.counted(3, "attempt"), words.counted(2, "node invocation")]).toEqual(["1 attempt", "3 attempts", "2 node invocations"]);
    const twelve = Array.from({ length: 12 }, (_, i) => `s${i + 1}`);
    expect([words.names(["a"]), words.names(["a", "b"]), words.names(twelve)]).toEqual(["a", "a, b", "s1, s2 and 10 more"]);
    expect(words.time("2026-12-17T00:22:35.263Z")).toBe("2026-12-17 00:22:35.263 UTC");
    expect(words.span("2026-12-17T00:22:35.263Z", "2026-12-17T00:22:35.879Z")).toBe("Started 2026-12-17 00:22:35.263 UTC, ended 00:22:35.879 UTC (recorded times).");
    expect(words.span("2026-12-17T23:59:59.000Z", "2026-12-18T00:00:01.000Z")).toBe("Started 2026-12-17 23:59:59.000 UTC, ended 2026-12-18 00:00:01.000 UTC (recorded times).");
  });
});
