#!/usr/bin/env node
/**
 * Command-line entry point:
 *   pelagus run <manifest> [--input <file>] [--runs <dir>]
 *   pelagus review <manifest>
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ConfigError, InputError } from "./errors.js";
import { review } from "./review.js";
import { runTeam } from "./run.js";

const USAGE = "usage: pelagus run <manifest.yaml> [--input <input.json>] [--runs <dir>]\n       pelagus review <manifest.yaml>";

async function main(argv: string[]): Promise<number> {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { input: { type: "string" }, runs: { type: "string", default: "runs" }, help: { type: "boolean" } },
  });
  const [command, manifest] = positionals;
  if (command === "review" && manifest) return review(manifest, (line) => console.log(line));
  if (values.help || command !== "run" || !manifest) {
    console.error(USAGE);
    return values.help ? 0 : 2;
  }
  const input = values.input ? readInput(values.input) : {};
  if (input instanceof Error) {
    console.error(`input error: ${input.message}`);
    return 2;
  }
  try {
    const result = await runTeam(manifest, input, { runsDir: values.runs!, log: (l) => console.log(l), exitOnSignal: true, inputFiles: process.cwd() });
    console.log("");
    console.log(`run ${result.run.id}: ${result.run.status}`);
    console.log(`run directory: ${result.dir}`);
    console.log(`journal: ${join(result.dir, "journal.jsonl")}`);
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
