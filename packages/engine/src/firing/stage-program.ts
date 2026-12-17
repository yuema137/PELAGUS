/**
 * Running stage programs: validators and stages written as a program. They run
 * supervised, with a wall-time limit. Any ending other than exit 0 is a stage
 * error, so a crash can never pass for an answer. What each wrote is kept, in
 * the order they ran, for the firing entry.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type CanonicalStageProgram, type CanonicalValidator, type Item, type ProgramRun, Verdict } from "@pelagus/spec";
import { readNodeJsonFile } from "../json.js";
import { type ProcessGroups, lastLogLine, supervise } from "../process.js";
import type { RunDirectory } from "../run-dir.js";
import type { SchemaValidator } from "../validate.js";
import { type OutputForm, type ProgramRunner, type ProgramStage, StageError } from "./types.js";

/** Where a firing's programs run, and where what they wrote is kept. */
export interface ProgramPlace {
  run: RunDirectory;
  /** Firing path, for the programs' work directory names. */
  path: string;
  /** Directory the commands run in: the team manifest's. */
  dir: string;
  groups: ProcessGroups;
  validator: SchemaValidator;
  /** Each validator's verdict and each stage program's output, in the order they ran. */
  recorded: ProgramRun[];
}

/** The engine's runner: starts each program, checks what it wrote, and records it. */
export function startingRunner(place: ProgramPlace): ProgramRunner {
  return {
    verdict: (validator, item) => runValidator(validator, item, place),
    output: (stage, program, input, form) => runStageProgram(stage, program, input, form, place),
  };
}

/** Wall-time limit of a validator or stage program that declares none. */
export const DEFAULT_STAGE_WALL_SECONDS = 60;

/** A validator or stage program with its defaults written out, for the canonical form. */
export function withWallSeconds<T extends { wall_seconds?: number }>(program: T): T & { wall_seconds: number } {
  return { ...program, wall_seconds: program.wall_seconds ?? DEFAULT_STAGE_WALL_SECONDS };
}

/** Runs a command to a clean exit in a fresh work directory, or throws a StageError saying how it ended. */
async function runToCleanExit(
  name: string,
  command: string[],
  wallSeconds: number,
  env: (work: string) => Record<string, string>,
  place: ProgramPlace,
): Promise<string> {
  const work = place.run.workDir(place.path, name);
  const ended = await supervise(command, { cwd: place.dir, env: { PELAGUS_WORK: work, ...env(work) }, logDir: work, wallSeconds, groups: place.groups });
  if (ended.startError) throw new StageError(`${name} could not start: ${ended.startError.message}`);
  if (ended.timedOut) throw new StageError(`${name} exceeded its wall-time limit of ${wallSeconds} s`);
  if (ended.code !== 0) {
    const how = ended.signal ? `was killed by ${ended.signal}` : `exited with code ${ended.code}`;
    throw new StageError(`${name} ${how}: ${lastLogLine(work) ?? "no output on stderr or stdout"}`);
  }
  return work;
}

/** The form of a file a stage program must write: its schema, and how to say what was expected in one line. */
interface StageFileForm {
  schema: object;
  /** What the file is, e.g. "verdict" or "output". */
  what: string;
  /** The environment variable that names the file. */
  variable: string;
  /** The expected form, in one line, e.g. {"selected": [unit indices]}. */
  expected: string;
}

/** Reads and checks a file a stage program wrote; any problem is a StageError in one line. */
function readStageFile(name: string, file: string, form: StageFileForm, validator: SchemaValidator): unknown {
  const expected = `expected ${form.expected}`;
  const read = readNodeJsonFile(file);
  if (!read.present) throw new StageError(`${name} exited 0 without writing its ${form.what} to ${form.variable}; ${expected}`);
  if (!read.ok && read.cause === "syntax") throw new StageError(`${name} wrote a ${form.what} that is not JSON; ${expected}`);
  if (!read.ok) throw new StageError(`${name} wrote a ${form.what} that cannot be used: ${read.problem}`);
  if (!validator.check(form.schema, read.value).ok) throw new StageError(`${name} wrote a malformed ${form.what} ${shortJson(read.value)}; ${expected}`);
  return read.value;
}

function shortJson(value: unknown): string {
  const text = JSON.stringify(value);
  return text.length > 200 ? `${text.slice(0, 200)}...` : text;
}

/** Runs a stage written as a program: input to PELAGUS_INPUT, output from PELAGUS_OUTPUT, checked against `form`. */
async function runStageProgram(stage: ProgramStage, program: CanonicalStageProgram, input: unknown, form: OutputForm, place: ProgramPlace): Promise<unknown> {
  const name = `${stage} program`;
  const env = (work: string) => ({ PELAGUS_INPUT: join(work, "input.json"), PELAGUS_OUTPUT: join(work, "output.json") });
  const work = await runToCleanExit(name, program.command, program.wall_seconds, (w) => {
    writeFileSync(join(w, "input.json"), JSON.stringify(input, null, 2) + "\n");
    return env(w);
  }, place);
  const value = readStageFile(name, join(work, "output.json"), { ...form, what: "output", variable: "PELAGUS_OUTPUT" }, place.validator);
  place.recorded.push({ stage, output: value });
  return value;
}

/**
 * Runs one validator on one item. The item, as recorded, is in the file named
 * by PELAGUS_ITEM. The validator must write a verdict to PELAGUS_VERDICT and
 * exit 0: `{ accept: true }` or `{ accept: false, reasons }`. Anything else
 * (no verdict, a malformed one, another exit) throws a StageError, so a
 * validator that does nothing, or writes to the wrong place, admits nothing.
 */
async function runValidator(validator: CanonicalValidator, item: Item, place: ProgramPlace): Promise<Verdict> {
  const name = `validator ${validator.id}`;
  const work = await runToCleanExit(`${name} item ${item.index}`, validator.command, validator.wall_seconds, (w) => {
    const itemFile = join(w, "item.json");
    writeFileSync(itemFile, JSON.stringify(item, null, 2) + "\n");
    return { PELAGUS_ITEM: itemFile, PELAGUS_VERDICT: join(w, "verdict.json") };
  }, place);
  const verdict = readStageFile(name, join(work, "verdict.json"), VERDICT, place.validator) as Verdict;
  place.recorded.push({ stage: "validator", validator: validator.id, item: item.index, output: verdict });
  return verdict;
}

export const VERDICT = { schema: Verdict, what: "verdict", variable: "PELAGUS_VERDICT", expected: '{"accept": true} or {"accept": false, "reasons": ["..."]}' };
