/**
 * Running stage programs: validators and stages written as a program. They run
 * supervised, with a wall-time limit. Any ending other than exit 0 is a stage
 * error, so a crash can never pass for an answer.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { StageProgram } from "@pelagus/spec";
import { lastLogLine, supervise } from "../process.js";
import { type StageContext, StageError } from "./types.js";

/** Wall-time limit of a validator or stage program that declares none. */
export const DEFAULT_STAGE_WALL_SECONDS = 60;

/** A validator or stage program with its defaults written out, for the canonical form. */
export function withWallSeconds<T extends { wall_seconds?: number }>(program: T): T {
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
  const work = context.store.workDir(context.path, name);
  const ended = await supervise(command, { cwd: context.dir, env: { PELAGUS_WORK: work, ...env(work) }, logDir: work, wallSeconds, groups: context.groups });
  if (ended.startError) throw new StageError(`${name} could not start: ${ended.startError.message}`);
  if (ended.timedOut) throw new StageError(`${name} exceeded its wall-time limit of ${wallSeconds} s`);
  if (ended.code !== 0) {
    const how = ended.signal ? `was killed by ${ended.signal}` : `exited with code ${ended.code}`;
    throw new StageError(`${name} ${how}: ${lastLogLine(work) ?? "no output on stderr or stdout"}`);
  }
  return work;
}

/** Reads and checks a JSON file a stage program wrote, or throws a StageError. */
export function readStageFile(name: string, file: string, schema: object, context: StageContext): unknown {
  if (!existsSync(file)) throw new StageError(`${name} wrote no ${file.split("/").pop()}`);
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw new StageError(`${name} wrote a file that is not JSON: ${(err as Error).message}`);
  }
  const check = context.validator.check(schema, value);
  if (!check.ok) throw new StageError(`${name} wrote an output of the wrong form: ${check.errors.join("; ")}`);
  return value;
}

/** Runs a stage written as a program: input to PELAGUS_INPUT, output from PELAGUS_OUTPUT, checked against `outputSchema`. */
export async function runStageProgram(stage: string, program: StageProgram, input: unknown, outputSchema: object, context: StageContext): Promise<unknown> {
  const name = `${stage} program`;
  const env = (work: string) => ({ PELAGUS_INPUT: join(work, "input.json"), PELAGUS_OUTPUT: join(work, "output.json") });
  const work = await runToCleanExit(name, program.command, program.wall_seconds!, (w) => {
    writeFileSync(join(w, "input.json"), JSON.stringify(input, null, 2) + "\n");
    return env(w);
  }, context);
  return readStageFile(name, join(work, "output.json"), outputSchema, context);
}
