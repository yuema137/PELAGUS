/**
 * The run directory: `run.json`, one directory per record under `records/`
 * (`NNNN-<kind>-<path>/record.json` with attachments in `files/`), and one
 * work directory per program run under `work/`.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import type { RunRecord } from "@pelagus/spec";

export class RunStore {
  readonly id: string;
  readonly dir: string;
  private workSeq = 0;
  private recordSeq = 0;

  constructor(runsDir: string) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    this.id = `${stamp}-${randomBytes(2).toString("hex")}`;
    // Absolute, because programs run in their manifest's directory and receive paths inside this one.
    this.dir = join(resolve(runsDir), this.id);
    mkdirSync(join(this.dir, "work"), { recursive: true });
    mkdirSync(join(this.dir, "records"), { recursive: true });
  }

  /**
   * Reserves the id of the next record, so records are numbered in the order
   * they began. The directory is created only when the record is written, so
   * an interrupted run leaves no empty record directory.
   */
  reserveRecord(kind: "invocation" | "firing", path: string): { id: string; dir: string } {
    const id = `${String(++this.recordSeq).padStart(4, "0")}-${kind}-${slug(path)}`;
    return { id, dir: join(this.dir, "records", id) };
  }

  writeRecord(recordDir: string, record: object): void {
    mkdirSync(recordDir, { recursive: true });
    writeFileSync(join(recordDir, "record.json"), JSON.stringify(record, null, 2) + "\n");
  }

  /** Path of a record file, given its id. */
  recordFile(id: string): string {
    return join(this.dir, "records", id, "record.json");
  }

  /** Copies a work directory's attachments into a record; returns their paths relative to the record directory. */
  attachFiles(recordDir: string, from: string): string[] {
    if (!existsSync(from) || readdirSync(from).length === 0) return [];
    cpSync(from, join(recordDir, "files"), { recursive: true });
    return listFiles(join(recordDir, "files")).map((f) => relative(recordDir, f));
  }

  /** A fresh working directory for one program run: an invocation attempt, a validator or a stage program. */
  workDir(stepPath: string, label: string | number): string {
    const dir = join(this.dir, "work", `${String(++this.workSeq).padStart(4, "0")}-${slug(stepPath)}-${label}`);
    mkdirSync(join(dir, "files"), { recursive: true });
    return dir;
  }

  writeRun(record: RunRecord): void {
    writeFileSync(join(this.dir, "run.json"), JSON.stringify(record, null, 2) + "\n");
  }
}

function slug(stepPath: string): string {
  return stepPath.replace(/[^a-z0-9-]+/gi, ".");
}

function listFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? listFiles(join(dir, e.name)) : [join(dir, e.name)],
  );
}
