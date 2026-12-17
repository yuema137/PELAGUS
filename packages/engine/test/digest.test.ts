import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ignoredInSources, readTree } from "../src/content/tree.js";
import { canonicalJson, digestOfBytes, digestOfFile, digestOfJson } from "../src/digest.js";
import { parseNodeJson } from "../src/json.js";
import { removeTempDirs, tempDir } from "./fixtures.js";

afterAll(removeTempDirs);

/** The IEEE 754 double with the given 16 hex digits. */
function fromHex(hex: string): number {
  const view = new DataView(new ArrayBuffer(8));
  view.setBigUint64(0, BigInt(`0x${hex}`));
  return view.getFloat64(0);
}

describe("canonical JSON (RFC 8785)", () => {
  it.each([
    ["0000000000000000", "0"],
    ["8000000000000000", "0"],
    ["0000000000000001", "5e-324"],
    ["4340000000000000", "9007199254740992"],
    ["444b1ae4d6e2ef50", "1e+21"],
    ["41b3de4355555555", "333333333.3333333"],
  ])("writes the double %s as %s", (hex, expected) => {
    expect(canonicalJson(fromHex(hex))).toBe(expected);
  });

  it("sorts keys at every depth and keeps array order", () => {
    expect(canonicalJson({ b: 1, a: [3, { d: null, c: true }] })).toBe('{"a":[3,{"c":true,"d":null}],"b":1}');
    expect(digestOfJson({ b: 1, a: [3, { d: null, c: true }] })).toBe("sha256:d8d702ad6a0f5ba2f81198b36a5f77fffbac20ab90e30c6572ff0be10b37f645");
  });

  it("escapes control characters in lowercase hex and writes other text as UTF-8", () => {
    expect(canonicalJson("\u000f")).toBe('"\\u000f"');
    expect(Buffer.from(canonicalJson("é"))).toEqual(Buffer.from([0x22, 0xc3, 0xa9, 0x22]));
  });

  it("refuses values that have no canonical form, naming where they are", () => {
    expect(() => canonicalJson({ a: [1, Number.NaN] })).toThrow("the value at /a/1 is NaN, which JSON cannot represent");
    expect(() => canonicalJson({ x: Infinity })).toThrow("the value at /x is Infinity");
    expect(() => canonicalJson({ "a/b": "\ud800" })).toThrow("the value at /a~1b is a string with a lone surrogate");
    expect(() => canonicalJson({ u: undefined })).toThrow("the value at /u is undefined, which is not JSON");
    expect(() => canonicalJson(undefined)).toThrow("the value at / is undefined");
    expect(() => canonicalJson({ d: new Date(0) })).toThrow("the value at /d is an object of type Date, which is not JSON");
  });
});

describe("digests", () => {
  it("of bytes", () => {
    expect(digestOfBytes("")).toBe("sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });

  it("of a file read in chunks, across the chunk boundary", () => {
    const file = join(tempDir(), "big");
    writeFileSync(file, "a".repeat(1024 * 1024 + 1));
    expect(digestOfFile(file)).toBe("sha256:4a3f0c0c213adea174f9a3d4c13177315b588bdb2e9c1012d3d0bf0453ca0f6a");
  });
});

/** The small tree of the design's worked example: events.csv (16 bytes) and plots/hist.txt (14 bytes). */
function smallTree(): string {
  const dir = tempDir("pelagus-tree-");
  mkdirSync(join(dir, "plots"));
  writeFileSync(join(dir, "events.csv"), "energy\n5.094708\n");
  writeFileSync(join(dir, "plots/hist.txt"), "bin,count\n0,3\n");
  chmodSync(join(dir, "events.csv"), 0o644);
  chmodSync(join(dir, "plots/hist.txt"), 0o644);
  return dir;
}

describe("directory trees", () => {
  it("are one digest over a manifest of their entries", () => {
    const tree = readTree(smallTree());
    const manifest =
      '{"entries":{"events.csv":{"bytes":16,"digest":"sha256:3426f0ac187ebf7b72fffbd4b9dd533295df5f395def32ed12932f5397dc8872","executable":false,"type":"file"},' +
      '"plots":{"type":"dir"},' +
      '"plots/hist.txt":{"bytes":14,"digest":"sha256:751a163cb3ba6727919fa79704cfedaa427377962973e468d6988067143da2d3","executable":false,"type":"file"}},"format":"pelagus-tree/1"}';
    expect(Buffer.byteLength(manifest)).toBe(350);
    expect(canonicalJson(tree.manifest)).toBe(manifest);
    expect(tree.digest).toBe("sha256:e33c5140132a480f0500febc3bfdd436683d385fd264d9957bb35a6859548201");
    expect(tree.bytes).toBe(30);
  });

  it("leave caches out of a source directory only when asked", () => {
    const dir = smallTree();
    const before = readTree(dir, ignoredInSources).digest;
    mkdirSync(join(dir, "__pycache__"));
    writeFileSync(join(dir, "__pycache__/x.cpython-311.pyc"), "compiled");
    writeFileSync(join(dir, "notes.txt~"), "editor backup");
    expect(readTree(dir, ignoredInSources).digest).toBe(before);
    expect(readTree(dir).digest).not.toBe(before);
  });

  it("count the execute bit and no other mode bit", () => {
    const dir = smallTree();
    const before = readTree(dir).digest;
    chmodSync(join(dir, "events.csv"), 0o600);
    expect(readTree(dir).digest).toBe(before);
    chmodSync(join(dir, "events.csv"), 0o755);
    expect(readTree(dir).digest).not.toBe(before);
  });

  it("of an empty directory have a manifest with no entries", () => {
    expect(readTree(tempDir()).manifest).toEqual({ format: "pelagus-tree/1", entries: {} });
  });

  it("refuse symbolic links and special files, naming them", () => {
    const linked = smallTree();
    symlinkSync("/etc/hostname", join(linked, "plots/link"));
    expect(() => readTree(linked)).toThrow("plots/link is a symbolic link; a tree holds only files and directories");
    const piped = tempDir();
    execFileSync("mkfifo", [join(piped, "pipe")]);
    expect(() => readTree(piped)).toThrow("pipe is a special file");
  });

  it("refuse a name that is not UTF-8, and say which file cannot be read", () => {
    const named = tempDir();
    writeFileSync(Buffer.concat([Buffer.from(`${named}/bad-`), Buffer.from([0xff])]), "x");
    expect(() => readTree(named)).toThrow("has a name that is not UTF-8");
    const locked = smallTree();
    chmodSync(join(locked, "plots/hist.txt"), 0o000);
    expect(() => readTree(locked)).toThrow("plots/hist.txt cannot be read: EACCES");
  });
});

describe("node JSON", () => {
  it("is read as JSON.parse reads it when every integer is safe", () => {
    expect(parseNodeJson('{"a": [1, 2.5, -3], "b": "x"}')).toEqual({ ok: true, value: { a: [1, 2.5, -3], b: "x" } });
    expect(parseNodeJson('{"big": 1e300}')).toEqual({ ok: true, value: { big: 1e300 } });
  });

  it("refuses an integer this engine cannot hold exactly, naming its place and its text", () => {
    expect(parseNodeJson('{"a": 9007199254740993}')).toEqual({
      ok: false,
      cause: "exactness",
      problem: "the integer at /a is 9007199254740993, which this engine cannot hold exactly; send it as a string",
    });
    expect(parseNodeJson('{"list": [0, {"n": -12345678901234567890}]}')).toMatchObject({ ok: false, problem: expect.stringContaining("/list/1/n is -12345678901234567890") });
  });

  it("says when the text is not JSON", () => {
    expect(parseNodeJson("{oops")).toMatchObject({ ok: false, problem: expect.stringMatching(/^not JSON: /) });
  });
});
