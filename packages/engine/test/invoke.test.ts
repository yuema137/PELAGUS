import { chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { InvocationRequest } from "../src/drivers/adapter.js";
import type { LoadedNode } from "../src/model.js";
import { openRun } from "../src/engine.js";
import { decide, invoke } from "../src/invoke.js";
import { loadManifestOrThrow } from "../src/load/index.js";
import { stopRun } from "../src/interrupt.js";
import { createProcessGroups, supervise } from "../src/process.js";
import { createValidator } from "../src/validate.js";
import { gone, numbers, programNode, readRun, removeTempDirs, tempDir, treeFiles, writeFiles } from "./fixtures.js";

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

/** Invokes a node as the root of a run of its own; returns the outcome and the attempts read back from the journal. */
async function invokeAlone(loaded: LoadedNode, options: { attempts?: number; input?: unknown; prior?: InvocationRequest["prior"] } = {}) {
  const engine = openRun(loaded, { runsDir: tempDir("pelagus-runs-"), differential: true }, invoke);
  const request = { node: loaded, path: "t/n", input: options.input ?? { x: 1 }, attempts: options.attempts ?? 1, firing: null, parent: null };
  const outcome = await invoke(options.prior ? { ...request, prior: options.prior } : request, engine);
  engine.run.release();
  const { invocations, store } = readRun(engine.run.dir);
  return { outcome, records: invocations, store, dir: engine.run.dir };
}

async function run(code: string, options: { attempts?: number; input?: unknown; runtime?: object; prior?: InvocationRequest["prior"] } = {}) {
  return invokeAlone(node(code, options.runtime), options);
}

const writeOutput = (value: string) => `import json,os; open(os.environ['PELAGUS_OUTPUT'],'w').write(json.dumps(${value}))`;
const writeResult = (value: string) => `import json,os; open(os.path.join(os.environ['PELAGUS_WORK'],'result.json'),'w').write(json.dumps(${value}))`;

describe("continuing an invocation after a resume", () => {
  const interrupted = { state: "failed" as const, failure: { class: "interrupted", blame: "infrastructure" as const, retryable: true, counts_as_attempt: false, message: "x" } };
  const counted = { state: "failed" as const, failure: { class: "output_invalid", blame: "node" as const, retryable: true, counts_as_attempt: true, message: "x" } };
  const counting = (counter: string) => `open('${counter}','a').write('start\\n'); ${writeOutput("{'y': 1}")}`;

  it("numbers its next attempt after the recorded ones, and an interruption uses none of the budget", async () => {
    const counter = join(tempDir("pelagus-count-"), "n");
    const { outcome, records } = await run(counting(counter), { attempts: 1, prior: { history: [interrupted], recorded: 1 } });
    expect([outcome.state, records.map((r) => r.attempt), readFileSync(counter, "utf8")]).toEqual(["succeeded", [2], "start\n"]);
  });

  it("runs nothing when its recorded attempts already used the budget", async () => {
    const counter = join(tempDir("pelagus-count-"), "n");
    await expect(run(counting(counter), { attempts: 1, prior: { history: [counted], recorded: 1 } })).rejects.toThrow("t/n is over: its recorded attempts leave none to run");
    expect(existsSync(counter)).toBe(false);
  });
});

describe("program driver, real subprocess", () => {
  it("succeeds with output.json and records the attachments", async () => {
    const code = `${writeOutput("{'y': 2}")}; open(os.path.join(os.environ['PELAGUS_FILES'],'a.txt'),'w').write('hi')`;
    const { outcome, records, store } = await run(code);
    expect(outcome).toMatchObject({ state: "succeeded", output: { y: 2 } });
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ path: "t/n", attempt: 1, state: "succeeded", input: { x: 1 }, output: { y: 2 } });
    expect(treeFiles(store, records[0]!.files)).toEqual(["a.txt"]);
    expect(records[0]!.evidence).toEqual({ exit_code: 0, signal: null, notes: [] });
  });

  it("fails a program that cannot start, blamed on the environment, without retrying", async () => {
    const dir = writeFiles({ "x.json": numbers("x"), "n.yaml": programNode("n", "x.json", "x.json", ["definitely-not-a-program"]) });
    const { outcome, records } = await invokeAlone(loadManifestOrThrow(join(dir, "n.yaml")), { attempts: 3 });
    expect(outcome.failure).toMatchObject({ class: "driver_error", blame: "environment", retryable: false });
    expect(outcome.failure!.message).toContain("cannot start 'definitely-not-a-program'");
    expect(records).toHaveLength(1);
  });

  it("fails a non-zero exit with the last stderr line, and retries it within the attempts", async () => {
    const { outcome, records } = await run("import sys; sys.exit('disk on fire')", { attempts: 2 });
    expect(outcome.failure).toMatchObject({ class: "driver_error", blame: "node", retryable: true, message: "the program exited with code 1: disk on fire" });
    expect(records.map((r) => [r.attempt, r.state, r.evidence!.exit_code])).toEqual([[1, "failed", 1], [2, "failed", 1]]);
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
    expect(records[0]!.evidence!.notes).toEqual(["both result.json and output.json were written; result.json is used"]);
  });

  it("fails an output written by a program that then exits non-zero, keeping the exit code", async () => {
    const { outcome, records } = await run(`${writeOutput("{'y': 1}")}; import sys; sys.exit(3)`);
    expect(outcome.state).toBe("failed");
    expect(records[0]!.evidence!.exit_code).toBe(3);
    expect(records[0]!.evidence!.notes).toEqual(["output.json was written but the program did not exit 0; it is not used"]);
  });

  it("fails an output that is not JSON, and a program that writes nothing", async () => {
    expect((await run("import os; open(os.environ['PELAGUS_OUTPUT'],'w').write('{oops')")).outcome.failure!.class).toBe("output_invalid");
    expect((await run("pass")).outcome.failure!.message).toBe("the program exited 0 but wrote neither result.json nor output.json");
  });

  it("refuses an input that does not satisfy the input schema, and runs nothing", async () => {
    const { outcome, records, dir } = await run("raise SystemExit('must not run')", { input: { x: "one" } });
    expect(outcome.state).toBe("refused");
    expect(outcome.failure).toMatchObject({ class: "input_invalid", blame: "environment" });
    expect(records.map((r) => [r.attempt, r.work, r.state])).toEqual([[1, null, "refused"]]);
    expect(readdirSync(join(dir, "work"))).toEqual([]);
  });

  it("writes invocation.json and keeps PELAGUS_INPUT for existing programs", async () => {
    const code = `import json,os; i=json.load(open(os.environ['PELAGUS_INVOCATION'])); x=json.load(open(os.environ['PELAGUS_INPUT']))['x']; ${writeOutput("{'y': x + i['identity']['attempt']}")}`;
    expect((await run(code, { input: { x: 41 } })).outcome.output).toEqual({ y: 42 });
  });
});

describe("launching a program (real processes)", () => {
  /** A node whose command is `command`, with `files` (path -> [text, mode]) next to its manifest. */
  async function launch(command: string[], files: Record<string, [string, number]> = {}, attempts = 1) {
    const dir = writeFiles({ "x.json": numbers("x"), "y.json": { type: "object" }, "n.yaml": { ...(programNode("n", "x.json", "y.json") as object), driver: { kind: "program", command, sources: [] } } });
    for (const [path, [text, mode]] of Object.entries(files)) {
      writeFileSync(join(dir, path), text);
      chmodSync(join(dir, path), mode);
    }
    return invokeAlone(loadManifestOrThrow(join(dir, "n.yaml")), { attempts });
  }
  const cannotStart = (message: string) => ({ class: "driver_error", blame: "environment", retryable: false, counts_as_attempt: true, message });

  it("does not start a file without execute permission, and does not retry", async () => {
    const { outcome, records } = await launch(["./tool"], { tool: ["#!/bin/sh\necho hi\n", 0o644] }, 3);
    expect(outcome.failure).toEqual(cannotStart("cannot start './tool': not executable"));
    expect(records).toHaveLength(1);
  });

  it("decides 'cannot start' by the launch marker when the shell cannot run a file that resolved", async () => {
    const { outcome } = await launch(["./tool"], { tool: ["#!/nonexistent/interpreter\n", 0o755] });
    expect(outcome.failure).toEqual(cannotStart("cannot start './tool': the shell could not run it"));
  });

  it("takes a program's own exit 127 as an ordinary failure with its stderr line", async () => {
    const { outcome } = await launch(["python3", "-c", "import sys; print('no such thing here', file=sys.stderr); sys.exit(127)"]);
    expect(outcome.failure).toEqual({ class: "driver_error", blame: "node", retryable: true, counts_as_attempt: true, message: "the program exited with code 127: no such thing here" });
  });

  it("passes arguments with spaces, $, ; and backticks unchanged, and gives the attempt's token to the program", async () => {
    const args = ["a b", "$HOME", "x;y", "`id`"];
    const code = "import json,os,sys; open(os.environ['PELAGUS_OUTPUT'],'w').write(json.dumps({'args': sys.argv[1:], 'token': os.environ['PELAGUS_ATTEMPT']}))";
    const { outcome, records } = await launch(["python3", "-c", code, ...args]);
    expect(outcome.output).toEqual({ args, token: records[0]!.started });
  });

  it("keeps a program's pgid on record in its work directory", async () => {
    const { records, dir } = await launch(["python3", "-c", "import json,os; open(os.environ['PELAGUS_OUTPUT'],'w').write(json.dumps({'pgid': os.getpgid(0)}))"]);
    expect(Number(readFileSync(join(dir, records[0]!.work!, "pgid"), "utf8"))).toBe((records[0]!.output as { pgid: number }).pgid);
    expect(existsSync(join(dir, records[0]!.work!, "exec-failed"))).toBe(false);
  });

  it("refuses the class interrupted from a node: only the engine says an attempt was interrupted", async () => {
    const { outcome } = await run("import pelagus_sdk\ndef f(i): raise pelagus_sdk.Failure('interrupted', 'I was stopped')\npelagus_sdk.run(f)");
    expect(outcome.failure).toMatchObject({
      class: "driver_error",
      message: "failure class 'interrupted' is the engine's own: only the engine can say an attempt was interrupted; the node's message: I was stopped",
    });
  });
});

describe("what an attempt hands back is checked before it is recorded (real processes)", () => {
  /** A node with an open output schema whose program writes `text` to output.json, byte for byte. */
  async function writes(text: string) {
    const dir = writeFiles({ "x.json": numbers("x"), "o.json": { type: "object" }, "body.txt": text, "n.yaml": programNode("n", "x.json", "o.json", ["python3", "-c", "import os,shutil; shutil.copy('body.txt', os.environ['PELAGUS_OUTPUT'])"]) });
    return (await invokeAlone(loadManifestOrThrow(join(dir, "n.yaml")))).outcome;
  }
  const outputInvalid = (message: string) => ({ class: "output_invalid", blame: "node", retryable: true, counts_as_attempt: true, message });
  const unknown = `sha256:${"0".repeat(64)}`;

  it.each([
    ['{"a": 9007199254740993}', "output.json: the integer at /a is 9007199254740993, which this engine cannot hold exactly; send it as a string"],
    ['{"a": "\\ud800"}', "the output cannot be recorded: the value at /a is a string with a lone surrogate, which has no UTF-8 form"],
    [`{"x": {"$content": "${unknown}", "media_type": "text/plain", "bytes": 3}}`, `the output has a reference that cannot be used: /x: $content ${unknown} is not content of this run`],
    ['{"x": {"$file": "a", "name": "b"}}', "the output has a reference that cannot be used: /x: a $file request has only $file and media_type, not name"],
  ])("refuses %s", async (text, message) => {
    expect((await writes(text)).failure).toEqual(outputInvalid(message));
  });

  it("refuses an output over 4 MiB, pointing to $file", async () => {
    const text = `{"a": "${"a".repeat(4 * 1024 * 1024 - 8)}"}`;
    expect((await writes(text)).failure).toEqual(outputInvalid(`output.json is ${4 * 1024 * 1024 + 1} bytes, over the 4 MiB bound for node JSON; write large content under files/ and return it as {"$file": "<path>"}`));
  });

  it("refuses an output whose files/ holds a symbolic link, naming it", async () => {
    const { outcome, records } = await run(`import os; os.symlink('/etc/hostname', os.path.join(os.environ['PELAGUS_FILES'], 'link')); ${writeOutput("{'y': 1}")}`);
    expect(outcome.failure).toEqual(outputInvalid("files/link is a symbolic link; a tree holds only files and directories"));
    expect(records[0]!.files).toBeNull();
  });

  it("refuses a $file naming a symbolic link with the reason files/ could not be stored", async () => {
    const { outcome } = await run(`import os; os.symlink('/etc/hostname', os.path.join(os.environ['PELAGUS_FILES'], 'x')); ${writeOutput("{'y': 1, 'f': {'$file': 'x'}}")}`);
    expect(outcome.failure).toEqual(outputInvalid("the output has a reference that cannot be used: /f: $file 'x' cannot be used: files/x is a symbolic link; a tree holds only files and directories"));
  });

  it("keeps a node's failure that cannot be recorded as a driver error saying so", async () => {
    const { outcome } = await run(writeResult("{'state': 'failed', 'failure': {'class': 'x', 'blame': 'node', 'retryable': False, 'counts_as_attempt': True, 'message': 'bad \\ud800'}}"));
    expect(outcome.failure).toMatchObject({ class: "driver_error", message: "the node's failure cannot be recorded: the value at /message is a string with a lone surrogate, which has no UTF-8 form" });
  });

  it("stores the logs of a program that printed, and records none for a silent one", async () => {
    const printed = await run(`import sys; print('to stdout'); print('to stderr', file=sys.stderr); ${writeOutput("{'y': 1}")}`);
    expect(printed.records[0]!.logs).toEqual({
      stdout: { $content: "sha256:b9f78090d1722c222818c0a494b07a7aa9127cc72baae7fd4800785c81340657", media_type: "text/plain", bytes: 10, name: "stdout.log" },
      stderr: { $content: "sha256:272537450a808cf739a0a1ff9f5301ad60f1cd8544643363f0288ec56400f31d", media_type: "text/plain", bytes: 10, name: "stderr.log" },
    });
    expect(readFileSync(printed.store.pathOf(printed.records[0]!.logs!.stdout!.$content), "utf8")).toBe("to stdout\n");
    expect((await run(writeOutput("{'y': 1}"))).records[0]!.logs).toEqual({ stdout: null, stderr: null });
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
    const run = { stop: { reason: undefined }, groups: createProcessGroups(), record: (reason: string) => void recorded.push(reason) };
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
