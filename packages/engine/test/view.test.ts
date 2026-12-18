import { createHash } from "node:crypto";
import { appendFileSync, closeSync, cpSync, lstatSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { FiringRecord, InvocationRecord, RunRecord } from "@pelagus/spec";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ContentStore } from "../src/content/store.js";
import { digestOfFile } from "../src/digest.js";
import { runTeam } from "../src/run.js";
import { createValidator } from "../src/validate.js";
import { buildView } from "../src/view/index.js";
import { renderView } from "../src/view/records.js";
import { deadPid, readRun, removeTempDirs, tempDir } from "./fixtures.js";
import { singleNode } from "./inspect-fixtures.js";
import { openExample } from "./journal-fixtures.js";

afterAll(removeTempDirs);

const repo = resolve(import.meta.dirname, "../../..");
const example = join(repo, "examples/best-of-three");
beforeAll(() => {
  process.env.PYTHONPATH = join(repo, "packages/sdk-python/src");
});

const record = (dir: string, id: string) => JSON.parse(readFileSync(join(dir, "records", id, "record.json"), "utf8"));
let exampleRun: string;

describe("the view of the example", () => {
  beforeAll(async () => {
    exampleRun = (await runTeam(join(example, "team.yaml"), JSON.parse(readFileSync(join(example, "input.json"), "utf8")), { runsDir: tempDir("pelagus-runs-") })).dir;
  });

  it("numbers each record by the journal line that completed it, and every record has its schema's form", () => {
    expect(readdirSync(join(exampleRun, "records"))).toEqual([
      "0003-firing-best-of-three.hand-out",
      "0005-invocation-best-of-three.sim-a",
      "0007-invocation-best-of-three.sim-b",
      "0009-invocation-best-of-three.sim-c",
      "0010-firing-best-of-three.keep-most-precise",
      "0012-invocation-best-of-three.summarize",
      "0013-firing-best-of-three.hand-back",
      "0014-invocation-best-of-three",
    ]);
    const schemas = createValidator();
    for (const id of readdirSync(join(exampleRun, "records"))) {
      const r = record(exampleRun, id);
      expect(schemas.check(r.kind === "firing" ? FiringRecord : InvocationRecord, r).errors).toEqual([]);
    }
    const run = JSON.parse(readFileSync(join(exampleRun, "run.json"), "utf8"));
    expect(schemas.check(RunRecord, run).errors).toEqual([]);
    expect(run).toMatchObject({ node: "best-of-three", status: "succeeded", output: "0014-invocation-best-of-three" });
  });

  it("shows a firing as its journal entry says, values resolved and sources named by record", () => {
    const keep = record(exampleRun, "0010-firing-best-of-three.keep-most-precise");
    const entry = readRun(exampleRun).firings.find((f) => f.path === "best-of-three/keep-most-precise")!;
    expect(keep.admissions).toEqual(entry.admissions);
    expect(keep.combine.ranking).toEqual([{ item: 2, value: 0.049911 }, { item: 0, value: 0.094547 }]);
    expect(keep.selection).toEqual([0]);
    expect(keep.items.map((i: { instance: string; record: string }) => [i.instance, i.record])).toEqual([
      ["sim-a", "0005-invocation-best-of-three.sim-a"],
      ["sim-b", "0007-invocation-best-of-three.sim-b"],
      ["sim-c", "0009-invocation-best-of-three.sim-c"],
    ]);
    expect(keep.deliveries[0].value).toMatchObject({ seed: 3, resolution: 1 });
    expect(record(exampleRun, "0012-invocation-best-of-three.summarize").firing).toBe("0010-firing-best-of-three.keep-most-precise");
  });

  it("links attachments to the stored files", () => {
    const events = join(exampleRun, "records/0009-invocation-best-of-three.sim-c/files/events.csv");
    expect(lstatSync(events).isSymbolicLink()).toBe(true);
    expect(realpathSync(events).startsWith(join(realpathSync(exampleRun), "store/sha256/"))).toBe(true);
    expect(`sha256:${readlinkSync(events).split("/").pop()}`).toBe(digestOfFile(events));
    expect(record(exampleRun, "0009-invocation-best-of-three.sim-c").files).toEqual(["files/events.csv"]);
  });
});

describe("the pages in the view", () => {
  it("writes run.md beside run.json and a mirror.md beside each record, inside the view", () => {
    expect(lstatSync(join(exampleRun, "run.md")).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(exampleRun, "run.md"))).toMatch(/^views\/15-[0-9a-f]{4}\/run\.md$/);
    expect(readFileSync(join(exampleRun, "run.md"), "utf8").split("\n").slice(0, 3)).toEqual([
      "# best-of-three finished, with 1 of 4 steps failed",
      "",
      "Run the same toy measurement with three detector resolutions, keep the most precise result, and",
    ]);
    for (const id of readdirSync(join(exampleRun, "records"))) expect(lstatSync(join(exampleRun, "records", id, "mirror.md")).isFile(), id).toBe(true);
    expect(readFileSync(join(exampleRun, "records/0007-invocation-best-of-three.sim-b/mirror.md"), "utf8").split("\n")[0]).toBe("# sim-b failed: its output did not match its schema");
  });

  it("links a stored file an output names under values/, where its page points", () => {
    const csv = "a,b\n1,2\n3,4\n5,6\n";
    const digest = `sha256:${createHash("sha256").update(csv).digest("hex")}`;
    const run = singleNode({ report: { $content: digest, media_type: "text/csv", bytes: 16, name: "table.csv" } }, { type: "object" });
    expect(run.store.putBytes(Buffer.from(csv)).digest).toBe(digest);
    buildView(run.dir, false);
    const link = join(run.dir, "records/0005-invocation-t.check/values/report/table.csv");
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readFileSync(link, "utf8")).toBe(csv);
    expect(readFileSync(join(run.dir, "records/0005-invocation-t.check/mirror.md"), "utf8")).toContain("| report | file [table.csv](values/report/table.csv) (16 bytes, text/csv), stored |");
  });
});

describe("rebuilding a view", () => {
  function copyOfExample(): string {
    const dir = tempDir("pelagus-view-");
    cpSync(exampleRun, dir, { recursive: true, verbatimSymlinks: true });
    return dir;
  }

  it("replaces records/ in one step and leaves a file a reader holds open readable", () => {
    const dir = copyOfExample();
    const before = readlinkSync(join(dir, "records"));
    const fd = openSync(join(dir, "records/0014-invocation-best-of-three/record.json"), "r");
    try {
      buildView(dir, false);
      const after = readlinkSync(join(dir, "records"));
      expect(after).not.toBe(before);
      expect(readdirSync(join(dir, "views"))).toEqual([after.split("/")[1]]);
      const buffer = Buffer.alloc(64);
      expect(buffer.subarray(0, readSync(fd, buffer, 0, 64, 0)).toString()).toMatch(/^\{\n {2}"kind": "invocation"/);
    } finally {
      closeSync(fd);
    }
  });

  it("removes a temporary link left by a process that no longer exists", () => {
    const dir = copyOfExample();
    const dead = deadPid();
    symlinkSync("views/nowhere/records", join(dir, `records.tmp-${dead}`));
    buildView(dir, false);
    expect(lstatSync(join(dir, `records.tmp-${dead}`), { throwIfNoEntry: false })).toBeUndefined();
  });

  it("from a journal with a bad final line shows the entries before it, with a note", () => {
    const dir = copyOfExample();
    appendFileSync(join(dir, "journal.jsonl"), '{"at":');
    expect(buildView(dir, false)).toMatchObject({ run: { status: "succeeded", notes: ["journal.jsonl line 16 is cut short (6 bytes); this view shows the entries before it"] } });
  });

  it("of a run that never started says so and writes no view", () => {
    const dir = tempDir("pelagus-view-");
    writeFileSync(join(dir, "journal.jsonl"), "");
    expect(buildView(dir, false)).toEqual({ notStarted: "the run never started: its journal has no entry" });
    expect(readdirSync(dir)).toEqual(["journal.jsonl"]);
  });

  it("marks a record kept under an earlier definition", () => {
    const { model } = readRun(exampleRun);
    const ended = model.invocations.get("best-of-three/sim-a")![0]!.ended!;
    const mark = { path: "best-of-three/sim-a", old: "sha256:old", new: "sha256:new", control: "sha256:control" };
    model.earlierDefinitions.set(ended.digest, mark);
    const rendered = renderView(model, []).records.find((r) => r.id === "0005-invocation-best-of-three.sim-a")!;
    expect(rendered.record.produced_under_earlier_definition).toEqual(mark);
    expect(new ContentStore(exampleRun).has(ended.entry.files!.$content)).toBe(true);
  });
});

describe("the view of a run driven from outside", () => {
  const validator = createValidator();
  const schemaOf = (file: string) => JSON.parse(readFileSync(join(repo, "packages/spec/schemas", `${file}.schema.json`), "utf8"));

  it("writes records valid against the exported schemas, the root's with no input of its own and every one with who asked", () => {
    const { dir } = openExample();
    expect(buildView(dir, false)).toMatchObject({ run: { status: "succeeded" } });
    for (const id of readdirSync(join(dir, "records"))) {
      const schema = schemaOf(id.includes("-firing-") ? "firing-record" : "invocation-record");
      expect([id, validator.check(schema, record(dir, id))]).toEqual([id, { ok: true, errors: [] }]);
    }
    expect(validator.check(schemaOf("run-record"), JSON.parse(readFileSync(join(dir, "run.json"), "utf8")))).toEqual({ ok: true, errors: [] });
    const root = record(dir, "0014-invocation-best-of-three");
    const handOut = record(dir, "0003-firing-best-of-three.hand-out");
    expect(["input" in root, root.by]).toEqual([false, handOut.by]);
    expect([handOut.by, handOut.stated_reason]).toEqual([{ format: "pelagus-actor/1", kind: "person", name: "Yue", stated: {} }, "one study at three resolutions"]);
    expect(record(dir, "0005-invocation-best-of-three.sim-a").by).toEqual(handOut.by);
  });

  it("says an idle run is open, with no end", () => {
    const { dir } = openExample(7);
    const run = JSON.parse(JSON.stringify((buildView(dir, false) as { run: object }).run));
    expect([run.status, "endedAt" in run, validator.check(schemaOf("run-record"), run).ok]).toEqual(["open", false, true]);
  });
});
