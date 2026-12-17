/**
 * Appending to `journal.jsonl`, the run's single commit point. An entry is
 * committed when its whole line (canonical JSON and a newline) is written
 * with one O_APPEND write and synced to disk; nothing that depends on it
 * begins before that. Each entry gets the next `seq` and the digest of the
 * line before as `prev`, so a deleted, reordered or edited line is detected
 * offline.
 *
 * A write or sync that fails leaves the writer stopped: what reached the file
 * is unknown, so it appends nothing more.
 */
import { closeSync, fsyncSync, openSync, readFileSync, truncateSync, writeSync } from "node:fs";
import type { JournalEntry } from "@pelagus/spec";
import type { ContentStore } from "../content/store.js";
import { canonicalJson, digestOfBytes } from "../digest.js";
import type { SchemaValidator } from "../validate.js";
import { JournalError, readJournal } from "./reader.js";

/** An entry before the writer gives it its place in the chain. */
export type Unplaced<E extends JournalEntry = JournalEntry> = E extends JournalEntry ? Omit<E, "seq" | "prev"> : never;

/** What was committed: the entry as written, its digest and its line number. */
export interface Committed {
  entry: JournalEntry;
  digest: string;
  line: number;
}

/** Hooks around one append; fault injection uses them to stop at a chosen point (see `faults.ts`). */
export interface AppendHooks {
  /** The bytes actually written for line `seq`; returns them unchanged unless a test wants a torn or corrupt line. */
  bytes?(seq: number, line: Buffer): Buffer;
  /** Called once line `seq` is written and synced. */
  written?(seq: number): void;
}

export interface WriterOptions {
  /** Syncs a file descriptor; replaced only by tests that need a failing sync. */
  sync?: (fd: number) => void;
  hooks?: AppendHooks;
}

export class JournalWriter {
  private seq: number;
  private prev: string | null;
  private failure: string | undefined;

  private constructor(
    readonly file: string,
    last: { seq: number; digest: string } | undefined,
    private readonly options: WriterOptions,
  ) {
    this.seq = last?.seq ?? 0;
    this.prev = last?.digest ?? null;
  }

  /** A writer for a new, empty journal (the run directory's creator makes the file). */
  static create(file: string, options: WriterOptions = {}): JournalWriter {
    return new JournalWriter(file, undefined, options);
  }

  /** A writer that continues an existing journal; refused while its final line is bad (a repair sets it aside first). */
  static open(file: string, validator: SchemaValidator, options: WriterOptions = {}): JournalWriter {
    const read = readJournal(file, validator);
    if (read.finalLine) throw new JournalError(`journal.jsonl line ${read.finalLine.line} is ${read.finalLine.shape === "cut" ? "cut short" : "not a valid entry"}; it must be set aside before anything is appended`);
    const last = read.lines.at(-1);
    return new JournalWriter(file, last && { seq: last.entry.seq, digest: last.digest }, options);
  }

  /** Commits one entry: written whole, synced, then returned with its digest. */
  append(unplaced: Unplaced): Committed {
    if (this.failure) throw new JournalError(`the journal writer stopped after a failed write (${this.failure}); nothing more is appended`);
    const entry: JournalEntry = { ...unplaced, seq: this.seq + 1, prev: this.prev };
    const text = canonicalJson(entry);
    const line = Buffer.from(`${text}\n`);
    try {
      this.writeWhole(this.options.hooks?.bytes?.(entry.seq, line) ?? line);
    } catch (err) {
      this.failure = (err as NodeJS.ErrnoException).code ?? (err as Error).message;
      throw new JournalError(`cannot append to ${this.file}: ${this.failure}`);
    }
    this.options.hooks?.written?.(entry.seq);
    const digest = digestOfBytes(text);
    this.seq = entry.seq;
    this.prev = digest;
    return { entry, digest, line: entry.seq };
  }

  private writeWhole(bytes: Buffer): void {
    const fd = openSync(this.file, "a");
    try {
      for (let written = 0; written < bytes.length; ) written += writeSync(fd, bytes, written);
      (this.options.sync ?? fsyncSync)(fd);
    } finally {
      closeSync(fd);
    }
  }
}

/** What setting a bad final line aside recorded: the fields of a `journal_repaired` entry. */
export interface SetAside {
  after_seq: number;
  dropped: string;
  dropped_bytes: number;
  shape: "cut" | "invalid";
}

/**
 * Moves a bad final line's bytes into the store and truncates the journal to
 * its good lines, both synced. For a writer that holds the run's lock (a
 * resume); it then records `journal_repaired`. Returns undefined when the
 * final line is good.
 */
export function setAsideFinalLine(file: string, store: ContentStore, validator: SchemaValidator): SetAside | undefined {
  const read = readJournal(file, validator);
  if (!read.finalLine) return undefined;
  const dropped = readFileSync(file).subarray(read.goodBytes);
  const stored = store.putBytes(dropped);
  truncateSync(file, read.goodBytes);
  const fd = openSync(file, "r+");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return { after_seq: read.lines.at(-1)?.entry.seq ?? 0, dropped: stored.digest, dropped_bytes: dropped.length, shape: read.finalLine.shape };
}
