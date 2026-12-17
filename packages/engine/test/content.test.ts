import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { contentReferences, materializeInputs, resolveOutputReferences, verifyReferences } from "../src/content/references.js";
import { ContentStore } from "../src/content/store.js";
import { digestOfFile } from "../src/digest.js";
import { MAX_NODE_JSON_BYTES, readNodeJsonFile } from "../src/json.js";
import { inlineOrStored, valueOf } from "../src/journal/values.js";
import { removeTempDirs, tempDir } from "./fixtures.js";

afterAll(removeTempDirs);

const repo = resolve(import.meta.dirname, "../../..");
const ABC = "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

function freshStore(hashFile?: (file: string) => string) {
  const run = tempDir("pelagus-run-");
  return { run, store: ContentStore.create(run, hashFile) };
}

const objects = (store: ContentStore) => readdirSync(join(store.dir, "sha256"));
const tmpIsEmpty = (store: ContentStore) => readdirSync(join(store.dir, "tmp")).length === 0;

describe("the content store", () => {
  it("moves a file in, read-only, under its digest", () => {
    const { run, store } = freshStore();
    const file = join(run, "a.txt");
    writeFileSync(file, "abc");
    expect(store.putMoving(file)).toEqual({ digest: ABC, bytes: 3 });
    expect(existsSync(file)).toBe(false);
    expect(statSync(store.pathOf(ABC)).mode & 0o777).toBe(0o444);
    expect(digestOfFile(store.pathOf(ABC))).toBe(ABC);
    expect(tmpIsEmpty(store)).toBe(true);
  });

  it("keeps one object for the same content stored twice", () => {
    const { run, store } = freshStore();
    writeFileSync(join(run, "a"), "abc");
    writeFileSync(join(run, "b"), "abc");
    store.putMoving(join(run, "a"));
    store.putCopying(join(run, "b"));
    expect(objects(store)).toEqual([ABC.slice(7)]);
    expect(tmpIsEmpty(store)).toBe(true);
  });

  it("copies, and does not move, a file that another hard link names", () => {
    const { run, store } = freshStore();
    writeFileSync(join(run, "a"), "abc");
    linkSync(join(run, "a"), join(run, "elsewhere"));
    store.putMoving(join(run, "a"));
    expect(existsSync(join(run, "a"))).toBe(true);
    appendFileSync(join(run, "elsewhere"), "changed through the other link");
    expect(store.verify(ABC)).toEqual({ state: "ok" });
  });

  it("refuses a symbolic link, and a file that changes while it is copied", () => {
    const { run, store } = freshStore();
    writeFileSync(join(run, "a"), "abc");
    symlinkSync(join(run, "a"), join(run, "link"));
    expect(() => store.putMoving(join(run, "link"))).toThrow("link is a symbolic link; only regular files are stored");
    let calls = 0;
    const changing = freshStore((file) => {
      const digest = digestOfFile(file);
      if (calls++ === 0) appendFileSync(file, "more");
      return digest;
    });
    expect(() => changing.store.putCopying(join(run, "a"))).toThrow(/^the file changed while it was being stored/);
    expect(tmpIsEmpty(changing.store)).toBe(true);
  });

  it("never overwrites an object whose content is not what its name says", () => {
    const { run, store } = freshStore();
    writeFileSync(store.pathOf(ABC), "not abc");
    writeFileSync(join(run, "a"), "abc");
    expect(() => store.putMoving(join(run, "a"))).toThrow(/does not have the content its name says; it was not overwritten$/);
    expect(readFileSync(store.pathOf(ABC), "utf8")).toBe("not abc");
    expect(tmpIsEmpty(store)).toBe(true);
  });

  it("names the store and leaves no temporary file when it cannot write", () => {
    const { store } = freshStore();
    chmodSync(join(store.dir, "sha256"), 0o555);
    try {
      expect(() => store.putJson({ a: 1 })).toThrow(`cannot store into ${store.dir}: EACCES`);
      expect(tmpIsEmpty(store)).toBe(true);
    } finally {
      chmodSync(join(store.dir, "sha256"), 0o755);
    }
  });

  it("hashes an unchanged object once, and again after any write, even one that restores size and time", () => {
    let hashes = 0;
    const { run, store } = freshStore((file) => {
      hashes++;
      return digestOfFile(file);
    });
    writeFileSync(join(run, "a"), "abc");
    store.putMoving(join(run, "a"));
    const before = hashes;
    for (let i = 0; i < 3; i++) expect(store.verify(ABC)).toEqual({ state: "ok" });
    expect(hashes - before).toBe(1);
    const object = store.pathOf(ABC);
    // Same size, and the modification time put back to the nanosecond: only the change time tells.
    const tamper = "import os,sys; f=sys.argv[1]; s=os.stat(f); os.chmod(f,0o644); open(f,'w').write('abd'); os.utime(f, ns=(s.st_atime_ns, s.st_mtime_ns))";
    const untouched = statSync(object, { bigint: true });
    execFileSync("python3", ["-c", tamper, object]);
    const tampered = statSync(object, { bigint: true });
    expect([tampered.size, tampered.mtimeNs]).toEqual([untouched.size, untouched.mtimeNs]);
    expect(store.verify(ABC)).toEqual({ state: "changed", actual: digestOfFile(object) });
  });
});

/** A stored `files/` directory with `data.txt` ("abc") and `plots/a.txt`, as an attempt leaves it. */
function storedFiles() {
  const { run, store } = freshStore();
  const files = join(run, "work/files");
  mkdirSync(join(files, "plots"), { recursive: true });
  writeFileSync(join(files, "data.txt"), "abc");
  writeFileSync(join(files, "plots/a.txt"), "abc");
  return { run, store, files, tree: store.putTree(files, true) };
}

describe("references in an output", () => {
  const digest = `sha256:${"0".repeat(64)}`;

  it.each([
    [{ $content: digest, media_type: "text/plain", bytes: 3, extra: 1 }, "/x: a content reference has only $content, media_type, bytes and name, not extra"],
    [{ $file: "a", name: "b" }, "/x: a $file request has only $file and media_type, not name"],
    [{ $file: 3 }, "/x: $file must be a path under files/"],
    [{ $file: "a", $content: digest }, "/x: an object cannot carry both $file and $content"],
    [{ $file: "../x" }, "/x: $file '../x' must be a relative path under files/, without '..'"],
    [{ $file: "/etc/passwd" }, "/x: $file '/etc/passwd' must be a relative path under files/, without '..'"],
    [{ $file: "missing.txt" }, "/x: $file 'missing.txt' names nothing the attempt wrote under files/"],
    [{ $content: digest, media_type: "text/plain", bytes: 3 }, `/x: $content ${digest} is not content of this run`],
    [{ $content: ABC, media_type: "text/plain", bytes: 4 }, `/x: $content ${ABC} has 3 bytes, not 4`],
  ])("refuses %j", (request, problem) => {
    const { store, tree } = storedFiles();
    expect(resolveOutputReferences({ x: request }, { tree }, store)).toEqual({ ok: false, problem });
  });

  it("turns $file into the stored content's reference, for a file and for a directory", () => {
    const { store, tree } = storedFiles();
    const result = resolveOutputReferences({ data: { $file: "data.txt" }, plots: [{ $file: "plots", media_type: "x/ignored-for-trees" }], schema: { $ref: "#/defs/x" } }, { tree }, store);
    expect(result.ok).toBe(true);
    const value = (result as { value: Record<string, any> }).value;
    expect(value.data).toEqual({ $content: ABC, media_type: "text/plain", bytes: 3, name: "data.txt" });
    expect(value.plots[0]).toMatchObject({ media_type: "inode/directory", bytes: 3, name: "plots" });
    expect(store.readJson(value.plots[0].$content)).toEqual({ format: "pelagus-tree/1", entries: { "a.txt": { type: "file", bytes: 3, digest: ABC, executable: false } } });
    expect(value.schema).toEqual({ $ref: "#/defs/x" });
  });

  it("are refused when files/ holds a symbolic link or a special file, naming it", () => {
    const { run, store } = freshStore();
    const files = join(run, "files");
    mkdirSync(join(files, "sub"), { recursive: true });
    symlinkSync("/etc/hostname", join(files, "sub/link"));
    expect(() => store.putTree(files, true)).toThrow("sub/link is a symbolic link");
    const fifo = join(run, "fifo-files");
    mkdirSync(fifo);
    execFileSync("mkfifo", [join(fifo, "pipe")]);
    expect(() => store.putTree(fifo, true)).toThrow("pipe is a special file");
    expect(tmpIsEmpty(store)).toBe(true);
  });
});

describe("references in an input", () => {
  it("are verified, and refused when their content is missing or has changed", () => {
    const { store, tree } = storedFiles();
    const input = { data: { $content: ABC, media_type: "text/plain", bytes: 3, name: "data.txt" }, all: { $content: tree.digest, media_type: "inode/directory", bytes: 6 } };
    const found = contentReferences(input);
    expect(found.ok && found.value.map((f) => f.at)).toEqual(["/data", "/all"]);
    if (!found.ok) throw new Error(found.problem);
    const refs = found.value;
    expect(verifyReferences(refs, store)).toEqual({ ok: true, value: undefined });
    chmodSync(store.pathOf(ABC), 0o644);
    writeFileSync(store.pathOf(ABC), "xyz");
    const actual = digestOfFile(store.pathOf(ABC));
    expect(verifyReferences(refs, store)).toEqual({ ok: false, problem: `the content at /data has changed: expected ${ABC}, found ${actual}` });
    const missing = `sha256:${"1".repeat(64)}`;
    expect(verifyReferences([{ at: "/m", reference: { $content: missing, media_type: "text/plain", bytes: 1 } }], store)).toEqual({ ok: false, problem: `the content at /m (${missing}) is missing from the store` });
  });

  it("never carry a $file request", () => {
    expect(contentReferences({ a: { $file: "x" } })).toEqual({ ok: false, problem: "/a: a $file request is only valid in a node's output" });
  });

  it("are given to the node as read-only files under inputs/", () => {
    const { run, store, tree } = storedFiles();
    const work = join(run, "work/0002-attempt");
    mkdirSync(work, { recursive: true });
    const refs = [
      { at: "/data", reference: { $content: ABC, media_type: "text/plain", bytes: 3, name: "data.txt" } },
      { at: "/run/plots", reference: { $content: tree.digest, media_type: "inode/directory", bytes: 6 } },
    ];
    const inputs = materializeInputs(refs, work, store);
    expect(inputs).toEqual({ "/data": join(work, "inputs/data/data.txt"), "/run/plots": join(work, "inputs/run.plots/content") });
    expect(lstatSync(inputs["/data"]!).isSymbolicLink()).toBe(true);
    expect(digestOfFile(inputs["/data"]!)).toBe(ABC);
    expect(lstatSync(join(inputs["/run/plots"]!, "plots")).isDirectory()).toBe(true);
    expect(readlinkSync(join(inputs["/run/plots"]!, "plots/a.txt"))).toBe(store.pathOf(ABC));
  });

  it("are found by the SDK's input_path", () => {
    const { run, store } = freshStore();
    writeFileSync(join(run, "a"), "abc");
    store.putMoving(join(run, "a"));
    const work = join(run, "work/1");
    mkdirSync(work, { recursive: true });
    const inputs = materializeInputs([{ at: "/data", reference: { $content: ABC, media_type: "text/plain", bytes: 3, name: "d.txt" } }], work, store);
    writeFileSync(join(work, "invocation.json"), JSON.stringify({ inputs }));
    const code = "import pelagus_sdk; p = pelagus_sdk.input_path('/data'); print(p); print(p.read_text())";
    const out = execFileSync("python3", ["-c", code], { env: { ...process.env, PYTHONPATH: join(repo, "packages/sdk-python/src"), PELAGUS_INVOCATION: join(work, "invocation.json") }, encoding: "utf8" });
    expect(out).toBe(`${join(work, "inputs/data/d.txt")}\nabc\n`);
  });
});

describe("stored values", () => {
  it("store a value over 1024 bytes once and resolve it back", () => {
    const { store } = freshStore();
    const value = { note: "a".repeat(1100) };
    const field = inlineOrStored("output", value, store);
    expect(field).toEqual({ output_stored: { digest: "sha256:01963c64d2d073516656e783d4da3a1544853294ff9bb0946cfc9996a373c686", bytes: 1111 } });
    expect(valueOf(field, "output", store)).toEqual(value);
  });

  it("keep a value of exactly 1024 bytes inline", () => {
    const { store } = freshStore();
    const value = { note: "a".repeat(1013) };
    expect(inlineOrStored("output", value, store)).toEqual({ output: value });
    expect(objects(store)).toEqual([]);
    expect(valueOf({}, "output", store)).toBeUndefined();
  });
});

describe("node JSON files", () => {
  it("over 4 MiB are refused, pointing to $file", () => {
    const file = join(tempDir(), "output.json");
    writeFileSync(file, `"${"a".repeat(MAX_NODE_JSON_BYTES - 1)}"`);
    expect(readNodeJsonFile(file)).toEqual({
      present: true,
      ok: false,
      cause: "size",
      problem: `output.json is ${MAX_NODE_JSON_BYTES + 1} bytes, over the 4 MiB bound for node JSON; write large content under files/ and return it as {"$file": "<path>"}`,
    });
    expect(readNodeJsonFile(join(tempDir(), "none.json"))).toEqual({ present: false });
  });
});
