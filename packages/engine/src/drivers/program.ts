/**
 * The `program` driver: runs a command through the invocation protocol.
 *
 * The program reads PELAGUS_INPUT and writes either an output to PELAGUS_OUTPUT
 * or a full result to `$PELAGUS_WORK/result.json` (which wins when both are
 * present). This adapter turns what it finds into a result; it never decides
 * success on the program's word alone.
 */
import { join } from "node:path";
import type { Failure } from "@pelagus/spec";
import { failures } from "../failures.js";
import { type NodeJsonFile, readNodeJsonFile } from "../json.js";
import { lastLogLine, type Supervised, supervise } from "../process.js";
import type { Attempt, DriverAdapter, DriverReport, Engine, Evidence } from "./adapter.js";

export const programDriver: DriverAdapter = {
  kind: "program",
  onInterrupted: "new-attempt",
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
  const result = readNodeJsonFile(join(work, "result.json"));
  const output = readNodeJsonFile(join(work, "output.json"));
  if (result.present && output.present) evidence.notes.push("both result.json and output.json were written; result.json is used");
  if (ended.code !== 0) return failedExit(ended, result, output.present, work, evidence);
  if (result.present) return result.ok ? { result: result.value, evidence } : { failure: unusable("result.json", result, failures.driverError), evidence };
  if (output.present) return output.ok ? { result: { state: "succeeded", output: output.value }, evidence } : { failure: unusable("output.json", output, failures.outputInvalid), evidence };
  return { failure: failures.driverError("the program exited 0 but wrote neither result.json nor output.json"), evidence };
}

/**
 * A file that cannot be used. A result file that is not JSON is the driver's
 * fault, as before; a number the engine cannot hold exactly, or a file over
 * the size bound, makes the output invalid, whichever file carried it.
 */
function unusable(name: string, read: Extract<NodeJsonFile, { ok: false }>, notJson: (message: string) => Failure): Failure {
  if (read.cause === "syntax") return notJson(`${name} is ${read.problem}`);
  return failures.outputInvalid(read.cause === "size" ? read.problem : `${name}: ${read.problem}`);
}

/** A non-zero exit fails the attempt. A failure the program reported itself is kept; nothing else it wrote is trusted. */
function failedExit(ended: Supervised, result: NodeJsonFile, outputWritten: boolean, work: string, evidence: Evidence): DriverReport {
  const own = result.present && result.ok ? (result.value as { state?: unknown }) : undefined;
  if (own?.state === "failed") return { result: own, evidence };
  if (outputWritten) evidence.notes.push("output.json was written but the program did not exit 0; it is not used");
  const how = ended.signal ? `was killed by ${ended.signal}` : `exited with code ${ended.code}`;
  return { failure: failures.driverError(`the program ${how}: ${lastLogLine(work) ?? "no output on stderr or stdout"}`), evidence };
}
