/**
 * What an attempt leaves in its work directory enters the store once its
 * process group is gone: `files/` as one tree (moved, not copied) and each
 * non-empty log. The attempt's end entry cites them by reference. An attempt
 * that was interrupted keeps only its logs: its output is not used, so its
 * `files/` stays in the work directory as evidence.
 */
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ContentReference } from "@pelagus/spec";
import { DIRECTORY_MEDIA_TYPE } from "./references.js";
import type { ContentStore } from "./store.js";
import { listTree, type Tree, TreeError } from "./tree.js";

export interface Ingested {
  /** The `files/` tree; undefined when it is empty or could not be stored. */
  tree?: Tree;
  files: ContentReference | null;
  logs: { stdout: ContentReference | null; stderr: ContentReference | null };
  /** Why `files/` could not be stored (a symbolic link or a special file in it), naming the entry. */
  problem?: string;
}

export type Logs = Ingested["logs"];

export function ingestAttempt(work: string, store: ContentStore): Ingested {
  const logs = ingestLogs(work, store);
  const dir = join(work, "files");
  if (!existsSync(dir)) return { files: null, logs };
  try {
    const listing = listTree(dir);
    if (listing.files.length === 0 && listing.dirs.length === 0) return { files: null, logs };
    const tree = store.putTree(dir, true);
    return { tree, files: { $content: tree.digest, media_type: DIRECTORY_MEDIA_TYPE, bytes: tree.bytes, name: "files" }, logs };
  } catch (err) {
    if (!(err instanceof TreeError)) throw err;
    return { files: null, logs, problem: `files/${err.message}` };
  }
}

/** The attempt's non-empty logs, moved into the store. Only once its process group is gone: a live process could still write them. */
export function ingestLogs(work: string, store: ContentStore): Logs {
  return { stdout: storeLog(work, "stdout.log", store), stderr: storeLog(work, "stderr.log", store) };
}

function storeLog(work: string, name: string, store: ContentStore): ContentReference | null {
  const file = join(work, name);
  if (!existsSync(file) || statSync(file).size === 0) return null;
  const stored = store.putMoving(file);
  return { $content: stored.digest, media_type: "text/plain", bytes: stored.bytes, name };
}
