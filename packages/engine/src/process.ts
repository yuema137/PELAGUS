/** Running programs: node programs, validators and stage programs, each as the leader of its own process group. */
import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { launchFailure, SHELL, unstartable, wrapperArgs } from "./launch.js";

/** How a supervised program ended. */
export interface Supervised {
  code: number | null;
  signal: NodeJS.Signals | null;
  /** True when the engine stopped the program at its wall-time limit. */
  timedOut: boolean;
  /** Set when the program could not be started at all. */
  startError?: Error;
}

/** A group's fate after the bounded stop: no member left, or one still there after the wait. */
export type GroupFate = "gone" | "may_still_run";

/** How long a stop waits for a group to empty, and how often it looks. */
const STOP_WAIT_MS = 5000;
const STOP_POLL_MS = 50;

/** The process groups of the programs a run has started and not yet seen end. One set per run. */
export interface ProcessGroups {
  /** Registers a live group; `owner` names what it runs (an attempt's token), so a stop can report on it. */
  add(pid: number, owner?: string): void;
  remove(pid: number): void;
  /** Stops every live group and waits for each to empty (bounded); returns each owner's group fate. */
  killAll(): Map<string, GroupFate>;
  /** No program may start once the run is stopping; `supervise` refuses to. */
  close(): void;
  readonly closed: boolean;
}

export function createProcessGroups(): ProcessGroups {
  const live = new Map<number, string | undefined>();
  let closed = false;
  return {
    add: (pid, owner) => live.set(pid, owner),
    remove: (pid) => live.delete(pid),
    killAll: () => {
      for (const pid of live.keys()) killGroup(pid);
      const fates = new Map<string, GroupFate>();
      for (const [pid, owner] of live) {
        const fate = waitForGroup(pid, PROC);
        if (owner) fates.set(owner, fate);
      }
      live.clear();
      return fates;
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
  /** Directory that receives stdout.log and stderr.log, and the launch markers. */
  logDir: string;
  wallSeconds?: number;
  /** Where the program's group is registered while it runs. */
  groups: ProcessGroups;
  /** The attempt's token: given to the program and its children as PELAGUS_ATTEMPT, and the owner of its group. */
  token?: string;
  /** Called once the program's group exists, with its id. */
  spawned?(pgid: number): void;
}

/**
 * Runs a command in its own process group (see `launch.ts`), writes its
 * output to log files, and stops the whole group at the wall-time limit.
 * When the program ends, whatever it left running in its group is stopped
 * too. A process that leaves the group on purpose (by starting its own
 * session) is not reached. Once the run's groups are closed, nothing starts:
 * that is a start failure.
 */
export function supervise(command: string[], options: SuperviseOptions): Promise<Supervised> {
  if (options.groups.closed) return Promise.resolve(notStarted("the run is stopping"));
  const env: NodeJS.ProcessEnv = { ...process.env, ...options.env, ...(options.token ? { PELAGUS_ATTEMPT: options.token } : {}) };
  const why = unstartable(command[0]!, options.cwd, env.PATH);
  if (why) return Promise.resolve(notStarted(why));
  const stdout = openSync(join(options.logDir, "stdout.log"), "w");
  const stderr = openSync(join(options.logDir, "stderr.log"), "w");
  return new Promise((resolvePromise) => {
    let settled = false;
    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;
    const child = spawn(SHELL, wrapperArgs(command, options.logDir), { cwd: options.cwd, env, stdio: ["ignore", stdout, stderr], detached: true });
    const finish = (result: Supervised) => {
      if (settled) return;
      settled = true;
      if (child.pid !== undefined) options.groups.remove(child.pid);
      if (timer) clearTimeout(timer);
      closeSync(stdout);
      closeSync(stderr);
      resolvePromise(result);
    };
    child.once("error", (error) => finish(notStarted(error.message)));
    if (child.pid === undefined) return;
    options.groups.add(child.pid, options.token);
    options.spawned?.(child.pid);
    if (options.wallSeconds !== undefined) {
      timer = setTimeout(() => {
        timedOut = true;
        killGroup(child.pid);
      }, options.wallSeconds * 1000);
    }
    child.once("exit", (code, signal) => {
      killGroup(child.pid);
      const failed = launchFailure(options.logDir);
      finish(failed ? notStarted(failed) : { code, signal, timedOut });
    });
  });
}

function notStarted(reason: string): Supervised {
  return { code: null, signal: null, timedOut: false, startError: new Error(reason) };
}

/** SIGKILL to every process of group `pid`; a group that is already empty is no error. */
export function killGroup(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
  }
}

/**
 * Waits, synchronously and bounded, until no live process is in the group.
 * A stop runs inside a signal handler that exits right after, so it cannot
 * wait on the event loop. Zombies do not count: a dead child stays one until
 * its parent collects it, which this engine does only after it returns.
 */
export function waitForGroup(pgid: number, proc: ProcFs): GroupFate {
  const pause = new Int32Array(new SharedArrayBuffer(4));
  const empty = () => scanProcesses(proc).every((p) => p.pgid !== pgid || p.zombie);
  for (let waited = 0; waited < STOP_WAIT_MS; waited += STOP_POLL_MS) {
    if (empty()) return "gone";
    Atomics.wait(pause, 0, 0, STOP_POLL_MS);
  }
  return empty() ? "gone" : "may_still_run";
}

/**
 * What the engine reads of `/proc`, the one place it does: the processes, and
 * for each its state, group, start time and attempt token. Tests inject their
 * own, since a real group id cannot be made to collide.
 */
export interface ProcFs {
  /** Every process id; undefined on a host without `/proc`. */
  pids(): number[] | undefined;
  /** The text of `/proc/<pid>/stat`; undefined once the process is gone. */
  stat(pid: number): string | undefined;
  /** The text of `/proc/<pid>/environ`; undefined when it cannot be read (gone, or another user's). */
  environ(pid: number): string | undefined;
}

export const PROC: ProcFs = {
  pids: () => {
    try {
      return readdirSync("/proc").filter((n) => /^[0-9]+$/.test(n)).map(Number);
    } catch {
      return undefined;
    }
  },
  stat: (pid) => readOrUndefined(`/proc/${pid}/stat`),
  environ: (pid) => readOrUndefined(`/proc/${pid}/environ`),
};

function readOrUndefined(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

/** A process as `/proc` shows it. `token` is its PELAGUS_ATTEMPT, read only when asked for: undefined without one, null when its environment cannot be read. */
export interface ProcessInfo {
  pid: number;
  pgid: number;
  zombie: boolean;
  startTime: string;
  token: string | undefined | null;
}

const TOKEN = "PELAGUS_ATTEMPT=";

/** Every process, read once, with its token when `tokens` is set; empty on a host without `/proc`. */
export function scanProcesses(proc: ProcFs, tokens = false): ProcessInfo[] {
  return (proc.pids() ?? []).flatMap((pid) => {
    const info = processInfo(pid, proc, tokens);
    return info ? [info] : [];
  });
}

/** One process, or undefined once it is gone. Fields after the command name (which may hold spaces): 3 state, 5 group, 22 start time. */
export function processInfo(pid: number, proc: ProcFs, tokens = false): ProcessInfo | undefined {
  const stat = proc.stat(pid);
  if (stat === undefined) return undefined;
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  return { pid, pgid: Number(fields[2]), zombie: fields[0] === "Z", startTime: fields[19] ?? "", token: tokens ? tokenOf(proc.environ(pid)) : undefined };
}

function tokenOf(environ: string | undefined): string | undefined | null {
  return environ === undefined ? null : environ.split("\0").find((v) => v.startsWith(TOKEN))?.slice(TOKEN.length);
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
