/**
 * A directory as one digest. Its manifest (`pelagus-tree/1`) lists every
 * entry under its relative `/`-separated path: a directory as `{ type: dir }`,
 * a file with its size, digest and whether it is executable (the owner's
 * execute bit; no other mode bit counts). Names are taken byte for byte, so
 * two Unicode normal forms of one name are two names; a name that is not
 * UTF-8 is refused. Symbolic links and special files are refused, so a tree
 * never reaches outside itself. The tree's digest is the digest of the
 * manifest's canonical JSON.
 */
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { digestOfFile, digestOfJson } from "../digest.js";

export type TreeEntry = { type: "dir" } | { type: "file"; bytes: number; digest: string; executable: boolean };

export interface TreeManifest {
  format: "pelagus-tree/1";
  entries: Record<string, TreeEntry>;
}

/** One file of a tree: where it is now, and what the manifest says of it. */
export interface TreeFile {
  path: string;
  file: string;
  bytes: number;
  executable: boolean;
}

export interface Tree {
  manifest: TreeManifest;
  digest: string;
  /** Sum of the file sizes. */
  bytes: number;
}

/** The entries of a tree before any file is hashed: its directories and its files. */
export interface TreeListing {
  dirs: string[];
  files: TreeFile[];
}

/** Entries to leave out of a tree, by name. Only source directories use one (see `ignoredInSources`). */
export type Ignore = (name: string, isDirectory: boolean) => boolean;

/** A tree that cannot be read as one: `path` is relative to its root. */
export class TreeError extends Error {
  override name = "TreeError";
}

/** A directory's manifest and digest, hashing each file. */
export function readTree(root: string, ignore?: Ignore): Tree {
  const listing = listTree(root, ignore);
  return treeOf(listing.dirs, listing.files.map((f) => ({ ...f, digest: hashFile(f.file, f.path) })));
}

/** Walks a directory and checks that it can be a tree, without reading any file. */
export function listTree(root: string, ignore?: Ignore): TreeListing {
  const listing: TreeListing = { dirs: [], files: [] };
  walk(root, "", ignore, listing);
  return listing;
}

/** The manifest and digest of a tree whose files have been hashed (by `readTree`, or as they were stored). */
export function treeOf(dirs: string[], files: (TreeFile & { digest: string })[]): Tree {
  const entries: Record<string, TreeEntry> = {};
  for (const path of dirs) entries[path] = { type: "dir" };
  for (const f of files) entries[f.path] = { type: "file", bytes: f.bytes, digest: f.digest, executable: f.executable };
  const manifest: TreeManifest = { format: "pelagus-tree/1", entries };
  return { manifest, digest: digestOfJson(manifest), bytes: files.reduce((sum, f) => sum + f.bytes, 0) };
}

const UTF8 = new TextDecoder("utf-8", { fatal: true });

function walk(dir: string, prefix: string, ignore: Ignore | undefined, listing: TreeListing): void {
  for (const raw of readdirSync(dir, { encoding: "buffer" })) {
    const name = utf8Name(raw, prefix);
    const path = prefix ? `${prefix}/${name}` : name;
    const file = join(dir, name);
    const stat = lstatSync(file);
    if (ignore?.(name, stat.isDirectory())) continue;
    if (stat.isDirectory()) {
      listing.dirs.push(path);
      walk(file, path, ignore, listing);
    } else if (stat.isFile()) {
      listing.files.push({ path, file, bytes: stat.size, executable: (stat.mode & 0o100) !== 0 });
    } else {
      throw new TreeError(`${path} is ${stat.isSymbolicLink() ? "a symbolic link" : "a special file"}; a tree holds only files and directories`);
    }
  }
}

function utf8Name(raw: Buffer, prefix: string): string {
  try {
    return UTF8.decode(raw);
  } catch {
    throw new TreeError(`${prefix ? `${prefix}/` : ""}${raw.toString("latin1")} has a name that is not UTF-8`);
  }
}

function hashFile(file: string, path: string): string {
  try {
    return digestOfFile(file);
  } catch (err) {
    throw new TreeError(`${path} cannot be read: ${(err as NodeJS.ErrnoException).code ?? (err as Error).message}`);
  }
}

const IGNORED_SOURCE_DIRS = new Set(["__pycache__", ".git"]);
const IGNORED_SOURCE_FILES = [/\.pyc$/, /^\.DS_Store$/, /\.swp$/, /\.swo$/, /~$/, /^\.#/];

/**
 * What a source directory leaves out of its digest: caches an interpreter
 * writes beside the code (`__pycache__`, `*.pyc`), version control (`.git`),
 * and editor and system leftovers. Without it, running a Python node once
 * would change its definition's digest.
 */
export const ignoredInSources: Ignore = (name, isDirectory) =>
  isDirectory ? IGNORED_SOURCE_DIRS.has(name) : IGNORED_SOURCE_FILES.some((pattern) => pattern.test(name));
