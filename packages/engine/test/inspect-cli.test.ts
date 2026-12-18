/**
 * `pelagus show` and `pelagus trace` on the command line, on real runs of
 * the example (real python3 and engine processes): a plain run, and a run
 * killed while sim-b ran and resumed. The first lines of each answer are
 * written by hand from the design's texts; ids and times differ per run.
 */
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { removeTempDirs, tempDir } from "./fixtures.js";
import { cli, counting, example, killed, settled } from "./resume-fixtures.js";

afterAll(removeTempDirs);

const repo = resolve(import.meta.dirname, "../../..");
const env = { ...process.env, PYTHONPATH: join(repo, "packages/sdk-python/src") };

/** `pelagus <args>` run from `cwd`. */
function pelagus(cwd: string, ...args: string[]) {
  const ended = spawnSync("node", [cli, ...args], { cwd, env, encoding: "utf8" });
  return { code: ended.status, stdout: ended.stdout, stderr: ended.stderr };
}
const head = (text: string, n = 3) => text.split("\n").slice(0, n);

describe("show and trace on a run of the example", () => {
  let project: string;
  let run: string;
  let output: string;
  beforeAll(() => {
    project = tempDir("pelagus-project-");
    const ran = pelagus(project, "run", join(example, "team.yaml"), "--input", join(example, "input.json"), "--runs", "runs");
    expect(ran.code).toBe(0);
    run = `runs/${readdirSync(join(project, "runs"))[0]}`;
    output = ran.stdout;
  });

  it("the run ends with a line pointing to its page, which names the run as it was given", () => {
    expect(output.trimEnd().split("\n").slice(-4)).toEqual([
      `run ${run.slice(5)}: succeeded`,
      `records: ${join(project, run, "records")}`,
      `result: ${join(project, run, "records/0014-invocation-best-of-three/record.json")}`,
      `page: ${join(project, run, "run.md")}`,
    ]);
    expect(readFileSync(join(project, run, "run.md"), "utf8")).toContain(`\`pelagus verify ${join(project, run)}\``);
  });

  it("the commands a page prints work when pasted in another directory", () => {
    const elsewhere = tempDir("pelagus-elsewhere-");
    const page = readFileSync(join(project, run, "run.md"), "utf8");
    const pasted = [...page.matchAll(/`pelagus ([^`]+)`/g)].map((m) => m[1]!.split(" "));
    expect(pasted.map((args) => args[0])).toEqual(["trace", "verify"]);
    for (const args of pasted) expect(pelagus(elsewhere, ...args).code, args.join(" ")).toBe(0);
  });

  it("show prints the run's page and sim-b's page", () => {
    const page = pelagus(project, "show", run);
    expect([page.code, head(page.stdout)]).toEqual([
      0,
      ["# best-of-three finished, with 1 of 4 steps failed", "", "Run the same toy measurement with three detector resolutions, keep the most precise result, and"],
    ]);
    const simB = pelagus(project, "show", `${run}/`, "best-of-three/sim-b");
    expect([simB.code, head(simB.stdout)]).toEqual([
      0,
      ["# sim-b failed: its output did not match its schema", "", "`best-of-three/sim-b`, node `simulate`, attempt 1 of 1. Draw toy events around a true value with a"],
    ]);
    expect(pelagus(join(project, "runs"), "show", run.slice(5)).stdout).toBe(pelagus(join(project, "runs"), "show", `./${run.slice(5)}`).stdout);
  });

  it("trace answers backward, forward and as JSON", () => {
    const back = pelagus(project, "trace", run, "best-of-three/summarize");
    expect([back.code, head(back.stdout)]).toEqual([
      0,
      ["Where did the output of best-of-three/summarize come from?", "", "best-of-three/summarize  output                         finished     recorded (line 12)"],
    ]);
    const forward = pelagus(project, "trace", run, "best-of-three/sim-a", "--forward");
    expect([forward.code, head(forward.stdout)]).toEqual([
      0,
      ["What was built on the output of best-of-three/sim-a?", "", "best-of-three/sim-a  output                             finished     recorded (line 5)"],
    ]);
    const json = pelagus(project, "trace", run, "best-of-three/summarize", "--json");
    expect([json.code, JSON.parse(json.stdout).format]).toEqual([0, "pelagus-trace/1"]);
  });

  it("refuses, in one line and with exit 2, what it cannot answer", () => {
    const refused = (...args: string[]) => {
      const ended = pelagus(project, ...args);
      return [ended.code, ended.stdout, ended.stderr.split("\n")[0]];
    };
    expect(refused("trace", run)).toEqual([2, "", "trace needs a target: an invocation path, a hand-off path, run, or a digest"]);
    const empty = tempDir("pelagus-empty-");
    writeFileSync(join(empty, "journal.jsonl"), "");
    expect(refused("show", empty)).toEqual([2, "", "the run never started: its journal has no entry; there is nothing to show"]);
    expect(refused("show", "nowhere")).toEqual([2, "", "journal error: no journal: nowhere/journal.jsonl does not exist"]);
    expect(refused("show", run, "best-of-three/sim-b", "--forward")).toEqual([2, "", "show takes no --forward, --depth or --json"]);
    expect(refused("show", run, "best-of-three/sim-b", "--attempt", "1", "--line", "7")).toEqual([2, "", "target error: give --attempt or --line, not both"]);
    expect(refused("show", run, "best-of-three/sim-b", "--attempt", "two")).toEqual([2, "", "--attempt must be a whole number of at least 1, not 'two'"]);
    expect(refused("trace", run, "best-of-three/sim-d")).toEqual([
      2,
      "",
      "target error: no invocation or hand-off best-of-three/sim-d in this run; nearest: best-of-three/sim-a, best-of-three/sim-b, best-of-three/sim-c, best-of-three, best-of-three/hand-out, best-of-three/summarize, best-of-three/hand-back, best-of-three/keep-most-precise",
    ]);
  });
});

describe("show on the example killed while sim-b ran, then resumed", () => {
  it("resume ends with the page line, and the run's page says it was resumed", async () => {
    const counter = counting();
    const dir = killed([{ point: "spawned", n: 2 }], counter, {});
    await settled(dir);
    const resumed = pelagus(repo, "resume", dir);
    expect(resumed.code).toBe(0);
    expect(resumed.stdout.trimEnd().split("\n").at(-1)).toBe(`page: ${join(dir, "run.md")}`);
    const page = pelagus(repo, "show", dir).stdout;
    expect(page).toMatch(/\n\*\*Resumed\.\*\* Resumed by the operator at [0-9-]{10} [0-9:.]{12} UTC \(journal line 7\); no definition\nhad changed\.\n/);
    expect(page).toContain("**Steps.** 4 node invocations: 3 finished, 1 failed (sim-b, on its second attempt; the first was\n");
  });
});
