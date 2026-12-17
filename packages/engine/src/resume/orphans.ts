/**
 * What an attempt left running when its engine died. The launch wrapper
 * recorded the attempt's process group in `<work>/pgid` before the program
 * ran, and every process of the attempt carries its token (`PELAGUS_ATTEMPT`,
 * the digest of its `invocation_started` entry).
 *
 * The group is the attempt's when a live member carries the token: then the
 * whole group is stopped (SIGKILL), members without the token included (the
 * program's own children that cleared their environment), and the stop waits
 * a bounded time for it to empty. When no live member carries the token,
 * nothing is signalled: the id may be in use by processes this engine cannot
 * recognise. That a member with the token proves the group is the attempt's
 * rests on POSIX: a process group id is not reused while any process is in
 * the group (POSIX.1-2024, Base Definitions 4.17, "Process ID Reuse"). A
 * process with the token outside the group (it started its own session) is
 * named and never signalled.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type GroupFate, killGroup, PROC, type ProcFs, scanProcesses, waitForGroup } from "../process.js";

export interface OrphanCheck {
  fate: GroupFate;
  /** What was found and done, to end the attempt's failure message with. */
  found: string;
}

/** The host's processes and the one signal this module may send; tests inject both. */
export interface OrphanHost {
  proc: ProcFs;
  killGroup(pgid: number): void;
}

const REAL_HOST: OrphanHost = { proc: PROC, killGroup };

/** Finds the processes of the attempt with work directory `work` and token `token`, and stops its group when it is the attempt's. */
export function stopOrphan(work: string, token: string, host: OrphanHost = REAL_HOST): OrphanCheck {
  const pgidFile = join(work, "pgid");
  if (!existsSync(pgidFile)) return { fate: "gone", found: "It had not started: no process group was recorded." };
  const pgid = Number(readFileSync(pgidFile, "utf8").trim());
  const live = scanProcesses(host.proc, true).filter((p) => !p.zombie);
  const members = live.filter((p) => p.pgid === pgid);
  const outside = live.filter((p) => p.pgid !== pgid && p.token === token).map((p) => p.pid);
  const elsewhere = outside.length > 0 ? ` Process(es) ${outside.join(", ")} carry its token outside its group and were not signalled.` : "";
  if (members.some((p) => p.token === token)) {
    host.killGroup(pgid);
    const fate = waitForGroup(pgid, host.proc);
    const stopped = fate === "gone" ? "was still running and was stopped" : "was still running; it was sent SIGKILL and a member remained after the wait";
    return { fate, found: `Its process group ${pgid} ${stopped}.${elsewhere}` };
  }
  if (members.length > 0) {
    return { fate: "may_still_run", found: `Its process group ${pgid} holds processes (${members.map((p) => p.pid).join(", ")}) without its token, which were not signalled.${elsewhere}` };
  }
  return { fate: "gone", found: `Its process group ${pgid} had already ended.${elsewhere}` };
}
