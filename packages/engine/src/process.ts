/** Running programs: node programs, validators and stage programs. */
import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, writeFileSync } from "node:fs";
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

/** How a supervised program ended. */
export interface Supervised {
  code: number | null;
  signal: NodeJS.Signals | null;
  /** True when the engine stopped the program at its wall-time limit. */
  timedOut: boolean;
  /** Set when the program could not be started at all. */
  startError?: Error;
}

export interface SuperviseOptions {
  cwd: string;
  env: Record<string, string>;
  /** Directory that receives stdout.log and stderr.log. */
  logDir: string;
  wallSeconds?: number;
}

/**
 * Runs a command in its own process group, writes its output to log files,
 * and stops the whole group at the wall-time limit. When the program ends,
 * anything it left running in its group is stopped too, so no process of an
 * invocation outlives it.
 */
export function supervise(command: string[], options: SuperviseOptions): Promise<Supervised> {
  const [program, ...args] = command as [string, ...string[]];
  const stdout = openSync(join(options.logDir, "stdout.log"), "w");
  const stderr = openSync(join(options.logDir, "stderr.log"), "w");
  return new Promise((resolvePromise) => {
    let settled = false;
    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;
    const finish = (result: Supervised) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      closeSync(stdout);
      closeSync(stderr);
      resolvePromise(result);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(program, args, {
        cwd: options.cwd,
        env: { ...process.env, ...options.env },
        stdio: ["ignore", stdout, stderr],
        detached: true,
      });
    } catch (error) {
      return finish({ code: null, signal: null, timedOut: false, startError: error as Error });
    }
    if (options.wallSeconds !== undefined) {
      timer = setTimeout(() => {
        timedOut = true;
        killGroup(child.pid);
      }, options.wallSeconds * 1000);
    }
    child.once("error", (error) => finish({ code: null, signal: null, timedOut: false, startError: error }));
    child.once("exit", (code, signal) => {
      killGroup(child.pid);
      finish({ code, signal, timedOut });
    });
  });
}

function killGroup(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
  }
}

/** The last non-empty line of a program's stderr, else its stdout, from its log files. */
export function lastLogLine(logDir: string): string | undefined {
  for (const name of ["stderr.log", "stdout.log"]) {
    const file = join(logDir, name);
    const line = existsSync(file) ? lastLine(readFileSync(file, "utf8")) : undefined;
    if (line) return line;
  }
  return undefined;
}

function lastLine(text: string): string | undefined {
  return text.split("\n").map((l) => l.trim()).filter(Boolean).pop();
}
