/**
 * The content store of one run: each object once, under its digest, at
 * `store/sha256/<hex>`, read-only (0444). Content enters whole and durable
 * before anything names it:
 *
 * 1. it is written to (or moved into) `store/tmp/<random>`;
 * 2. its digest is computed there, its data is synced to disk, and it is made
 *    read-only;
 * 3. it is renamed into place and the `sha256` directory is synced.
 *
 * A file from a work directory is moved, not copied, unless another hard link
 * names it or it is on another file system; then it is copied (a reflink
 * where the file system has one). The store never follows a symbolic link and
 * never hard-links a file from outside, so a write elsewhere cannot change an
 * object. An object already present is checked, never overwritten.
 *
 * Verification rehashes an object, except when its file has not changed since
 * this store last hashed it (same device, inode, size, and modification and
 * change times in nanoseconds); that cache only saves time, digests never
 * depend on it.
 */
import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, constants, copyFileSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, digestHex, digestOfBytes, digestOfFile } from "../digest.js";
import { listTree, type Tree, treeOf } from "./tree.js";

/** Content that cannot be stored, or an object that is not what its name says. Names the store or the file. */
export class StoreError extends Error {
  override name = "StoreError";
}

export interface StoredObject {
  digest: string;
  bytes: number;
}

/** What verification found: the object as named, no object, or one whose content now has another digest. */
export type ObjectState = { state: "ok" } | { state: "missing" } | { state: "changed"; actual: string };

/** How a store computes a file's digest; a test may count the calls. */
export type HashFile = (file: string) => string;

export class ContentStore {
  /** The run's store directory (`<run>/store`). */
  readonly dir: string;
  private readonly objects: string;
  private readonly tmp: string;
  /** Digest of each file this store hashed, by the file's identity and times; see `fileKey`. */
  private readonly hashed = new Map<string, string>();

  /** Called after each object entered the store; fault injection counts these. */
  onStored: (() => void) | undefined;

  /** The store of the run directory `runDir`; `create` makes and syncs its directories first. */
  constructor(
    runDir: string,
    private readonly hashFile: HashFile = digestOfFile,
  ) {
    this.dir = join(runDir, "store");
    this.objects = join(this.dir, "sha256");
    this.tmp = join(this.dir, "tmp");
  }

  static create(runDir: string, hashFile?: HashFile): ContentStore {
    const store = new ContentStore(runDir, hashFile);
    for (const dir of [store.objects, store.tmp]) mkdirSync(dir, { recursive: true });
    syncDirectory(runDir);
    syncDirectory(store.dir);
    return store;
  }

  /** Where an object is, or would be. */
  pathOf(digest: string): string {
    return join(this.objects, digestHex(digest));
  }

  has(digest: string): boolean {
    return existsSync(this.pathOf(digest));
  }

  /** Moves a file into the store; copies it when another hard link names it or it is on another file system. */
  putMoving(file: string): StoredObject {
    if (lstatSync(regularFile(file)).nlink > 1) return this.putCopying(file);
    const temporary = this.temporaryPath();
    try {
      renameSync(file, temporary);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EXDEV") return this.putCopying(file);
      throw new StoreError(`cannot store ${file} into ${this.dir}: ${describe(err)}`);
    }
    return this.commit(temporary);
  }

  /** Copies a file into the store and leaves it where it is; a file that changes meanwhile is refused. */
  putCopying(file: string): StoredObject {
    const before = this.hashFile(regularFile(file));
    const temporary = this.temporaryPath();
    try {
      copyFileSync(file, temporary, constants.COPYFILE_FICLONE);
    } catch (err) {
      rmSync(temporary, { force: true });
      throw new StoreError(`cannot store ${file} into ${this.dir}: ${describe(err)}`);
    }
    return this.commit(temporary, before);
  }

  putBytes(bytes: Uint8Array): StoredObject {
    const temporary = this.temporaryPath();
    try {
      writeFileSync(temporary, bytes, { flag: "wx" });
    } catch (err) {
      rmSync(temporary, { force: true });
      throw new StoreError(`cannot store into ${this.dir}: ${describe(err)}`);
    }
    return this.commit(temporary, digestOfBytes(bytes));
  }

  /** Stores a JSON value as its canonical encoding. */
  putJson(value: unknown): StoredObject {
    return this.putBytes(Buffer.from(canonicalJson(value)));
  }

  /**
   * Stores a directory as a tree: every file (moved, or copied with
   * `moving: false`), then its manifest. The whole directory is checked
   * before any file is taken, so a refused tree leaves it as it was.
   */
  putTree(root: string, moving: boolean): Tree {
    const listing = listTree(root);
    const files = listing.files.map((f) => ({ ...f, digest: (moving ? this.putMoving(f.file) : this.putCopying(f.file)).digest }));
    const tree = treeOf(listing.dirs, files);
    this.putJson(tree.manifest);
    return tree;
  }

  /** Whether the object is present and still has its digest's content. */
  verify(digest: string): ObjectState {
    const file = this.pathOf(digest);
    if (!existsSync(file)) return { state: "missing" };
    const actual = this.digestOf(file);
    return actual === digest ? { state: "ok" } : { state: "changed", actual };
  }

  /** The JSON value an object holds, after checking it against its digest. */
  readJson(digest: string): unknown {
    const found = this.verify(digest);
    if (found.state === "missing") throw new StoreError(`store object ${digest} is missing from ${this.dir}`);
    if (found.state === "changed") throw new StoreError(`store object ${digest} has changed: its content now has digest ${found.actual}`);
    return JSON.parse(readFileSync(this.pathOf(digest), "utf8"));
  }

  /** Steps 2 and 3 for a file under store/tmp. The temporary file is gone afterwards, whatever happens. */
  private commit(temporary: string, expected?: string): StoredObject {
    try {
      const digest = this.hashFile(temporary);
      if (expected !== undefined && digest !== expected) throw new StoreError(`the file changed while it was being stored (${expected} before, ${digest} after)`);
      chmodSync(temporary, 0o444);
      syncFile(temporary);
      const bytes = statSync(temporary).size;
      this.place(temporary, digest);
      return { digest, bytes };
    } catch (err) {
      rmSync(temporary, { force: true });
      throw err instanceof StoreError ? err : new StoreError(`cannot store into ${this.dir}: ${describe(err)}`);
    }
  }

  /** Renames a hashed temporary file into place, or drops it when the object is already there and intact. */
  private place(temporary: string, digest: string): void {
    const target = this.pathOf(digest);
    if (!existsSync(target)) {
      renameSync(temporary, target);
      syncDirectory(this.objects);
      this.onStored?.();
      return;
    }
    if (this.digestOf(target) !== digest) throw new StoreError(`store object ${target} does not have the content its name says; it was not overwritten`);
    rmSync(temporary);
  }

  /** A file's digest, hashed again only when the file changed since this store last hashed it. */
  private digestOf(file: string): string {
    const key = fileKey(file);
    const known = this.hashed.get(key);
    if (known) return known;
    const digest = this.hashFile(file);
    if (fileKey(file) === key) this.hashed.set(key, digest);
    return digest;
  }

  private temporaryPath(): string {
    return join(this.tmp, randomBytes(8).toString("hex"));
  }
}

/** Any write to a file, or a change of its mode, changes its change time, so this key names one content. */
function fileKey(file: string): string {
  const s = statSync(file, { bigint: true });
  return `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
}

/** The path, when it is a regular file and not a link; otherwise a StoreError naming it. */
function regularFile(file: string): string {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) throw new StoreError(`${file} does not exist`);
  if (!stat.isFile()) throw new StoreError(`${file} is ${stat.isSymbolicLink() ? "a symbolic link" : "not a regular file"}; only regular files are stored`);
  return file;
}

function syncFile(file: string): void {
  const fd = openSync(file, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Syncs a directory, so an entry created or renamed in it survives a power loss. */
export function syncDirectory(dir: string): void {
  syncFile(dir);
}

function describe(err: unknown): string {
  return (err as NodeJS.ErrnoException).code ?? (err as Error).message;
}
