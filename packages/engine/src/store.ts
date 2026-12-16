/**
 * The run directory: `run.json`, one directory per record under `records/`
 * (`NNNN-<kind>-<path>/record.json` with attachments in `files/`), and one
 * work directory per program run under `work/`.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { randomBytes } from "node:crypto";
import type { ArtifactRecord, RunRecord } from "@pelagus/spec";

export type NewArtifact = Omit<ArtifactRecord, "id" | "run" | "createdAt" | "files"> & {
  /** Directory whose contents become the artifact's attachments. */
  filesFrom?: string;
};

export class RunStore {
  readonly id: string;
  readonly dir: string;
  private workSeq = 0;
  private artifactSeq = 0;
  private recordSeq = 0;

  constructor(runsDir: string) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    this.id = `${stamp}-${randomBytes(2).toString("hex")}`;
    this.dir = join(runsDir, this.id);
    mkdirSync(join(this.dir, "artifacts"), { recursive: true });
    mkdirSync(join(this.dir, "work"), { recursive: true });
    mkdirSync(join(this.dir, "records"), { recursive: true });
  }

  /** Reserves the id and directory of the next record, so records are numbered in the order they began. */
  reserveRecord(kind: "invocation" | "firing", path: string): { id: string; dir: string } {
    const id = `${String(++this.recordSeq).padStart(4, "0")}-${kind}-${slug(path)}`;
    const dir = join(this.dir, "records", id);
    mkdirSync(dir, { recursive: true });
    return { id, dir };
  }

  writeRecord(recordDir: string, record: object): void {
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

  addArtifact(a: NewArtifact): ArtifactRecord {
    const { filesFrom, ...rest } = a;
    const id = `${String(++this.artifactSeq).padStart(4, "0")}-${slug(a.producer.step)}-${a.role}`;
    const dir = this.artifactDir(id);
    mkdirSync(dir, { recursive: true });
    let files: string[] = [];
    if (filesFrom && existsSync(filesFrom) && readdirSync(filesFrom).length > 0) {
      cpSync(filesFrom, join(dir, "files"), { recursive: true });
      files = listFiles(join(dir, "files")).map((f) => relative(dir, f));
    }
    const record: ArtifactRecord = { id, run: this.id, createdAt: new Date().toISOString(), files, ...rest };
    writeFileSync(join(dir, "record.json"), JSON.stringify(record, null, 2) + "\n");
    return record;
  }

  artifactDir(id: string): string {
    return join(this.dir, "artifacts", id);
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
