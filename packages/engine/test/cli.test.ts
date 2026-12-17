import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { numbers, programNode, removeTempDirs, teamNode, writeFiles } from "./fixtures.js";

afterAll(removeTempDirs);

const cli = join(resolve(import.meta.dirname, "../../.."), "packages/engine/dist/cli.js");

function pelagus(...args: string[]) {
  const ended = spawnSync("node", [cli, ...args], { encoding: "utf8" });
  return { code: ended.status, stdout: ended.stdout, stderr: ended.stderr };
}

describe("pelagus on the command line", () => {
  const dir = writeFiles({
    "x.json": numbers("x"),
    "bad.json": "{ nope",
    "a.yaml": programNode("a", "x.json", "x.json"),
    "team.yaml": teamNode("t", "x.json", "x.json", { a: "a.yaml" }, { in: { from: "input", to: "a" }, back: { from: "a", to: "output" } }),
  });

  it("refuses a missing input file in one line, with exit code 2", () => {
    const ended = pelagus("run", join(dir, "team.yaml"), "--input", join(dir, "none.json"), "--runs", join(dir, "runs"));
    expect(ended.code).toBe(2);
    expect(ended.stderr.trim()).toBe(`input error: cannot read ${join(dir, "none.json")}: ENOENT`);
  });

  it("refuses an input file that is not JSON in one line, with exit code 2", () => {
    const ended = pelagus("run", join(dir, "team.yaml"), "--input", join(dir, "bad.json"), "--runs", join(dir, "runs"));
    expect(ended.code).toBe(2);
    expect(ended.stderr.trim().split("\n")).toHaveLength(1);
    expect(ended.stderr).toMatch(/^input error: .*bad\.json is not valid JSON: /);
  });

  it("refuses to build a view where there is no journal, in one line, with exit code 2", () => {
    const ended = pelagus("view", join(dir, "nothing-here"));
    expect([ended.code, ended.stderr]).toEqual([2, `journal error: no journal: ${join(dir, "nothing-here", "journal.jsonl")} does not exist\n`]);
  });

  it("says plainly that a manifest given on the command line does not exist", () => {
    const ended = pelagus("review", join(dir, "missing.yaml"));
    expect(ended.code).toBe(2);
    expect(ended.stdout).toContain("missing.yaml: /: the manifest does not exist. Fix: check the path given on the command line");
  });
});
