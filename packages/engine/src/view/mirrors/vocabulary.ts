/**
 * The words pages and traces use for every recorded state, outcome and
 * reason: the one owner of each word. Each function covers one axis and
 * every value the journal format has; a value it does not know throws, so a
 * new value in the spec fails the vocabulary's test until it has words.
 * Times are always an entry's own `at`, never "now" and never an estimate.
 */
import { basename } from "node:path";
import type { Actor, Admission, Failure, FiringOutcome, HeadStatus, InterruptionDetails, InvocationState, RankOrder, SourceState } from "@pelagus/spec";
import type { RunState } from "../../journal/model.js";
import type { BadFinalLine } from "../../journal/reader.js";

/** The words for a value outside an axis: a defect of this module, never shown as something else. */
function unknownValue(axis: string, value: unknown): never {
  throw new Error(`the vocabulary has no words for ${axis} ${JSON.stringify(value)}`);
}

export function blameWords(blame: Failure["blame"]): string {
  switch (blame) {
    case "node":
      return "the step's own fault";
    case "environment":
      return "a problem in its environment";
    case "infrastructure":
      return "a problem in PELAGUS or the machine";
    default:
      return unknownValue("blame", blame);
  }
}

/** What happened to an attempt that ended without an output: "failed: <cause>", "not run: <cause>", or how it was interrupted. */
export function failureWords(failure: Failure, state: Exclude<InvocationState, "succeeded">): string {
  if (state === "refused") return `not run: ${failureCause(failure)}`;
  if (failure.class === "interrupted") return interruptionWords(failure.details as InterruptionDetails);
  return `failed: ${failureCause(failure)}`;
}

/** Why an attempt failed or was refused, by its class; a node's own class is named as written. */
export function failureCause(failure: Failure): string {
  switch (failure.class) {
    case "output_invalid":
      return "its output did not match its schema";
    case "timeout":
      return "it ran past its time limit";
    case "driver_error":
      return failure.blame === "environment" && !failure.retryable ? "it could not be started" : "the program stopped with an error";
    case "resource":
      return "a resource ran out";
    case "no_output":
      return "nothing reached its output";
    case "input_invalid":
      return "its input did not match its schema";
    case "reference_mismatch":
      return "a file it was given had changed since it was recorded";
    default:
      return failure.class;
  }
}

/** An interrupted attempt, by how it was interrupted and what became of its processes. */
export function interruptionWords(details: InterruptionDetails): string {
  switch (details.interruption) {
    case "stopped":
      return "stopped by the engine";
    case "found_unfinished":
      return `found unfinished after the engine stopped unexpectedly; it may have run to completion${details.group === "may_still_run" ? "; it may still be running" : ""}`;
    default:
      return unknownValue("interruption", details.interruption);
  }
}

/**
 * An attempt the engine stopped because the run was stopped from outside, in
 * full: why the run stopped (Ctrl-C, SIGTERM, a caller's abort, from the
 * engine's own message), that the attempt does not count, and that a resume
 * runs it again.
 */
export function stoppedWords(failure: Failure): string {
  const reason = failure.message.startsWith("stopped by the engine: ") ? failure.message.slice("stopped by the engine: ".length) : failure.message;
  const why = reason === "SIGINT" ? "Ctrl-C" : reason.startsWith("abort: ") ? `the caller aborted it: ${reason.slice("abort: ".length)}` : reason;
  return `stopped when the run was interrupted (${why}); this attempt does not count, and a resume runs it again`;
}

/** What is known of an interrupted attempt's processes, as a sentence; nothing when the engine stopped them itself. */
export function groupSentence(details: InterruptionDetails): string | undefined {
  switch (details.group) {
    case "gone":
      return details.interruption === "found_unfinished" ? "Its process group had ended." : undefined;
    case "may_still_run":
      return undefined;
    default:
      return unknownValue("process group", details.group);
  }
}

/**
 * Why an attempt does not count against its node's attempts: how it was
 * interrupted, that it was refused before anything ran, or that a resume ran
 * it again. Undefined for an attempt that counts.
 */
export function uncountedWhy(failure: Failure | undefined, excluded: boolean): string | undefined {
  if (excluded) return "run again after its definition changed";
  if (!failure || failure.counts_as_attempt) return undefined;
  if (failure.class !== "interrupted") return "refused before it ran";
  return (failure.details as InterruptionDetails).interruption === "stopped" ? "stopped by the engine" : "found unfinished after the engine stopped unexpectedly";
}

/** The engine's message for an output missing one required field, in words; undefined for any other message, which is quoted. */
export function missingFieldWords(failure: Failure): string | undefined {
  const found = /^output does not satisfy the output schema: (\/[^ ]*): must have required property '([^']+)'$/.exec(failure.message);
  if (failure.class !== "output_invalid" || !found) return undefined;
  const field = found[1] === "/" ? found[2]! : `${found[1]!.slice(1)}/${found[2]!}`;
  return `its output was refused because the required field \`${field}\` is missing`;
}

/** How a tail's source stood when a hand-off took it: the state without the blame. */
export function sourceStateWords(state: SourceState, failure?: Failure): string {
  switch (state) {
    case "succeeded":
      return "finished";
    case "failed":
    case "refused":
      return failure ? failureWords(failure, state) : state;
    case "skipped":
      return "not run, nothing to do";
    case "blocked":
      return "not run: something it needed failed earlier";
    default:
      return unknownValue("source state", state);
  }
}

/** How a source that did not arrive is named in a sentence: "failed", "was refused", ... */
export function absenceWords(state: SourceState): string {
  switch (state) {
    case "failed":
      return "failed";
    case "refused":
      return "was refused";
    case "skipped":
      return "was skipped";
    case "blocked":
      return "was blocked";
    case "succeeded":
      return "finished";
    default:
      return unknownValue("source state", state);
  }
}

export function admissionWords(admission: Admission["admission"], state: SourceState, reasons: string[]): string {
  switch (admission) {
    case "admissible":
      return "admitted";
    case "absent":
      return `absent: its source ${absenceWords(state)}`;
    case "rejected":
      return `refused at the hand-off: ${reasons.join("; ")}`;
    default:
      return unknownValue("admission", admission);
  }
}

export function outcomeWords(outcome: FiringOutcome): string {
  switch (outcome) {
    case "delivered":
      return "handed on";
    case "rejected":
      return "nothing could be handed on";
    case "failed":
      return "the hand-off itself failed";
    case "not_fired":
      return "did not take place";
    default:
      return unknownValue("firing outcome", outcome);
  }
}

/** What became of one head of a hand-off, as the rest of a sentence that starts with the head's name. */
export function headWords(status: HeadStatus): string {
  switch (status) {
    case "delivered":
      return "received its input";
    case "skipped":
      return "was not run: nothing was handed to it";
    case "blocked":
      return "was not run";
    default:
      return unknownValue("head status", status);
  }
}

export function runStateWords(state: RunState): string {
  switch (state) {
    case "open":
      return "open: no command is working on it and it has not ended";
    case "running":
      return "in progress";
    case "interrupted":
      return "stopped before it finished";
    case "succeeded":
      return "finished";
    case "failed":
      return "failed";
    default:
      return unknownValue("run state", state);
  }
}

/** A caller's reason, labelled as what it is: its own words, stated, never checked. */
export function statedReason(reason: string): string {
  return `stated reason: ${reason}`;
}

/** A run's state as a page's title says it: "best-of-three finished", "best-of-three is open". */
export function runTitleWords(state: RunState): string {
  return state === "open" ? "is open" : runStateWords(state);
}

export function orderWords(order: RankOrder): string {
  switch (order) {
    case "min":
      return "smaller first";
    case "max":
      return "larger first";
    default:
      return unknownValue("rank order", order);
  }
}

/** 1st, 2nd, 3rd, 4th, 11th, 21st. */
export function ordinal(n: number): string {
  const teen = n % 100 >= 11 && n % 100 <= 13;
  const suffix = teen ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th";
  return `${n}${suffix}`;
}

const ORDINAL_WORDS = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];

/** first, second, ... tenth; then 11th, 12th. */
export function ordinalWord(n: number): string {
  return ORDINAL_WORDS[n - 1] ?? ordinal(n);
}

/** "1 attempt", "3 attempts". */
export function counted(n: number, singular: string, plural = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : plural}`;
}

/** Names in a sentence: "a", "a, b", and beyond two "a, b and 10 more". */
export function names(list: string[]): string {
  return list.length <= 2 ? list.join(", ") : `${list.slice(0, 2).join(", ")} and ${list.length - 2} more`;
}

/** A recorded size: "3966 bytes"; a size the record does not give is said to be not recorded, never zero. */
export function sizeWords(bytes: number | undefined): string {
  return typeof bytes === "number" ? `${bytes} bytes` : "size not recorded";
}

/** Every name, joined: "a", "a and b", "a, b and c". */
export function everyName(list: string[]): string {
  return list.length <= 1 ? (list[0] ?? "") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;
}

/** How a tail that was the team's own input arrived. */
export const GIVEN_TO_THE_TEAM = "given";

/**
 * Who asked, in a few words, as it stated itself: "person Yue", "agent
 * claude-code session 5f1e9c2a", "script orchestrate.py"; "not stated" for
 * a caller that said nothing, and "unknown" when its document is missing.
 */
export function actorWords(actor: Actor | undefined): string {
  if (actor === undefined) return "unknown (its record is missing from the store)";
  switch (actor.kind) {
    case "person":
      return `person ${actor.name}`;
    case "agent":
      return `agent ${actor.harness} session ${actor.session}${actor.model ? ` (model ${actor.model})` : ""}`;
    case "program":
      return `script ${basename(actor.program.path)}`;
    case "unknown":
      return "not stated";
    default:
      return unknownValue("actor kind", (actor as { kind: unknown }).kind);
  }
}

/**
 * Who asked, as a sentence names it after "by": as `actorWords`, but "a
 * caller that did not state who it was" for a caller that said nothing and
 * "a caller whose record is missing from the store" ("asked for by not
 * stated" is no sentence).
 */
export function actorNamed(actor: Actor | undefined): string {
  if (actor === undefined) return "a caller whose record is missing from the store";
  return actor.kind === "unknown" ? "a caller that did not state who it was" : actorWords(actor);
}

/**
 * Who asked, as a sentence names it, with what is stated said to be stated:
 * "person Yue (stated)"; for a script, the digest the engine took of its file
 * and that only the asking is stated; "a caller that did not state who it
 * was"; "a caller whose record is missing from the store".
 */
export function actorStated(actor: Actor | undefined): string {
  if (actor === undefined || actor.kind === "unknown") return actorNamed(actor);
  if (actor.kind !== "program") return `${actorWords(actor)} (stated)`;
  const hex = actor.program.digest.slice("sha256:".length);
  return `${actorWords(actor)}, sha256:${hex.slice(0, 4)}…${hex.slice(-4)} (the engine hashed the file; that this script asked for it is stated)`;
}

/** An entry's recorded time: `2026-12-17 00:22:35.263 UTC`. */
export function time(at: string): string {
  return `${at.slice(0, 10)} ${at.slice(11, 23)} UTC`;
}

/** A start and an end, the end without its date when it is the same day. */
export function span(started: string, ended: string): string {
  const end = started.slice(0, 10) === ended.slice(0, 10) ? `${ended.slice(11, 23)} UTC` : time(ended);
  return `Started ${time(started)}, ended ${end} (recorded times).`;
}

/** A bad final line of the journal, which a view or a page leaves out. */
export function finalLineNote(bad: BadFinalLine, shown: "view" | "page"): string {
  const what = bad.shape === "cut" ? `is cut short (${bad.bytes} bytes)` : `is not a valid entry (${bad.why})`;
  return `journal.jsonl line ${bad.line} ${what}; this ${shown} shows the entries before it`;
}
