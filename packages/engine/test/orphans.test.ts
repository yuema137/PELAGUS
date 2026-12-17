import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { PROC, type ProcFs, scanProcesses } from "../src/process.js";
import { stopOrphan } from "../src/resume/orphans.js";
import { removeTempDirs, tempDir, waitFor } from "./fixtures.js";

afterAll(removeTempDirs);

const TOKEN = `sha256:${"a".repeat(64)}`;

/** Starts `script` under /bin/sh as the leader of a new group whose processes carry TOKEN, records the group in `<work>/pgid`, and returns it. */
function orphanGroup(script: string): { work: string; pgid: number } {
  const work = tempDir("pelagus-orphan-");
  const child = spawn("/bin/sh", ["-c", script], { detached: true, stdio: "ignore", env: { ...process.env, PELAGUS_ATTEMPT: TOKEN } });
  child.unref();
  writeFileSync(join(work, "pgid"), `${child.pid}\n`);
  return { work, pgid: child.pid! };
}

const liveIn = (pgid: number) => scanProcesses(PROC, true).filter((p) => p.pgid === pgid && !p.zombie);

/** Stops a group this test started, by its recorded id, if anything of it is left. */
function cleanUp(pgid: number): void {
  if (liveIn(pgid).length > 0) process.kill(-pgid, "SIGKILL");
}

describe("an orphan left by a dead engine (real processes)", () => {
  it("is a group whose leader exited while a child with the token lives: the whole group is stopped", async () => {
    const { work, pgid } = orphanGroup("sleep 300 & exit 0");
    try {
      await waitFor(() => liveIn(pgid).length === 1 && liveIn(pgid)[0]!.pid !== pgid);
      expect(stopOrphan(work, TOKEN)).toEqual({ fate: "gone", found: `Its process group ${pgid} was still running and was stopped.` });
      expect(liveIn(pgid)).toEqual([]);
    } finally {
      cleanUp(pgid);
    }
  });

  it("includes a child that cleared its environment: it is in the group, a sibling carries the token, and it is stopped too", async () => {
    const { work, pgid } = orphanGroup("env -i sleep 300 & sleep 300 & wait");
    try {
      await waitFor(() => liveIn(pgid).length === 3);
      expect(liveIn(pgid).map((p) => p.token === TOKEN).sort()).toEqual([false, true, true]);
      expect(stopOrphan(work, TOKEN).fate).toBe("gone");
      expect(liveIn(pgid)).toEqual([]);
    } finally {
      cleanUp(pgid);
    }
  });
});

/** A /proc with the given processes: state, group, and token (or an environment that cannot be read). */
function fakeProc(processes: Record<number, { state?: string; pgid: number; token?: string; unreadable?: true }>): ProcFs {
  return {
    pids: () => Object.keys(processes).map(Number),
    stat: (pid) => {
      const p = processes[pid];
      return p && `${pid} (prog) ${[p.state ?? "S", "1", String(p.pgid), ...Array(16).fill("0"), "100"].join(" ")}`;
    },
    environ: (pid) => {
      const p = processes[pid];
      if (!p || p.unreadable) return undefined;
      return p.token ? `PATH=/bin\0PELAGUS_ATTEMPT=${p.token}\0` : "PATH=/bin\0";
    },
  };
}

describe("finding an orphan (injected /proc, since a group id cannot be made to collide)", () => {
  const withPgid = (pgid: number) => {
    const work = tempDir("pelagus-orphan-");
    writeFileSync(join(work, "pgid"), `${pgid}\n`);
    return work;
  };
  const signals: number[] = [];
  const host = (proc: ProcFs) => ({ proc, killGroup: (pgid: number) => signals.push(pgid) });

  it("signals nothing when no live member carries the token, and says the group may still run", () => {
    signals.length = 0;
    const proc = fakeProc({ 500: { pgid: 500 }, 501: { pgid: 500, unreadable: true }, 502: { pgid: 500, token: TOKEN, state: "Z" } });
    expect(stopOrphan(withPgid(500), TOKEN, host(proc))).toEqual({ fate: "may_still_run", found: "Its process group 500 holds processes (500, 501) without its token, which were not signalled." });
    expect(signals).toEqual([]);
  });

  it("finds an empty group gone, and names a process with the token outside the group without signalling it", () => {
    signals.length = 0;
    const proc = fakeProc({ 700: { pgid: 700, token: TOKEN } });
    expect(stopOrphan(withPgid(500), TOKEN, host(proc))).toEqual({ fate: "gone", found: "Its process group 500 had already ended. Process(es) 700 carry its token outside its group and were not signalled." });
    expect(signals).toEqual([]);
  });

  it("finds an attempt that never started when no group was recorded", () => {
    expect(stopOrphan(tempDir("pelagus-orphan-"), TOKEN, host(fakeProc({})))).toEqual({ fate: "gone", found: "It had not started: no process group was recorded." });
  });

  it("signals the group once and says it may still run when a member does not end within the wait", () => {
    signals.length = 0;
    const proc = fakeProc({ 500: { pgid: 500, token: TOKEN } });
    expect(stopOrphan(withPgid(500), TOKEN, host(proc))).toEqual({ fate: "may_still_run", found: "Its process group 500 was still running; it was sent SIGKILL and a member remained after the wait." });
    expect(signals).toEqual([500]);
  });
});
