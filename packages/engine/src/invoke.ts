/**
 * Invoking a node instance: one input, attempts up to the instance's budget,
 * one record per attempt. Whatever the driver, the engine decides each
 * attempt's state here, from the adapter's report and the output schema; a
 * driver's claim of success is never taken without that check.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Failure, InvocationResult, type InvocationRecord, type InvocationState } from "@pelagus/spec";
import type { DriverReport, Engine, InvocationOutcome, InvocationRequest } from "./drivers/adapter.js";
import { adapterFor } from "./drivers/index.js";
import { failures } from "./failures.js";
import { throwIfStopping } from "./interrupt.js";
import type { LoadedNode } from "./model.js";

interface Decision {
  state: InvocationState;
  output?: unknown;
  failure?: Failure;
}

export async function invoke(request: InvocationRequest, engine: Engine): Promise<InvocationOutcome> {
  throwIfStopping(engine.stop);
  const check = request.node.validator.check(request.node.inputSchema, request.input);
  if (!check.ok) {
    const decision = { state: "refused" as const, failure: failures.inputInvalid(`input does not satisfy the input schema: ${check.errors.join("; ")}`) };
    const slot = engine.store.reserveRecord("invocation", request.path);
    return recordAttempt(request, 1, slot, decision, { notes: [] }, undefined, new Date(), engine);
  }
  let counted = 0;
  let uncounted = 0;
  for (let attempt = 1; ; attempt++) {
    throwIfStopping(engine.stop);
    const outcome = await runAttempt(request, attempt, engine);
    if (outcome.state !== "failed") return outcome;
    const failure = outcome.failure!;
    if (failure.counts_as_attempt) counted++;
    else uncounted++;
    // A failure that does not count uses no attempt, but at most `attempts` of
    // them are retried, so a node cannot make the engine retry forever.
    if (!failure.retryable || counted >= request.attempts || uncounted > request.attempts) return outcome;
    engine.log(`retry ${request.path} (${failure.class})`);
  }
}

async function runAttempt(request: InvocationRequest, attempt: number, engine: Engine): Promise<InvocationOutcome> {
  const startedAt = new Date();
  const slot = engine.store.reserveRecord("invocation", request.path);
  const work = engine.store.workDir(request.path, attempt);
  writeProtocolFiles(work, request, attempt, engine.store.id);
  engine.log(`run   ${request.path} (${request.node.definition.id}, attempt ${attempt})`);
  const report = await adapterFor(request.node.definition.driver.kind).run(
    { node: request.node, path: request.path, attempt, input: request.input, work },
    engine,
  );
  // A report that arrives after the run was stopped is not recorded: the stop is the last word.
  throwIfStopping(engine.stop);
  const outcome = recordAttempt(request, attempt, slot, decide(report, request.node), report.evidence, work, startedAt, engine);
  return report.cause && outcome.state === "failed" ? { ...outcome, cause: report.cause } : outcome;
}

function writeProtocolFiles(work: string, request: InvocationRequest, attempt: number, run: string): void {
  mkdirSync(join(work, "files"), { recursive: true });
  const wallSeconds = request.node.definition.runtime?.resources?.wall_seconds;
  const invocation = {
    input: request.input,
    identity: { run, path: request.path, attempt, ...(request.firing ? { firing: request.firing } : {}) },
    ...(wallSeconds !== undefined ? { deadline: new Date(Date.now() + wallSeconds * 1000).toISOString() } : {}),
  };
  writeFileSync(join(work, "invocation.json"), JSON.stringify(invocation, null, 2) + "\n");
  writeFileSync(join(work, "input.json"), JSON.stringify(request.input, null, 2) + "\n");
}

/** The final state of one attempt, from the adapter's report and the node's output schema. */
export function decide(report: DriverReport, node: Pick<LoadedNode, "outputSchema" | "validator">): Decision {
  if (report.failure) return { state: "failed", failure: report.failure };
  const form = node.validator.check(InvocationResult, report.result);
  if (!form.ok) return { state: "failed", failure: failures.driverError(`the result does not have the result form: ${form.errors.join("; ")}${ownMessage(report.result)}`) };
  const result = report.result as InvocationResult;
  if (result.state === "failed" && result.failure.class === "halt") {
    return { state: "failed", failure: failures.driverError(`failure class 'halt' is reserved and not supported yet${ownMessage(result)}`) };
  }
  if (result.state === "failed") return { state: "failed", failure: result.failure };
  const check = node.validator.check(node.outputSchema, result.output);
  if (!check.ok) return { state: "failed", failure: failures.outputInvalid(`output does not satisfy the output schema: ${check.errors.join("; ")}`) };
  return { state: "succeeded", output: result.output };
}

/** The node's own failure message, when a result that cannot be used still carries one. */
function ownMessage(result: unknown): string {
  const message = (result as { failure?: { message?: unknown } } | undefined)?.failure?.message;
  return typeof message === "string" ? `; the node's message: ${message}` : "";
}

function recordAttempt(
  request: InvocationRequest,
  attempt: number,
  slot: { id: string; dir: string },
  decision: Decision,
  evidence: DriverReport["evidence"],
  work: string | undefined,
  startedAt: Date,
  engine: Engine,
): InvocationOutcome {
  const { id, dir } = slot;
  const record: InvocationRecord = {
    kind: "invocation",
    id,
    run: engine.store.id,
    path: request.path,
    node: request.node.definition.id,
    manifest: request.node.path,
    attempt,
    ...(request.firing ? { firing: request.firing } : {}),
    input: request.input,
    ...decision,
    evidence,
    files: work ? engine.store.attachFiles(dir, join(work, "files")) : [],
    startedAt: startedAt.toISOString(),
    endedAt: new Date().toISOString(),
  };
  engine.store.writeRecord(dir, record);
  const status = decision.state === "succeeded" ? "ok   " : decision.state === "refused" ? "REF  " : "FAIL ";
  engine.log(`${status} ${request.path} -> ${id}${decision.failure ? `: ${decision.failure.class}: ${decision.failure.message}` : ""}`);
  return { ...decision, record: id };
}
