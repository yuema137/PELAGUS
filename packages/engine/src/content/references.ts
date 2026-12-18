/**
 * References in values. Two keys are reserved, and an object carrying either
 * must have exactly the keys allowed for it, else the value is refused:
 *
 * - `{ "$file": "<path under files/>", "media_type"?: ... }` is how a node
 *   hands on a file it wrote. The engine stores it and puts a content
 *   reference in its place; a node never sees `$file` in an input.
 * - `{ "$content": "sha256:...", "media_type": ..., "bytes": n, "name"?: ... }`
 *   is stored content. In an output it must name content of this run with the
 *   right size. Before an attempt starts, every reference in its input is
 *   verified against the store, and given to the node as a file under
 *   `<work>/inputs/`.
 *
 * Any other object is an ordinary value, including JSON Schema's `$ref`.
 */
import { lstatSync, mkdirSync, statSync, symlinkSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import type { ContentReference } from "@pelagus/spec";
import { DIGEST_PATTERN, digestOfFile } from "../digest.js";
import { pointer } from "../json-pointer.js";
import type { ContentStore } from "./store.js";
import { listTree, readTree, type Tree, type TreeEntry, TreeError, type TreeManifest, treeOf } from "./tree.js";

export const DIRECTORY_MEDIA_TYPE = "inode/directory";
const DEFAULT_MEDIA_TYPE = "application/octet-stream";

/** Extensions and media types, one table read both ways. */
const MEDIA_TYPES: [string, string][] = [
  [".txt", "text/plain"],
  [".csv", "text/csv"],
  [".json", "application/json"],
  [".jsonl", "application/x-ndjson"],
  [".yaml", "application/yaml"],
  [".md", "text/markdown"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".pdf", "application/pdf"],
  [".npy", "application/x-npy"],
  [".pt", "application/x-pytorch"],
];

function mediaTypeOf(name: string): string {
  return MEDIA_TYPES.find(([ext]) => ext === extname(name).toLowerCase())?.[1] ?? DEFAULT_MEDIA_TYPE;
}

function extensionOf(mediaType: string): string {
  return MEDIA_TYPES.find(([, type]) => type === mediaType)?.[0] ?? "";
}

export type Checked<T> = { ok: true; value: T } | { ok: false; problem: string };

/** A reference found in a value, with its JSON pointer. */
export interface FoundReference {
  at: string;
  reference: ContentReference;
}

/** The attempt's `files/` directory as stored (`tree`, absent when it was empty), or why it could not be stored (`problem`, naming the entry: a symbolic link or a special file). */
export interface StoredFiles {
  tree?: Tree;
  problem?: string;
}

/**
 * An output's references, after the attempt's `files/` directory was stored:
 * each `$file` becomes the content reference of that path in the tree, and
 * each `$content` must be content of this run with its true size. When
 * `files/` could not be stored, no `$file` can be used, and each says why.
 */
export function resolveOutputReferences(output: unknown, files: StoredFiles, store: ContentStore): Checked<unknown> {
  return rewrite(output, "", (found, at) => {
    if (Object.hasOwn(found, "$file")) return fileReference(found, at, files, store);
    return passThrough(found as ContentReference, at, store);
  });
}

/** A run's input names no content of its own: its new store holds nothing yet. */
const RUN_INPUT_CONTENT = `a run's input cannot carry $content; give the file with {"$file": "<path>"}`;

/**
 * The `$file` requests in a value given from outside, as a person gives it
 * at launch: each names a file or a directory relative to `dir` (the command
 * line's current directory). Checked before anything is written, so a
 * mistake writes nothing. `$content` is refused, with `noContent` saying why
 * (a new run's store holds nothing; a supplied value may not name content
 * already in the run).
 */
export function checkLaunchFiles(input: unknown, dir: string | undefined, noContent: string = RUN_INPUT_CONTENT): Checked<void> {
  const result = rewrite(input, "", (found, at) => {
    const where = `${at || "/"}: `;
    if (!Object.hasOwn(found, "$file")) return { ok: false, problem: `${where}${noContent}` };
    if (dir === undefined) return { ok: false, problem: `${where}a $file in the input needs a directory to resolve it against` };
    const why = launchFileProblem(resolve(dir, found.$file as string));
    return why ? { ok: false, problem: `${where}$file '${String(found.$file)}' ${why}` } : { ok: true, value: found };
  });
  return result.ok ? { ok: true, value: undefined } : result;
}

/** How a launch file becomes content: stored, or only hashed (the same digest, nothing written). */
export interface FileKeeper {
  tree(path: string): { digest: string; bytes: number };
  file(path: string): { digest: string; bytes: number };
}

/** Keeps each file in `store`. */
export function storing(store: ContentStore): FileKeeper {
  return { tree: (path) => store.putTree(path, false), file: (path) => store.putCopying(path) };
}

/** Hashes each file and stores nothing: the references a value will have once stored, for a decision made before anything is written. */
export const HASHING: FileKeeper = {
  tree: (path) => readTree(path),
  file: (path) => ({ digest: digestOfFile(path), bytes: statSync(path).size }),
};

/** Each `$file` of a checked value, kept by `keeper`, with its content reference in its place. */
export function launchFiles(input: unknown, dir: string, keeper: FileKeeper): unknown {
  const result = rewrite(input, "", (found) => {
    const path = resolve(dir, found.$file as string);
    const name = basename(path);
    if (statSync(path).isDirectory()) {
      const tree = keeper.tree(path);
      return { ok: true, value: { $content: tree.digest, media_type: DIRECTORY_MEDIA_TYPE, bytes: tree.bytes, name } };
    }
    const kept = keeper.file(path);
    return { ok: true, value: { $content: kept.digest, media_type: (found.media_type as string | undefined) ?? mediaTypeOf(name), bytes: kept.bytes, name } };
  });
  if (!result.ok) throw new Error(`a checked value could not be kept: ${result.problem}`);
  return result.value;
}

function launchFileProblem(path: string): string | undefined {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return "does not exist";
  if (stat.isFile()) return undefined;
  if (!stat.isDirectory()) return stat.isSymbolicLink() ? "is a symbolic link; give the file itself" : "is not a regular file or a directory";
  try {
    listTree(path);
    return undefined;
  } catch (err) {
    if (err instanceof TreeError) return `holds ${err.message}`;
    throw err;
  }
}

/** Every content reference in a value, checked for shape; `$file` is refused (an input never carries one). */
export function contentReferences(value: unknown): Checked<FoundReference[]> {
  const found: FoundReference[] = [];
  const result = rewrite(value, "", (reference, at) => {
    if (Object.hasOwn(reference, "$file")) return { ok: false, problem: `${at || "/"}: a $file request is only valid in a node's output` };
    found.push({ at, reference: reference as ContentReference });
    return { ok: true, value: reference };
  });
  return result.ok ? { ok: true, value: found } : result;
}

/** Checks that each reference's content is in the store as named: a file's object, or a tree's manifest and every file. */
export function verifyReferences(references: FoundReference[], store: ContentStore): Checked<void> {
  for (const { at, reference } of references) {
    const digests = reference.media_type === DIRECTORY_MEDIA_TYPE ? [reference.$content, ...treeFileDigests(reference.$content, store)] : [reference.$content];
    for (const digest of digests) {
      const found = store.verify(digest);
      if (found.state === "missing") return { ok: false, problem: `the content at ${at || "/"} (${digest}) is missing from the store` };
      if (found.state === "changed") return { ok: false, problem: `the content at ${at || "/"} has changed: expected ${digest}, found ${found.actual}` };
    }
  }
  return { ok: true, value: undefined };
}

/**
 * Gives each reference to the node as a file: `<work>/inputs/<pointer>/<name>`
 * (the pointer with `/` written as `.`), a symbolic link to the read-only
 * object, or for a tree real directories with links to its files. Returns
 * each pointer's path.
 */
export function materializeInputs(references: FoundReference[], work: string, store: ContentStore): Record<string, string> {
  const inputs: Record<string, string> = {};
  for (const { at, reference } of references) {
    const place = join(work, "inputs", at ? at.slice(1).replaceAll("/", ".") : "input");
    const path = join(place, reference.name ?? `content${extensionOf(reference.media_type)}`);
    mkdirSync(place, { recursive: true });
    if (reference.media_type === DIRECTORY_MEDIA_TYPE) linkTree(store.readJson(reference.$content) as TreeManifest, path, store);
    else symlinkSync(store.pathOf(reference.$content), path);
    inputs[at] = path;
  }
  return inputs;
}

type Rewriter = (found: Record<string, unknown>, at: string) => Checked<unknown>;

/** Copies a value, replacing each object that carries a reserved key by what `replace` gives; the first problem stops it. */
function rewrite(value: unknown, at: string, replace: Rewriter): Checked<unknown> {
  if (typeof value !== "object" || value === null) return { ok: true, value };
  if (Array.isArray(value)) return rewriteEach(value.map((v, i) => [String(i), v]), at, replace, (entries) => entries.map(([, v]) => v));
  const object = value as Record<string, unknown>;
  if (Object.hasOwn(object, "$file") || Object.hasOwn(object, "$content")) {
    const problem = shapeProblem(object);
    return problem ? { ok: false, problem: `${at || "/"}: ${problem}` } : replace(object, at);
  }
  return rewriteEach(Object.entries(object), at, replace, Object.fromEntries);
}

function rewriteEach(entries: [string, unknown][], at: string, replace: Rewriter, build: (entries: [string, unknown][]) => unknown): Checked<unknown> {
  const out: [string, unknown][] = [];
  for (const [key, child] of entries) {
    const result = rewrite(child, pointer(at, key), replace);
    if (!result.ok) return result;
    out.push([key, result.value]);
  }
  return { ok: true, value: build(out) };
}

const FILE_KEYS = new Set(["$file", "media_type"]);
const CONTENT_KEYS = new Set(["$content", "media_type", "bytes", "name"]);

/** What is wrong with an object that carries a reserved key, or undefined. */
function shapeProblem(object: Record<string, unknown>): string | undefined {
  const keys = Object.keys(object);
  const isFile = Object.hasOwn(object, "$file");
  if (isFile && Object.hasOwn(object, "$content")) return "an object cannot carry both $file and $content";
  if (isFile) {
    const extra = keys.filter((k) => !FILE_KEYS.has(k));
    if (extra.length > 0) return `a $file request has only $file and media_type, not ${extra.join(", ")}`;
    if (typeof object.$file !== "string" || object.$file === "") return "$file must be a path under files/";
    return optionalText(object.media_type, "media_type");
  }
  const extra = keys.filter((k) => !CONTENT_KEYS.has(k));
  if (extra.length > 0) return `a content reference has only $content, media_type, bytes and name, not ${extra.join(", ")}`;
  if (typeof object.$content !== "string" || !DIGEST_PATTERN.test(object.$content)) return "$content must be sha256:<64 hex>";
  if (typeof object.bytes !== "number" || !Number.isSafeInteger(object.bytes) || object.bytes < 0) return "bytes must be a whole number of bytes";
  if (typeof object.media_type !== "string" || object.media_type === "") return "media_type must be a media type";
  if (object.name !== undefined && (typeof object.name !== "string" || object.name === "" || object.name.includes("/") || object.name === "." || object.name === "..")) {
    return "name must be a file name without a directory";
  }
  return undefined;
}

function optionalText(value: unknown, key: string): string | undefined {
  return value === undefined || (typeof value === "string" && value !== "") ? undefined : `${key} must be a non-empty string`;
}

/** The content reference for a `$file` path in the stored `files/` tree. */
function fileReference(request: Record<string, unknown>, at: string, files: StoredFiles, store: ContentStore): Checked<unknown> {
  const path = request.$file as string;
  const where = `${at || "/"}: $file '${path}'`;
  if (path.startsWith("/") || path.split("/").some((part) => part === ".." || part === "." || part === "")) {
    return { ok: false, problem: `${where} must be a relative path under files/, without '..'` };
  }
  if (files.problem) return { ok: false, problem: `${where} cannot be used: ${files.problem}` };
  const manifest = files.tree?.manifest;
  const entry: TreeEntry | undefined = manifest && Object.hasOwn(manifest.entries, path) ? manifest.entries[path] : undefined;
  if (!manifest || !entry) return { ok: false, problem: `${where} names nothing the attempt wrote under files/` };
  const name = basename(path);
  if (entry.type === "file") {
    return { ok: true, value: { $content: entry.digest, media_type: (request.media_type as string | undefined) ?? mediaTypeOf(name), bytes: entry.bytes, name } };
  }
  const tree = subtree(manifest, path);
  store.putJson(tree.manifest);
  return { ok: true, value: { $content: tree.digest, media_type: DIRECTORY_MEDIA_TYPE, bytes: tree.bytes, name } };
}

/** The tree below `prefix` in a stored tree's manifest; its files are already in the store. */
function subtree(manifest: TreeManifest, prefix: string): Tree {
  const dirs: string[] = [];
  const files: { path: string; file: string; bytes: number; executable: boolean; digest: string }[] = [];
  for (const [path, entry] of Object.entries(manifest.entries)) {
    if (!path.startsWith(`${prefix}/`)) continue;
    const inner = path.slice(prefix.length + 1);
    if (entry.type === "dir") dirs.push(inner);
    else files.push({ path: inner, file: "", bytes: entry.bytes, executable: entry.executable, digest: entry.digest });
  }
  return treeOf(dirs, files);
}

/** A `$content` in an output: it must be content of this run, with its true size. */
function passThrough(reference: ContentReference, at: string, store: ContentStore): Checked<unknown> {
  const where = `${at || "/"}: $content ${reference.$content}`;
  if (store.verify(reference.$content).state !== "ok") return { ok: false, problem: `${where} is not content of this run` };
  const size = reference.media_type === DIRECTORY_MEDIA_TYPE ? treeBytes(reference.$content, store) : statSync(store.pathOf(reference.$content)).size;
  if (size !== reference.bytes) return { ok: false, problem: `${where} has ${size} bytes, not ${reference.bytes}` };
  return { ok: true, value: reference };
}

function treeManifest(digest: string, store: ContentStore): TreeManifest {
  return store.readJson(digest) as TreeManifest;
}

function treeFileDigests(digest: string, store: ContentStore): string[] {
  if (store.verify(digest).state !== "ok") return [];
  return Object.values(treeManifest(digest, store).entries).flatMap((e) => (e.type === "file" ? [e.digest] : []));
}

function treeBytes(digest: string, store: ContentStore): number {
  return Object.values(treeManifest(digest, store).entries).reduce((sum, e) => sum + (e.type === "file" ? e.bytes : 0), 0);
}

/** Real directories, so the node can list them; each file a link to its read-only object. */
function linkTree(manifest: TreeManifest, root: string, store: ContentStore): void {
  mkdirSync(root, { recursive: true });
  for (const [path, entry] of Object.entries(manifest.entries)) {
    const dest = join(root, path);
    mkdirSync(entry.type === "dir" ? dest : dirname(dest), { recursive: true });
    if (entry.type === "file") symlinkSync(store.pathOf(entry.digest), dest);
  }
}
