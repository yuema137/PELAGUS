/**
 * `pelagus verify <run>`: checks a run offline, from its journal and its
 * content store, without running anything.
 *
 * - The journal reads: every line chains to the one before and re-encodes to
 *   its own bytes (the reader's rules).
 * - Every object an entry names exists and still has its digest's content:
 *   definition documents (and the documents they name), stored values,
 *   attachments, logs and every file of a stored tree.
 * - Each firing recomputes (see `recompute.ts`): its id from its tails, its
 *   stages from its items, its hyperedge document and its recorded program
 *   outputs; and each item that cites an entry is what that entry recorded
 *   (see `items.ts`).
 * - Each attempt's input is what the firing it cites delivered to it (with
 *   the fields a caller set replaced), its idempotency key follows from its
 *   own firing, path and node digest, and each output satisfies its node's
 *   output schema.
 * - A run driven from outside: its own rules (see `outside.ts`).
 *
 * A finding is something that does not hold. Information is worth knowing
 * and is not a finding: the run never started or did not reach its end, a
 * final line was cut short (or is being written), a definition change was
 * accepted.
 */
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { InvocationEnded, InvocationStarted } from "@pelagus/spec";
import { ContentStore, StoreError } from "../content/store.js";
import type { TreeManifest } from "../content/tree.js";
import { idempotencyKey } from "../invoke.js";
import { lockState } from "../journal/lock.js";
import { definitionPath, interpret, isKind, type Line, notStarted, type RunModel } from "../journal/model.js";
import { type BadFinalLine, JournalError, type JournalLine, type JournalRead, readJournal } from "../journal/reader.js";
import { createValidator, type SchemaValidator } from "../validate.js";
import { withFieldsSet } from "../values.js";
import { checkItems } from "./items.js";
import { checkKeys, checkOutsideEntry } from "./outside.js";
import { recomputeFiring, type Report } from "./recompute.js";

export type Verification = Report;

/** Verifies the run in `runDir`. A missing journal is an error (there is nothing to verify); everything else is reported. */
export async function verifyRun(runDir: string): Promise<Verification> {
  const report: Verification = { findings: [], information: [] };
  const validator = createValidator();
  const lock = lockState(runDir);
  const driving = lock === "held";
  const read = readOrReport(join(runDir, "journal.jsonl"), validator, driving, report);
  if (!read) return report;
  const never = notStarted(read, driving);
  if (never) {
    report.information.push(never);
    return report;
  }
  const store = new ContentStore(runDir);
  let model: RunModel;
  try {
    model = interpret(read, store, driving, lock === "stale");
  } catch (err) {
    if (!(err instanceof JournalError || err instanceof StoreError)) throw err;
    report.findings.push(err.message);
    return report;
  }
  if (model.state !== "succeeded" && model.state !== "failed") report.information.push(`the run is ${model.state}: it has no run_ended entry, and ${model.open.length} attempt(s) have not ended`);
  checkObjects(model, store, report);
  checkDefinitions(model, store, report);
  const outside = model.runStarted.lock.compared.schedule === "outside";
  for (const line of model.read.lines) {
    await checkEntry(line, model, validator, report);
    if (outside) checkOutsideEntry(line, model, validator, report);
  }
  if (outside) checkKeys(model, report);
  return report;
}

function readOrReport(file: string, validator: SchemaValidator, driving: boolean, report: Verification): JournalRead | undefined {
  try {
    const read = readJournal(file, validator);
    if (read.finalLine) reportFinalLine(read.finalLine, driving, report);
    return read;
  } catch (err) {
    if (!(err instanceof JournalError) || err.message.startsWith("no journal:")) throw err;
    report.findings.push(err.message);
    return undefined;
  }
}

/**
 * A cut final line is what a crash during an append leaves, and a writer may
 * be in the middle of one: information. A complete final line that is not a
 * valid entry is damage, unless an engine holds the run and may be writing it.
 */
function reportFinalLine(bad: BadFinalLine, driving: boolean, report: Verification): void {
  const what = `journal.jsonl line ${bad.line} is ${bad.shape === "cut" ? "cut short" : "not a valid entry"} (${bad.why})`;
  if (bad.shape === "invalid" && !driving) report.findings.push(`${what}, and no engine holds the run to be writing it`);
  else report.information.push(`${what}; it is not verified`);
}

/** Every object a journal entry cites, and every file of a cited tree, exists and rehashes; each is reported once. */
function checkObjects(model: RunModel, store: ContentStore, report: Verification): void {
  const seen = new Set<string>();
  const check = (digest: string, place: string): boolean => {
    if (seen.has(digest)) return false;
    seen.add(digest);
    const problem = objectProblem(digest, store);
    if (problem) report.findings.push(`${place}: ${problem}`);
    return problem === undefined;
  };
  const objects = model.read.lines.flatMap((line) => model.citations.cites(line.digest).filter((c) => !model.entry(c.to)).map((c) => ({ line, citation: c })));
  for (const { line, citation } of objects) {
    const place = `journal.jsonl line ${line.line} ${citation.field}`;
    if (check(citation.to, place) && citation.tree) for (const file of treeFiles(citation.to, store)) check(file, `${place} (a file of that tree)`);
  }
}

/** The digests of the files of a stored tree. */
function treeFiles(manifest: string, store: ContentStore): string[] {
  return Object.values((store.readJson(manifest) as TreeManifest).entries).flatMap((e) => (e.type === "file" ? [e.digest] : []));
}

function objectProblem(digest: string, store: ContentStore): string | undefined {
  const found = store.verify(digest);
  if (found.state === "missing") return `object ${digest} is missing from the store`;
  if (found.state === "changed") return `object ${digest} has changed: its content now has digest ${found.actual}`;
  return undefined;
}

/** The definition documents the run started under, and every document they name, exist and rehash. */
function checkDefinitions(model: RunModel, store: ContentStore, report: Verification): void {
  const seen = new Set<string>();
  const pending = [...Object.values(model.runStarted.definitions.nodes), ...Object.values(model.runStarted.definitions.hyperedges), ...Object.values(model.runStarted.definitions.teams)];
  for (let digest = pending.pop(); digest !== undefined; digest = pending.pop()) {
    if (seen.has(digest)) continue;
    seen.add(digest);
    const problem = objectProblem(digest, store);
    if (problem) report.findings.push(`definition document: ${problem}`);
    else pending.push(...documentsNamed(store.readJson(digest)));
  }
}

/** The documents a definition document names by digest (sources are files of the team, not stored, and are not followed). */
function documentsNamed(document: unknown): string[] {
  const d = document as Record<string, unknown> & { format?: string };
  switch (d.format) {
    case "pelagus-interface/1":
      return [d.input as string, d.output as string];
    case "pelagus-node/1":
      return [d.interface as string, d.implementation as string];
    case "pelagus-team-node/1":
      return [d.structure as string, d.implementations as string];
    case "pelagus-structure/1":
      return [d.interface as string, ...Object.values(d.nodes as Record<string, { structure: string }>).map((n) => n.structure), ...Object.values(d.hyperedges as Record<string, string>)];
    case "pelagus-implementations/1":
      return Object.values(d.implementations as Record<string, string>);
    case "pelagus-hyperedge/1":
      return [...(d.accepts as string[]), ...Object.values(d.heads as Record<string, string>)];
    case "pelagus-team-own/1":
      return [d.interface as string];
    default:
      return [];
  }
}

async function checkEntry(line: JournalLine, model: RunModel, validator: SchemaValidator, report: Verification): Promise<void> {
  if (isKind(line, "invocation_started")) checkStarted(line, model, report);
  else if (isKind(line, "invocation_ended")) checkOutput(line, model, validator, report);
  else if (isKind(line, "firing")) {
    await recomputeFiring(line, model, validator, report);
    checkItems(line, model, report);
  } else if (isKind(line, "control")) {
    for (const [path, change] of Object.entries(line.entry.accepted)) report.information.push(`journal.jsonl line ${line.line}: the change of ${path} from ${change.old} to ${change.new} was accepted (${change.note})`);
  }
}

/**
 * The key follows from the entry's own firing, path and node digest; the
 * input is what the cited firing delivered to this head, with the fields a
 * caller set on it (`set`) replaced.
 */
function checkStarted(line: Line<InvocationStarted>, model: RunModel, report: Verification): void {
  const entry = line.entry;
  const at = `journal.jsonl line ${line.line}: attempt ${entry.attempt} of ${entry.path}`;
  if (idempotencyKey(entry.firing, entry.path, entry.node) !== entry.idempotency_key) report.findings.push(`${at}: its idempotency key does not follow from its firing, path and node`);
  if (entry.firing === null) return;
  const firing = model.firings.find((f) => f.entry.id === entry.firing);
  const head = definitionPath(entry.path.slice(entry.path.lastIndexOf("/") + 1));
  const delivery = firing?.entry.deliveries.find((d) => d.head === head && d.status === "delivered");
  if (!delivery) return void report.findings.push(`${at}: no committed firing ${entry.firing} delivered to it`);
  const given = withFieldsSet(model.value(delivery, "value"), entry.set ?? {});
  const what = entry.set ? `what firing line ${firing!.line} delivered to ${head}, with the fields set replaced` : `what firing line ${firing!.line} delivered to ${head}`;
  if (!given.ok || !isDeepStrictEqual(given.value, model.value(entry, "input"))) report.findings.push(`${at}: its input is not ${what}`);
}

/** A succeeded attempt's output satisfies the output schema of the node definition it ran under. */
function checkOutput(line: Line<InvocationEnded>, model: RunModel, validator: SchemaValidator, report: Verification): void {
  if (line.entry.state !== "succeeded") return;
  const started = model.attempts.get(line.entry.started)?.started.entry;
  const schema = started && outputSchema(started.node, model);
  if (!schema) return;
  const check = validator.check(schema, model.value(line.entry, "output"));
  if (!check.ok) report.findings.push(`journal.jsonl line ${line.line}: the output of ${line.entry.path} does not satisfy its node's output schema: ${check.errors.join("; ")}`);
}

/** The output schema of a node definition: through its interface, or for a team through its structure's interface. */
function outputSchema(node: string, model: RunModel): object | undefined {
  const document = model.object(node) as { interface?: string; structure?: string };
  const iface = document.interface ?? (document.structure ? (model.object(document.structure) as { interface: string }).interface : undefined);
  return iface ? (model.object((model.object(iface) as { output: string }).output) as object) : undefined;
}
