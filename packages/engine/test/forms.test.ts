/**
 * The forms a run driven from outside adds: what an engine of the previous
 * format refuses, and the answers and documents callers read. Expected values
 * are written by hand; digests in the examples are written out in full.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Actor, CallResult, Describe, Status } from "@pelagus/spec";
import { describe, expect, it } from "vitest";
import { createValidator } from "../src/validate.js";

const validator = createValidator();
const digest = (start: string) => `sha256:${start.padEnd(64, "0")}`;
const ZERO = digest("");

/** The journal entry types exported by the engine at the merge base, frozen. */
const base = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures/journal-entry-30ddf95.schema.json"), "utf8")) as { anyOf: { properties: { kind: { const: string } } }[] };
const baseKind = (kind: string) => base.anyOf.find((s) => s.properties.kind.const === kind)!;
const unknownFields = (kind: string, entry: object) =>
  validator
    .errors(baseKind(kind), entry)
    .filter((e) => e.keyword === "additionalProperties")
    .map((e) => (e.params as { additionalProperty: string }).additionalProperty)
    .sort();

const runStarted = {
  kind: "run_started",
  seq: 1,
  prev: null,
  at: "2026-12-18T04:00:00.020Z",
  journal: "pelagus-journal/1",
  run: "r",
  lock: {
    compared: { context: null, schedule: "outside", seed: null, retention: {} },
    definitions: { team: ZERO, implementations: ZERO },
    recorded: { engine: "0.1.0", host: "h", manifest: "/m", node: "v24", platform: "linux-x64" },
  },
  definitions: { nodes: {}, hyperedges: {}, teams: {}, labels: {} },
  supply: { fed: false },
  by: ZERO,
};
const started = { kind: "invocation_started", seq: 4, prev: ZERO, at: runStarted.at, path: "best-of-three/sim-a@2", attempt: 1, node: ZERO, firing: ZERO, parent: ZERO, idempotency_key: ZERO, work: "w", input: {} };

describe("an engine of the previous format", () => {
  it("refuses every field a run driven from outside adds, by name, and the outside scheduling mode and @n paths", () => {
    expect(unknownFields("run_started", runStarted)).toEqual(["by", "supply"]);
    const compared = validator.errors(baseKind("run_started"), runStarted).find((e) => e.instancePath === "/lock/compared/schedule");
    expect(compared?.keyword).toBe("const");
    expect(unknownFields("invocation_started", { ...started, set: { samples: 800 }, by: ZERO, stated_reason: "r", key: "k", call: ZERO })).toEqual(["by", "call", "key", "set", "stated_reason"]);
    expect(validator.errors(baseKind("invocation_started"), started).map((e) => [e.instancePath, e.keyword])).toEqual([["/path", "pattern"]]);
    const firing = { kind: "firing", seq: 3, prev: ZERO, at: runStarted.at, id: ZERO, path: "best-of-three/hand-out", hyperedge: ZERO, parent: ZERO, started_at: runStarted.at, items: [], admissions: [], programs: [], deliveries: [], outcome: "not_fired" };
    expect(unknownFields("firing", { ...firing, by: ZERO, stated_reason: "r", key: "k", call: ZERO })).toEqual(["by", "call", "key", "stated_reason"]);
    expect(unknownFields("run_ended", { kind: "run_ended", seq: 15, prev: ZERO, at: runStarted.at, state: "succeeded", by: ZERO, stated_reason: "done" })).toEqual(["by", "stated_reason"]);
    const control = { kind: "control", seq: 7, prev: ZERO, at: runStarted.at, verb: "resume", epoch: 2, changed: {}, accepted: {}, rerun: {}, notes: [], rerun_changed: false, assume_stopped: false };
    expect(unknownFields("control", { ...control, by: ZERO })).toEqual(["by"]);
  });
});

describe("the answers and documents callers read", () => {
  const check = (schema: object, value: unknown) => validator.check(schema, value);

  it("an invocation's answer, as the design shows it", () => {
    const answer = {
      format: "pelagus-call/1",
      verb: "invoke",
      run: "/work/study/runs/2026-12-17T03-10-00-000Z-a1b2",
      reused: false,
      entries: [3, 4],
      invocation: {
        path: "best-of-three/sim-a",
        attempts: 1,
        state: "succeeded",
        input_from: { firing: "best-of-three/hand-out", line: 2, set: {} },
        by: "agent claude-code session 5f1e9c2a",
        output: { estimate: 5.143652, resolution: 2, seed: 1, uncertainty: 0.094547 },
        record: digest("2f0c"),
        files: "store/sha256/f32b4609345fafa232c027c9237bf25187fef8a678262723837454efb761e5cd",
      },
      next: { pending: ["sim-b", "sim-c"], ready: [] },
    };
    expect(check(CallResult, answer)).toEqual({ ok: true, errors: [] });
    expect(check(CallResult, { ...answer, verb: "run" }).ok).toBe(false);
  });

  it("a firing's answer", () => {
    const answer = {
      format: "pelagus-call/1",
      verb: "fire",
      run: "/work/study/runs/2026-12-17T03-10-00-000Z-a1b2",
      reused: false,
      entries: [2],
      firing: {
        path: "best-of-three/hand-out",
        id: digest("6a1d"),
        outcome: "delivered",
        deliveries: [
          { head: "sim-a", status: "delivered", value: { resolution: 2, samples: 400, seed: 1, truth: 5 } },
          { head: "sim-b", status: "delivered", value: { inject_fault: true, resolution: 0.5, samples: 400, seed: 2, truth: 5 } },
          { head: "sim-c", status: "delivered", value: { resolution: 1, samples: 400, seed: 3, truth: 5 } },
        ],
      },
      next: { pending: ["sim-a", "sim-b", "sim-c"], ready: [] },
    };
    expect(check(CallResult, answer)).toEqual({ ok: true, errors: [] });
  });

  const AGENT = { format: "pelagus-actor/1", kind: "agent", harness: "claude-code", session: "5f1e9c2a", stated: {} };

  it("a status, as the design shows it after line 6", () => {
    const status = {
      format: "pelagus-status/1",
      run: "/work/study/runs/2026-12-17T03-10-00-000Z-a1b2",
      state: "open",
      team: "best-of-three",
      invocations: [
        { path: "best-of-three/sim-a", state: "succeeded", attempts: 1, line: 4, by: "agent claude-code session 5f1e9c2a", actor: AGENT },
        { path: "best-of-three/sim-b", state: "failed", attempts: 1, line: 6, failure: "output_invalid", by: "agent claude-code session 5f1e9c2a", actor: AGENT },
      ],
      pending: [{ instance: "sim-c", firing: digest("6a1d"), line: 2 }],
      ready: [],
      hyperedges: { "hand-out": { fired: 1 }, "keep-most-precise": { fired: 0, waiting_for: ["sim-c"] }, "hand-back": { fired: 0, waiting_for: ["summarize"] } },
      open_attempts: [],
    };
    expect(check(Status, status)).toEqual({ ok: true, errors: [] });
  });

  it("a description of a team: two of its instances and one of its hand-offs", () => {
    const side = (schema: string, required: string[]) => ({ schema, required });
    const description = {
      format: "pelagus-describe/1",
      team: "best-of-three",
      manifest: "/work/study/examples/best-of-three/team.yaml",
      schedule: { kind: "graph", used: false },
      boundary: { input: side("schemas/study.json", ["samples", "truth"]), output: side("schemas/summary.json", ["estimate", "uncertainty", "seed", "resolution", "text"]) },
      instances: {
        "sim-a": {
          node: "simulate",
          manifest: "nodes/simulate.yaml",
          description: "Draw toy events around a true value with a given resolution and estimate that value.",
          input: side("schemas/simulation-request.json", ["samples", "truth", "seed", "resolution"]),
          output: side("schemas/simulation-result.json", ["seed", "resolution", "estimate", "uncertainty"]),
          attempts: 1,
          fed_by: ["hand-out"],
          takes_supplied_input: false,
        },
        summarize: {
          node: "summarize",
          manifest: "nodes/summarize.yaml",
          description: "Turn the chosen simulation result into a short summary.",
          input: side("schemas/simulation-result.json", ["seed", "resolution", "estimate", "uncertainty"]),
          output: side("schemas/summary.json", ["estimate", "uncertainty", "seed", "resolution", "text"]),
          attempts: 1,
          fed_by: ["keep-most-precise"],
          takes_supplied_input: false,
        },
      },
      hyperedges: {
        "hand-out": {
          from: ["input"],
          to: ["sim-a", "sim-b", "sim-c"],
          rule: "everything handed on as it was",
          definition: {
            id: "hand-out",
            from: [{ instance: "input", optional: false }],
            to: ["sim-a", "sim-b", "sim-c"].map((instance) => ({ instance, optional: false })),
            when: { ready: "all" },
            admit: { accepts: "none", predicates: [], validators: [], require: "all" },
            combine: { kind: "pass" },
            select: { kind: "all" },
            distribute: { kind: "replicate", with: { "sim-a": { seed: 1, resolution: 2 }, "sim-b": { seed: 2, resolution: 0.5, inject_fault: true }, "sim-c": { seed: 3, resolution: 1 } } },
          },
        },
      },
    };
    expect(check(Describe, description)).toEqual({ ok: true, errors: [] });
  });

  it("an actor document, as the design shows a program's; a statement is not one", () => {
    const program = { format: "pelagus-actor/1", kind: "program", program: { path: "/work/study/examples/best-of-three/orchestrate.py", digest: digest("9e41") }, stated: {} };
    expect(check(Actor, program)).toEqual({ ok: true, errors: [] });
    expect(check(Actor, { format: "pelagus-actor/1", kind: "person", name: "Ada", stated: {} }).ok).toBe(true);
    expect(check(Actor, { kind: "person", name: "Ada" }).ok).toBe(false);
  });
});
