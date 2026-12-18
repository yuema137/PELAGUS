/** The commands of a run driven from outside, as a person or a script uses them: lines, exit codes, JSON, busy, recovery (real processes). */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { verifyRun } from "../src/verify/index.js";
import { createValidator } from "../src/validate.js";
import { numbers, readRun, removeTempDirs, tempDir, waitFor, writeFiles } from "./fixtures.js";
import { killedUse } from "./outside-fixtures.js";
import { cli, counting, exampleTeam, SUMMARY, settled } from "./resume-fixtures.js";

afterAll(removeTempDirs);

const schemas = join(import.meta.dirname, "../../spec/schemas");
const schemaOf = (name: string) => JSON.parse(readFileSync(join(schemas, `${name}.schema.json`), "utf8"));
const validator = createValidator();
const ACTOR = JSON.stringify({ kind: "person", name: "Ada" });

/** One command, from `cwd`, with Ada's actor: its exit code, stdout and stderr. */
function pelagus(cwd: string, ...args: string[]): { status: number | null; out: string; err: string } {
  const ran = spawnSync("node", [cli, ...args], { cwd, encoding: "utf8", env: { ...process.env, PELAGUS_ACTOR: ACTOR } });
  return { status: ran.status, out: ran.stdout, err: ran.stderr };
}

let cwd: string;
beforeAll(() => {
  counting();
  cwd = writeFiles({ "study.json": { samples: 400, truth: 5.0 } });
});

describe("the design's session at the command line", () => {
  it("prints the design's lines with its exit codes, and the run verifies", async () => {
    const opened = pelagus(cwd, "open", exampleTeam, "--runs", join(cwd, "runs"));
    const run = opened.out.split(" ")[1]!;
    const steps = [
      pelagus(cwd, "fire", run, "hand-out", "--input", "study.json", "--reason", "one study at three resolutions"),
      pelagus(cwd, "invoke", run, "sim-a"),
      pelagus(cwd, "invoke", run, "sim-b"),
      pelagus(cwd, "invoke", run, "sim-c"),
      pelagus(cwd, "fire", run, "keep-most-precise", "--reason", "two of three succeeded; keep the most precise"),
      pelagus(cwd, "invoke", run, "summarize"),
      pelagus(cwd, "fire", run, "hand-back"),
      pelagus(cwd, "end", run, "--reason", "summary delivered"),
      pelagus(cwd, "verify", run),
    ];
    expect([opened, ...steps].map((s) => s.status)).toEqual([0, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
    expect([opened, ...steps].map((s) => s.out).join("")).toBe(
      [
        `opened ${run} over best-of-three (its own schedule is not used)`,
        `page: ${run}/run.md`,
        "delivered best-of-three/hand-out: to sim-a, sim-b, sim-c",
        "ok    best-of-three/sim-a",
        "FAIL  best-of-three/sim-b: output_invalid: output does not satisfy the output schema: /: must have required property 'uncertainty'",
        "ok    best-of-three/sim-c",
        "delivered best-of-three/keep-most-precise: to summarize",
        "ok    best-of-three/summarize",
        "delivered best-of-three/hand-back: to output",
        `run ${basename(run)}: succeeded`,
        `page: ${run}/run.md`,
        `verify ${run}: no findings`,
        "",
      ].join("\n"),
    );
    expect(steps.every((s) => s.err === "")).toBe(true);
    expect(await verifyRun(run)).toEqual({ findings: [], information: [] });
  });

  it("answers in JSON forms valid against their exported schemas", () => {
    const run = JSON.parse(pelagus(cwd, "open", exampleTeam, "--runs", join(cwd, "runs"), "--json").out).run as string;
    const empty = pelagus(cwd, "fire", run, "hand-out", "--input", "-", "--json");
    expect([empty.status, empty.err, JSON.parse(empty.out)]).toEqual([2, "", { format: "pelagus-refusal/1", command: "fire", busy: false, reason: expect.stringMatching(/^--input - is not JSON: /) }]);
    expect(validator.check(schemaOf("refusal"), JSON.parse(empty.out))).toEqual({ ok: true, errors: [] });
    const fired = pelagus(cwd, "fire", run, "hand-out", "--input", "study.json", "--json");
    const invoked = pelagus(cwd, "invoke", run, "sim-a", "--set", "samples=800", "--json");
    for (const answer of [fired, invoked]) expect(validator.check(schemaOf("call-result"), JSON.parse(answer.out))).toEqual({ ok: true, errors: [] });
    expect(JSON.parse(invoked.out).invocation.input_from).toEqual({ firing: "best-of-three/hand-out", line: 3, set: { samples: 800 } });
    expect(validator.check(schemaOf("status"), JSON.parse(pelagus(cwd, "status", run, "--json").out))).toEqual({ ok: true, errors: [] });
    for (const target of [run, exampleTeam]) expect(validator.check(schemaOf("describe"), JSON.parse(pelagus(cwd, "describe", target, "--json").out))).toEqual({ ok: true, errors: [] });
  });
});

describe("refusals at the command line: exit 2, nothing written", () => {
  it("an unknown command, instance or hand-off, a whole input with a delivery, a field on a missing path, an actor that is not JSON", () => {
    const run = JSON.parse(pelagus(cwd, "open", exampleTeam, "--runs", join(cwd, "runs"), "--json").out).run as string;
    pelagus(cwd, "fire", run, "hand-out", "--input", "study.json");
    const before = readFileSync(join(run, "journal.jsonl"));
    const refusals = [
      pelagus(cwd, "invoke", run, "sim-d"),
      pelagus(cwd, "fire", run, "hand-in"),
      pelagus(cwd, "invoke", run, "sim-a", "--input", "study.json", "--delivery", "3"),
      pelagus(cwd, "invoke", run, "sim-a", "--set", "study.samples=800"),
      pelagus(cwd, "invoke", run, "sim-a", "--set", "samples"),
    ];
    expect(refusals.map((r) => [r.status, r.out, r.err])).toEqual([
      [2, "", "refused: best-of-three has no instance sim-d; its instances: sim-a, sim-b, sim-c, summarize\n"],
      [2, "", "refused: best-of-three has no hyperedge hand-in; its hyperedges: hand-out, keep-most-precise, hand-back\n"],
      [2, "", "refused: give a whole input with --input, or take a delivery with --delivery, not both\n"],
      [2, "", "refused: --set study.samples: the delivery has no field study holding an object\n"],
      [2, "", "refused: --set samples: give it as <name>=<value>\n"],
    ]);
    const unstated = spawnSync("node", [cli, "invoke", run, "sim-a"], { cwd, encoding: "utf8", env: { ...process.env, PELAGUS_ACTOR: "Ada" } });
    expect([unstated.status, unstated.stderr]).toEqual([2, expect.stringMatching(/^refused: PELAGUS_ACTOR is not JSON: /)]);
    expect(readFileSync(join(run, "journal.jsonl")).equals(before)).toBe(true);
  });
});

describe("one command at a time (real processes)", () => {
  it("a second command while one runs a node is busy (75), reads still answer, and --wait goes on once the first is done", async () => {
    const release = join(tempDir("pelagus-release-"), "go");
    const wait = "import json,os,time\ni=json.load(open(os.environ['PELAGUS_INPUT']))\nwhile not os.path.exists(i['release']): time.sleep(0.05)\nopen(os.environ['PELAGUS_OUTPUT'],'w').write(json.dumps({'x': 1}))";
    const dir = writeFiles({
      "any.json": { type: "object" },
      "x.json": numbers("x"),
      "s.yaml": { pelagus: "v1alpha", id: "s", input: "any.json", output: "x.json", driver: { kind: "program", command: ["python3", "-c", wait] } },
      "team.yaml": { pelagus: "v1alpha", id: "t", input: "any.json", output: "x.json", driver: { kind: "team", schedule: { kind: "none" }, nodes: { slow: { use: "s.yaml" }, quick: { use: "s.yaml" } }, hyperedges: {} } },
      "in.json": { release },
    });
    const run = JSON.parse(pelagus(dir, "open", join(dir, "team.yaml"), "--runs", join(dir, "runs"), "--json").out).run as string;
    const first = spawn("node", [cli, "invoke", run, "slow", "--input", "in.json"], { cwd: dir, env: { ...process.env, PELAGUS_ACTOR: ACTOR }, stdio: "ignore" });
    const firstExit = new Promise<number | null>((done) => first.once("exit", (code) => done(code)));
    let waiter: ReturnType<typeof spawn> | undefined;
    try {
      await waitFor(() => readRun(run).model.read.lines.length === 3, 25_000);
      const busy = pelagus(dir, "invoke", run, "quick", "--input", "in.json");
      expect([busy.status, busy.err]).toEqual([75, expect.stringMatching(new RegExp(`^busy: the run ${run} is locked by process ${first.pid} .*: it is still running; one engine drives a run at a time; wait for it with --wait\\n$`))]);
      const busyJson = pelagus(dir, "invoke", run, "quick", "--input", "in.json", "--json");
      expect([busyJson.status, JSON.parse(busyJson.out).busy, JSON.parse(busyJson.out).reason]).toEqual([75, true, expect.stringMatching(/^the run .* is locked by process .*; wait for it with --wait$/)]);
      expect(pelagus(dir, "status", run).out.split("\n")[0]).toBe("state: running");
      waiter = spawn("node", [cli, "invoke", run, "quick", "--input", "in.json", "--wait"], { cwd: dir, env: { ...process.env, PELAGUS_ACTOR: ACTOR }, stdio: ["ignore", "pipe", "ignore"] });
      const waited = new Promise<number | null>((done) => waiter!.once("exit", (code) => done(code)));
      await new Promise((r) => setTimeout(r, 1000));
      writeFileSync(release, "");
      expect([await firstExit, await waited]).toEqual([0, 0]);
      expect(readRun(run).invocations.map((i) => [i.path, i.state])).toEqual([["t", undefined], ["t/slow", "succeeded"], ["t/quick", "succeeded"]]);
    } finally {
      writeFileSync(release, "");
      for (const child of [first, waiter]) if (child?.exitCode === null) child.kill("SIGKILL");
    }
  });
});

describe("a refusal right after a recovery (real processes)", () => {
  /** A run of the example whose `invoke sim-c` was killed while sim-c ran: the next command recovers it first. */
  async function killedDuringSimC(): Promise<string> {
    const run = JSON.parse(pelagus(cwd, "open", exampleTeam, "--runs", join(cwd, "runs"), "--json").out).run as string;
    for (const args of [["fire", run, "hand-out", "--input", "study.json"], ["invoke", run, "sim-a"], ["invoke", run, "sim-b"]]) pelagus(cwd, ...args);
    killedUse("invoke", run, "sim-c", [{ point: "spawned", n: 1 }]);
    await settled(run);
    return run;
  }
  const FED = "summarize is fed by the hand-off keep-most-precise, so its input comes from a delivery.";

  it("says the recovery happened, in lines, in JSON and in the Python client's exception; the recovery stands", async () => {
    const said = await killedDuringSimC();
    const text = pelagus(cwd, "invoke", said, "summarize", "--input", "study.json");
    expect([text.status, text.out, text.err.split("\n").slice(0, 2)]).toEqual([2, "", ["recovered the run first: a command had stopped unexpectedly (journal line 9)", `refused: ${FED}`]]);
    expect(readRun(said).model.read.lines.map((l) => l.entry.kind).slice(8)).toEqual(["control", "invocation_ended"]);

    const json = await killedDuringSimC();
    const answer = pelagus(cwd, "invoke", json, "summarize", "--input", "study.json", "--json");
    const refusal = JSON.parse(answer.out);
    expect([answer.status, answer.err, refusal.format, refusal.command, refusal.busy, refusal.recovered, refusal.reason.split("\n")[0]]).toEqual([2, "", "pelagus-refusal/1", "invoke", false, 9, FED]);
    expect(validator.check(schemaOf("refusal"), refusal)).toEqual({ ok: true, errors: [] });

    const client = await killedDuringSimC();
    const code = [
      "import json, sys",
      "from pelagus_sdk.orchestrate import Refused, Run",
      "try:",
      "    Run(sys.argv[1]).invoke('summarize', input=json.load(open('study.json')))",
      "except Refused as err:",
      "    print(err.recovered, err.reason.splitlines()[0])",
      "    print(str(err).splitlines()[0])",
    ].join("\n");
    const ran = spawnSync("python3", ["-c", code, client], { cwd, encoding: "utf8", env: { ...process.env, PELAGUS_ACTOR: ACTOR, PELAGUS_COMMAND: `node ${cli}` } });
    expect([ran.stderr, ran.stdout]).toEqual(["", `9 ${FED}\nrecovered the run first: a command had stopped unexpectedly (journal line 9)\n`]);
  });
});

describe("resume on a run driven from outside (real processes)", () => {
  it("on an idle run writes nothing and says it is open; after an end cut short, adds only the closing entry", () => {
    const run = JSON.parse(pelagus(cwd, "open", exampleTeam, "--runs", join(cwd, "runs"), "--json").out).run as string;
    for (const args of [["fire", run, "hand-out", "--input", "study.json"], ["invoke", run, "sim-a"], ["invoke", run, "sim-b"], ["invoke", run, "sim-c"], ["fire", run, "keep-most-precise"], ["invoke", run, "summarize"], ["fire", run, "hand-back"]]) pelagus(cwd, ...args);
    const before = readFileSync(join(run, "journal.jsonl"));
    const idle = pelagus(cwd, "resume", run);
    expect([idle.status, idle.out.split("\n")[0], readFileSync(join(run, "journal.jsonl")).equals(before), existsSync(join(run, "lock"))]).toEqual([0, "state: open", true, false]);
    killedUse("end", run, "", [{ point: "before-open-run-ended", n: 1 }]);
    const cut = readFileSync(join(run, "journal.jsonl"));
    const resumed = pelagus(cwd, "resume", run);
    const lines = readRun(run).model.read.lines;
    expect([resumed.status, resumed.out.split("\n")[0], lines.length, lines.at(-1)!.entry.kind, readFileSync(join(run, "journal.jsonl")).subarray(0, cut.length).equals(cut)]).toEqual([0, "state: succeeded", 15, "run_ended", true]);
  });

  it("the commands an idle run's page names work when pasted", () => {
    const run = JSON.parse(pelagus(cwd, "open", exampleTeam, "--runs", join(cwd, "runs"), "--json").out).run as string;
    for (const args of [["fire", run, "hand-out", "--input", "study.json"], ["invoke", run, "sim-a"], ["invoke", run, "sim-b"], ["invoke", run, "sim-c"]]) pelagus(cwd, ...args);
    const page = readFileSync(join(run, "run.md"), "utf8");
    const commands = [...page.matchAll(/`pelagus ([^`]+)`/g)].map((m) => m[1]!);
    expect(commands).toEqual([`fire ${run} keep-most-precise`, `status ${run}`, `end ${run} --failed "<why>"`]);
    const ran = commands.map((c) => spawnSync("/bin/sh", ["-c", `node ${cli} ${c}`], { cwd: tempDir("pelagus-elsewhere-"), encoding: "utf8", env: { ...process.env, PELAGUS_ACTOR: ACTOR } }).status);
    expect(ran).toEqual([0, 0, 1]);
  });
});

describe("an agent that knows nothing of the team but what describe and status say (real processes)", () => {
  it("drives best-of-three to a verified end, choosing every command from their JSON", () => {
    const json = (...args: string[]) => {
      const answer = pelagus(cwd, ...args, "--json");
      return { status: answer.status, value: JSON.parse(answer.out) };
    };
    const described = json("describe", exampleTeam).value;
    expect(validator.check(schemaOf("describe"), described)).toEqual({ ok: true, errors: [] });
    expect(described.schedule).toEqual({ kind: "graph", used: false });
    // Every schema it names can be read from what it printed.
    const teamDir = described.manifest.slice(0, described.manifest.lastIndexOf("/"));
    const schemaFiles = [described.boundary.input, described.boundary.output, ...Object.values(described.instances).flatMap((i: any) => [i.input, i.output])].map((s: any) => join(teamDir, s.schema));
    expect(schemaFiles.every((f) => existsSync(f))).toBe(true);
    expect(Object.values(described.instances).every((i: any) => existsSync(join(teamDir, i.manifest)))).toBe(true);
    // The task's own data: a study the boundary's input schema requires.
    const study = { samples: 400, truth: 5.0 };
    expect(Object.keys(study).sort()).toEqual([...described.boundary.input.required].sort());
    const fromInput = Object.entries(described.hyperedges).filter(([, h]: any) => h.from.includes("input")).map(([id]) => id);
    const toOutput = Object.entries(described.hyperedges).filter(([, h]: any) => h.to.includes("output")).map(([id]) => id);
    expect(described.hyperedges["hand-out"].definition.distribute.with["sim-b"]).toEqual({ seed: 2, resolution: 0.5, inject_fault: true });
    writeFileSync(join(cwd, "agent-study.json"), JSON.stringify(study));

    const run = json("open", exampleTeam, "--runs", join(cwd, "runs")).value.run as string;
    const steps: string[] = [];
    for (let step = 0; step < 20; step++) {
      const status = json("status", run).value;
      expect(validator.check(schemaOf("status"), status)).toEqual({ ok: true, errors: [] });
      if (toOutput.some((id) => status.hyperedges[id].fired > 0)) break;
      const args = status.pending.length > 0
        ? ["invoke", run, status.pending[0].instance, "--delivery", String(status.pending[0].line)]
        : status.ready.length > 0
          ? ["fire", run, status.ready[0]]
          : ["fire", run, fromInput.find((id) => status.hyperedges[id].fired === 0)!, "--input", "agent-study.json"];
      const answer = json(...args);
      expect([0, 1]).toContain(answer.status);
      steps.push(args.filter((a) => a !== run).join(" "));
    }
    expect(steps).toEqual([
      "fire hand-out --input agent-study.json",
      "invoke sim-a --delivery 3",
      "invoke sim-b --delivery 3",
      "invoke sim-c --delivery 3",
      "fire keep-most-precise",
      "invoke summarize --delivery 10",
      "fire hand-back",
    ]);
    expect(json("end", run).status).toBe(0);
    const verified = json("verify", run).value;
    expect(validator.check(schemaOf("verify"), verified)).toEqual({ ok: true, errors: [] });
    expect([verified.findings, readRun(run).invocations.find((i) => i.path === "best-of-three")!.output]).toEqual([[], SUMMARY]);
    const last = json("status", run).value.invocations.at(-1);
    expect([last.by, last.actor]).toEqual(["person Ada", { format: "pelagus-actor/1", kind: "person", name: "Ada", stated: {} }]);
  });
});
