import { appendFileSync, chmodSync, cpSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { canonicalJson, digestOfBytes, digestOfFile } from "../src/digest.js";
import { releaseLock, takeLock } from "../src/journal/lock.js";
import { runTeam } from "../src/run.js";
import { verifyRun } from "../src/verify/index.js";
import { readRun, removeTempDirs, tempDir } from "./fixtures.js";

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
