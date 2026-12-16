import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { InvocationRecord } from "@pelagus/spec";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Engine } from "../src/drivers/adapter.js";
import { decide, invoke } from "../src/invoke.js";
import { loadManifestOrThrow } from "../src/load/index.js";
import { stopRun } from "../src/interrupt.js";
import { createProcessGroups, supervise } from "../src/process.js";
import { RunStore } from "../src/store.js";
import { createValidator } from "../src/validate.js";
import { gone, numbers, programNode, removeTempDirs, tempDir, writeFiles } from "./fixtures.js";

afterAll(removeTempDirs);

const repo = resolve(import.meta.dirname, "../../..");

beforeAll(() => {
  process.env.PYTHONPATH = join(repo, "packages/sdk-python/src");
});

/** A program node running `python3 -c <code>`, from {x} to {y}. */
function node(code: string, runtime?: object) {
  const manifest = { ...(programNode("n", "x.json", "y.json", ["python3", "-c", code]) as object), ...(runtime ? { runtime } : {}) };
  const dir = writeFiles({ "x.json": numbers("x"), "y.json": numbers("y"), "n.yaml": manifest });
  return loadManifestOrThrow(join(dir, "n.yaml"));
}

function engine(): Engine {
  const store = new RunStore(tempDir("pelagus-runs-"));
  const self: Engine = { store, groups: createProcessGroups(), stop: { reason: undefined }, log: () => {}, invoke: (r) => invoke(r, self) };
  return self;
}

async function run(code: string, options: { attempts?: number; input?: unknown; runtime?: object } = {}) {
  const e = engine();
  const outcome = await invoke({ node: node(code, options.runtime), path: "t/n", input: options.input ?? { x: 1 }, attempts: options.attempts ?? 1 }, e);
  const records = readdirSync(join(e.store.dir, "records")).sort().map(
    (id) => JSON.parse(readFileSync(e.store.recordFile(id), "utf8")) as InvocationRecord,
  );
  return { outcome, records, store: e.store };
}

const writeOutput = (value: string) => `import json,os; open(os.environ['PELAGUS_OUTPUT'],'w').write(json.dumps(${value}))`;
const writeResult = (value: string) => `import json,os; open(os.path.join(os.environ['PELAGUS_WORK'],'result.json'),'w').write(json.dumps(${value}))`;

describe("program driver, real subprocess", () => {
  it("succeeds with output.json and records the attachments", async () => {
    const code = `${writeOutput("{'y': 2}")}; open(os.path.join(os.environ['PELAGUS_FILES'],'a.txt'),'w').write('hi')`;
    const { outcome, records } = await run(code);
    expect(outcome).toMatchObject({ state: "succeeded", output: { y: 2 } });
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ kind: "invocation", path: "t/n", attempt: 1, state: "succeeded", input: { x: 1 }, files: ["files/a.txt"] });
    expect(records[0]!.evidence).toEqual({ exit_code: 0, signal: null, notes: [] });
  });

  it("fails a program that cannot start, blamed on the environment, without retrying", async () => {
    const e = engine();
    const dir = writeFiles({ "x.json": numbers("x"), "n.yaml": programNode("n", "x.json", "x.json", ["definitely-not-a-program"]) });
    const outcome = await invoke({ node: loadManifestOrThrow(join(dir, "n.yaml")), path: "t/n", input: { x: 1 }, attempts: 3 }, e);
    expect(outcome.failure).toMatchObject({ class: "driver_error", blame: "environment", retryable: false });
    expect(outcome.failure!.message).toContain("cannot start 'definitely-not-a-program'");
    expect(readdirSync(join(e.store.dir, "records"))).toHaveLength(1);
  });

  it("fails a non-zero exit with the last stderr line, and retries it within the attempts", async () => {
    const { outcome, records } = await run("import sys; sys.exit('disk on fire')", { attempts: 2 });
    expect(outcome.failure).toMatchObject({ class: "driver_error", blame: "node", retryable: true, message: "the program exited with code 1: disk on fire" });
    expect(records.map((r) => [r.attempt, r.state, r.evidence.exit_code])).toEqual([[1, "failed", 1], [2, "failed", 1]]);
  });

  it("fails an output that does not satisfy the output schema, once per attempt", async () => {
    const { outcome, records } = await run(writeOutput("{'z': 2}"), { attempts: 3 });
    expect(outcome.failure).toMatchObject({ class: "output_invalid", blame: "node" });
    expect(outcome.failure!.message).toContain("must have required property 'y'");
    expect(records.map((r) => r.attempt)).toEqual([1, 2, 3]);
  });

  it("stops a program at its wall time, and leaves none of its processes running", async () => {
    const pidFile = join(tempDir("pelagus-pid-"), "pid");
    const code = `import subprocess,time; p=subprocess.Popen(['sleep','300']); open('${pidFile}','w').write(str(p.pid)); time.sleep(300)`;
    const started = Date.now();
    const { outcome } = await run(code, { runtime: { resources: { wall_seconds: 1 } } });
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(outcome.failure).toMatchObject({ class: "timeout", blame: "node", retryable: true, message: "stopped after the wall-time limit of 1 s" });
    const grandchild = Number(readFileSync(pidFile, "utf8"));
    expect(await gone(grandchild)).toBe(true);
  });

  it("stops a background child that a finished program left in its group", async () => {
    const pidFile = join(tempDir("pelagus-pid-"), "pid");
    const code = `import subprocess; p=subprocess.Popen(['sleep','300']); open('${pidFile}','w').write(str(p.pid)); ${writeOutput("{'y': 1}")}`;
    const { outcome } = await run(code);
    expect(outcome.state).toBe("succeeded");
    expect(await gone(Number(readFileSync(pidFile, "utf8")))).toBe(true);
  });

  it("retries a failure that does not count as an attempt", async () => {
    const marker = join(tempDir("pelagus-mark-"), "seen");
    const code =
      `import os,pelagus_sdk\n` +
      `def f(i):\n` +
      `    if not os.path.exists('${marker}'):\n` +
      `        open('${marker}','w').close()\n` +
      `        raise pelagus_sdk.Failure('resource', 'no GPU free yet', blame='environment', retryable=True, counts_as_attempt=False)\n` +
      `    return {'y': 1}\n` +
      `pelagus_sdk.run(f)\n`;
    const { outcome, records } = await run(code, { attempts: 1 });
    expect(outcome.state).toBe("succeeded");
    expect(records.map((r) => [r.attempt, r.state])).toEqual([[1, "failed"], [2, "succeeded"]]);
    expect(records[0]!.failure).toEqual({ class: "resource", blame: "environment", retryable: true, counts_as_attempt: false, message: "no GPU free yet" });
  });

  it("keeps the node's message when its failure has an invalid blame", async () => {
    const { outcome } = await run(writeResult("{'state': 'failed', 'failure': {'class': 'x', 'blame': 'nobody', 'retryable': False, 'counts_as_attempt': True, 'message': 'disk full'}}"));
    expect(outcome.failure!.class).toBe("driver_error");
    expect(outcome.failure!.message).toMatch(/^the result does not have the result form: .*blame.*; the node's message: disk full$/);
  });

  it("refuses the reserved class halt, which is not supported yet", async () => {
    const { outcome } = await run("import pelagus_sdk\ndef f(i): raise pelagus_sdk.Failure('halt', 'stop everything')\npelagus_sdk.run(f)");
    expect(outcome.failure).toMatchObject({
      class: "driver_error",
      message: "failure class 'halt' is reserved and not supported yet; the node's message: stop everything",
    });
  });

  it("makes an SDK Failure retryable unless the node says otherwise", async () => {
    const { records } = await run("import pelagus_sdk\ndef f(i): raise pelagus_sdk.Failure('no_data', 'empty')\npelagus_sdk.run(f)", { attempts: 2 });
    expect(records.map((r) => r.failure!.retryable)).toEqual([true, true]);
  });

  it("does not believe a result that claims success with an invalid output", async () => {
    const { outcome } = await run(writeResult("{'state': 'succeeded', 'output': {'y': 'not a number'}}"));
    expect(outcome.failure).toMatchObject({ class: "output_invalid" });
  });

  it("uses result.json when both files are written, and says so", async () => {
    const { outcome, records } = await run(`${writeOutput("{'y': 1}")}; ${writeResult("{'state': 'succeeded', 'output': {'y': 2}}")}`);
    expect(outcome.output).toEqual({ y: 2 });
    expect(records[0]!.evidence.notes).toEqual(["both result.json and output.json were written; result.json is used"]);
  });

  it("fails an output written by a program that then exits non-zero, keeping the exit code", async () => {
    const { outcome, records } = await run(`${writeOutput("{'y': 1}")}; import sys; sys.exit(3)`);
    expect(outcome.state).toBe("failed");
    expect(records[0]!.evidence.exit_code).toBe(3);
    expect(records[0]!.evidence.notes).toEqual(["output.json was written but the program did not exit 0; it is not used"]);
  });

  it("fails an output that is not JSON, and a program that writes nothing", async () => {
    expect((await run("import os; open(os.environ['PELAGUS_OUTPUT'],'w').write('{oops')")).outcome.failure!.class).toBe("output_invalid");
    expect((await run("pass")).outcome.failure!.message).toBe("the program exited 0 but wrote neither result.json nor output.json");
  });

  it("refuses an input that does not satisfy the input schema, and runs nothing", async () => {
    const { outcome, records, store } = await run("raise SystemExit('must not run')", { input: { x: "one" } });
    expect(outcome.state).toBe("refused");
    expect(outcome.failure).toMatchObject({ class: "input_invalid", blame: "environment" });
    expect(records).toHaveLength(1);
    expect(readdirSync(join(store.dir, "work"))).toEqual([]);
  });

  it("writes invocation.json and keeps PELAGUS_INPUT for existing programs", async () => {
    const code = `import json,os; i=json.load(open(os.environ['PELAGUS_INVOCATION'])); x=json.load(open(os.environ['PELAGUS_INPUT']))['x']; ${writeOutput("{'y': x + i['identity']['attempt']}")}`;
    expect((await run(code, { input: { x: 41 } })).outcome.output).toEqual({ y: 42 });
  });
});

describe("the engine decides the state (hand-written reports)", () => {
  const schema = { outputSchema: numbers("y"), validator: createValidator() };
  const evidence = { notes: [] };
  it("keeps a failure the engine observed, whatever the result says", () => {
    const failure = { class: "timeout", blame: "node" as const, retryable: true, counts_as_attempt: true, message: "late" };
    expect(decide({ failure, result: { state: "succeeded", output: { y: 1 } }, evidence }, schema)).toEqual({ state: "failed", failure });
  });
  it("fails a result that is not of the result form", () => {
    const decision = decide({ result: { state: "waiting", handle: {} }, evidence }, schema);
    expect(decision.failure!.class).toBe("driver_error");
  });
  it("keeps the node's own failure", () => {
    const failure = { class: "no_data", blame: "environment" as const, retryable: false, counts_as_attempt: false, message: "empty" };
    expect(decide({ result: { state: "failed", failure }, evidence }, schema)).toEqual({ state: "failed", failure });
  });
  it("accepts a valid output and refuses an invalid one", () => {
    expect(decide({ result: { state: "succeeded", output: { y: 1 } }, evidence }, schema)).toEqual({ state: "succeeded", output: { y: 1 } });
    expect(decide({ result: { state: "succeeded", output: {} }, evidence }, schema).failure!.class).toBe("output_invalid");
  });
});

describe("process groups of a stopping run", () => {
  it("are closed by stopRun, which acts once even when two stop sources fire", () => {
    const recorded: string[] = [];
    const run = { stop: { reason: undefined }, groups: createProcessGroups(), record: (reason: string) => recorded.push(reason) };
    stopRun(run, "SIGINT");
    stopRun(run, "abort: late");
    expect(run.groups.closed).toBe(true);
    expect(run.stop.reason).toBe("SIGINT");
    expect(recorded).toEqual(["SIGINT"]);
  });

  it("start nothing once closed, and say why", async () => {
    const dir = tempDir("pelagus-closed-");
    const groups = createProcessGroups();
    groups.close();
    const ended = await supervise(["sh", "-c", `touch ${join(dir, "ran")}`], { cwd: dir, env: {}, logDir: dir, groups });
    expect(ended.startError?.message).toBe("the run is stopping");
    expect(existsSync(join(dir, "ran"))).toBe(false);
  });
});
