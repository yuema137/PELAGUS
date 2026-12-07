/**
 * Running a team: leaf nodes run their program, non-leaf nodes run their
 * workflow, and every hand-off through a contract passes the compatibility
 * layer before the decision layer.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ArtifactRecord, Contract, NonLeafNode, RejectPolicy, RunRecord } from "@pelagus/spec";
import { ConfigError, ExecutionError, RejectedError } from "./errors.js";
import { loadNode, type LoadedNode } from "./load.js";
import { summaryLine, runCommand } from "./process.js";
import { RunStore } from "./store.js";
import { validate } from "./validate.js";

export interface RunOptions {
  /** Directory that receives one sub-directory per run. */
  runsDir: string;
  /** Receives one line per event; defaults to no output. */
  log?: (line: string) => void;
}

export interface RunResult {
  run: RunRecord;
  /** Directory of this run. */
  dir: string;
  /** The accepted output artifact, when the run succeeded. */
  output?: ArtifactRecord;
}

/** Runs the node in `manifestPath` on `input` and records everything under `options.runsDir`. */
export function runTeam(manifestPath: string, input: unknown, options: RunOptions): RunResult {
  const node = loadNode(manifestPath);
  const store = new RunStore(options.runsDir);
  const runner = new Runner(store, options.log ?? (() => {}));
  const run: RunRecord = {
    id: store.id,
    node: node.manifest.id,
    manifest: node.path,
    status: "running",
    startedAt: new Date().toISOString(),
  };
  store.writeRun(run);
  try {
    const path = node.manifest.id;
    const inputArtifact = runner.recordInput(node, input, path, node.manifest.id, []);
    const output = runner.runNode(node, inputArtifact, path, 1);
    if (output.status !== "accepted") {
      throw new RejectedError(`${path}: output rejected`, output.id, output.reasons);
    }
    Object.assign(run, { status: "succeeded", endedAt: new Date().toISOString(), output: output.id });
    store.writeRun(run);
    return { run, dir: store.dir, output };
  } catch (err) {
    Object.assign(run, { status: "failed", endedAt: new Date().toISOString(), error: describe(err) });
    store.writeRun(run);
    // A configuration error found mid-run (e.g. in a nested manifest) is a setup problem, not a run outcome.
    if (err instanceof ConfigError) throw err;
    return { run, dir: store.dir };
  }
}

function describe(err: unknown): string {
  if (err instanceof RejectedError) return `${err.message}: ${err.reasons.join("; ")} (artifact ${err.artifact})`;
  return err instanceof Error ? err.message : String(err);
}

/** State kept for each workflow step so that a rejected output can be produced again. */
interface StepState {
  node: LoadedNode;
  input: ArtifactRecord;
  path: string;
  attempt: number;
}

class Runner {
  constructor(
    private readonly store: RunStore,
    private readonly log: (line: string) => void,
  ) {}

  /** Validates input for `node` and records it. A rejected input stops the run. */
  recordInput(node: LoadedNode, data: unknown, path: string, producer: string, parents: string[]): ArtifactRecord {
    const check = validate(node.inputSchema, data);
    const artifact = this.store.addArtifact({
      role: "input",
      status: check.ok ? "accepted" : "rejected",
      reasons: check.errors,
      producer: { node: producer, step: path, attempt: 1 },
      parents,
      data,
    });
    if (!check.ok) {
      throw new RejectedError(`${path}: input does not match ${node.manifest.id}'s input schema`, artifact.id, check.errors);
    }
    return artifact;
  }

  runNode(node: LoadedNode, input: ArtifactRecord, path: string, attempt: number): ArtifactRecord {
    return node.manifest.kind === "leaf" ? this.runLeaf(node, input, path, attempt) : this.runNonLeaf(node, input, path);
  }

  private runLeaf(node: LoadedNode, input: ArtifactRecord, path: string, attempt: number): ArtifactRecord {
    if (node.manifest.kind !== "leaf") throw new Error("unreachable");
    this.log(`run   ${path} (${node.manifest.id}, attempt ${attempt})`);
    const work = this.store.workDir(path, attempt);
    const inputFile = join(work, "input.json");
    const outputFile = join(work, "output.json");
    writeFileSync(inputFile, JSON.stringify(input.data, null, 2) + "\n");

    const res = runCommand(
      node.manifest.command,
      node.dir,
      { PELAGUS_INPUT: inputFile, PELAGUS_OUTPUT: outputFile, PELAGUS_FILES: join(work, "files"), PELAGUS_WORK: work },
      work,
    );
    if (res.error || res.code !== 0) {
      throw new ExecutionError(`${path}: ${node.manifest.id} failed: ${res.error?.message ?? summaryLine(res)} (logs in ${work})`);
    }

    let data: unknown = null;
    let reasons: string[];
    try {
      data = JSON.parse(readFileSync(outputFile, "utf8"));
      reasons = validate(node.outputSchema, data).errors;
    } catch (err) {
      reasons = [`no readable output.json: ${(err as Error).message}`];
    }
    const artifact = this.store.addArtifact({
      role: "output",
      status: reasons.length === 0 ? "accepted" : "rejected",
      reasons,
      producer: { node: node.manifest.id, step: path, attempt },
      parents: [input.id],
      data,
      filesFrom: join(work, "files"),
    });
    this.log(`${artifact.status === "accepted" ? "ok   " : "REJ  "} ${path} -> ${artifact.id}${reasons.length ? `: ${reasons.join("; ")}` : ""}`);
    return artifact;
  }

  private runNonLeaf(node: LoadedNode, input: ArtifactRecord, path: string): ArtifactRecord {
    const m = node.manifest as NonLeafNode;
    const policy: RejectPolicy = m.onReject ?? { action: "fail" };
    const states = new Map<string, StepState>();
    const outputs = new Map<string, ArtifactRecord | null>();

    for (const step of m.workflow.steps) {
      const child = loadNode(resolve(node.dir, m.nodes[step.call]!));
      const childPath = `${path}/${step.id}`;
      let childInput: ArtifactRecord;
      if ("contract" in step.input) {
        const name = step.input.contract;
        childInput = this.runContract(name, m.contracts![name]!, child, `${path}/${name}`, node, policy, states, outputs);
      } else {
        const data = { ...(input.data as object), ...(step.input.set ?? {}) };
        childInput = this.recordInput(child, data, childPath, m.id, [input.id]);
      }
      const state: StepState = { node: child, input: childInput, path: childPath, attempt: 0 };
      states.set(step.id, state);
      outputs.set(step.id, this.produce(state, policy));
    }

    const last = outputs.get(m.workflow.output);
    if (!last) {
      throw new RejectedError(`${path}: workflow output step '${m.workflow.output}' was dropped`, input.id, []);
    }
    const check = validate(node.outputSchema, last.data);
    return this.store.addArtifact({
      role: "output",
      status: check.ok ? "accepted" : "rejected",
      reasons: check.errors,
      producer: { node: m.id, step: path, attempt: 1 },
      parents: [last.id],
      data: last.data,
    });
  }

  /**
   * Runs a step until its output is accepted by the step node's own output schema,
   * applying the reject policy. Returns null when the policy drops the step.
   */
  private produce(state: StepState, policy: RejectPolicy): ArtifactRecord | null {
    for (;;) {
      state.attempt += 1;
      const out = this.runNode(state.node, state.input, state.path, state.attempt);
      if (out.status === "accepted") return out;
      if (!this.mayRetry(state, policy, out)) return null;
    }
  }

  /** Applies the reject policy to a rejected artifact: true to retry, false to drop; throws to fail. */
  private mayRetry(state: StepState, policy: RejectPolicy, rejected: ArtifactRecord): boolean {
    if (policy.action === "retry" && state.attempt <= (policy.maxRetries ?? 1)) {
      this.log(`retry ${state.path}`);
      return true;
    }
    if (policy.action === "drop") {
      this.log(`drop  ${state.path}`);
      return false;
    }
    throw new RejectedError(`${state.path}: output rejected`, rejected.id, rejected.reasons);
  }

  private runContract(
    name: string,
    contract: Contract,
    consumer: LoadedNode,
    path: string,
    owner: LoadedNode,
    policy: RejectPolicy,
    states: Map<string, StepState>,
    outputs: Map<string, ArtifactRecord | null>,
  ): ArtifactRecord {
    const target = targetSchema(contract, consumer, path);
    const accepted: ArtifactRecord[] = [];

    // Compatibility layer: each upstream output must fit what the consumer accepts.
    for (const from of contract.from) {
      let out = outputs.get(from) ?? null;
      while (out) {
        const reasons = [...validate(target, out.data).errors, ...this.runValidators(contract, owner, out)];
        if (reasons.length === 0) {
          accepted.push(out);
          break;
        }
        const rejected = this.store.addArtifact({
          role: "contract",
          status: "rejected",
          reasons,
          producer: { node: name, step: path, attempt: 1 },
          parents: [out.id],
          data: null,
        });
        this.log(`REJ   ${path} <- ${out.producer.step}: ${reasons.join("; ")}`);
        const state = states.get(from)!;
        out = this.mayRetry(state, policy, rejected) ? this.produce(state, policy) : null;
        outputs.set(from, out);
      }
    }
    if (accepted.length === 0) {
      throw new RejectedError(`${path}: no input was accepted`, "", []);
    }

    // Decision layer: only accepted inputs reach this point.
    const { data, chosen, note } = decide(contract, accepted, path);
    const artifact = this.store.addArtifact({
      role: "contract",
      status: "accepted",
      reasons: [],
      producer: { node: name, step: path, attempt: 1 },
      parents: accepted.map((a) => a.id),
      decision: { policy: contract.decision.policy, ...(chosen ? { chosen } : {}), note },
      data,
    });
    this.log(`ok    ${path} -> ${artifact.id}: ${note}`);
    return artifact;
  }

  private runValidators(contract: Contract, owner: LoadedNode, artifact: ArtifactRecord): string[] {
    const reasons: string[] = [];
    for (const v of contract.validators ?? []) {
      const record = join(this.store.artifactDir(artifact.id), "record.json");
      const res = runCommand(v.command, owner.dir, { PELAGUS_ARTIFACT: record });
      if (res.error) throw new ExecutionError(`validator ${v.id} could not run: ${res.error.message}`);
      if (res.code !== 0) reasons.push(`validator ${v.id}: ${summaryLine(res)}`);
    }
    return reasons;
  }
}

/** The schema each upstream output must satisfy to enter the contract. */
function targetSchema(contract: Contract, consumer: LoadedNode, path: string): object {
  if (contract.decision.policy !== "collect-all") return consumer.inputSchema;
  const items = (consumer.inputSchema as { properties?: { items?: { items?: object } } }).properties?.items?.items;
  if (!items) {
    throw new ConfigError(`${path}: collect-all needs the consumer's input schema to have an 'items' array with an item schema`);
  }
  return items;
}

function decide(contract: Contract, accepted: ArtifactRecord[], path: string): { data: unknown; chosen?: string; note: string } {
  const d = contract.decision;
  switch (d.policy) {
    case "pass-through": {
      if (accepted.length !== 1) {
        throw new RejectedError(`${path}: pass-through needs exactly one accepted input, got ${accepted.length}`, "", []);
      }
      const only = accepted[0]!;
      return { data: only.data, chosen: only.id, note: `passed on ${only.producer.step}` };
    }
    case "collect-all":
      return { data: { items: accepted.map((a) => a.data) }, note: `collected ${accepted.length} input(s)` };
    case "best-by": {
      const scored = accepted.map((a) => ({ a, v: getPath(a.data, d.field) }));
      const usable = scored.filter((s): s is { a: ArtifactRecord; v: number } => typeof s.v === "number");
      if (usable.length === 0) {
        throw new RejectedError(`${path}: no accepted input has a numeric '${d.field}'`, "", []);
      }
      const best = usable.reduce((x, y) => ((d.order === "max" ? y.v > x.v : y.v < x.v) ? y : x));
      const list = usable.map((s) => `${s.a.producer.step.split("/").pop()}=${s.v}`).join(", ");
      return { data: best.a.data, chosen: best.a.id, note: `kept ${best.a.producer.step} by ${d.order} ${d.field} (${list})` };
    }
  }
}

function getPath(data: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((v, k) => (v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined), data);
}
