/**
 * The writer lock: one engine drives a run at a time. While it does,
 * `<run>/lock` holds `<pid> <start time> <host>\n` (the start time is field
 * 22 of `/proc/<pid>/stat`, so a pid reused by another process is not
 * mistaken for the holder). It is created with O_EXCL when the run starts and
 * removed when the engine process lets go of the run. A lock written before
 * the host was recorded (`<pid> <start time>`) is read as this host's.
 *
 * A resume takes the lock over when its holder is dead (no process with that
 * pid and start time). It does so under `lock.takeover/`, a directory made
 * atomically, holding the taker's own `holder` line (written under another
 * name and renamed into place, so it is never seen half written): of two
 * resumes, the one that makes the directory proceeds. A takeover directory
 * left by a taker that died (its holder is dead, or it has no readable holder
 * and is older than 30 s) is moved aside and removed, and the takeover tried
 * once more. A holder on
 * another host, or any holder on a host without `/proc`, cannot be checked:
 * the lock is then taken over only when the operator says the holder has
 * stopped (`assumeStopped`).
 */
import { randomBytes } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { PROC, processInfo, type ProcFs } from "../process.js";

export interface LockHolder {
  pid: number;
  startTime: string;
  host: string;
}

/** A lock that cannot be taken, and why. */
export class LockError extends Error {
  override name = "LockError";
}

/** A takeover directory with no holder younger than this is another resume at work. */
const TAKEOVER_STALE_MS = 30_000;

/** Takes the run's lock for this process; refused, naming the holder, when another engine has it. */
export function takeLock(runDir: string, proc: ProcFs = PROC): LockHolder {
  const holder = me(proc);
  let fd: number;
  try {
    fd = openSync(lockFile(runDir), "wx");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    throw new LockError(`the run ${runDir} is locked by ${describe(readLock(runDir))}; one engine drives a run at a time`);
  }
  try {
    writeSync(fd, line(holder));
  } finally {
    closeSync(fd);
  }
  return holder;
}

export interface TakeOverOptions {
  /** The operator says no process of the run is running any more: a holder that cannot be checked is taken over. */
  assumeStopped: boolean;
  proc?: ProcFs;
}

/**
 * Takes the run's lock for a resume: as a new lock when there is none, or
 * over a holder that is dead. Refused while the holder is alive, while
 * another resume is taking over, and (unless `assumeStopped`) when the
 * holder cannot be checked.
 */
export function takeOverLock(runDir: string, options: TakeOverOptions): LockHolder {
  const proc = options.proc ?? PROC;
  const holder = readLock(runDir);
  if (!holder) return takeLock(runDir, proc);
  const why = heldBecause(holder, proc, options.assumeStopped);
  if (why) throw new LockError(`the run ${runDir} is locked by ${describe(holder)}: ${why}`);
  if (!claimTakeover(runDir, proc)) {
    clearStaleTakeover(runDir, proc);
    if (!claimTakeover(runDir, proc)) throw new LockError(`another resume is taking over the run ${runDir}; try again`);
  }
  try {
    const now = readLock(runDir);
    if (!now || line(now) !== line(holder)) throw new LockError(`the lock of the run ${runDir} changed while it was being taken over; try again`);
    const mine = me(proc);
    const temporary = join(runDir, `lock.tmp-${process.pid}`);
    writeFileSync(temporary, line(mine));
    renameSync(temporary, lockFile(runDir));
    return mine;
  } finally {
    rmSync(takeoverDir(runDir), { recursive: true, force: true });
  }
}

/** Why a holder must be taken as still driving the run; undefined when it is dead. */
function heldBecause(holder: LockHolder, proc: ProcFs, assumeStopped: boolean): string | undefined {
  if (holder.host !== hostname()) return assumeStopped ? undefined : `a process on another host, which this host cannot check; if it has stopped, resume with --assume-stopped`;
  if (proc.pids() === undefined) return assumeStopped ? undefined : "this host has no /proc to tell whether it still runs; stop it, then resume with --assume-stopped";
  return isAlive(holder, proc) ? "it is still running; one engine drives a run at a time" : undefined;
}

/** Makes the takeover directory with this process as its holder; false when it exists. */
function claimTakeover(runDir: string, proc: ProcFs): boolean {
  try {
    mkdirSync(takeoverDir(runDir));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw err;
  }
  const temporary = join(takeoverDir(runDir), `holder.tmp-${process.pid}`);
  writeFileSync(temporary, line(me(proc)));
  renameSync(temporary, join(takeoverDir(runDir), "holder"));
  return true;
}

/**
 * Moves aside and removes a takeover directory whose taker died; refuses while
 * another resume may be at work in it. A directory that is gone meanwhile
 * belonged to a takeover that finished: there is nothing to clear.
 */
function clearStaleTakeover(runDir: string, proc: ProcFs): void {
  const dir = takeoverDir(runDir);
  const age = statSync(dir, { throwIfNoEntry: false });
  if (!age) return;
  const text = readIfThere(join(dir, "holder"));
  const taker = text === undefined ? undefined : readableHolder(text);
  const stale = taker ? taker.host === hostname() && !isAlive(taker, proc) : Date.now() - age.mtimeMs > TAKEOVER_STALE_MS;
  if (!stale) throw new LockError(`another resume is taking over the run ${runDir}; try again`);
  const aside = `${dir}.stale-${randomBytes(4).toString("hex")}`;
  try {
    renameSync(dir, aside);
  } catch (err) {
    // Another resume cleared it first.
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    throw err;
  }
  rmSync(aside, { recursive: true, force: true });
}

/** Lets go of the run: removes the lock when this process holds it. */
export function releaseLock(runDir: string): void {
  const holder = readLock(runDir);
  if (holder?.pid === process.pid && holder.host === hostname()) rmSync(lockFile(runDir));
}

/**
 * Whether an engine may drive the run now (`held`): the lock's process exists
 * with the recorded start time; a holder this host cannot check (on another
 * host, or with no /proc) is taken to drive it. `stale`: a lock left by a
 * holder that is dead. `free`: no lock.
 */
export function lockState(runDir: string, proc: ProcFs = PROC): "held" | "stale" | "free" {
  const holder = readLock(runDir);
  if (holder === undefined) return "free";
  if (holder.host !== hostname() || proc.pids() === undefined) return "held";
  return isAlive(holder, proc) ? "held" : "stale";
}

/** Whether an engine may drive the run now (`lockState` is `held`). */
export function lockHeld(runDir: string, proc: ProcFs = PROC): boolean {
  return lockState(runDir, proc) === "held";
}

function isAlive(holder: LockHolder, proc: ProcFs): boolean {
  return processInfo(holder.pid, proc)?.startTime === holder.startTime;
}

function readLock(runDir: string): LockHolder | undefined {
  const file = lockFile(runDir);
  const text = readIfThere(file);
  return text === undefined ? undefined : parseHolder(text);
}

function parseHolder(text: string): LockHolder {
  const [pid, startTime, host] = text.trim().split(" ");
  return { pid: Number(pid), startTime: startTime ?? "unknown", host: host ?? hostname() };
}

/** A holder line as `line` writes it, or undefined when it is empty or not one. */
function readableHolder(text: string): LockHolder | undefined {
  const holder = parseHolder(text);
  return Number.isInteger(holder.pid) && holder.pid > 0 ? holder : undefined;
}

function me(proc: ProcFs): LockHolder {
  return { pid: process.pid, startTime: processInfo(process.pid, proc)?.startTime ?? "unknown", host: hostname() };
}

function line(holder: LockHolder): string {
  return `${holder.pid} ${holder.startTime} ${holder.host}\n`;
}

function describe(holder: LockHolder | undefined): string {
  return holder ? `process ${holder.pid} (start time ${holder.startTime}) on host ${holder.host}` : "an unknown process";
}

/** A file's text, or undefined when it does not exist (now). */
function readIfThere(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
}

function lockFile(runDir: string): string {
  return join(runDir, "lock");
}

function takeoverDir(runDir: string): string {
  return join(runDir, "lock.takeover");
}
