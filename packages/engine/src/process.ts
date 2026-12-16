/** Running programs: node programs, validators and stage programs. */
import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** How a supervised program ended. */
export interface Supervised {
  code: number | null;
  signal: NodeJS.Signals | null;
  /** True when the engine stopped the program at its wall-time limit. */
  timedOut: boolean;
  /** Set when the program could not be started at all. */
  startError?: Error;
}

/** The process groups of the programs a run has started and not yet seen end. One set per run. */
export interface ProcessGroups {
  add(pid: number): void;
  remove(pid: number): void;
  /** Stops every live group, for an interrupted run. */
  killAll(): void;
  /** No program may start once the run is stopping; `supervise` refuses to. */
  close(): void;
  readonly closed: boolean;
}

export function createProcessGroups(): ProcessGroups {
  const live = new Set<number>();
  let closed = false;
  return {
    add: (pid) => live.add(pid),
    remove: (pid) => live.delete(pid),
    killAll: () => {
      for (const pid of live) killGroup(pid);
      live.clear();
    },
    close: () => {
      closed = true;
    },
    get closed() {
      return closed;
    },
  };
}

export interface SuperviseOptions {
  cwd: string;
  env: Record<string, string>;
  /** Directory that receives stdout.log and stderr.log. */
  logDir: string;
  wallSeconds?: number;
  /** Where the program's group is registered while it runs. */
  groups: ProcessGroups;
}

/**
 * Runs a command in its own process group, writes its output to log files,
 * and stops the whole group at the wall-time limit. When the program ends,
 * whatever it left running in its group is stopped too. A process that leaves
 * the group on purpose (by starting its own session) is not reached. Once
 * the run's groups are closed, nothing starts: that is a start failure.
 */
export function supervise(command: string[], options: SuperviseOptions): Promise<Supervised> {
  if (options.groups.closed) return Promise.resolve({ code: null, signal: null, timedOut: false, startError: new Error("the run is stopping") });
  const [program, ...args] = command as [string, ...string[]];
  const stdout = openSync(join(options.logDir, "stdout.log"), "w");
  const stderr = openSync(join(options.logDir, "stderr.log"), "w");
  return new Promise((resolvePromise) => {
    let settled = false;
    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;
    let pid: number | undefined;
    const finish = (result: Supervised) => {
      if (settled) return;
      settled = true;
      if (pid !== undefined) options.groups.remove(pid);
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
    pid = child.pid;
    if (pid !== undefined) options.groups.add(pid);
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
