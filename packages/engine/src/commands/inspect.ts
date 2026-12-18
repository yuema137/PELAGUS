/**
 * `pelagus show` and `pelagus trace`: a run's pages, and where a result came
 * from or what was built on it, read from the run's journal. They write
 * nothing. Exit codes: 0 for an answer; 2 for a missing journal, a history
 * that cannot be read, a run that never started, a target that names
 * nothing, or options that do not fit.
 */
import { JournalError } from "../journal/reader.js";
import { traceJson, traceText } from "../provenance/format.js";
import { resolveTarget, type Subject, TargetError, type TargetOptions } from "../provenance/targets.js";
import { traceBack } from "../provenance/backward.js";
import { traceForward } from "../provenance/forward.js";
import { readRunDirectory, type RunRead } from "../read-run.js";
import { attemptPage, firingPage, pageContext, runName, runPage } from "../view/mirrors/index.js";

export interface Printer {
  out(text: string): void;
  err(line: string): void;
}

/** The options the command line gives `show` and `trace`, as parsed (strings for numbers). */
export interface InspectArguments {
  attempt?: string;
  line?: string;
  depth?: string;
  forward?: boolean;
  json?: boolean;
}

/** `show` or `trace` from the command line: checks the options that only they take, then answers. */
export function inspect(command: "show" | "trace", runDir: string, target: string | undefined, args: InspectArguments, print: Printer & { usage: string }): number {
  const numbers = { attempt: wholeNumber(args.attempt, "--attempt"), line: wholeNumber(args.line, "--line"), depth: wholeNumber(args.depth, "--depth") };
  const misfit = Object.values(numbers).find((v): v is Error => v instanceof Error)?.message;
  const notForShow = command === "show" && (args.forward || args.depth !== undefined || args.json) ? "show takes no --forward, --depth or --json" : undefined;
  const noTarget = command === "trace" && !target ? "trace needs a target: an invocation path, a hand-off path, run, or a digest" : undefined;
  const refusal = misfit ?? notForShow ?? noTarget;
  if (refusal) {
    print.err(refusal);
    print.err(print.usage);
    return 2;
  }
  const { attempt, line, depth } = numbers as { attempt?: number; line?: number; depth?: number };
  const options: TargetOptions = { ...(attempt !== undefined ? { attempt } : {}), ...(line !== undefined ? { line } : {}) };
  if (command === "show") return show(runDir, target, options, print);
  return trace(runDir, target!, { ...options, forward: args.forward === true, json: args.json === true, ...(depth !== undefined ? { depth } : {}) }, print);
}

/** An option's whole number of at least 1, undefined when not given, or an error saying what it must be. */
function wholeNumber(value: string | undefined, name: string): number | Error | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 ? n : new Error(`${name} must be a whole number of at least 1, not '${value}'`);
}

/** Prints the page of the run, or of the attempt or firing `target` names. */
export function show(runDir: string, target: string | undefined, options: TargetOptions, print: Printer): number {
  return answer(runDir, print, (read) => {
    const subject = resolveTarget(read.model, target, options);
    const ctx = pageContext(read, runName(runDir));
    print.out(subject.kind === "attempt" ? attemptPage(ctx, subject.attempt) : subject.kind === "firing" ? firingPage(ctx, subject.firing) : runPage(ctx));
  });
}

export interface TraceCommandOptions extends TargetOptions {
  forward: boolean;
  depth?: number;
  json: boolean;
}

/** Prints the trace of `target`: backward by default, forward with `forward`; JSON with `json`. */
export function trace(runDir: string, target: string, options: TraceCommandOptions, print: Printer): number {
  return answer(runDir, print, (read) => {
    const subject: Subject = resolveTarget(read.model, target, options);
    const walk = options.forward ? traceForward : traceBack;
    const found = walk(read.model, subject, options.depth === undefined ? {} : { depth: options.depth });
    print.out(options.json ? `${JSON.stringify(traceJson(found, read.model, subject), null, 2)}\n` : traceText(found));
  });
}

/** Reads the run and answers; every refusal a person can act on is one line with exit 2. */
function answer(runDir: string, print: Printer, body: (read: RunRead) => void): number {
  try {
    const read = readRunDirectory(runDir);
    if ("notStarted" in read) {
      print.err(`${read.notStarted}; there is nothing to show`);
      return 2;
    }
    body(read);
    return 0;
  } catch (err) {
    if (err instanceof JournalError) print.err(`journal error: ${err.message}`);
    else if (err instanceof TargetError) print.err(`target error: ${err.message}`);
    else throw err;
    return 2;
  }
}
