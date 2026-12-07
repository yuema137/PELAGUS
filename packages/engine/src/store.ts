/** The run directory: one record per run and one directory per artifact. */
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

  constructor(runsDir: string) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    this.id = `${stamp}-${randomBytes(2).toString("hex")}`;
    this.dir = join(runsDir, this.id);
    mkdirSync(join(this.dir, "artifacts"), { recursive: true });
    mkdirSync(join(this.dir, "work"), { recursive: true });
  }

  /** A fresh working directory for one invocation of a node. */
  workDir(stepPath: string, attempt: number): string {
    const dir = join(this.dir, "work", `${String(++this.workSeq).padStart(4, "0")}-${slug(stepPath)}-${attempt}`);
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
