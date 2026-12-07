/** Running plugin programs: deterministic nodes and validators. */
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export interface ProcessResult {
  code: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}

/** Runs a command to completion. The child inherits the environment plus `env`. */
export function runCommand(command: string[], cwd: string, env: Record<string, string>, logDir?: string): ProcessResult {
  const [program, ...args] = command as [string, ...string[]];
  const res = spawnSync(program, args, { cwd, env: { ...process.env, ...env }, encoding: "utf8" });
  const result: ProcessResult = { code: res.status, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
  if (res.error) result.error = res.error;
  if (logDir) {
    writeFileSync(join(logDir, "stdout.log"), result.stdout);
    writeFileSync(join(logDir, "stderr.log"), result.stderr);
  }
  return result;
}

/**
 * The last non-empty line of stderr, else of stdout, for use as a short reason.
 * The last line is used because tools such as Python put the error message after
 * the traceback.
 */
export function summaryLine(r: ProcessResult): string {
  const line = (s: string) => s.split("\n").map((l) => l.trim()).filter(Boolean).pop();
  return line(r.stderr) ?? line(r.stdout) ?? `exit code ${r.code}`;
}
