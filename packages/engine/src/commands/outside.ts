/**
 * The commands of a run driven from outside: `open`, `invoke`, `fire`,
 * `end`, `status`, `describe`, and `resume` on such a run. Each is one short
 * process over the run directory. With `--json` it prints one JSON object on
 * stdout (`pelagus-call/1`, `pelagus-status/1`, `pelagus-describe/1`,
 * `pelagus-refusal/1` when it refuses or the run is busy);
 * otherwise lines for people. Exit codes: 0 the use happened and succeeded
 * (or the read was answered); 1 it happened and is recorded, and did not
 * succeed; 2 refused: nothing of this use was written (a recovery made
 * first is reported); 75 busy, another process holds the
 * run (`--wait` waits); 130 or 143 stopped by a signal.
 */
import { readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import type { CallResult, Describe, Status } from "@pelagus/spec";
import { firingLine } from "../firing/fire.js";
import { attemptLine } from "../invoke.js";
import { describeTeam } from "../outside/describe.js";
import { endOutside } from "../outside/end.js";
import { fireIn } from "../outside/fire-in.js";
import { invokeIn } from "../outside/invoke-in.js";
import { openOutside } from "../outside/open.js";
import { statusOf } from "../outside/status.js";
import { recoverRun, type UseOptions } from "../outside/use.js";
import { readRunDirectory, rootTeam, storedJson } from "../read-run.js";
import type { Printer } from "./inspect.js";
import { ArgumentError, recoveredLine, refused } from "./refusal.js";

/** The options of these commands, as parsed (repeated options as lists). */
export interface OutsideArguments {
  input?: string;
  runs?: string;
  by?: string;
  reason?: string;
  key?: string;
  set?: string[];
  delivery?: string;
  tail?: string[];
  without?: string[];
  failed?: string;
  wait?: boolean;
  json?: boolean;
  "assume-stopped"?: boolean;
  "accept-changed"?: string[];
  "rerun-changed"?: boolean;
}

export const OUTSIDE_VERBS = ["open", "invoke", "fire", "end", "status", "describe"] as const;

/** Runs one command; returns its exit code. */
export async function outside(verb: (typeof OUTSIDE_VERBS)[number], target: string, name: string | undefined, args: OutsideArguments, print: Printer): Promise<number> {
  try {
    return await run(verb, target, name, args, print);
  } catch (err) {
    return refused(err, print, true, args.json ? { command: verb, out: print.out } : undefined);
  }
}

async function run(verb: (typeof OUTSIDE_VERBS)[number], target: string, name: string | undefined, args: OutsideArguments, print: Printer): Promise<number> {
  if (verb === "status") return read(statusOf(target), args, print, statusLines);
  if (verb === "describe") return read(describeTeam(target), args, print, describeLines);
  const options = useOptions(args);
  if (verb === "open") return answered(await openOutside(target, { runsDir: args.runs ?? "runs", ...(options.actor !== undefined ? { actor: options.actor } : {}) }), args, print);
  if (verb === "end") return answered(await endOutside(target, { ...options, ...(args.failed !== undefined ? { failed: args.failed } : {}), ...reason(args) }), args, print);
  if (name === undefined) throw new ArgumentError(`${verb} needs the name of ${verb === "invoke" ? "an instance" : "a hyperedge"} of the run's team`);
  if (verb === "invoke") return answered(await invokeIn(target, name, { ...options, ...invokeArguments(args) }), args, print);
  return answered(await fireIn(target, name, { ...options, ...fireArguments(args) }), args, print);
}

/** `pelagus resume` on a run driven from outside: recovered when it must be, then its status. */
export async function resumeOutside(runDir: string, args: OutsideArguments, print: Printer): Promise<number> {
  try {
    const rerun = args["rerun-changed"] ? { rerunChanged: true } : {};
    await recoverRun(runDir, { ...useOptions(args), acceptChanged: args["accept-changed"] ?? [], ...rerun });
    return read(statusOf(runDir), args, print, statusLines);
  } catch (err) {
    return refused(err, print, true, args.json ? { command: "resume", out: print.out } : undefined);
  }
}

/** Whether `runDir` holds a run driven from outside, as its first entry says (false for anything else, which the caller handles). */
export function isOpenRun(runDir: string): boolean {
  try {
    const run = readRunDirectory(resolve(runDir));
    return !("notStarted" in run) && run.model.runStarted.lock.compared.schedule === "outside";
  } catch {
    return false;
  }
}

function useOptions(args: OutsideArguments): UseOptions & { files: string } {
  const actor = actorStatement(args.by);
  return { ...(actor !== undefined ? { actor } : {}), wait: args.wait === true, assumeStopped: args["assume-stopped"] === true, exitOnSignal: true, files: process.cwd() };
}

const reason = (args: OutsideArguments) => (args.reason !== undefined ? { reason: args.reason } : {});
const key = (args: OutsideArguments) => (args.key !== undefined ? { key: args.key } : {});

function invokeArguments(args: OutsideArguments) {
  const set = args.set && Object.fromEntries(args.set.map((pair) => parsedPair(pair, "--set", (value) => jsonOf(value, `--set ${pair}`))));
  return { ...reason(args), ...key(args), ...(args.delivery !== undefined ? { delivery: args.delivery } : {}), ...(set ? { set } : {}), ...(args.input !== undefined ? { input: inputOf(args.input) } : {}) };
}

function fireArguments(args: OutsideArguments) {
  const tails = args.tail && Object.fromEntries(args.tail.map((pair) => parsedPair(pair, "--tail", (value) => value)));
  return { ...reason(args), ...key(args), ...(tails ? { tails } : {}), ...(args.without ? { without: args.without } : {}), ...(args.input !== undefined ? { input: inputOf(args.input) } : {}) };
}

/** `name=value`, split at the first `=`. */
function parsedPair<V>(pair: string, option: string, value: (text: string) => V): [string, V] {
  const at = pair.indexOf("=");
  if (at <= 0) throw new ArgumentError(`${option} ${pair}: give it as <name>=<value>`);
  return [pair.slice(0, at), value(pair.slice(at + 1))];
}

/** Who asks: the JSON in the file `--by` names, else `PELAGUS_ACTOR`; nothing when neither is given. */
function actorStatement(by: string | undefined): unknown {
  if (by !== undefined) return jsonOf(textOf(by), `--by ${by}`);
  const env = process.env.PELAGUS_ACTOR;
  return env === undefined || env === "" ? undefined : jsonOf(env, "PELAGUS_ACTOR");
}

/** The JSON of `--input`: a file, or standard input for `-`. */
function inputOf(file: string): unknown {
  return jsonOf(file === "-" ? textOf(0) : textOf(file), `--input ${file}`);
}

function textOf(file: string | 0): string {
  try {
    return readFileSync(file, "utf8");
  } catch (err) {
    throw new ArgumentError(`cannot read ${file === 0 ? "standard input" : file}: ${(err as NodeJS.ErrnoException).code ?? (err as Error).message}`);
  }
}

function jsonOf(text: string, what: string): unknown {
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new ArgumentError(`${what} is not JSON: ${(err as Error).message}`);
  }
}

/** A read command's answer: its JSON, or its lines. */
function read<A>(answer: A, args: OutsideArguments, print: Printer, lines: (answer: A) => string[]): number {
  print.out(args.json ? `${JSON.stringify(answer, null, 2)}\n` : `${lines(answer).join("\n")}\n`);
  return 0;
}

/** A writing command's answer, and its exit code: 0 when its use succeeded, 1 when it is recorded and did not. */
function answered(answer: CallResult, args: OutsideArguments, print: Printer): number {
  const ok = answer.invocation ? answer.invocation.state === "succeeded" : answer.firing ? answer.firing.outcome === "delivered" : answer.state !== "failed";
  print.out(args.json ? `${JSON.stringify(answer, null, 2)}\n` : `${callLines(answer).join("\n")}\n`);
  return ok ? 0 : 1;
}

function callLines(answer: CallResult): string[] {
  const reused = answer.reused ? " (asked for before, under its key: answered from the journal)" : "";
  const recovered = recoveredAt(answer);
  const before = recovered ? [recoveredLine(recovered)] : [];
  if (answer.verb === "open") return [`opened ${answer.run} over ${teamWords(answer.run)}`, `page: ${answer.page}`];
  const ended = answer.reused ? " (it had ended so already: answered from the journal)" : "";
  if (answer.verb === "end") return [...before, `run ${basename(answer.run)}: ${answer.state}${ended}`, `page: ${answer.page}`];
  if (answer.invocation) return [...before, `${attemptLine(answer.invocation.path, { state: answer.invocation.state, ...(answer.invocation.failure ? { failure: answer.invocation.failure } : {}) })}${reused}`];
  const f = answer.firing!;
  const to = f.outcome === "delivered" ? `: to ${f.deliveries.filter((d) => d.status === "delivered").map((d) => d.head).join(", ")}` : "";
  return [...before, `${firingLine(f.path, { outcome: f.outcome, ...(f.reason ? { reason: f.reason } : {}) })}${to}${reused}`];
}

/** The line of a recovery's control entry this command wrote, if it wrote one. */
/** The line of the control entry among those the command wrote, if it recovered the run first. The use read and checked the whole journal already; only its own new lines are looked at here. */
function recoveredAt(answer: CallResult): number | undefined {
  if (answer.entries.length === 0) return undefined;
  const lines = readFileSync(join(answer.run, "journal.jsonl"), "utf8").split("\n");
  return answer.entries.find((line) => (JSON.parse(lines[line - 1]!) as { kind: string }).kind === "control");
}

/** "best-of-three (its own schedule is not used)", or the team's id when it has no scheduler of ours. */
function teamWords(runDir: string): string {
  const run = readRunDirectory(runDir);
  if ("notStarted" in run) return runDir;
  const team = rootTeam(run.model);
  const own = team?.own ? (storedJson(run.model, team.own) as { schedule?: { kind?: string } } | undefined) : undefined;
  const id = run.model.runStarted.definitions.labels[team?.started.entry.path ?? ""]?.id ?? "the team";
  return own?.schedule?.kind === "none" ? id : `${id} (its own schedule is not used)`;
}

function statusLines(status: Status): string[] {
  const invocations = status.invocations.map((i) => `${i.path}  ${i.state}${i.failure ? ` (${i.failure})` : ""}  journal line ${i.line}, asked for by ${i.by}`);
  const waiting = status.pending.map((p) => `waiting: a delivery to ${p.instance} (journal line ${p.line})`);
  const open = status.open_attempts.map((a) => `not ended: ${a.path} attempt ${a.attempt} (journal line ${a.line})`);
  return [`state: ${status.state}`, ...(status.notes ?? []).map((n) => `note: ${n}`), ...invocations, ...waiting, ...(status.ready.length > 0 ? [`ready: ${status.ready.join(", ")}`] : []), ...open];
}

function describeLines(d: Describe): string[] {
  const instances = Object.entries(d.instances).map(([id, i]) => {
    const fed = i.fed_by.length > 0 ? `fed by ${i.fed_by.join(", ")}` : "fed by no hand-off";
    return `  ${id}: node ${i.node}; ${fed}; ${i.takes_supplied_input ? "takes a whole supplied input" : "takes its input from a delivery"}`;
  });
  const hyperedges = Object.entries(d.hyperedges).map(([id, h]) => `  ${id}: from ${h.from.join(", ")} to ${h.to.join(", ")}; ${h.rule}`);
  const schedule = d.schedule.kind === "none" ? "none (driven from outside)" : `${d.schedule.kind} (not used when opened from outside)`;
  return [`${d.team}: schedule ${schedule}`, "instances:", ...instances, "hand-offs:", ...hyperedges];
}
