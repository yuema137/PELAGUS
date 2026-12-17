/**
 * The `program` driver: runs a command through the invocation protocol.
 *
 * The program reads PELAGUS_INPUT and writes either an output to PELAGUS_OUTPUT
 * or a full result to `$PELAGUS_WORK/result.json` (which wins when both are
 * present). This adapter turns what it finds into a result; it never decides
 * success on the program's word alone.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { failures } from "../failures.js";
import { lastLogLine, type Supervised, supervise } from "../process.js";
import type { Attempt, DriverAdapter, DriverReport, Engine, Evidence } from "./adapter.js";

export const programDriver: DriverAdapter = {
  kind: "program",
  async run(attempt: Attempt, engine: Engine): Promise<DriverReport> {
    const { node, work } = attempt;
    if (node.definition.driver.kind !== "program") throw new Error(`program driver given a ${node.definition.driver.kind} node`);
    const wallSeconds = node.definition.runtime?.resources?.wall_seconds;
    const ended = await supervise(node.definition.driver.command, {
      cwd: node.dir,
      env: protocolEnv(work),
      logDir: work,
      groups: engine.groups,
      token: attempt.started,
      spawned: () => engine.faults.at("spawned"),
      ...(wallSeconds !== undefined ? { wallSeconds } : {}),
    });
    return report(ended, work, node.definition.driver.command[0]!, wallSeconds);
  },
};

/** The protocol's environment variables, as programs of earlier versions already read them. */
export function protocolEnv(work: string): Record<string, string> {
  return {
    PELAGUS_INPUT: join(work, "input.json"),
    PELAGUS_OUTPUT: join(work, "output.json"),
    PELAGUS_FILES: join(work, "files"),
    PELAGUS_WORK: work,
    PELAGUS_INVOCATION: join(work, "invocation.json"),
  };
}

function report(ended: Supervised, work: string, program: string, wallSeconds: number | undefined): DriverReport {
  const evidence: Evidence = { exit_code: ended.code, signal: ended.signal, notes: [] };
  if (ended.startError) return { failure: failures.cannotStart(`cannot start '${program}': ${ended.startError.message}`), evidence };
  if (ended.timedOut) return { failure: failures.timeout(wallSeconds!), evidence };
  const result = readJson(join(work, "result.json"));
  const output = readJson(join(work, "output.json"));
  if (result.present && output.present) evidence.notes.push("both result.json and output.json were written; result.json is used");
  if (ended.code !== 0) return failedExit(ended, result, output.present, work, evidence);
  if (result.present) {
    return "value" in result ? { result: result.value, evidence } : { failure: failures.driverError(`result.json is not JSON: ${result.error}`), evidence };
  }
  if (output.present) {
    return "value" in output ? { result: { state: "succeeded", output: output.value }, evidence } : { failure: failures.outputInvalid(`output.json is not JSON: ${output.error}`), evidence };
  }
  return { failure: failures.driverError("the program exited 0 but wrote neither result.json nor output.json"), evidence };
}

/** A non-zero exit fails the attempt. A failure the program reported itself is kept; nothing else it wrote is trusted. */
function failedExit(ended: Supervised, result: Json, outputWritten: boolean, work: string, evidence: Evidence): DriverReport {
  const own = "value" in result ? (result.value as { state?: unknown }) : undefined;
  if (own?.state === "failed") return { result: own, evidence };
  if (outputWritten) evidence.notes.push("output.json was written but the program did not exit 0; it is not used");
  const how = ended.signal ? `was killed by ${ended.signal}` : `exited with code ${ended.code}`;
  return { failure: failures.driverError(`the program ${how}: ${lastLogLine(work) ?? "no output on stderr or stdout"}`), evidence };
}

type Json = { present: false } | { present: true; value: unknown } | { present: true; error: string };

function readJson(file: string): Json {
  if (!existsSync(file)) return { present: false };
  try {
    return { present: true, value: JSON.parse(readFileSync(file, "utf8")) };
  } catch (err) {
    return { present: true, error: (err as Error).message };
  }
}
