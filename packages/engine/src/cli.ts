#!/usr/bin/env node
/**
 * Command-line entry point:
 *   pelagus run <manifest> [--input <file>] [--runs <dir>]
 *   pelagus review <manifest>
 *   pelagus view <run directory>
 *   pelagus verify <run directory>
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { ConfigError, InputError } from "./errors.js";
import { JournalError } from "./journal/reader.js";
import { review } from "./review.js";
import { runTeam } from "./run.js";
import { verifyRun } from "./verify/index.js";
import { buildView } from "./view/index.js";

const USAGE = [
  "usage: pelagus run <manifest.yaml> [--input <input.json>] [--runs <dir>]",
  "       pelagus review <manifest.yaml>",
  "       pelagus view <run directory>",
  "       pelagus verify <run directory>",
].join("\n");

async function main(argv: string[]): Promise<number> {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { input: { type: "string" }, runs: { type: "string", default: "runs" }, help: { type: "boolean" } },
  });
  const [command, target] = positionals;
  if (values.help) {
    console.error(USAGE);
    return 0;
  }
  if (target && command === "review") return review(target, (line) => console.log(line));
  if (target && command === "view") return view(target);
  if (target && command === "verify") return verify(target);
  if (target && command === "run") return run(target, values.input, values.runs!);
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
    const result = await runTeam(manifest, input, { runsDir, log: (l) => console.log(l), exitOnSignal: true, inputFiles: process.cwd() });
    console.log("");
    console.log(`run ${result.run.id}: ${result.run.status}`);
    printView(result.dir, result.run.output);
    if (result.run.error) console.log(`error: ${result.run.error}`);
    return result.run.status === "succeeded" ? 0 : 1;
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`configuration error: ${err.message}`);
      return 2;
    }
    if (err instanceof InputError) {
      console.error(`input error: ${err.message}`);
      return 2;
    }
    throw err;
  }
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

/** Checks a run offline; exit 0 with no finding, 1 with findings. */
async function verify(runDir: string): Promise<number> {
  try {
    const { findings, information } = await verifyRun(resolve(runDir));
    console.log(`verify ${resolve(runDir)}: ${findings.length === 0 ? "no findings" : `${findings.length} finding(s)`}`);
    for (const finding of findings) console.log(`finding: ${finding}`);
    for (const line of information) console.log(`information: ${line}`);
    return findings.length === 0 ? 0 : 1;
  } catch (err) {
    if (!(err instanceof JournalError)) throw err;
    console.error(`journal error: ${err.message}`);
    return 2;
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
