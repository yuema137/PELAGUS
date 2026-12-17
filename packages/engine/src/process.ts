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
        const fate = waitForGroup(pid);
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

function killGroup(pid: number | undefined): void {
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
function waitForGroup(pgid: number): GroupFate {
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (let waited = 0; waited < STOP_WAIT_MS; waited += STOP_POLL_MS) {
    if (liveMembers(pgid) === 0) return "gone";
    Atomics.wait(pause, 0, 0, STOP_POLL_MS);
  }
  return liveMembers(pgid) === 0 ? "gone" : "may_still_run";
}

/** Processes in the group that are not zombies, from /proc (after the command name: field 3 is the state, field 5 the group id). */
function liveMembers(pgid: number): number {
  let count = 0;
  for (const name of readdirSync("/proc")) {
    if (!/^[0-9]+$/.test(name)) continue;
    let stat: string;
    try {
      stat = readFileSync(`/proc/${name}/stat`, "utf8");
    } catch {
      continue;
    }
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    if (Number(fields[2]) === pgid && fields[0] !== "Z") count++;
  }
  return count;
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
