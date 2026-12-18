/**
 * The example's two orchestrators (`orchestrate.sh`, `orchestrate.py`) and a
 * loop script, run as real processes through the Python client: they end the
 * run as the team's own schedule would, a script killed in the middle and run
 * again goes on from what is recorded, and who asked is the script's file.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { verifyRun } from "../src/verify/index.js";
import { gone, readRun, removeTempDirs, tempDir, waitFor } from "./fixtures.js";
import { attemptsAt, cli, counting, counts, exampleCopy, SUMMARY } from "./resume-fixtures.js";

afterAll(removeTempDirs);

const counterSite = join(import.meta.dirname, "fixtures/counter/sitecustomize.py");

/** The environment of an orchestrator: the engine of this checkout as the command, the client and the counter on the path, no actor stated. */
function orchestratorEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  counting();
  const env: NodeJS.ProcessEnv = { ...process.env, PELAGUS_COMMAND: `node ${cli}`, ...extra };
  delete env.PELAGUS_ACTOR;
  return env;
}

/** Runs `command` in `cwd` to its end; its exit code, the run it names on stderr ("run: <dir>"), stdout and stderr. */
function orchestrate(cwd: string, command: string[], env: NodeJS.ProcessEnv) {
  const ran = spawnSync(command[0]!, command.slice(1), { cwd, env, encoding: "utf8" });
  return { status: ran.status, run: /^run: (.*)$/m.exec(ran.stderr)?.[1] ?? "", out: ran.stdout, err: ran.stderr };
}

const sha256sum = (file: string) => spawnSync("sha256sum", [file], { encoding: "utf8" }).stdout.split(" ")[0];
const rootOutput = (run: string) => readRun(run).invocations.find((i) => i.path === "best-of-three")!.output;
const actorOf = (run: string) => {
  const { model } = readRun(run);
  return model.object(model.runStarted.by!);
};

describe("the example's orchestrators", () => {
  it("orchestrate.sh drives a run to the team's summary; the run verifies", async () => {
    const example = exampleCopy();
    const ended = orchestrate(example.dir, ["sh", "orchestrate.sh"], orchestratorEnv());
    expect([ended.status, ended.out.split("\n").slice(-3)]).toEqual([0, [`run ${ended.run.split("/").pop()}: succeeded`, `page: ${ended.run}/run.md`, ""]]);
    expect(rootOutput(ended.run)).toEqual(SUMMARY);
    expect((await verifyRun(ended.run)).findings).toEqual([]);
    expect(actorOf(ended.run)).toEqual({ format: "pelagus-actor/1", kind: "program", program: { path: join(example.dir, "orchestrate.sh"), digest: `sha256:${sha256sum(join(example.dir, "orchestrate.sh"))}` }, stated: {} });
  });

  it("orchestrate.py drives a run to the team's summary, asked for by the script's own file", async () => {
    const example = exampleCopy();
    const ended = orchestrate(example.dir, ["python3", "orchestrate.py"], orchestratorEnv());
    expect([ended.status, ended.out]).toEqual([0, `${SUMMARY.text}\n`]);
    expect(ended.err.split("\n").slice(1)).toEqual(["sim-a: succeeded", "sim-b: failed", "sim-c: succeeded", ""]);
    expect(rootOutput(ended.run)).toEqual(SUMMARY);
    expect((await verifyRun(ended.run)).findings).toEqual([]);
    expect(actorOf(ended.run)).toEqual({ format: "pelagus-actor/1", kind: "program", program: { path: join(example.dir, "orchestrate.py"), digest: `sha256:${sha256sum(join(example.dir, "orchestrate.py"))}` }, stated: {} });
  });

  it("orchestrate.py killed while sim-c runs, run again with the run directory: only sim-c runs again", async () => {
    const example = exampleCopy();
    const hold = tempDir("pelagus-hold-");
    // The counter, and a hold: sim-c's first program start writes its pid and sleeps, so the script is killed while sim-c runs.
    writeFileSync(
      join(hold, "sitecustomize.py"),
      [
        "import json, os, time",
        `exec(open(${JSON.stringify(counterSite)}).read())`,
        "_work = os.environ.get('PELAGUS_WORK')",
        "if _work and os.path.exists(os.path.join(_work, 'invocation.json')):",
        "    with open(os.path.join(_work, 'invocation.json')) as f:",
        "        _path = json.load(f)['identity']['path']",
        `    _mark = ${JSON.stringify(join(hold, "held"))}`,
        "    if _path == 'best-of-three/sim-c' and not os.path.exists(_mark):",
        "        with open(_mark, 'w') as f:",
        "            f.write(str(os.getpid()))",
        "        time.sleep(60)",
        "",
      ].join("\n"),
    );
    const env = orchestratorEnv();
    const counter = env.PELAGUS_TEST_COUNTER!;
    env.PYTHONPATH = `${env.PYTHONPATH!.split(":")[0]}:${hold}`;
    const script = spawn("python3", ["orchestrate.py"], { cwd: example.dir, env, stdio: ["ignore", "ignore", "pipe"] });
    let said = "";
    script.stderr!.on("data", (d) => (said += d));
    const exited = new Promise((done) => script.once("exit", (code, signal) => done(signal)));
    await waitFor(() => existsSync(join(hold, "held")), 25_000);
    const program = Number(readFileSync(join(hold, "held"), "utf8"));
    const engine = Number(readFileSync(`/proc/${script.pid}/task/${script.pid}/children`, "utf8").trim());
    process.kill(script.pid!, "SIGKILL");
    process.kill(engine, "SIGKILL");
    expect(await exited).toBe("SIGKILL");
    const run = /^run: (.*)$/m.exec(said)![1]!;
    const before = readFileSync(join(run, "journal.jsonl"), "utf8").split("\n").filter(Boolean);

    const again = orchestrate(example.dir, ["python3", "orchestrate.py", run], env);
    expect([again.status, again.out]).toEqual([0, `${SUMMARY.text}\n`]);
    expect(await gone(program)).toBe(true);
    const after = readFileSync(join(run, "journal.jsonl"), "utf8").split("\n").filter(Boolean);
    expect(after.slice(0, before.length)).toEqual(before);
    const added = after.slice(before.length).map((l) => JSON.parse(l) as { type: string; path?: string });
    expect(added.filter((e) => ["best-of-three/hand-out", "best-of-three/sim-a", "best-of-three/sim-b"].includes(e.path ?? ""))).toEqual([]);
    const { model } = readRun(run);
    expect(attemptsAt(model, "best-of-three/sim-c").map((a) => [a[0], a[1], a[2]])).toEqual([
      [1, "failed", "interrupted"],
      [2, "succeeded", undefined],
    ]);
    expect(counts(counter)).toEqual({ "best-of-three.sim-a": 1, "best-of-three.sim-b": 1, "best-of-three.sim-c": 2, "best-of-three.summarize": 1 });
    expect(rootOutput(run)).toEqual(SUMMARY);
    expect((await verifyRun(run)).findings).toEqual([]);
  });

  it("orchestrate.py run again over a run it ended: every use and the end answered from the journal, nothing written", async () => {
    const example = exampleCopy();
    const env = orchestratorEnv();
    const first = orchestrate(example.dir, ["python3", "orchestrate.py"], env);
    const before = readFileSync(join(first.run, "journal.jsonl"));
    const again = orchestrate(example.dir, ["python3", "orchestrate.py", first.run], env);
    expect([first.status, again.status, again.out, again.err.split("\n").slice(1)]).toEqual([0, 0, `${SUMMARY.text}\n`, ["sim-a: succeeded", "sim-b: failed", "sim-c: succeeded", ""]]);
    expect(readFileSync(join(first.run, "journal.jsonl")).equals(before)).toBe(true);
  });

  it("orchestrate.py killed after its end was written, run again: answered from the journal, nothing written", async () => {
    const example = exampleCopy();
    // The engine as the script's command, killing the script (its parent, by exact pid) once `end` has been done: the script never gets the answer.
    const wrapper = join(tempDir("pelagus-wrapper-"), "pelagus");
    writeFileSync(wrapper, `#!/bin/sh\nnode ${cli} "$@"\ncode=$?\nif [ "$1" = end ]; then kill -KILL $PPID; fi\nexit $code\n`, { mode: 0o755 });
    const killed = spawnSync("python3", ["orchestrate.py"], { cwd: example.dir, env: orchestratorEnv({ PELAGUS_COMMAND: wrapper }), encoding: "utf8" });
    const run = /^run: (.*)$/m.exec(killed.stderr)![1]!;
    const before = readFileSync(join(run, "journal.jsonl"));
    expect([killed.signal, readRun(run).model.read.lines.at(-1)!.entry.kind]).toEqual(["SIGKILL", "run_ended"]);
    const again = orchestrate(example.dir, ["python3", "orchestrate.py", run], orchestratorEnv());
    expect([again.status, again.out]).toEqual([0, `${SUMMARY.text}\n`]);
    expect(readFileSync(join(run, "journal.jsonl")).equals(before)).toBe(true);
    expect(spawnSync("node", [cli, "end", run, "--reason", "summary delivered"], { encoding: "utf8" }).stdout.split("\n")[0]).toBe(`run ${run.split("/").pop()}: succeeded (it had ended so already: answered from the journal)`);
  });

  it("states nobody when the client runs under python3 -c, and status and pages say so in sentences", () => {
    const example = exampleCopy();
    const code = [
      "from pelagus_sdk.orchestrate import Run",
      "run = Run.open('team.yaml')",
      "run.fire('hand-out', input={'samples': 400, 'truth': 5.0})",
      "run.invoke('sim-a', set={'samples': 800})",
      "print(run.path)",
    ].join("\n");
    const env = orchestratorEnv();
    const ran = spawnSync("python3", ["-c", code], { cwd: example.dir, env, encoding: "utf8" });
    expect([ran.status, ran.stderr]).toEqual([0, ""]);
    const run = ran.stdout.trim();
    expect(actorOf(run)).toEqual({ format: "pelagus-actor/1", kind: "unknown", stated: {} });
    expect(spawnSync("node", [cli, "status", run], { env, encoding: "utf8" }).stdout).toBe(
      [
        "state: open",
        "best-of-three/sim-a  succeeded  journal line 5, asked for by a caller that did not state who it was",
        "waiting: a delivery to sim-b (journal line 3)",
        "waiting: a delivery to sim-c (journal line 3)",
        "",
      ].join("\n"),
    );
    const page = spawnSync("node", [cli, "show", run, "best-of-three/sim-a"], { env, encoding: "utf8" }).stdout;
    expect(page).toContain("| samples | 800 (set by a caller that did not state who it was; the hand-off gave 400) | |");
  });

  it("raises Refused on exit 2, Busy on exit 75, and names the command it could not run", () => {
    const code = [
      "from pelagus_sdk.orchestrate import Busy, Refused, Run",
      "try:",
      "    Run('r').status()",
      "except (Refused, Busy, RuntimeError) as err:",
      "    print(type(err).__name__ + ': ' + str(err))",
    ].join("\n");
    const said = (command: string) => spawnSync("python3", ["-c", code], { env: orchestratorEnv({ PELAGUS_COMMAND: command }), encoding: "utf8" }).stdout;
    expect(said("sh -c 'echo \"refused: no run at r\" >&2; exit 2' sh")).toBe("Refused: refused: no run at r\n");
    expect(said("sh -c 'echo \"busy: another command holds r\" >&2; exit 75' sh")).toBe("Busy: busy: another command holds r\n");
    expect(said("/nonexistent/pelagus")).toBe(
      "RuntimeError: cannot run the PELAGUS engine as /nonexistent/pelagus: [Errno 2] No such file or directory: '/nonexistent/pelagus'; install it, or set PELAGUS_COMMAND\n",
    );
  });
});

describe("a loop in the orchestrator's own code", () => {
  it("repeats the study with twice the samples until the uncertainty is below 0.03: three rounds, 35 lines", async () => {
    const example = exampleCopy();
    writeFileSync(
      join(example.dir, "orchestrate-loop.py"),
      [
        '"""Repeat the study with more samples until the uncertainty is small enough: the loop is this script\'s own."""',
        "",
        "import sys",
        "",
        "from pelagus_sdk.orchestrate import Run",
        "",
        "TARGET = 0.03",
        'run = Run(sys.argv[1]) if len(sys.argv) > 1 else Run.open("team.yaml")',
        'study = {"samples": 400, "truth": 5.0}',
        "for round_ in (1, 2, 3):",
        '    run.fire("hand-out", input=study, reason=f"round {round_}: {study[\'samples\']} samples", key=f"hand-out-{round_}")',
        '    for sim in ("sim-a", "sim-b", "sim-c"):',
        '        run.invoke(sim, key=f"{sim}-{round_}")',
        '    run.fire("keep-most-precise", key=f"keep-{round_}")',
        '    summary = run.invoke("summarize", key=f"summarize-{round_}")["output"]',
        '    if summary["uncertainty"] < TARGET:',
        "        break",
        '    study = {**study, "samples": study["samples"] * 2}',
        'run.fire("hand-back", reason=f"uncertainty {summary[\'uncertainty\']} after round {round_}", key="hand-back")',
        "run.end()",
        "print(run.path)",
        "",
      ].join("\n"),
    );
    const ran = spawnSync("python3", ["orchestrate-loop.py"], { cwd: example.dir, env: orchestratorEnv(), encoding: "utf8" });
    expect([ran.status, ran.stderr]).toEqual([0, ""]);
    const run = ran.stdout.trim();
    const lines = readFileSync(join(run, "journal.jsonl"), "utf8").split("\n").filter(Boolean);
    // The opening (run_started, the team's start), per round 10 (two firings, four uses of two lines each), hand-back, the team's end, run_ended.
    expect(lines.length).toBe(2 + 3 * 10 + 3);
    const { model } = readRun(run);
    expect(model.firings.map((f) => f.entry.path).filter((p) => p.includes("hand-out"))).toEqual(["best-of-three/hand-out", "best-of-three/hand-out@2", "best-of-three/hand-out@3"]);
    expect(model.firings.map((f) => f.entry.stated_reason).filter(Boolean)).toEqual(["round 1: 400 samples", "round 2: 800 samples", "round 3: 1600 samples", "uncertainty 0.024774 after round 3"]);
    expect(rootOutput(run)).toEqual({ estimate: 4.992303, uncertainty: 0.024774, seed: 3, resolution: 1, text: "Estimated value 4.992 ± 0.025, from the run with resolution 1 (seed 3)." });
    expect((await verifyRun(run)).findings).toEqual([]);
  });
});
