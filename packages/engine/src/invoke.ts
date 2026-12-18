/**
 * Invoking a node instance: one input, attempts up to the instance's budget.
 * Each attempt is recorded before it runs (`invocation_started`) and when it
 * ends (`invocation_ended`), whatever the driver. The engine decides each
 * attempt's state here, from the adapter's report and the output schema; a
 * driver's claim of success is never taken without that check.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Failure, InvocationResult, type InvocationState } from "@pelagus/spec";
import { ingestAttempt, type Ingested } from "./content/ingest.js";
import { type Checked, contentReferences, type FoundReference, materializeInputs, resolveOutputReferences, verifyReferences } from "./content/references.js";
import { canonicalJson, digestOfJson, EncodingError } from "./digest.js";
import type { Attempt, DriverReport, Engine, Evidence, InvocationOutcome, InvocationRequest, PriorAttempts } from "./drivers/adapter.js";
import { adapterFor } from "./drivers/index.js";
import { now } from "./engine.js";
import { ENGINE_CLASSES, failures } from "./failures.js";
import { throwIfStopping } from "./interrupt.js";
import { type EndedAttempt, nextAttempt } from "./journal/attempts.js";
import { holderLine } from "./journal/lock.js";
import { inlineOrStored } from "./journal/values.js";
import type { LoadedNode } from "./model.js";

export interface Decision {
  state: InvocationState;
  output?: unknown;
  failure?: Failure;
}

export async function invoke(request: InvocationRequest, engine: Engine): Promise<InvocationOutcome> {
  throwIfStopping(engine.stop);
  // The attempts so far decide whether another follows (see journal/attempts.ts), as they do for the run model.
  const history: EndedAttempt[] = [...(request.prior?.history ?? [])];
  const open = request.prior?.open;
  if (open) {
    const outcome = await continueOpen(request, open, engine);
    history.push(outcome);
    if (nextAttempt(history, request.attempts).done) return outcome;
  }
  return attemptsAfter(request, history, request.prior?.recorded ?? 0, engine);
}

/** A team attempt a resume found open continues in place: its finished members stand. */
function continueOpen(request: InvocationRequest, open: NonNullable<PriorAttempts["open"]>, engine: Engine): Promise<InvocationOutcome> {
  const started = open.attempt.started;
  engine.log(`continue ${request.path} (${request.node.definition.id}, attempt ${started.entry.attempt})`);
  const work = join(engine.run.dir, started.entry.work!);
  return driveAttempt(request, { attempt: started.entry.attempt, work, started: started.digest, resume: { model: open.model, team: open.team } }, engine);
}

/** New attempts, numbered after the `recorded` ones, until `nextAttempt` says the invocation is over. */
async function attemptsAfter(request: InvocationRequest, history: EndedAttempt[], recorded: number, engine: Engine): Promise<InvocationOutcome> {
  if (nextAttempt(history, request.attempts).done) throw new Error(`${request.path} is over: its recorded attempts leave none to run`);
  const check = request.node.validator.check(request.node.inputSchema, request.input);
  if (!check.ok) return refuse(request, recorded + 1, failures.inputInvalid(`input does not satisfy the input schema: ${check.errors.join("; ")}`), engine);
  const references = contentReferences(request.input);
  if (!references.ok) return refuse(request, recorded + 1, failures.inputInvalid(`the input has a malformed reference: ${references.problem}`), engine);
  for (;;) {
    throwIfStopping(engine.stop);
    const attempt = ++recorded;
    // Content handed in by reference is checked before every attempt: a node never receives content that changed.
    const verified = verifyReferences(references.value, engine.run.store);
    if (!verified.ok) return refuse(request, attempt, failures.referenceMismatch(verified.problem), engine);
    const outcome = await runAttempt(request, attempt, references.value, engine);
    history.push(outcome);
    if (nextAttempt(history, request.attempts).done) return outcome;
    engine.log(`retry ${request.path} (${outcome.failure!.class})`);
  }
}

async function runAttempt(request: InvocationRequest, attempt: number, references: FoundReference[], engine: Engine): Promise<InvocationOutcome> {
  const work = engine.run.workDir(request.path, attempt);
  // Which process runs the attempt, beside the process group its program will record: a later command can tell whether it is still at work.
  writeFileSync(join(work, "holder"), holderLine());
  const started = begin(request, attempt, work, engine);
  writeProtocolFiles(work, request, attempt, materializeInputs(references, work, engine.run.store), engine);
  engine.log(`run   ${request.path} (${request.node.definition.id}, attempt ${attempt})`);
  return driveAttempt(request, { attempt, work, started }, engine);
}

/** Runs a started attempt through its driver and records how it ended. */
async function driveAttempt(request: InvocationRequest, at: Pick<Attempt, "attempt" | "work" | "started" | "resume">, engine: Engine): Promise<InvocationOutcome> {
  const { attempt, work, started } = at;
  if (!request.node.team) engine.running.set(started, { path: request.path, attempt, work });
  const report = await adapterFor(request.node.definition.driver.kind).run({ node: request.node, path: request.path, input: request.input, ...at }, engine);
  // A report that arrives after the run was stopped is not recorded: the stop is the last word.
  throwIfStopping(engine.stop);
  engine.running.delete(started);
  const ingested = ingestAttempt(work, engine.run.store);
  const resolve = (output: unknown) => resolveOutputReferences(output, ingested, engine.run.store);
  const outcome = endAttempt(request.path, attempt, started, withIngest(decide(report, request.node, resolve), ingested, report.evidence), report.evidence, ingested, engine);
  return report.cause && outcome.state === "failed" ? { ...outcome, cause: report.cause } : outcome;
}

/** The key a service can use to recognise a repeat of the same work: same firing, path and node definition, any attempt. */
export function idempotencyKey(firing: string | null, path: string, node: string): string {
  return digestOfJson({ format: "pelagus-idempotency/1", firing, path, node });
}

/** Commits `invocation_started`; returns its digest, the attempt's token. */
function begin(request: InvocationRequest, attempt: number, work: string | null, engine: Engine): string {
  const node = engine.identity.digestOf(request.node);
  return engine.run.append({
    kind: "invocation_started",
    at: now(),
    path: request.path,
    attempt,
    node,
    firing: request.firing,
    parent: request.parent,
    idempotency_key: idempotencyKey(request.firing, request.path, node),
    work: work === null ? null : engine.run.relative(work),
    ...inlineOrStored("input", request.input, engine.run.store),
    ...request.asked,
  }).digest;
}

/** `invocation.json`, and `input.json` for programs that read only the input. `inputs` maps each reference's JSON pointer to its file. */
function writeProtocolFiles(work: string, request: InvocationRequest, attempt: number, inputs: Record<string, string>, engine: Engine): void {
  const wallSeconds = request.node.definition.runtime?.resources?.wall_seconds;
  const node = engine.identity.digestOf(request.node);
  const invocation = {
    input: request.input,
    inputs,
    identity: { run: engine.run.id, path: request.path, attempt, ...(request.firing ? { firing: request.firing } : {}) },
    idempotency_key: idempotencyKey(request.firing, request.path, node),
    ...(wallSeconds !== undefined ? { deadline: new Date(Date.now() + wallSeconds * 1000).toISOString() } : {}),
  };
  writeFileSync(join(work, "invocation.json"), JSON.stringify(invocation, null, 2) + "\n");
  writeFileSync(join(work, "input.json"), JSON.stringify(request.input, null, 2) + "\n");
}

/** An attempt refused before anything ran (an input the node cannot take, or content that changed): one started and one ended entry. */
function refuse(request: InvocationRequest, attempt: number, failure: Failure, engine: Engine): InvocationOutcome {
  const started = begin(request, attempt, null, engine);
  return endAttempt(request.path, attempt, started, { state: "refused", failure }, { notes: [] }, { files: null, logs: { stdout: null, stderr: null } }, engine);
}

/** A `files/` directory that could not be stored makes a successful attempt's output invalid; a failure keeps its own cause. */
function withIngest(decision: Decision, ingested: Ingested, evidence: Evidence): Decision {
  if (!ingested.problem) return decision;
  if (decision.state === "succeeded") return { state: "failed", failure: failures.outputInvalid(ingested.problem) };
  evidence.notes.push(`files/ was not stored: ${ingested.problem}`);
  return decision;
}

type ResolveReferences = (output: unknown) => Checked<unknown>;

const AS_IS: ResolveReferences = (output) => ({ ok: true, value: output });

/**
 * The final state of one attempt, from the adapter's report and the node's
 * output schema. `references` turns the output's file requests into content
 * references and checks the references it passes on; the schema then checks
 * the output as it will be recorded and handed on. Whatever is decided can be
 * recorded: a value with no canonical form fails here, never later while the
 * entry is written.
 */
export function decide(report: DriverReport, node: Pick<LoadedNode, "outputSchema" | "validator">, references: ResolveReferences = AS_IS): Decision {
  if (report.failure) return { state: "failed", failure: report.failure };
  const form = node.validator.check(InvocationResult, report.result);
  if (!form.ok) return { state: "failed", failure: failures.driverError(`the result does not have the result form: ${form.errors.join("; ")}${ownMessage(report.result)}`) };
  const result = report.result as InvocationResult;
  if (result.state === "failed" && Object.hasOwn(ENGINE_CLASSES, result.failure.class)) {
    return { state: "failed", failure: failures.driverError(`failure class '${result.failure.class}' ${ENGINE_CLASSES[result.failure.class]}${ownMessage(result)}`) };
  }
  if (result.state === "failed") return recordable({ state: "failed", failure: result.failure });
  const resolved = references(result.output);
  if (!resolved.ok) return { state: "failed", failure: failures.outputInvalid(`the output has a reference that cannot be used: ${resolved.problem}`) };
  const check = node.validator.check(node.outputSchema, resolved.value);
  if (!check.ok) return { state: "failed", failure: failures.outputInvalid(`output does not satisfy the output schema: ${check.errors.join("; ")}`) };
  return recordable({ state: "succeeded", output: resolved.value });
}

/** A decision whose output or node-reported failure has no canonical form becomes a failure that says so. */
function recordable(decision: Decision): Decision {
  try {
    canonicalJson(decision.state === "succeeded" ? decision.output : decision.failure);
    return decision;
  } catch (err) {
    if (!(err instanceof EncodingError)) throw err;
    if (decision.state === "succeeded") return { state: "failed", failure: failures.outputInvalid(`the output cannot be recorded: ${err.message}`) };
    return { state: "failed", failure: failures.driverError(`the node's failure cannot be recorded: ${err.message}`) };
  }
}

/** The node's own failure message, when a result that cannot be used still carries one. */
function ownMessage(result: unknown): string {
  const message = (result as { failure?: { message?: unknown } } | undefined)?.failure?.message;
  return typeof message === "string" ? `; the node's message: ${message}` : "";
}

/** Commits the `invocation_ended` of attempt `attempt` at `path` (also how a run driven from outside ends its root) and returns the outcome it records. */
export function endAttempt(path: string, attempt: number, started: string, decision: Decision, evidence: Evidence, ingested: Pick<Ingested, "files" | "logs">, engine: Engine): InvocationOutcome {
  const record = engine.run.append({
    kind: "invocation_ended",
    at: now(),
    path,
    attempt,
    started,
    state: decision.state,
    ...(decision.state === "succeeded" ? inlineOrStored("output", decision.output, engine.run.store) : {}),
    ...(decision.failure ? { failure: decision.failure } : {}),
    evidence,
    files: ingested.files,
    logs: ingested.logs,
  }).digest;
  engine.log(attemptLine(path, decision));
  return { ...decision, record };
}

/** How an attempt's end is said in one line: `ok    <path>`, `FAIL  <path>: <class>: <message>`, `REF   ...`. */
export function attemptLine(path: string, ended: Pick<Decision, "state" | "failure">): string {
  const status = ended.state === "succeeded" ? "ok   " : ended.state === "refused" ? "REF  " : "FAIL ";
  return `${status} ${path}${ended.failure ? `: ${ended.failure.class}: ${ended.failure.message}` : ""}`;
}
