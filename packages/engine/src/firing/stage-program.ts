/**
 * Running stage programs: validators and stages written as a program. They run
 * supervised, with a wall-time limit. Any ending other than exit 0 is a stage
 * error, so a crash can never pass for an answer.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CanonicalStageProgram, ProgramRun } from "@pelagus/spec";
import { readNodeJsonFile } from "../json.js";
import { lastLogLine, supervise } from "../process.js";
import { type StageContext, StageError } from "./types.js";

/** Wall-time limit of a validator or stage program that declares none. */
export const DEFAULT_STAGE_WALL_SECONDS = 60;

/** A validator or stage program with its defaults written out, for the canonical form. */
export function withWallSeconds<T extends { wall_seconds?: number }>(program: T): T & { wall_seconds: number } {
  return { ...program, wall_seconds: program.wall_seconds ?? DEFAULT_STAGE_WALL_SECONDS };
}

/** Runs a command to a clean exit in a fresh work directory, or throws a StageError saying how it ended. */
export async function runToCleanExit(
  name: string,
  command: string[],
  wallSeconds: number,
  env: (work: string) => Record<string, string>,
  context: StageContext,
): Promise<string> {
  const work = context.run.workDir(context.path, name);
  const ended = await supervise(command, { cwd: context.dir, env: { PELAGUS_WORK: work, ...env(work) }, logDir: work, wallSeconds, groups: context.groups });
  if (ended.startError) throw new StageError(`${name} could not start: ${ended.startError.message}`);
  if (ended.timedOut) throw new StageError(`${name} exceeded its wall-time limit of ${wallSeconds} s`);
  if (ended.code !== 0) {
    const how = ended.signal ? `was killed by ${ended.signal}` : `exited with code ${ended.code}`;
    throw new StageError(`${name} ${how}: ${lastLogLine(work) ?? "no output on stderr or stdout"}`);
  }
  return work;
}

/** The form of a file a stage program must write: its schema, and how to say what was expected in one line. */
export interface StageFileForm {
  schema: object;
  /** What the file is, e.g. "verdict" or "output". */
  what: string;
  /** The environment variable that names the file. */
  variable: string;
  /** The expected form, in one line, e.g. {"selected": [unit indices]}. */
  expected: string;
}

/** Reads and checks a file a stage program wrote; any problem is a StageError in one line. */
export function readStageFile(name: string, file: string, form: StageFileForm, context: StageContext): unknown {
  const expected = `expected ${form.expected}`;
  const read = readNodeJsonFile(file);
  if (!read.present) throw new StageError(`${name} exited 0 without writing its ${form.what} to ${form.variable}; ${expected}`);
  if (!read.ok && read.cause === "syntax") throw new StageError(`${name} wrote a ${form.what} that is not JSON; ${expected}`);
  if (!read.ok) throw new StageError(`${name} wrote a ${form.what} that cannot be used: ${read.problem}`);
  if (!context.validator.check(form.schema, read.value).ok) throw new StageError(`${name} wrote a malformed ${form.what} ${shortJson(read.value)}; ${expected}`);
  return read.value;
}

function shortJson(value: unknown): string {
  const text = JSON.stringify(value);
  return text.length > 200 ? `${text.slice(0, 200)}...` : text;
}

/**
 * Runs a stage written as a program: input to PELAGUS_INPUT, output from
 * PELAGUS_OUTPUT, checked against `outputSchema` and kept for the firing
 * entry, so the firing can be recomputed without running the program.
 */
export async function runStageProgram(stage: Exclude<ProgramRun["stage"], "validator">, program: CanonicalStageProgram, input: unknown, output: { schema: object; expected: string }, context: StageContext): Promise<unknown> {
  const name = `${stage} program`;
  const env = (work: string) => ({ PELAGUS_INPUT: join(work, "input.json"), PELAGUS_OUTPUT: join(work, "output.json") });
  const work = await runToCleanExit(name, program.command, program.wall_seconds, (w) => {
    writeFileSync(join(w, "input.json"), JSON.stringify(input, null, 2) + "\n");
    return env(w);
  }, context);
  const value = readStageFile(name, join(work, "output.json"), { ...output, what: "output", variable: "PELAGUS_OUTPUT" }, context);
  context.programs.push({ stage, output: value });
  return value;
}
