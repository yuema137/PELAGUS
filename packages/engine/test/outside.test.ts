/** Runs driven from outside through the library: the design's session, refusals, the supply policy, set fields, supplied content and keys (real programs). */
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { endOutside, fireIn, invokeIn, resumeRun } from "../src/index.js";
import { verifyRun } from "../src/verify/index.js";
import { traceBack } from "../src/provenance/backward.js";
import { resolveTarget } from "../src/provenance/targets.js";
import { readRunDirectory, type RunRead } from "../src/read-run.js";
import { firingPage, pageContext } from "../src/view/mirrors/index.js";
import { readRun, removeTempDirs, tempDir } from "./fixtures.js";
import { rechain, ADA as ADA_DOCUMENT } from "./journal-fixtures.js";
import { AS_ADA, journalOf, opened, SESSION, sessionUpTo, ADA } from "./outside-fixtures.js";
import { counting, exampleCopy, SUMMARY } from "./resume-fixtures.js";

afterAll(removeTempDirs);

/** A run's lines as kind and path, for comparing a journal's shape. */
const shape = (run: string) => readRun(run).model.read.lines.map((l) => [l.line, l.entry.kind, (l.entry as { path?: string }).path ?? ""]);
const refusal = (promise: Promise<unknown>) => promise.then(() => "it was not refused", (err: Error) => `${err.name}: ${err.message}`);

let session: string;
beforeAll(async () => {
  counting();
  session = await opened();
  await sessionUpTo(session, SESSION.length);
});

describe("the design's session, one use per command", () => {
  it("writes the 15 lines of a team run's shape, each use asked for by Ada, and ends with the team run's summary", () => {
    expect(shape(session)).toEqual([
      [1, "run_started", ""],
      [2, "invocation_started", "best-of-three"],
      [3, "firing", "best-of-three/hand-out"],
      [4, "invocation_started", "best-of-three/sim-a"],
      [5, "invocation_ended", "best-of-three/sim-a"],
      [6, "invocation_started", "best-of-three/sim-b"],
      [7, "invocation_ended", "best-of-three/sim-b"],
      [8, "invocation_started", "best-of-three/sim-c"],
      [9, "invocation_ended", "best-of-three/sim-c"],
      [10, "firing", "best-of-three/keep-most-precise"],
      [11, "invocation_started", "best-of-three/summarize"],
      [12, "invocation_ended", "best-of-three/summarize"],
      [13, "firing", "best-of-three/hand-back"],
      [14, "invocation_ended", "best-of-three"],
      [15, "run_ended", ""],
    ]);
    const { model, invocations } = readRun(session);
    const lines = model.read.lines.map((l) => l.entry as Record<string, unknown>);
    expect([model.runStarted.lock.compared.schedule, model.runStarted.supply, model.object(model.runStarted.by!)]).toEqual(["outside", { fed: false }, ADA_DOCUMENT]);
    expect(lines.map((e) => e.by === model.runStarted.by)).toEqual([true, true, true, true, false, true, false, true, false, true, true, false, true, false, true]);
    expect([lines[1]!.input, lines[2]!.stated_reason, lines[9]!.stated_reason, lines[14]!.stated_reason]).toEqual([undefined, "one study at three resolutions", "two of three succeeded; keep the most precise", "summary delivered"]);
    expect(invocations.find((i) => i.path === "best-of-three")!.output).toEqual(SUMMARY);
  });

  it("verifies with no findings; one whose actor document is gone from the store has a finding naming where it is cited first", async () => {
    expect(await verifyRun(session)).toEqual({ findings: [], information: [] });
    const copy = tempDir("pelagus-verify-");
    cpSync(session, copy, { recursive: true, verbatimSymlinks: true });
    const by = readRun(copy).model.runStarted.by!;
    rmSync(readRun(copy).store.pathOf(by), { force: true });
    expect((await verifyRun(copy)).findings).toEqual([`journal.jsonl line 1 /by: object ${by} is missing from the store`]);
  });

  it("answers the same end again from the journal, and refuses any other use once ended", async () => {
    const before = journalOf(session);
    const again = await endOutside(session, { ...AS_ADA, reason: "said again" });
    expect([again.reused, again.entries, again.state]).toEqual([true, [], "succeeded"]);
    const ended = "UseRefused: the run has ended (succeeded); open a new run to go on";
    expect(await refusal(endOutside(session, { ...AS_ADA, failed: "stop here" }))).toBe(ended);
    expect(await refusal(invokeIn(session, "sim-a", AS_ADA))).toBe(ended);
    expect(await refusal(fireIn(session, "hand-out", { ...AS_ADA, input: { samples: 400, truth: 5.0 } }))).toBe(ended);
    expect(journalOf(session).equals(before)).toBe(true);
  });
});

describe("refusals: nothing is written", () => {
  it("a hand-off whose tails have not run, an unknown name, a delivery taken already, and an end with nothing at the output", async () => {
    const run = await opened();
    await sessionUpTo(run, 2);
    const before = journalOf(run);
    expect(await refusal(fireIn(run, "keep-most-precise", AS_ADA))).toBe("UseRefused: sim-b has no use that is over: invoke it first, or leave it out with --without sim-b");
    expect(await refusal(invokeIn(run, "sim-d", AS_ADA))).toBe("UseRefused: best-of-three has no instance sim-d; its instances: sim-a, sim-b, sim-c, summarize");
    expect(await refusal(fireIn(run, "hand-in", AS_ADA))).toBe("UseRefused: best-of-three has no hyperedge hand-in; its hyperedges: hand-out, keep-most-precise, hand-back");
    expect(await refusal(invokeIn(run, "sim-a", { ...AS_ADA, delivery: "3" }))).toBe("UseRefused: the delivery of journal line 3 to sim-a was taken up by journal line 4");
    expect(await refusal(endOutside(run, AS_ADA))).toBe("UseRefused: nothing has been handed to the team's output: fire hand-back, then end; or end it with --failed <why>");
    expect(await refusal(fireIn(run, "hand-out", AS_ADA))).toBe("UseRefused: hand-out takes the team's input: give it with --input <file>");
    expect([journalOf(run).equals(before), existsSync(join(run, "lock"))]).toEqual([true, false]);
  });

  it("a hand-off added to the team after the run opened, and resumeRun on an open run", async () => {
    const copy = exampleCopy();
    copy.edit("team.yaml", "  kind: team\n", "  kind: team\n  schedule: { kind: none }\n");
    const run = await opened(copy.team);
    await sessionUpTo(run, 1);
    const before = journalOf(run);
    copy.edit("team.yaml", "    hand-back: { from: summarize, to: output }", "    hand-back: { from: summarize, to: output }\n    retry: { from: summarize, to: output }");
    expect(await refusal(invokeIn(run, "sim-a", AS_ADA))).toBe("UseRefused: this version cannot add to an open run (added: hyperedge best-of-three/retry); open a new run with the changed team, or remove the addition to continue this one");
    expect(await refusal(resumeRun(run))).toBe("ResumeRefused: resume refused: this is an open run; there is no root of ours to continue: use pelagus resume, which recovers it, or the open-run commands");
    expect([journalOf(run).equals(before), existsSync(join(run, "lock"))]).toEqual([true, false]);
  });
});

describe("a whole input supplied to a node a hand-off feeds", () => {
  const simC = { estimate: 4.925098, resolution: 1, seed: 3, uncertainty: 0.049911 };

  it("is refused in a run that recorded the default policy, with the design's text, nothing written", async () => {
    const run = await opened();
    await sessionUpTo(run, 5);
    const before = journalOf(run);
    expect(await refusal(invokeIn(run, "summarize", { ...AS_ADA, input: simC }))).toBe(
      [
        "UseRefused: summarize is fed by the hand-off keep-most-precise, so its input comes from a delivery.",
        "Fix: fire keep-most-precise (choose tails with --tail, or leave one out with --without), then",
        "invoke summarize; to change one field of that delivery, use --set <field>=<json>. This run does not",
        "allow a whole input to be supplied to a step a hand-off feeds (recorded when it was opened).",
      ].join("\n"),
    );
    expect(journalOf(run).equals(before)).toBe(true);
  });

  it("is taken in a run that recorded it as allowed; verify reads the policy the run recorded", async () => {
    const run = await opened(undefined, { supplyToFed: true });
    const answer = await invokeIn(run, "summarize", { ...AS_ADA, input: simC });
    expect([answer.invocation?.state, answer.invocation?.input_from, readRun(run).model.read.lines[2]!.entry]).toMatchObject(["succeeded", { supplied: "person Ada" }, { firing: null }]);
    expect((await verifyRun(run)).findings).toEqual([]);
    const tampered = tempDir("pelagus-verify-");
    cpSync(run, tampered, { recursive: true, verbatimSymlinks: true });
    rechain(join(tampered, "journal.jsonl"), (e) => (e[0]!.supply.fed = false));
    expect((await verifyRun(tampered)).findings).toEqual(["journal.jsonl line 3: attempt 1 of best-of-three/summarize: a whole input was supplied to summarize, which the hand-off keep-most-precise feeds; the run's policy (recorded at line 1) does not allow it"]);
  });
});

describe("a field set on a delivery", () => {
  it("is recorded with the input it made; a field on a path that does not exist, or a value the input schema forbids, is refused before anything is written", async () => {
    const run = await opened();
    await sessionUpTo(run, 1);
    const before = journalOf(run);
    expect(await refusal(invokeIn(run, "sim-a", { ...AS_ADA, set: { "study.samples": 800 } }))).toBe("UseRefused: --set study.samples: the delivery has no field study holding an object");
    expect(journalOf(run).equals(before)).toBe(true);
    const answer = await invokeIn(run, "sim-a", { ...AS_ADA, set: { samples: 800 }, reason: "first look with more events" });
    const started = readRun(run).model.read.lines[3]!.entry as { set?: object; input?: { samples: number } };
    expect([answer.invocation?.input_from, started.set, started.input?.samples]).toEqual([{ firing: "best-of-three/hand-out", line: 3, set: { samples: 800 } }, { samples: 800 }, 800]);
    const afterSet = journalOf(run);
    expect(await refusal(invokeIn(run, "sim-b", { ...AS_ADA, set: { samples: "many" } }))).toBe(
      "UseRefused: --set samples: with this set, sim-b's input does not satisfy its input schema (/samples: must be integer); nothing was written, and the delivery of journal line 3 still waits",
    );
    expect(await refusal(invokeIn(run, "sim-c", { ...AS_ADA, set: { colour: "red" } }))).toBe(
      "UseRefused: --set colour: with this set, sim-c's input does not satisfy its input schema (/: must NOT have additional properties); nothing was written, and the delivery of journal line 3 still waits",
    );
    expect(journalOf(run).equals(afterSet)).toBe(true);
    const still = await invokeIn(run, "sim-c", AS_ADA);
    expect([still.invocation?.state, still.invocation?.input_from]).toEqual(["succeeded", { firing: "best-of-three/hand-out", line: 3, set: {} }]);
    expect((await verifyRun(run)).findings).toEqual([]);
    const tampered = tempDir("pelagus-verify-");
    cpSync(run, tampered, { recursive: true, verbatimSymlinks: true });
    rechain(join(tampered, "journal.jsonl"), (e) => (e[3]!.input.samples = 900));
    expect((await verifyRun(tampered)).findings).toEqual(["journal.jsonl line 4: attempt 1 of best-of-three/sim-a: its input is not what firing line 3 delivered to sim-a, with the fields set replaced"]);
  });
});

describe("the team's input, supplied", () => {
  it("that fails the team's input schema is a refused item, and the hand-off does not fire", async () => {
    const run = await opened();
    const answer = await fireIn(run, "hand-out", { ...AS_ADA, input: { samples: 5, truth: 5.0 } });
    const firing = readRun(run).firings[0]!;
    expect([answer.firing?.outcome, firing.items[0]!.state, firing.items[0]!.failure?.class, "value" in firing.items[0]!]).toEqual(["not_fired", "refused", "input_invalid", false]);
    expect((await verifyRun(run)).findings).toEqual([]);
  });
});

describe("supplied content", () => {
  /** The example with its study and simulation requests open to more fields, so a study can carry a file. */
  function openExample(): string {
    const copy = exampleCopy();
    for (const schema of ["schemas/study.json", "schemas/simulation-request.json"]) copy.edit(schema, '"additionalProperties": false', '"additionalProperties": true');
    return copy.team;
  }

  it("naming content already in the run is refused; a file is stored; a copy of a node's file is the same content, which verify reports", async () => {
    const run = await opened(openExample());
    await sessionUpTo(run, 2);
    const before = journalOf(run);
    const named = { samples: 400, truth: 5, notes: { $content: `sha256:${"0".repeat(64)}`, media_type: "text/plain", bytes: 1 } };
    expect(await refusal(fireIn(run, "hand-out", { ...AS_ADA, input: named }))).toBe("UseRefused: --input: /notes: a supplied value may not name content already in the run; files reach a node only through a hand-off");
    expect(journalOf(run).equals(before)).toBe(true);
    const files = tempDir("pelagus-files-");
    writeFileSync(join(files, "notes.txt"), "a first look\n");
    const events = readRun(run).invocations.find((i) => i.path === "best-of-three/sim-a")!;
    const store = readRun(run).store;
    const manifest = store.readJson(events.files!.$content) as { entries: Record<string, { digest: string }> };
    writeFileSync(join(files, "events.csv"), readFileSync(store.pathOf(manifest.entries["events.csv"]!.digest)));
    const answer = await fireIn(run, "hand-out", { ...AS_ADA, input: { samples: 400, truth: 5, notes: { $file: "notes.txt" }, events: { $file: "events.csv" } }, files });
    expect(answer.firing?.outcome).toBe("delivered");
    const item = readRun(run).firings[1]!.items[0]!;
    // sha256 of "a first look\n", computed with sha256sum.
    expect((item.value as { notes: { $content: string } }).notes).toEqual({ $content: "sha256:bd8bfdf118b7c04d0348ebbe9964895d39cbdcad1d90bc3ae7dcf96be90b6f76", media_type: "text/plain", bytes: 13, name: "notes.txt" });
    expect(await verifyRun(run)).toEqual({
      findings: [],
      information: [
        "the run is open: it has no run_ended entry, and 1 attempt(s) have not ended",
        "journal.jsonl line 6: the value supplied at /events is the same content as sim-a's events.csv (line 5), not handed on by a hand-off (equal bytes; evidence: consistent)",
      ],
    });
    const read = readRunDirectory(run) as RunRead;
    expect(firingPage(pageContext(read, run), read.model.firings[1]!)).toContain(
      "**Same content.** /events: supplied by person Ada; the same content as sim-a's events.csv (line 5),\nnot handed on by a hand-off (equal bytes).",
    );
  });
});

describe("keys", () => {
  it("answer the same call from the journal, refuse another call under one key, and ignore the stated reason", async () => {
    const run = await opened();
    await fireIn(run, "hand-out", { ...AS_ADA, input: { samples: 400, truth: 5 }, key: "hand-out" });
    const first = await invokeIn(run, "sim-a", { ...AS_ADA, key: "sim-a", set: { samples: 800 } });
    const before = journalOf(run);
    const again = await invokeIn(run, "sim-a", { ...AS_ADA, key: "sim-a", set: { samples: 800 }, reason: "another reason" });
    expect([again.reused, again.entries, again.invocation?.record]).toEqual([true, [], first.invocation?.record]);
    expect((await fireIn(run, "hand-out", { ...AS_ADA, input: { samples: 400, truth: 5 }, key: "hand-out" })).reused).toBe(true);
    expect(await refusal(invokeIn(run, "sim-a", { ...AS_ADA, key: "sim-a", set: { samples: 1600 } }))).toBe("UseRefused: --key sim-a names the use at journal line 4, which was another call: --set differs; use another key for another call");
    expect(await refusal(fireIn(run, "hand-out", { ...AS_ADA, input: { samples: 800, truth: 5 }, key: "hand-out" }))).toBe("UseRefused: --key hand-out names the use at journal line 3, which was another call: --input differs; use another key for another call");
    await invokeIn(run, "sim-b", AS_ADA);
    await invokeIn(run, "sim-c", AS_ADA);
    await fireIn(run, "keep-most-precise", { ...AS_ADA, key: "keep", without: ["sim-b"] });
    expect(await refusal(fireIn(run, "keep-most-precise", { ...AS_ADA, key: "keep" }))).toBe("UseRefused: --key keep names the use at journal line 10, which was another call: --without differs; use another key for another call");
    expect(await refusal(fireIn(run, "keep-most-precise", { ...AS_ADA, key: "keep", without: ["sim-b"], tails: { "sim-a": "best-of-three/sim-a" } }))).toBe("UseRefused: --key keep names the use at journal line 10, which was another call: --tail differs; use another key for another call");
    expect(journalOf(run).subarray(0, before.length).equals(before)).toBe(true);
    expect((await verifyRun(run)).findings).toEqual([]);
  });
});

describe("refusals that say what to do", () => {
  it("names the nearest uses for a --tail that names none, and the line that took the last delivery", async () => {
    const run = await opened();
    await sessionUpTo(run, 4);
    const before = journalOf(run);
    expect(await refusal(fireIn(run, "keep-most-precise", { ...AS_ADA, tails: { "sim-a": "sim-a@2" } }))).toBe(
      "UseRefused: --tail sim-a=sim-a@2: that is not a use of sim-a in this run that is over; nearest: best-of-three/sim-a",
    );
    // What the second of two commands asking for sim-a at once is told: the first took the delivery.
    expect(await refusal(invokeIn(run, "sim-a", AS_ADA))).toBe(
      "UseRefused: sim-a has no delivery waiting: the last delivery to it (journal line 3) was taken up by journal line 4; fire hand-out first",
    );
    expect(journalOf(run).equals(before)).toBe(true);
  });

  it("gives the supplied-value message for any $content in a supplied value, well formed or not", async () => {
    const run = await opened();
    const input = { samples: 400, truth: 5, notes: { $content: "not a digest" } };
    expect(await refusal(fireIn(run, "hand-out", { ...AS_ADA, input }))).toBe(
      "UseRefused: --input: /notes: a supplied value may not name content already in the run; files reach a node only through a hand-off",
    );
    const files = tempDir("pelagus-files-");
    expect(await refusal(fireIn(run, "hand-out", { ...AS_ADA, input: { samples: 400, truth: 5, notes: { $file: "missing.txt" } }, files }))).toBe("UseRefused: --input: /notes: $file 'missing.txt' does not exist");
  });

  it("a trace names the definitions it met, never a use: hand-out@2 ran under the hyperedge hand-out", () => {
    const model = readRunDirectory(join(import.meta.dirname, "fixtures/open-v1/rounds")) as RunRead;
    const trace = traceBack(model.model, resolveTarget(model.model, "best-of-three/sim-a@2", {}));
    expect(trace.definitions.map((d) => d.label)).toEqual(["node simulate", "hyperedge hand-out"]);
  });
});
