import { appendFileSync, chmodSync, cpSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { canonicalJson, digestOfBytes, digestOfFile } from "../src/digest.js";
import { releaseLock, takeLock } from "../src/journal/lock.js";
import { runTeam } from "../src/run.js";
import { verifyRun } from "../src/verify/index.js";
import { numbers, programNode, readRun, removeTempDirs, teamNode, tempDir, writeFiles } from "./fixtures.js";
import { FIXTURE, RESUMED } from "./inspect-fixtures.js";
import { rechain } from "./journal-fixtures.js";

afterAll(removeTempDirs);

const repo = resolve(import.meta.dirname, "../../..");
const example = join(repo, "examples/best-of-three");
const input = JSON.parse(readFileSync(join(example, "input.json"), "utf8"));
let plain: string;
let withValidator: string;

beforeAll(async () => {
  process.env.PYTHONPATH = join(repo, "packages/sdk-python/src");
  plain = (await runTeam(join(example, "team.yaml"), input, { runsDir: tempDir("pelagus-runs-") })).dir;
  const dir = tempDir("pelagus-example-");
  cpSync(example, dir, { recursive: true });
  const team = parse(readFileSync(join(dir, "team.yaml"), "utf8"));
  team.driver.hyperedges["keep-most-precise"].admit = {
    validators: [{ id: "fine", command: ["python3", "-c", "import pelagus_sdk\nif pelagus_sdk.item()['value']['resolution'] > 1.5: pelagus_sdk.reject('too coarse')\npelagus_sdk.accept()"] }],
  };
  writeFileSync(join(dir, "team.yaml"), stringify(team));
  withValidator = (await runTeam(join(dir, "team.yaml"), input, { runsDir: tempDir("pelagus-runs-") })).dir;
});

function copyOf(run: string): string {
  const dir = tempDir("pelagus-verify-");
  cpSync(run, dir, { recursive: true, verbatimSymlinks: true });
  return dir;
}

/** A copy of `run` whose journal ends at line `n`, that line changed by `edit` (written canonically, so it still chains). */
function editedAt(run: string, n: number, edit: (entry: Record<string, any>) => void): string {
  const dir = copyOf(run);
  const lines = readFileSync(join(dir, "journal.jsonl"), "utf8").split("\n").slice(0, n);
  const entry = JSON.parse(lines[n - 1]!);
  edit(entry);
  lines[n - 1] = canonicalJson(entry);
  writeFileSync(join(dir, "journal.jsonl"), `${lines.join("\n")}\n`);
  return dir;
}

const findingsOf = async (dir: string) => (await verifyRun(dir)).findings;

describe("verifying a run offline", () => {
  it("finds nothing in the example, with or without validator programs, whose verdicts it replays", async () => {
    expect(await verifyRun(plain)).toEqual({ findings: [], information: [] });
    expect(await verifyRun(withValidator)).toEqual({ findings: [], information: [] });
    const keep = readRun(withValidator).firings.find((f) => f.path === "best-of-three/keep-most-precise")!;
    expect(keep.programs.map((p) => [p.stage, p.validator, p.item, p.output])).toEqual([
      ["validator", "fine", 0, { accept: false, reasons: ["too coarse"] }],
      ["validator", "fine", 2, { accept: true }],
    ]);
  });

  it("finds a ranking that does not follow from the items", async () => {
    const dir = editedAt(plain, 10, (e) => e.combine.ranking.reverse());
    expect(await findingsOf(dir)).toEqual([expect.stringMatching(/^journal\.jsonl line 10: firing best-of-three\/keep-most-precise: the recorded combine differs from the recomputation: /)]);
  });

  it("finds a selection naming a unit that does not exist", async () => {
    const dir = editedAt(plain, 10, (e) => (e.selection = [5]));
    expect(await findingsOf(dir)).toEqual(["journal.jsonl line 10: firing best-of-three/keep-most-precise: the recorded selection differs from the recomputation: recorded [5], recomputed [0]"]);
  });

  it("finds an admission that its recorded verdict contradicts", async () => {
    const dir = editedAt(withValidator, 10, (e) => (e.programs[1].output = { accept: false, reasons: ["too coarse"] }));
    expect((await findingsOf(dir))[0]).toMatch(/^journal\.jsonl line 10: firing best-of-three\/keep-most-precise: the recorded admissions differs from the recomputation: /);
  });

  it("finds a firing id that does not follow from its tails", async () => {
    const dir = editedAt(plain, 10, (e) => (e.id = digestOfBytes("another firing")));
    expect(await findingsOf(dir)).toEqual(["journal.jsonl line 10: firing best-of-three/keep-most-precise: its id does not follow from its run, path, hyperedge and tails"]);
  });

  it("finds a wrong idempotency key and an input the firing did not deliver; reports the unfinished run as information", async () => {
    expect(await verifyRun(editedAt(plain, 8, (e) => (e.idempotency_key = digestOfBytes("another key"))))).toEqual({
      findings: ["journal.jsonl line 8: attempt 1 of best-of-three/sim-c: its idempotency key does not follow from its firing, path and node"],
      information: ["the run is interrupted: it has no run_ended entry, and 2 attempt(s) have not ended"],
    });
    expect(await findingsOf(editedAt(plain, 8, (e) => (e.input.seed = 99)))).toEqual(["journal.jsonl line 8: attempt 1 of best-of-three/sim-c: its input is not what firing line 3 delivered to sim-c"]);
  });

  it("finds an output that does not satisfy its node's output schema", async () => {
    const findings = await findingsOf(editedAt(plain, 9, (e) => delete e.output.uncertainty));
    expect(findings).toEqual([expect.stringMatching(/^journal\.jsonl line 9: the output of best-of-three\/sim-c does not satisfy its node's output schema: /)]);
  });

  it("finds a stored file whose content changed", async () => {
    const dir = copyOf(plain);
    const { invocations, store } = readRun(dir);
    const simC = invocations.find((i) => i.path === "best-of-three/sim-c")!;
    const digest = (store.readJson(simC.files!.$content) as { entries: Record<string, { digest: string }> }).entries["events.csv"]!.digest;
    const events = store.pathOf(digest);
    chmodSync(events, 0o644);
    appendFileSync(events, "1");
    expect(await findingsOf(dir)).toEqual([`journal.jsonl line 9 /files (a file of that tree): object ${digest} has changed: its content now has digest ${digestOfFile(events)}`]);
  });

  it("finds a deleted line, naming where the chain breaks", async () => {
    const dir = copyOf(plain);
    const lines = readFileSync(join(dir, "journal.jsonl"), "utf8").split("\n");
    lines.splice(5, 1);
    writeFileSync(join(dir, "journal.jsonl"), lines.join("\n"));
    expect(await findingsOf(dir)).toEqual(["journal.jsonl line 6 is not a valid entry: its seq is 7, not 6. The history cannot be read."]);
  });

  it("reports a bad final line and an accepted definition change as information, not findings", async () => {
    const dir = copyOf(plain);
    const lines = readFileSync(join(dir, "journal.jsonl"), "utf8").trim().split("\n");
    const last = JSON.parse(lines.at(-1)!);
    const old = readRun(plain).model.runStarted.definitions.nodes["best-of-three/sim-a"]!;
    const now = digestOfBytes("new");
    const accepted = { "best-of-three/sim-a": { old, new: now, note: "accepted without re-running" } };
    const control = { kind: "control", seq: last.seq + 1, prev: digestOfBytes(lines.at(-1)!), at: last.at, verb: "resume", epoch: 2, changed: {}, accepted, notes: [], rerun_changed: false, assume_stopped: false };
    appendFileSync(join(dir, "journal.jsonl"), `${canonicalJson(control)}\n{"at":`);
    expect(await verifyRun(dir)).toEqual({
      findings: [],
      information: [
        "journal.jsonl line 17 is cut short (it has no newline); it is not verified",
        `journal.jsonl line 16: the change of best-of-three/sim-a from ${old} to ${now} was accepted (accepted without re-running)`,
      ],
    });
  });

  it("finds a complete final line that is not a valid entry when no engine holds the run, and only reports it while one does", async () => {
    const dir = copyOf(plain);
    const last = readFileSync(join(dir, "journal.jsonl"), "utf8").trim().split("\n").at(-1)!;
    appendFileSync(join(dir, "journal.jsonl"), `${last}\n`);
    const what = "journal.jsonl line 16 is not a valid entry (its seq is 15, not 16)";
    expect(await verifyRun(dir)).toEqual({ findings: [`${what}, and no engine holds the run to be writing it`], information: [] });
    takeLock(dir);
    try {
      expect(await verifyRun(dir)).toEqual({ findings: [], information: [`${what}; it is not verified`] });
    } finally {
      releaseLock(dir);
    }
  });
});

/** A copy of a run whose journal `edit` changed, re-chained so that only the edit is left to find. */
function tampered(run: string, edit: Parameters<typeof rechain>[1]): string {
  const dir = copyOf(run);
  rechain(join(dir, "journal.jsonl"), edit);
  return dir;
}

describe("a hand-off's items, checked against the entries they cite", () => {
  it("finds nothing in the frozen example, nor in a run resumed with --rerun-changed, whose excluded hand-off is checked like any entry", async () => {
    expect(await findingsOf(copyOf(FIXTURE))).toEqual([]);
    expect(await findingsOf(copyOf(RESUMED("rerun")))).toEqual([]);
  });

  it("finds an item whose value is not the output it cites, though its stages, its delivery and the next input were made to agree", async () => {
    const dir = tampered(FIXTURE, (e) => {
      // keep-most-precise (line 10): sim-c's item, its unit, its rank and the delivery say 0.03; summarize's input (line 11) too.
      e[9]!.items[2].value.uncertainty = 0.03;
      e[9]!.combine.units[0].value.uncertainty = 0.03;
      e[9]!.combine.ranking[0].value = 0.03;
      e[9]!.deliveries[0].value.uncertainty = 0.03;
      e[10]!.input.uncertainty = 0.03;
    });
    expect(await findingsOf(dir)).toEqual(["journal.jsonl line 10: firing best-of-three/keep-most-precise: item 2 (sim-c) differs from line 9, the entry it cites: its value differs"]);
  });

  it("finds an item whose state is not the state of the entry it cites", async () => {
    const dir = tampered(FIXTURE, (e) => {
      e[9]!.items[1].state = "refused";
      e[9]!.admissions[1].reasons = ["source refused"];
    });
    expect(await findingsOf(dir)).toEqual(["journal.jsonl line 10: firing best-of-three/keep-most-precise: item 1 (sim-b) differs from line 7, the entry it cites: its state differs"]);
  });

  it("finds an item that cites another instance's end", async () => {
    const simC = readRun(FIXTURE).model.read.lines[8]!.digest;
    const dir = tampered(FIXTURE, (e) => (e[9]!.items[0].record = simC));
    expect(await findingsOf(dir)).toContain("journal.jsonl line 10: firing best-of-three/keep-most-precise: item 0 (sim-a) cites line 9, an entry of best-of-three/sim-c, not of sim-a in the team attempt the firing belongs to");
  });

  it("checks an excluded hand-off's items too", async () => {
    const dir = tampered(RESUMED("rerun"), (e) => {
      // The hand-off at line 10, excluded by the resume at line 11: sim-a's item, its unit and its rank say 0.09.
      e[9]!.items[0].value.uncertainty = 0.09;
      e[9]!.combine.units[1].value.uncertainty = 0.09;
      e[9]!.combine.ranking[1].value = 0.09;
    });
    expect(await findingsOf(dir)).toEqual(["journal.jsonl line 10: firing best-of-three/keep-most-precise: item 0 (sim-a) differs from line 5, the entry it cites: its value differs"]);
  });

  it("checks an item of a field endpoint at the field", async () => {
    const write = "import json,os\nopen(os.environ['PELAGUS_OUTPUT'],'w').write(json.dumps({'result': {'score': 3}, 'note': 1}))";
    const echo = "import os,shutil\nshutil.copy(os.environ['PELAGUS_INPUT'], os.environ['PELAGUS_OUTPUT'])";
    const scored = { type: "object", required: ["result"], properties: { result: { type: "object", properties: { score: { type: "number" } } } } };
    const files = writeFiles({
      "x.json": numbers("x"),
      "score.json": scored,
      "n.json": { type: "number" },
      "a.yaml": programNode("a", "x.json", "score.json", ["python3", "-c", write]),
      "b.yaml": programNode("b", "n.json", "n.json", ["python3", "-c", echo]),
      "team.yaml": teamNode("t", "x.json", "n.json", { a: "a.yaml", b: "b.yaml" }, { in: { from: "input", to: "a" }, pick: { from: "a.result.score", to: "b" }, back: { from: "b", to: "output" } }),
    });
    const run = (await runTeam(join(files, "team.yaml"), { x: 1 }, { runsDir: tempDir("pelagus-runs-") })).dir;
    expect(readRun(run).firings.find((f) => f.path === "t/pick")!.items[0]!.value).toBe(3);
    expect(await findingsOf(run)).toEqual([]);
    const dir = tampered(run, (e) => {
      // pick (line 6): a's item, its unit and its delivery say 4; b's input (line 7) too.
      e[5]!.items[0].value = 4;
      e[5]!.combine.units[0].value = 4;
      e[5]!.deliveries[0].value = 4;
      e[6]!.input = 4;
    });
    expect(await findingsOf(dir)).toEqual(["journal.jsonl line 6: firing t/pick: item 0 (a) differs from line 5, the entry it cites: its value differs"]);
  });
});
