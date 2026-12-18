/**
 * What a command on a run driven from outside answers (`pelagus-call/1`),
 * built from the journal after the command let go of the run: the lines it
 * wrote, what its use did, and what the run offers next. A value whose
 * canonical encoding is over 1024 bytes is shown as where it is stored.
 */
import { join, resolve } from "node:path";
import type { CallResult, FiringEntry } from "@pelagus/spec";
import { canonicalJson, digestHex, digestOfBytes } from "../digest.js";
import { countedAttempts, type Line, type RunModel } from "../journal/model.js";
import { INLINE_LIMIT } from "../journal/values.js";
import { readRunDirectory, rootTeam } from "../read-run.js";
import { askedBy, progressOf } from "./status.js";

/** What the answer is about: the invocation or firing the use made or found (by path), and whether it was found under its key. */
export interface Subject {
  invocation?: string;
  firing?: string;
  reused?: boolean;
}

export function callAnswer(runDir: string, verb: CallResult["verb"], before: number, subject: Subject = {}): CallResult {
  const read = readRunDirectory(runDir);
  if ("notStarted" in read) throw new Error(`${runDir}: ${read.notStarted}`);
  const { model } = read;
  const root = rootTeam(model)!;
  const { pending, ready } = progressOf(model, root);
  const firing = subject.firing ? model.firings.findLast((f) => f.entry.path === subject.firing) : undefined;
  return {
    format: "pelagus-call/1",
    verb,
    run: resolve(runDir),
    reused: subject.reused === true,
    entries: subject.reused ? [] : model.read.lines.slice(before).map((l) => l.line),
    state: model.state,
    page: join(resolve(runDir), "run.md"),
    ...(subject.invocation ? { invocation: invocationAnswer(model, subject.invocation) } : {}),
    ...(firing ? { firing: firingAnswer(model, firing) } : {}),
    next: { pending: [...new Set(pending.map((p) => p.instance))], ready },
  };
}

function invocationAnswer(model: RunModel, path: string): NonNullable<CallResult["invocation"]> {
  const all = model.invocations.get(path)!;
  const last = (countedAttempts(all, model).at(-1) ?? all.at(-1))!;
  const started = last.started.entry;
  const ended = last.ended?.entry;
  const fed = started.firing === null ? undefined : model.firings.find((f) => f.entry.id === started.firing);
  const output = ended ? model.value(ended, "output") : undefined;
  return {
    path,
    attempts: all.length,
    state: ended?.state ?? "refused",
    input_from: fed ? { firing: fed.entry.path, line: fed.line, set: started.set ?? {} } : { supplied: askedBy(model, last) },
    by: askedBy(model, last),
    ...(output !== undefined ? { output: shown(output) } : {}),
    ...(ended?.failure ? { failure: ended.failure } : {}),
    record: last.ended?.digest ?? last.started.digest,
    ...(ended?.files ? { files: `store/sha256/${digestHex(ended.files.$content)}` } : {}),
  };
}

function firingAnswer(model: RunModel, firing: Line<FiringEntry>): NonNullable<CallResult["firing"]> {
  const f = firing.entry;
  return {
    path: f.path,
    id: f.id,
    outcome: f.outcome,
    ...(f.reason ? { reason: f.reason } : {}),
    deliveries: f.deliveries.map((d) => {
      const value = model.value(d, "value");
      return { head: d.head, status: d.status, ...(value !== undefined ? { value: shown(value) } : {}), ...(d.reason ? { reason: d.reason } : {}) };
    }),
  };
}

/** A value as an answer shows it: itself, or where it is stored. */
function shown(value: unknown): unknown {
  const text = canonicalJson(value);
  return Buffer.byteLength(text) <= INLINE_LIMIT ? value : { stored: `store/sha256/${digestHex(digestOfBytes(text))}` };
}
