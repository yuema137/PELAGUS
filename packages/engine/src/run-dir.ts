/**
 * The run directory and what is in it: `journal.jsonl` (the commit point),
 * the content store, the writer lock, and one work directory per program run
 * under `work/`. Creating it makes the directories, syncs them, creates an
 * empty journal and takes the lock, before anything is recorded.
 */
import { randomBytes } from "node:crypto";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { ContentStore, syncDirectory } from "./content/store.js";
import { releaseLock, takeLock } from "./journal/lock.js";
import { type Committed, type Unplaced, JournalWriter, type WriterOptions } from "./journal/writer.js";

export class RunDirectory {
  private workSeq = 0;
  /** Runs before each append; the differential check hooks in here. */
  beforeAppend: (() => void) | undefined;

  private constructor(
    readonly id: string,
    readonly dir: string,
    readonly store: ContentStore,
    readonly journal: JournalWriter,
  ) {}

  /** A new run under `runsDir`: directories made and synced, an empty journal, and the lock taken. */
  static create(runsDir: string, writer: WriterOptions = {}): RunDirectory {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const id = `${stamp}-${randomBytes(2).toString("hex")}`;
    // Absolute, because programs run in their manifest's directory and receive paths inside this one.
    const dir = join(resolve(runsDir), id);
    mkdirSync(join(dir, "work"), { recursive: true });
    const store = ContentStore.create(dir);
    syncDirectory(dirname(dir));
    const file = join(dir, "journal.jsonl");
    closeSync(openSync(file, "wx"));
    syncDirectory(dir);
    takeLock(dir);
    return new RunDirectory(id, dir, store, JournalWriter.create(file, writer));
  }

  get journalFile(): string {
    return this.journal.file;
  }

  /** Commits one entry. */
  append(entry: Unplaced): Committed {
    this.beforeAppend?.();
    return this.journal.append(entry);
  }

  /** A fresh working directory for one program run: an invocation attempt, a validator or a stage program. */
  workDir(stepPath: string, label: string | number): string {
    const dir = join(this.dir, "work", `${String(++this.workSeq).padStart(4, "0")}-${slug(stepPath)}-${label}`);
    mkdirSync(join(dir, "files"), { recursive: true });
    return dir;
  }

  /** A path inside the run, as the journal records it. */
  relative(path: string): string {
    return relative(this.dir, path);
  }

  /** This process lets go of the run. */
  release(): void {
    releaseLock(this.dir);
  }
}

function slug(stepPath: string): string {
  return stepPath.replace(/[^a-z0-9-]+/gi, ".");
}
