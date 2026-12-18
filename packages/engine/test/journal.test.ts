import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { canonicalJson, digestOfBytes } from "../src/digest.js";
import { lockHeld, takeLock, takeOverLock } from "../src/journal/lock.js";
import { PROC, processInfo, type ProcFs } from "../src/process.js";
import { readJournal } from "../src/journal/reader.js";
import { JournalWriter, setAsideFinalLine } from "../src/journal/writer.js";
import { createValidator } from "../src/validate.js";
import { deadPid, removeTempDirs, tempDir, waitFor } from "./fixtures.js";
import { AT, control, ended, journalDir, runStarted, started, ZERO } from "./journal-fixtures.js";

afterAll(removeTempDirs);

const validator = createValidator();
const read = (file: string) => readJournal(file, validator);

const LINE1 =
  '{"at":"2026-12-16T00:00:00.000Z","definitions":{"hyperedges":{},"labels":{},"nodes":{},"teams":{}},"journal":"pelagus-journal/1","kind":"run_started",' +
  `"lock":{"compared":{"context":null,"retention":{},"schedule":"serial","seed":null},"definitions":{"implementations":"${ZERO}","team":"${ZERO}"},` +
  '"recorded":{"engine":"0.0.0","host":"h","manifest":"/m","node":"v24","platform":"linux-x64"}},"prev":null,"run":"r1","seq":1}';
const LINE1_DIGEST = "sha256:e563657fe96ad2ff77d8c20595c41bfee57f8a140c7fad4f677a759aed8332a0";
const LINE2 = `{"at":"2026-12-16T00:00:01.000Z","kind":"run_ended","prev":"${LINE1_DIGEST}","seq":2,"state":"succeeded"}`;

/** A journal of the given lines (each written with its newline). */
function journalOf(...lines: string[]): string {
  const file = join(tempDir("pelagus-journal-"), "journal.jsonl");
  writeFileSync(file, lines.map((l) => `${l}\n`).join(""));
  return file;
}

/** Valid lines 1 to 4: run_started, a root attempt started and ended, run_ended. */
function fourLines(): string[] {
  const { file, append } = journalDir();
  append(runStarted());
  const s = append(started({ path: "t", node: ZERO }));
  append(ended({ path: "t", started: s, output: { x: 1 } }));
  append({ kind: "run_ended", at: AT, state: "succeeded" });
  return readFileSync(file, "utf8").split("\n").slice(0, 4);
}

describe("the journal writer", () => {
  it("writes each entry as one canonical line, chained by seq and prev", () => {
    const file = join(tempDir(), "journal.jsonl");
    writeFileSync(file, "");
    const writer = JournalWriter.create(file);
    expect(writer.append(runStarted()).digest).toBe(LINE1_DIGEST);
    writer.append({ kind: "run_ended", at: "2026-12-16T00:00:01.000Z", state: "succeeded" });
    expect(readFileSync(file, "utf8")).toBe(`${LINE1}\n${LINE2}\n`);
    expect(read(file).lines.map((l) => [l.line, l.digest])).toEqual([
      [1, LINE1_DIGEST],
      [2, "sha256:2eca30055e2bc1259098f17aeaf5c5bd48a63c9e135035f983693c7e09ae02a2"],
    ]);
  });

  it("appends nothing more after a failed sync", () => {
    const file = join(tempDir(), "journal.jsonl");
    writeFileSync(file, "");
    let syncs = 0;
    const writer = JournalWriter.create(file, {
      sync: () => {
        if (++syncs === 2) throw Object.assign(new Error("I/O error"), { code: "EIO" });
      },
    });
    writer.append(runStarted());
    expect(() => writer.append({ kind: "run_ended", at: AT, state: "succeeded" })).toThrow(`cannot append to ${file}: EIO`);
    const size = readFileSync(file).length;
    expect(() => writer.append({ kind: "run_ended", at: AT, state: "succeeded" })).toThrow("the journal writer stopped after a failed write (EIO); nothing more is appended");
    expect(readFileSync(file).length).toBe(size);
  });

  it("does not continue a journal whose final line is bad", () => {
    const file = journalOf(LINE1);
    appendFileSync(file, '{"at":');
    expect(() => JournalWriter.open(file, validator)).toThrow("journal.jsonl line 2 is cut short; it must be set aside before anything is appended");
  });
});

describe("reading a journal", () => {
  it("refuses a missing journal, and reads an empty one as no entries", () => {
    expect(() => read(join(tempDir(), "journal.jsonl"))).toThrow(/^no journal: .*journal\.jsonl does not exist$/);
    expect(read(journalOf()).lines).toEqual([]);
  });

  it.each([
    ["a seq gap", (l: string[]) => [l[0], l[1]!.replace('"seq":2', '"seq":3')], "line 2 is not a valid entry: its seq is 3, not 2"],
    ["a line with spaces", (l: string[]) => [l[0], l[1]!.replace(',"', ', "')], "line 2 is not a valid entry: it does not re-encode to its own bytes"],
    ["a duplicate seq", (l: string[]) => [l[0], l[1], l[1]], "line 3 is not a valid entry: its seq is 2, not 3"],
  ])("refuses %s in the middle, naming the line", (_case, edit, message) => {
    const lines = edit(fourLines()) as string[];
    expect(() => read(journalOf(...lines, lines[0]!))).toThrow(`journal.jsonl ${message}. The history cannot be read.`);
  });

  it("refuses a prev that does not chain", () => {
    const [l1, l2] = fourLines();
    const unchained = canonicalJson({ ...JSON.parse(l2!), prev: ZERO });
    expect(() => read(journalOf(l1!, unchained, l1!))).toThrow(`journal.jsonl line 2 is not a valid entry: its prev is ${ZERO}, not the digest of line 1`);
  });

  it("refuses names a newer engine wrote, even on the final line", () => {
    const [l1, l2, l3, l4] = fourLines() as [string, string, string, string];
    const newer = (line: number, what: string) =>
      `journal.jsonl line ${line} was written by a newer PELAGUS engine: ${what}. Use an engine at least as new as the one that wrote this run.`;
    const kind = (k: string) => canonicalJson({ ...JSON.parse(l4), kind: k });
    expect(() => read(journalOf(l1, l2, l3, kind("mystery")))).toThrow(newer(4, "unknown kind 'mystery'"));
    expect(() => read(journalOf(l1, l2, l3, kind("body_started")))).toThrow(newer(4, "unknown kind 'body_started'"));
    expect(() => read(journalOf(l1, l2, l3, kind("run_halted")))).toThrow(newer(4, "unknown kind 'run_halted'"));
    expect(() => read(journalOf(l1, l2, canonicalJson({ ...JSON.parse(l3), origins: [] })))).toThrow(newer(3, "unknown field 'origins'"));
  });

  it("reports a final line cut short, reads the lines before it, and changes nothing", () => {
    const lines = fourLines().slice(0, 3);
    const file = journalOf(...lines);
    appendFileSync(file, '{"at":');
    const before = readFileSync(file);
    const result = read(file);
    expect(result.lines).toHaveLength(3);
    expect(result.finalLine).toEqual({ line: 4, shape: "cut", bytes: 6, why: "it has no newline" });
    expect(readFileSync(file)).toEqual(before);
  });

  it("reports a final line of NUL bytes as cut", () => {
    const file = journalOf(...fourLines().slice(0, 2));
    appendFileSync(file, Buffer.alloc(40));
    expect(read(file).finalLine).toMatchObject({ line: 3, shape: "cut", bytes: 40 });
  });

  it("reports a complete but invalid final line, and refuses the same bytes in the middle", () => {
    const [l1, l2, l3, l4] = fourLines() as [string, string, string, string];
    const corrupt = l2.replace('"attempt":1', '"attempt":0');
    expect(read(journalOf(l1, corrupt)).finalLine).toEqual({ line: 2, shape: "invalid", bytes: corrupt.length + 1, why: "it is not a valid invocation_started entry: /attempt must be >= 1" });
    expect(() => read(journalOf(l1, corrupt, l3, l4))).toThrow("journal.jsonl line 2 is not a valid entry: it is not a valid invocation_started entry: /attempt must be >= 1. The history cannot be read.");
  });

  it("refuses an interrupted failure without its details, or with an unknown group", () => {
    const { file, append } = journalDir();
    append(runStarted());
    const s = append(started({ path: "t", node: ZERO }));
    const interrupted = { class: "interrupted", blame: "infrastructure" as const, retryable: true, counts_as_attempt: false, message: "stopped" };
    const lines = readFileSync(file, "utf8").trim().split("\n");
    const end = (details?: object) => canonicalJson({ ...ended({ path: "t", started: s, failure: { ...interrupted, ...(details ? { details } : {}) } }), seq: 3, prev: digestOfBytes(lines[1]!) });
    expect(read(journalOf(...lines, end({ interruption: "stopped", group: "gone" }))).lines).toHaveLength(3);
    for (const bad of [end(), end({ interruption: "stopped", group: "maybe" })]) {
      expect(() => read(journalOf(...lines, bad, lines[0]!))).toThrow(/line 3 is not a valid entry: a failure of class interrupted needs details/);
    }
  });
});

describe("entries this engine reads but does not write", () => {
  it("are read: a repair of a bad final line, and a resume's control entry", () => {
    const { file, append } = journalDir();
    append(runStarted());
    append({ kind: "journal_repaired", at: AT, after_seq: 1, dropped: ZERO, dropped_bytes: 6, shape: "cut" });
    append({ kind: "control", at: AT, verb: "resume", epoch: 2, changed: { "t/a": [ZERO, ZERO] }, accepted: {}, notes: [], rerun_changed: false, assume_stopped: false });
    expect(read(file).lines.map((l) => l.entry.kind)).toEqual(["run_started", "journal_repaired", "control"]);
  });
});

describe("a resume's control entry", () => {
  const withRerun = (rerun: Record<string, string[]>, rerunChanged: boolean) => ({ ...control({ rerun }), rerun_changed: rerunChanged, seq: 2, prev: digestOfBytes(fourLines()[0]!) });

  it("is refused when rerun_changed does not say exactly whether rerun names a definition", () => {
    const first = fourLines()[0]!;
    for (const bad of [withRerun({}, true), withRerun({ "t/a": [ZERO, ZERO] }, false)]) {
      expect(() => read(journalOf(first, canonicalJson(bad), first))).toThrow("line 2 is not a valid entry: its rerun_changed must say exactly whether rerun names a definition");
    }
    expect(read(journalOf(first, canonicalJson(withRerun({ "t/a": [ZERO, ZERO] }, true)))).lines).toHaveLength(2);
  });

  it("is refused by the entry types of the first engine of this format, which do not know rerun", () => {
    // The schema that engine exported, frozen: its reader refuses an unknown field as written by a newer engine.
    const v1 = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures/journal-entry-v1.schema.json"), "utf8")) as { anyOf: { properties: { kind: { const: string } } }[] };
    const controlV1 = v1.anyOf.find((s) => s.properties.kind.const === "control")!;
    const unknown = validator.errors(controlV1, withRerun({}, false)).filter((e) => e.keyword === "additionalProperties").map((e) => e.params);
    expect(unknown).toEqual([{ additionalProperty: "rerun" }]);
  });
});

describe("setting a bad final line aside", () => {
  it("stores its bytes under their digest and leaves a journal that reads clean", () => {
    const { file, store } = journalDir();
    writeFileSync(file, fourLines().slice(0, 2).map((l) => `${l}\n`).join(""));
    appendFileSync(file, '{"at":"2026-12-16');
    const before = readFileSync(file).length;
    const aside = setAsideFinalLine(file, store, validator)!;
    expect(aside).toEqual({ after_seq: 2, dropped: digestOfBytes('{"at":"2026-12-16'), dropped_bytes: 17, shape: "cut" });
    expect(readFileSync(store.pathOf(aside.dropped), "utf8")).toBe('{"at":"2026-12-16');
    expect(readFileSync(file).length).toBe(before - 17);
    expect(read(file).finalLine).toBeUndefined();
    expect(setAsideFinalLine(file, store, validator)).toBeUndefined();
  });
});

describe("the writer lock", () => {
  const host = hostname();
  /** A run directory whose lock names `holder` (a line as the lock holds it). */
  const lockedBy = (holder: string) => {
    const dir = tempDir();
    writeFileSync(join(dir, "lock"), `${holder}\n`);
    return dir;
  };
  const lockOf = (dir: string) => readFileSync(join(dir, "lock"), "utf8");
  const startTime = (pid: number) => processInfo(pid, PROC)!.startTime;
  const mine = () => `${process.pid} ${startTime(process.pid)} ${host}\n`;

  it("is taken once, naming this process, its start time and host; a second take names the holder", () => {
    const dir = tempDir();
    const holder = takeLock(dir);
    expect(lockOf(dir)).toBe(`${process.pid} ${holder.startTime} ${host}\n`);
    expect(holder.startTime).toMatch(/^[0-9]+$/);
    expect(() => takeLock(dir)).toThrow(`the run ${dir} is locked by process ${process.pid} (start time ${holder.startTime}) on host ${host}; one engine drives a run at a time`);
  });

  it("is taken over from a dead holder, from a pid that now has another start time, and from a lock that names no host", () => {
    for (const holder of [`${deadPid()} 123 ${host}`, `${process.ppid} 1 ${host}`, `${deadPid()} 123`]) {
      const dir = lockedBy(holder);
      takeOverLock(dir, { assumeStopped: false });
      expect(lockOf(dir)).toBe(mine());
      expect(readdirSync(dir)).toEqual(["lock"]);
    }
    expect(processInfo(process.ppid, PROC)).toBeDefined();
  });

  it("is not taken over from a live holder, which is named", () => {
    const dir = lockedBy(`${process.ppid} ${startTime(process.ppid)} ${host}`);
    expect(() => takeOverLock(dir, { assumeStopped: true })).toThrow(`the run ${dir} is locked by process ${process.ppid} (start time ${startTime(process.ppid)}) on host ${host}: it is still running; one engine drives a run at a time`);
    expect(lockOf(dir)).toBe(`${process.ppid} ${startTime(process.ppid)} ${host}\n`);
  });

  it("is taken over from a holder on another host only when the operator says it has stopped", () => {
    const dir = lockedBy("4242 777 elsewhere");
    expect(lockHeld(dir)).toBe(true);
    expect(() => takeOverLock(dir, { assumeStopped: false })).toThrow(`the run ${dir} is locked by process 4242 (start time 777) on host elsewhere: a process on another host, which this host cannot check; if it has stopped, resume with --assume-stopped`);
    takeOverLock(dir, { assumeStopped: true });
    expect(lockOf(dir)).toBe(mine());
  });

  it("is taken over on a host without /proc only when the operator says the holder has stopped", () => {
    const noProc: ProcFs = { pids: () => undefined, stat: () => undefined, environ: () => undefined };
    const dir = lockedBy(`${deadPid()} 123 ${host}`);
    expect(lockHeld(dir, noProc)).toBe(true);
    expect(() => takeOverLock(dir, { assumeStopped: false, proc: noProc })).toThrow("this host has no /proc to tell whether it still runs; stop it, then resume with --assume-stopped");
    takeOverLock(dir, { assumeStopped: true, proc: noProc });
    expect(lockOf(dir)).toBe(`${process.pid} unknown ${host}\n`);
  });

  it("removes a takeover directory its taker left (no holder for over 30 s, or a dead holder), and refuses while one may be at work", () => {
    const old = lockedBy(`${deadPid()} 123 ${host}`);
    mkdirSync(join(old, "lock.takeover"));
    const minuteAgo = new Date(Date.now() - 60_000);
    utimesSync(join(old, "lock.takeover"), minuteAgo, minuteAgo);
    takeOverLock(old, { assumeStopped: false });
    expect([lockOf(old), readdirSync(old)]).toEqual([mine(), ["lock"]]);

    const deadTaker = lockedBy(`${deadPid()} 123 ${host}`);
    mkdirSync(join(deadTaker, "lock.takeover"));
    writeFileSync(join(deadTaker, "lock.takeover", "holder"), `${deadPid()} 5 ${host}\n`);
    takeOverLock(deadTaker, { assumeStopped: false });
    expect(readdirSync(deadTaker)).toEqual(["lock"]);

    const before = `${deadPid()} 123 ${host}`;
    const young = lockedBy(before);
    mkdirSync(join(young, "lock.takeover"));
    expect(() => takeOverLock(young, { assumeStopped: false })).toThrow(`another resume is taking over the run ${young}; try again`);
    expect(lockOf(young)).toBe(`${before}\n`);
  });

  it("reads an empty or unreadable takeover holder as none: a taker still writing it is waited for, one gone for over 30 s is cleared", () => {
    for (const holder of ["", "not a holder line\n"]) {
      const takeover = (secondsAgo: number) => {
        const dir = lockedBy(`${deadPid()} 123 ${host}`);
        mkdirSync(join(dir, "lock.takeover"));
        writeFileSync(join(dir, "lock.takeover", "holder"), holder);
        const then = new Date(Date.now() - secondsAgo * 1000);
        utimesSync(join(dir, "lock.takeover"), then, then);
        return dir;
      };
      const young = takeover(1);
      expect(() => takeOverLock(young, { assumeStopped: false })).toThrow(`another resume is taking over the run ${young}; try again`);
      expect(readdirSync(young).sort()).toEqual(["lock", "lock.takeover"]);
      const old = takeover(31);
      takeOverLock(old, { assumeStopped: false });
      expect([lockOf(old), readdirSync(old)]).toEqual([mine(), ["lock"]]);
    }
  });

  it("is taken over by exactly one of two resumes that try at the same moment (real processes)", async () => {
    const script = join(import.meta.dirname, "fixtures/take-over-lock.mjs");
    for (let round = 0; round < 5; round++) {
      const dir = lockedBy(`${deadPid()} 123 ${host}`);
      const release = join(tempDir(), "release");
      writeFileSync(release, "");
      const startAt = String(Date.now() + 400);
      const takers = [0, 1].map(() => {
        const child = spawn("node", [script, dir, startAt, release], { stdio: ["ignore", "pipe", "inherit"] });
        const taker = { said: "", exited: new Promise<void>((done) => child.once("exit", () => done())) };
        child.stdout.on("data", (d) => (taker.said += d));
        return taker;
      });
      // The winner holds the lock until both have said how they fared; only then is it released.
      // Bounded by the test's own timeout, not by how fast a loaded host starts two processes.
      await waitFor(() => takers.every((t) => t.said.endsWith("\n")), 25_000);
      rmSync(release);
      await Promise.all(takers.map((t) => t.exited));
      const said = takers.map((t) => t.said.trim());
      expect(said.filter((o) => o === "won")).toHaveLength(1);
      expect(said.find((o) => o !== "won")).toMatch(/^refused: (another resume is taking over the run|the lock of the run .* changed while it was being taken over|the run .* is locked by process [0-9]+ .*: it is still running)/);
      expect(readdirSync(dir)).toEqual(["lock"]);
    }
  });
});
