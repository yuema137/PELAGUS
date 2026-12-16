/**
 * The writer lock: one engine drives a run at a time. While it does,
 * `<run>/lock` holds `<pid> <start time>\n` (the start time is field 22 of
 * `/proc/<pid>/stat`, so a pid reused by another process is not mistaken for
 * the holder). It is created with O_EXCL when the run starts and removed when
 * the engine process lets go of the run.
 */
import { closeSync, existsSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import { JournalError } from "./reader.js";

export interface LockHolder {
  pid: number;
  startTime: string;
}

/** Takes the run's lock for this process; refused, naming the holder, when another engine has it. */
export function takeLock(runDir: string): LockHolder {
  const holder: LockHolder = { pid: process.pid, startTime: startTimeOf(process.pid) ?? "unknown" };
  let fd: number;
  try {
    fd = openSync(lockFile(runDir), "wx");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    const other = readLock(runDir);
    throw new JournalError(`the run ${runDir} is locked by process ${other?.pid ?? "unknown"} (start time ${other?.startTime ?? "unknown"}); one engine drives a run at a time`);
  }
  try {
    writeSync(fd, `${holder.pid} ${holder.startTime}\n`);
  } finally {
    closeSync(fd);
  }
  return holder;
}

/** Lets go of the run: removes the lock when this process holds it. */
export function releaseLock(runDir: string): void {
  const holder = readLock(runDir);
  if (holder?.pid === process.pid) rmSync(lockFile(runDir));
}

/** Whether an engine drives the run now: the lock's process exists with the recorded start time. */
export function lockHeld(runDir: string): boolean {
  const holder = readLock(runDir);
  return holder !== undefined && startTimeOf(holder.pid) === holder.startTime;
}

export function readLock(runDir: string): LockHolder | undefined {
  const file = lockFile(runDir);
  if (!existsSync(file)) return undefined;
  const [pid, startTime] = readFileSync(file, "utf8").trim().split(" ");
  return { pid: Number(pid), startTime: startTime ?? "unknown" };
}

function lockFile(runDir: string): string {
  return join(runDir, "lock");
}

/** Field 22 of /proc/<pid>/stat (after the command name, which may hold spaces); undefined when the process does not exist. */
function startTimeOf(pid: number): string | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
  } catch {
    return undefined;
  }
}
