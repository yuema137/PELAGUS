#!/usr/bin/env node
/**
 * Command-line entry point:
 *   pelagus run <manifest> [--input <file>] [--runs <dir>]
 *   pelagus review <manifest>
 *   pelagus view <run directory>
 *   pelagus verify <run directory>
 *   pelagus resume <run directory> [--manifest <path>] [--rerun-changed] [--accept-changed <path>]... [--assume-stopped]
 *   pelagus show <run directory> [<target>] [--attempt <n> | --line <n>]
 *   pelagus trace <run directory> <target> [--attempt <n> | --line <n>] [--forward] [--depth <n>] [--json]
 * and the commands of a run driven from outside (see `commands/outside.ts`):
 *   pelagus open <team> [--runs <dir>]
 *   pelagus invoke <run> <instance> [--delivery <line or id>] [--set <field>=<json>]... [--input <file or ->]
 *   pelagus fire <run> <hyperedge> [--input <file or ->] [--tail <instance>=<path or line>]... [--without <instance>]...
 *   pelagus end <run> [--failed <message>]
 *   pelagus status <run>
 *   pelagus describe <team or run>
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { inspect } from "./commands/inspect.js";
import { isOpenRun, OUTSIDE_VERBS, outside, resumeOutside } from "./commands/outside.js";
import { refused } from "./commands/refusal.js";
import { JournalError } from "./journal/reader.js";
import { type ResumeOptions, resumeRun } from "./resume/index.js";
import { review } from "./review.js";
import { type RunResult, runTeam } from "./run.js";
import { verifyRun } from "./verify/index.js";
import { buildView } from "./view/index.js";

const USAGE = [
  "usage: pelagus run <manifest.yaml> [--input <input.json>] [--runs <dir>]",
  "       pelagus review <manifest.yaml>",
  "       pelagus view <run directory>",
  "       pelagus verify <run directory> [--json]",
  "       pelagus resume <run directory> [--manifest <manifest.yaml>] [--rerun-changed] [--accept-changed <definition path>]... [--assume-stopped]",
  "       pelagus show <run directory> [<target>] [--attempt <n> | --line <n>]",
  "       pelagus trace <run directory> <target> [--attempt <n> | --line <n>] [--forward] [--depth <n>] [--json]",
  "  <target>      an invocation path, a hand-off path, run, or a digest, as the journal writes it",
  "  --attempt <n> attempt n of an invocation path (default: its last)",
  "  --line <n>    the entry at journal line n (any kind)",
  "a run driven from outside, one use per command:",
  "       pelagus open <team.yaml> [--runs <dir>]",
  "       pelagus invoke <run> <instance> [--delivery <line or id>] [--set <field>=<json>]... [--input <file or ->]",
  "       pelagus fire <run> <hyperedge> [--input <file or ->] [--tail <instance>=<path or line>]... [--without <instance>]...",
  "       pelagus end <run> [--failed <message>]",
  "       pelagus status <run>        pelagus describe <team.yaml or run>",
  "  writing commands also take --reason <text>, --key <key>, --by <actor.json> (or PELAGUS_ACTOR), --wait, --assume-stopped;",
  "  every command takes --json; exit codes: 0 done, 1 done and did not succeed, 2 refused (nothing of this use written; a recovery made first is reported), 75 busy",
].join("\n");

async function main(argv: string[]): Promise<number> {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      input: { type: "string" },
      runs: { type: "string", default: "runs" },
      manifest: { type: "string" },
      "rerun-changed": { type: "boolean" },
      "accept-changed": { type: "string", multiple: true },
      "assume-stopped": { type: "boolean" },
      attempt: { type: "string" },
      line: { type: "string" },
      forward: { type: "boolean" },
      depth: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean" },
      by: { type: "string" },
      reason: { type: "string" },
      key: { type: "string" },
      set: { type: "string", multiple: true },
      delivery: { type: "string" },
      tail: { type: "string", multiple: true },
      without: { type: "string", multiple: true },
      failed: { type: "string" },
      wait: { type: "boolean" },
    },
  });
  const [command, target, what] = positionals;
  if (values.help) {
    console.error(USAGE);
    return 0;
  }
  if (target && command === "review") return review(target, (line) => console.log(line));
  if (target && command === "view") return view(target);
  if (target && command === "verify") return verify(target, values.json === true);
  if (target && command === "run") return run(target, values.input, values.runs!);
  const print = { out: (text: string) => process.stdout.write(text), err: (line: string) => console.error(line) };
  if (target && (command === "show" || command === "trace")) return inspect(command, target, what, values, { ...print, usage: USAGE });
  if (target && OUTSIDE_VERBS.includes(command as (typeof OUTSIDE_VERBS)[number])) return outside(command as (typeof OUTSIDE_VERBS)[number], target, what, values, print);
  if (target && command === "resume" && isOpenRun(target)) return resumeOutside(target, values, print);
  if (target && command === "resume") {
    const flags = { acceptChanged: values["accept-changed"] ?? [], rerunChanged: values["rerun-changed"] ?? false, assumeStopped: values["assume-stopped"] ?? false };
    return resume(target, { ...flags, ...(values.manifest ? { manifest: values.manifest } : {}) });
  }
  console.error(USAGE);
  return 2;
}

async function run(manifest: string, inputFile: string | undefined, runsDir: string): Promise<number> {
  const input = inputFile ? readInput(inputFile) : {};
  if (input instanceof Error) {
    console.error(`input error: ${input.message}`);
    return 2;
  }
  try {
    return reportRun(await runTeam(manifest, input, { runsDir, log: (l) => console.log(l), exitOnSignal: true, inputFiles: process.cwd() }));
  } catch (err) {
    return reportError(err);
  }
}

/** Continues an interrupted run; exit 0 or 1 as for run, 2 when it is refused (nothing was written). */
async function resume(runDir: string, flags: Omit<ResumeOptions, "log" | "exitOnSignal">): Promise<number> {
  try {
    return reportRun(await resumeRun(runDir, { ...flags, log: (l) => console.log(l), exitOnSignal: true }));
  } catch (err) {
    return reportError(err);
  }
}

function reportRun(result: RunResult): number {
  console.log("");
  console.log(`run ${result.run.id}: ${result.run.status}`);
  printView(result.dir, result.run.output);
  console.log(`page: ${join(result.dir, "run.md")}`);
  if (result.run.error) console.log(`error: ${result.run.error}`);
  return result.run.status === "succeeded" ? 0 : 1;
}

/** The errors a person can act on, in one line each with exit 2; anything else is a defect and is thrown. */
function reportError(err: unknown): number {
  return refused(err, { err: (line) => console.error(line) }, false);
}

/** Rebuilds a run's records/ and run.json from its journal; a run with no entry has nothing to show. */
function view(runDir: string): number {
  try {
    const built = buildView(resolve(runDir));
    if ("notStarted" in built) {
      console.log(`information: ${built.notStarted}; there is nothing to show`);
      return 0;
    }
    const run = built.run;
    console.log(`run ${run.id}: ${run.status}`);
    printView(resolve(runDir), run.output);
    for (const note of run.notes ?? []) console.log(`note: ${note}`);
    return 0;
  } catch (err) {
    if (!(err instanceof JournalError)) throw err;
    console.error(`journal error: ${err.message}`);
    return 2;
  }
}

/** Checks a run offline; exit 0 with no finding, 1 with findings; with `json`, one `pelagus-verify/1` object (or a refusal). */
async function verify(runDir: string, json: boolean): Promise<number> {
  try {
    const { findings, information } = await verifyRun(resolve(runDir));
    if (json) process.stdout.write(`${JSON.stringify({ format: "pelagus-verify/1", run: resolve(runDir), findings, information }, null, 2)}\n`);
    else {
      console.log(`verify ${resolve(runDir)}: ${findings.length === 0 ? "no findings" : `${findings.length} finding(s)`}`);
      for (const finding of findings) console.log(`finding: ${finding}`);
      for (const line of information) console.log(`information: ${line}`);
    }
    return findings.length === 0 ? 0 : 1;
  } catch (err) {
    if (!(err instanceof JournalError)) throw err;
    return refused(err, { err: (line) => console.error(line) }, false, json ? { command: "verify", out: (text) => process.stdout.write(text) } : undefined);
  }
}

function printView(runDir: string, output: string | undefined): void {
  console.log(`records: ${join(runDir, "records")}`);
  if (output) console.log(`result: ${join(runDir, "records", output, "record.json")}`);
}

/** The JSON in `file`, or an error that says in one line why it cannot be used. */
function readInput(file: string): unknown {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    return new Error(`cannot read ${file}: ${(err as NodeJS.ErrnoException).code ?? (err as Error).message}`);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    return new Error(`${file} is not valid JSON: ${(err as Error).message}`);
  }
}

process.exitCode = await main(process.argv.slice(2));
