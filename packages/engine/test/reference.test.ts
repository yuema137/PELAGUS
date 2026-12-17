import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runTeam } from "../src/run.js";
import { verifyRun } from "../src/verify/index.js";
import { programNode, readRun, removeTempDirs, teamNode, tempDir, writeFiles } from "./fixtures.js";

afterAll(removeTempDirs);

const repo = resolve(import.meta.dirname, "../../..");
const cli = join(repo, "packages/engine/dist/cli.js");
beforeAll(() => {
  process.env.PYTHONPATH = join(repo, "packages/sdk-python/src");
});

const object = { type: "object" };
const py = (body: string) => ["python3", "-c", `import json,os,pelagus_sdk\n${body}`];
const ABC = "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
const XYZ = "sha256:3608bca1e44ea6c4d268eb6db02260269892c0b42b86bbf1e77a6fa16c3c9282";

/**
 * `make` writes files/data.txt ("abc") and hands it on with $file; `spread`
 * gives the reference to `tamper`, then to `use`. `tamper` rewrites the
 * stored object through the file it received (`how` says whether it also puts
 * the modification time back); `use` counts its starts in `counter`.
 */
function tamperTeam(how: "plain" | "keep-size-and-time") {
  const counter = join(tempDir("pelagus-counter-"), "use");
  const restore = how === "keep-size-and-time" ? "os.utime(target, ns=(s.st_atime_ns, s.st_mtime_ns))" : "pass";
  const dir = writeFiles({
    "o.json": object,
    "made.json": { type: "object", required: ["data"], properties: { data: { type: "object", required: ["$content"] } } },
    "make.yaml": programNode("make", "o.json", "made.json", py("(pelagus_sdk.files_dir() / 'data.txt').write_text('abc')\npelagus_sdk.run(lambda i: {'data': pelagus_sdk.file_ref('data.txt')})")),
    "tamper.yaml": programNode(
      "tamper",
      "made.json",
      "o.json",
      py(`target = os.path.realpath(pelagus_sdk.input_path('/data'))\ns = os.stat(target)\nos.chmod(target, 0o644)\nopen(target, 'w').write('xyz')\n${restore}\npelagus_sdk.run(lambda i: {})`),
    ),
    "use.yaml": programNode("use", "made.json", "o.json", py(`open('${counter}', 'a').write('started\\n')\npelagus_sdk.run(lambda i: {})`)),
    "team.yaml": teamNode("t", "o.json", "o.json", { make: "make.yaml", tamper: "tamper.yaml", use: "use.yaml" }, {
      in: { from: "input", to: "make" },
      spread: { from: "make", to: ["tamper", "use"] },
      out: { from: "tamper", to: "output" },
    }),
  });
  return { teamFile: join(dir, "team.yaml"), counter };
}

describe("content handed on by reference (real processes)", () => {
  it.each(["plain", "keep-size-and-time"] as const)("is refused to the next node when it changed after it was stored (%s)", async (how) => {
    const { teamFile, counter } = tamperTeam(how);
    const result = await runTeam(teamFile, {}, { runsDir: tempDir("pelagus-runs-"), differential: true });
    const { invocations } = readRun(result.dir);
    const make = invocations.find((i) => i.path === "t/make")!;
    expect(make.output).toEqual({ data: { $content: ABC, media_type: "text/plain", bytes: 3, name: "data.txt" } });
    const use = invocations.find((i) => i.path === "t/use")!;
    expect([use.state, use.work, use.failure]).toEqual([
      "refused",
      null,
      { class: "reference_mismatch", blame: "infrastructure", retryable: false, counts_as_attempt: false, message: `the content at /data has changed: expected ${ABC}, found ${XYZ}` },
    ]);
    expect(existsSync(counter)).toBe(false);
    expect((await verifyRun(result.dir)).findings).toEqual([`journal.jsonl line 5 /files (a file of that tree): object ${ABC} has changed: its content now has digest ${XYZ}`]);
  });

  it("is given to the head as a file under inputs/ from the command line's $file", () => {
    const dir = writeFiles({
      "o.json": object,
      "in.json": { type: "object", required: ["data"], properties: { data: { type: "object", required: ["$content"] } } },
      "d.txt": "hello",
      "input.json": { data: { $file: "d.txt" } },
      "read.yaml": programNode("read", "in.json", "o.json", py("pelagus_sdk.run(lambda i: {'path': str(pelagus_sdk.input_path('/data')), 'text': pelagus_sdk.input_path('/data').read_text()})")),
      "team.yaml": teamNode("t", "in.json", "o.json", { read: "read.yaml" }, { in: { from: "input", to: "read" }, out: { from: "read", to: "output" } }),
    });
    const runs = tempDir("pelagus-runs-");
    const ended = spawnSync("node", [cli, "run", "team.yaml", "--input", "input.json", "--runs", runs], { cwd: dir, encoding: "utf8", env: process.env });
    expect(ended.status).toBe(0);
    const { invocations, model } = readRun(join(runs, readdirSync(runs)[0]!));
    const read = invocations.find((i) => i.path === "t/read")!;
    expect(read.output).toEqual({ path: join(model.read.file, "..", read.work!, "inputs/data/d.txt"), text: "hello" });
    expect(invocations.find((i) => i.path === "t")!.input).toEqual({ data: { $content: "sha256:2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824", media_type: "text/plain", bytes: 5, name: "d.txt" } });
  });

  it("from the command line names a file that exists, or the run is not created", () => {
    const dir = writeFiles({
      "o.json": object,
      "input.json": { data: { $file: "missing.txt" } },
      "n.yaml": { ...(programNode("n", "o.json", "o.json") as object), driver: { kind: "program", command: ["true"], sources: [] } },
      "team.yaml": teamNode("t", "o.json", "o.json", { n: "n.yaml" }, { in: { from: "input", to: "n" }, out: { from: "n", to: "output" } }),
    });
    const runs = tempDir("pelagus-runs-");
    const ended = spawnSync("node", [cli, "run", "team.yaml", "--input", "input.json", "--runs", runs], { cwd: dir, encoding: "utf8" });
    expect([ended.status, ended.stderr]).toEqual([2, "input error: /data: $file 'missing.txt' does not exist\n"]);
    expect(readdirSync(runs)).toEqual([]);
  });
});

describe("a large value", () => {
  it("handed to ten heads is stored once, and the journal cites it", async () => {
    const heads = Array.from({ length: 10 }, (_, i) => `h${i}`);
    const files = (size: number) => ({
      "o.json": object,
      "big.yaml": programNode("big", "o.json", "o.json", py(`pelagus_sdk.run(lambda i: {'blob': 'a' * ${size}})`)),
      "head.yaml": { ...(programNode("head", "o.json", "o.json") as object), driver: { kind: "program", command: ["sh", "-c", "echo '{}' > \"$PELAGUS_OUTPUT\""], sources: [] } },
      "team.yaml": teamNode("t", "o.json", "o.json", { big: "big.yaml", ...Object.fromEntries(heads.map((h) => [h, "head.yaml"])) }, {
        in: { from: "input", to: "big" },
        fan: { from: "big", to: heads },
        out: { from: heads, to: "output", combine: { kind: "collect" }, distribute: { kind: "single" } },
      }),
    });
    const sizeOf = async (size: number) => {
      const result = await runTeam(join(writeFiles(files(size)), "team.yaml"), {}, { runsDir: tempDir("pelagus-runs-") });
      return { journal: statSync(join(result.dir, "journal.jsonl")).size, store: readdirSync(join(result.dir, "store/sha256")).map((o) => statSync(join(result.dir, "store/sha256", o)).size) };
    };
    const small = await sizeOf(2000);
    const large = await sizeOf(4_000_000);
    expect(large.journal - small.journal).toBeLessThan(8 * 1024);
    expect(large.store.filter((bytes) => bytes > 1_000_000)).toEqual([4_000_011]);
  });
});
