/**
 * Hand-built journals for the tests of pages and trace, with real definition
 * documents in the store (schemas, interfaces, implementations, canonical
 * hyperedges, teams' own definitions), so pages can read labels, rules and
 * sources. The entries follow the shapes the engine writes. These build test
 * inputs; every expected text in the tests is written by hand.
 */
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CanonicalHyperedge, Failure, Label } from "@pelagus/spec";
import { ContentStore } from "../src/content/store.js";
import { JournalWriter, type Unplaced } from "../src/journal/writer.js";
import { createValidator } from "../src/validate.js";
import { tempDir } from "./fixtures.js";
import { AT, control, ended, failure, id, journalDir, runStarted, started } from "./journal-fixtures.js";

export const FIXTURE = join(import.meta.dirname, "fixtures/journal-v1");
export const RESUMED = (name: "crash" | "rerun" | "accept") => join(import.meta.dirname, "fixtures/resumed-v1", name);

/** A leaf node's documents; returns its node digest. */
export function leafNode(store: ContentStore, input: object, output: object, sources: Record<string, string> = {}): string {
  const iface = store.putJson({ format: "pelagus-interface/1", input: store.putJson(input).digest, output: store.putJson(output).digest }).digest;
  const driver = { kind: "program", command: ["python3", ...Object.keys(sources)], sources };
  const implementation = store.putJson({ format: "pelagus-implementation/1", driver, runtime: { where: "local", resources: {} }, extensions: {} }).digest;
  return store.putJson({ format: "pelagus-node/1", interface: iface, implementation }).digest;
}

/** A team node's documents and its own definition; returns both digests. */
export function teamNodeDocs(store: ContentStore, input: object, output: object, instances: Record<string, number>, hyperedges: string[]): { node: string; own: string } {
  const iface = store.putJson({ format: "pelagus-interface/1", input: store.putJson(input).digest, output: store.putJson(output).digest }).digest;
  const structure = store.putJson({ format: "pelagus-structure/1", interface: iface, nodes: {}, hyperedges: {}, schedule: { kind: "graph" } }).digest;
  const implementations = store.putJson({ format: "pelagus-implementations/1", implementations: {} }).digest;
  const node = store.putJson({ format: "pelagus-team-node/1", structure, implementations }).digest;
  const own = store.putJson({ format: "pelagus-team-own/1", interface: iface, schedule: { kind: "graph" }, instances: Object.fromEntries(Object.entries(instances).map(([k, a]) => [k, { attempts: a }])), hyperedges }).digest;
  return { node, own };
}

/** A canonical hyperedge from `from` to `to`, pass, all, single unless given. */
export function edge(idOf: string, from: string[], to: string[], stages: Partial<Pick<CanonicalHyperedge, "combine" | "select" | "distribute">> & { require?: CanonicalHyperedge["admit"]["require"] } = {}): CanonicalHyperedge {
  const end = (instance: string) => ({ instance, optional: false });
  return {
    id: idOf,
    from: from.map(end),
    to: to.map(end),
    when: { ready: "all" },
    admit: { accepts: "none", predicates: [], validators: [], require: stages.require ?? "all" },
    combine: stages.combine ?? { kind: "pass" },
    select: stages.select ?? { kind: "all" },
    distribute: stages.distribute ?? { kind: "single" },
  };
}

export function hyperedgeDoc(store: ContentStore, definition: CanonicalHyperedge): string {
  return store.putJson({ format: "pelagus-hyperedge/1", definition, accepts: [], heads: {} }).digest;
}

/** A closed object schema with the given number fields. */
export const fields = (...names: string[]) => ({ type: "object", required: names, properties: Object.fromEntries(names.map((n) => [n, { type: "number" }])), additionalProperties: false });

/** run_started with labels. */
function startedRun(definitions: { nodes: Record<string, string>; hyperedges: Record<string, string>; teams: Record<string, string>; labels: Record<string, Label> }): Unplaced {
  const entry = runStarted(definitions) as Unplaced & { definitions: { labels: Record<string, Label> } };
  entry.definitions.labels = definitions.labels;
  return entry;
}

/** A firing that delivered `value` whole from its items to `heads`, every item admitted. */
function delivered(fields: { n: number; path: string; parent: string; hyperedge: string; items: { instance: string; record: string; value: unknown }[]; heads: string[]; value: unknown }): Unplaced {
  return {
    kind: "firing",
    at: AT,
    started_at: AT,
    id: id(fields.n),
    path: fields.path,
    parent: fields.parent,
    hyperedge: fields.hyperedge,
    items: fields.items.map((item, index) => ({ index, instance: item.instance, optional: false, state: "succeeded", record: item.record, value: item.value })),
    admissions: fields.items.map((_, item) => ({ item, admission: "admissible", reasons: [] })),
    combine: { units: fields.items.map((item, i) => ({ sources: [i], value: item.value })) },
    selection: fields.items.map((_, i) => i),
    programs: [],
    deliveries: fields.heads.map((head) => ({ head, status: "delivered", value: fields.value })),
    outcome: "delivered",
  } as Unplaced;
}

/** (a) A nested team: outer runs prep, then the inner team, whose member work doubles prep's result. */
export function nested() {
  const j = journalDir();
  const s = j.store;
  const prep = leafNode(s, fields("x"), fields("y"));
  const work = leafNode(s, fields("y"), fields("z"));
  const inner = teamNodeDocs(s, fields("y"), fields("z"), { work: 1 }, ["in", "out"]);
  const outer = teamNodeDocs(s, fields("x"), fields("z"), { prep: 1, inner: 1 }, ["to-prep", "to-inner", "back"]);
  const h = {
    "outer/to-prep": hyperedgeDoc(s, edge("to-prep", ["input"], ["prep"])),
    "outer/to-inner": hyperedgeDoc(s, edge("to-inner", ["prep"], ["inner"])),
    "outer/back": hyperedgeDoc(s, edge("back", ["inner"], ["output"])),
    "outer/inner/in": hyperedgeDoc(s, edge("in", ["input"], ["work"])),
    "outer/inner/out": hyperedgeDoc(s, edge("out", ["work"], ["output"])),
  };
  const labels: Record<string, Label> = {
    outer: { id: "outer", description: "Prepare a value, then double it in an inner team." },
    "outer/prep": { id: "prep", description: "Square the input." },
    "outer/inner": { id: "inner", description: "Double a value." },
    "outer/inner/work": { id: "work", description: "Double the input." },
  };
  const nodes = { outer: outer.node, "outer/prep": prep, "outer/inner": inner.node, "outer/inner/work": work };
  const l: string[] = [];
  const add = (e: Unplaced) => l.push(j.append(e));
  add(startedRun({ nodes, hyperedges: h, teams: { outer: outer.own, "outer/inner": inner.own }, labels })); // 1
  add(started({ path: "outer", node: outer.node, input: { x: 2 } })); // 2
  add(delivered({ n: 3, path: "outer/to-prep", parent: l[1]!, hyperedge: h["outer/to-prep"], items: [{ instance: "input", record: l[1]!, value: { x: 2 } }], heads: ["prep"], value: { x: 2 } })); // 3
  add(started({ path: "outer/prep", node: prep, parent: l[1]!, firing: id(3), input: { x: 2 } })); // 4
  add(ended({ path: "outer/prep", started: l[3]!, output: { y: 4 } })); // 5
  add(delivered({ n: 6, path: "outer/to-inner", parent: l[1]!, hyperedge: h["outer/to-inner"], items: [{ instance: "prep", record: l[4]!, value: { y: 4 } }], heads: ["inner"], value: { y: 4 } })); // 6
  add(started({ path: "outer/inner", node: inner.node, parent: l[1]!, firing: id(6), input: { y: 4 } })); // 7
  add(delivered({ n: 8, path: "outer/inner/in", parent: l[6]!, hyperedge: h["outer/inner/in"], items: [{ instance: "input", record: l[6]!, value: { y: 4 } }], heads: ["work"], value: { y: 4 } })); // 8
  add(started({ path: "outer/inner/work", node: work, parent: l[6]!, firing: id(8), input: { y: 4 } })); // 9
  add(ended({ path: "outer/inner/work", started: l[8]!, output: { z: 8 } })); // 10
  add(delivered({ n: 11, path: "outer/inner/out", parent: l[6]!, hyperedge: h["outer/inner/out"], items: [{ instance: "work", record: l[9]!, value: { z: 8 } }], heads: ["output"], value: { z: 8 } })); // 11
  add(ended({ path: "outer/inner", started: l[6]!, output: { z: 8 } })); // 12
  add(delivered({ n: 13, path: "outer/back", parent: l[1]!, hyperedge: h["outer/back"], items: [{ instance: "inner", record: l[11]!, value: { z: 8 } }], heads: ["output"], value: { z: 8 } })); // 13
  add(ended({ path: "outer", started: l[1]!, output: { z: 8 } })); // 14
  add({ kind: "run_ended", at: AT, state: "succeeded" }); // 15
  return { dir: j.dir, nodes: { prep, work }, hyperedges: h };
}

const boom = (): Failure => failure("driver_error", { message: "the program exited with code 1: boom" });

/** (b) A node retried three times: two failures with a stderr log, then success. */
export function retried() {
  const j = journalDir();
  const s = j.store;
  const flaky = leafNode(s, {}, { type: "object", properties: { ok: { type: "boolean" } } });
  const team = teamNodeDocs(s, {}, {}, { flaky: 3 }, ["in", "back"]);
  const h = { "retry/in": hyperedgeDoc(s, edge("in", ["input"], ["flaky"])), "retry/back": hyperedgeDoc(s, edge("back", ["flaky"], ["output"])) };
  const labels: Record<string, Label> = { retry: { id: "retry" }, "retry/flaky": { id: "flaky", description: "Fails twice, then succeeds." } };
  const log = s.putBytes(Buffer.from("boom\n")).digest;
  const l: string[] = [];
  const add = (e: Unplaced) => l.push(j.append(e));
  add(startedRun({ nodes: { retry: team.node, "retry/flaky": flaky }, hyperedges: h, teams: { retry: team.own }, labels })); // 1
  add(started({ path: "retry", node: team.node })); // 2
  add(delivered({ n: 3, path: "retry/in", parent: l[1]!, hyperedge: h["retry/in"], items: [{ instance: "input", record: l[1]!, value: {} }], heads: ["flaky"], value: {} })); // 3
  for (const attempt of [1, 2]) {
    add(started({ path: "retry/flaky", attempt, node: flaky, parent: l[1]!, firing: id(3) })); // 4, 6
    add({ ...ended({ path: "retry/flaky", attempt, started: l.at(-1)!, failure: boom() }), logs: { stdout: null, stderr: { $content: log, media_type: "text/plain", bytes: 5, name: "stderr.log" } } }); // 5, 7
  }
  add(started({ path: "retry/flaky", attempt: 3, node: flaky, parent: l[1]!, firing: id(3) })); // 8
  add(ended({ path: "retry/flaky", attempt: 3, started: l[7]!, output: { ok: true } })); // 9
  add(delivered({ n: 10, path: "retry/back", parent: l[1]!, hyperedge: h["retry/back"], items: [{ instance: "flaky", record: l[8]!, value: { ok: true } }], heads: ["output"], value: { ok: true } })); // 10
  add(ended({ path: "retry", started: l[1]!, output: { ok: true } })); // 11
  add({ kind: "run_ended", at: AT, state: "succeeded" }); // 12
  return { dir: j.dir };
}

/** A copy of the example's frozen journal cut after `lines` lines, with its whole store, and a writer that continues it. */
export function exampleCut(lines: number) {
  const dir = tempDir("pelagus-inspect-");
  cpSync(join(FIXTURE, "store"), join(dir, "store"), { recursive: true });
  const text = readFileSync(join(FIXTURE, "journal.jsonl"), "utf8").split("\n").slice(0, lines);
  writeFileSync(join(dir, "journal.jsonl"), text.map((t) => `${t}\n`).join(""));
  mkdirSync(join(dir, "work"), { recursive: true });
  return { dir, writer: () => JournalWriter.open(join(dir, "journal.jsonl"), createValidator()) };
}

/** The digest of the example's journal line `n` (the next line's prev). */
export function exampleDigest(n: number): string {
  const next = readFileSync(join(FIXTURE, "journal.jsonl"), "utf8").split("\n")[n]!;
  return (JSON.parse(next) as { prev: string }).prev;
}

/** (d) The example stopped by Ctrl-C while sim-b ran: lines 1 to 6, then sim-b's interrupted end. */
export function ctrlC(details: { interruption: "stopped" | "found_unfinished"; group: "gone" | "may_still_run" } = { interruption: "stopped", group: "gone" }) {
  const cut = exampleCut(6);
  const message = details.interruption === "stopped" ? "stopped by the engine: SIGINT" : "the engine stopped while this attempt was running; it may have run to completion. found";
  const interrupted: Failure = { class: "interrupted", blame: "infrastructure", retryable: true, counts_as_attempt: false, message, details };
  cut.writer().append({ ...ended({ path: "best-of-three/sim-b", started: exampleDigest(6), failure: interrupted }), at: "2026-12-17T00:22:35.500Z" });
  return cut;
}

/** (e) A hand-off that did not take place because a required source crashed, as a real engine writes it. */
export function pair() {
  const j = journalDir();
  const s = j.store;
  const leaf = leafNode(s, {}, fields("v"));
  const c = leafNode(s, { type: "object" }, fields("v"));
  const team = teamNodeDocs(s, {}, fields("v"), { a: 1, b: 1, c: 1 }, ["to-a", "to-b", "join", "back"]);
  const join2 = edge("join", ["a", "b"], ["c"], { combine: { kind: "map", fields: { left: { tail: 0 }, right: { tail: 1 } } } });
  const h = {
    "pair/to-a": hyperedgeDoc(s, edge("to-a", ["input"], ["a"])),
    "pair/to-b": hyperedgeDoc(s, edge("to-b", ["input"], ["b"])),
    "pair/join": hyperedgeDoc(s, join2),
    "pair/back": hyperedgeDoc(s, edge("back", ["c"], ["output"])),
  };
  const labels: Record<string, Label> = { pair: { id: "pair", description: "Join two results." }, "pair/a": { id: "a" }, "pair/b": { id: "b" }, "pair/c": { id: "c" } };
  const l: string[] = [];
  const add = (e: Unplaced) => l.push(j.append(e));
  add(startedRun({ nodes: { pair: team.node, "pair/a": leaf, "pair/b": leaf, "pair/c": c }, hyperedges: h, teams: { pair: team.own }, labels })); // 1
  add(started({ path: "pair", node: team.node })); // 2
  add(delivered({ n: 3, path: "pair/to-a", parent: l[1]!, hyperedge: h["pair/to-a"], items: [{ instance: "input", record: l[1]!, value: {} }], heads: ["a"], value: {} })); // 3
  add(started({ path: "pair/a", node: leaf, parent: l[1]!, firing: id(3) })); // 4
  add(ended({ path: "pair/a", started: l[3]!, failure: boom() })); // 5
  add(delivered({ n: 6, path: "pair/to-b", parent: l[1]!, hyperedge: h["pair/to-b"], items: [{ instance: "input", record: l[1]!, value: {} }], heads: ["b"], value: {} })); // 6
  add(started({ path: "pair/b", node: leaf, parent: l[1]!, firing: id(6) })); // 7
  add(ended({ path: "pair/b", started: l[6]!, output: { v: 1 } })); // 8
  const reason = "require all is not met: 1 of 2 required tails present (a failed)";
  const items = [
    { index: 0, instance: "a", optional: false, state: "failed", record: l[4]!, failure: boom() },
    { index: 1, instance: "b", optional: false, state: "succeeded", record: l[7]!, value: { v: 1 } },
  ];
  add({ kind: "firing", at: AT, started_at: AT, id: id(9), path: "pair/join", parent: l[1]!, hyperedge: h["pair/join"], items, admissions: [], programs: [], deliveries: [{ head: "c", status: "blocked", reason }], outcome: "not_fired", reason } as Unplaced); // 9
  const back = "require all is not met: 0 of 1 required tails present (c blocked)";
  add({ kind: "firing", at: AT, started_at: AT, id: id(10), path: "pair/back", parent: l[1]!, hyperedge: h["pair/back"], items: [{ index: 0, instance: "c", optional: false, state: "blocked" }], admissions: [], programs: [], deliveries: [{ head: "output", status: "blocked", reason: back }], outcome: "not_fired", reason: back } as Unplaced); // 10
  const noOutput: Failure = { class: "no_output", blame: "node", retryable: false, counts_as_attempt: true, message: "nothing was delivered to the output: pair/a failed: driver_error: the program exited with code 1: boom" };
  add(ended({ path: "pair", started: l[1]!, failure: noOutput })); // 11
  add({ kind: "run_ended", at: AT, state: "failed" }); // 12
  return { dir: j.dir };
}

/** A team t whose one member, check, produced `output` under `schema`, and handed it back. */
export function singleNode(output: unknown, schema: object, label: Label = { id: "check" }, files: object | null = null) {
  const j = journalDir();
  const s = j.store;
  const check = leafNode(s, {}, schema);
  const team = teamNodeDocs(s, {}, {}, { check: 1 }, ["in", "back"]);
  const h = { "t/in": hyperedgeDoc(s, edge("in", ["input"], ["check"])), "t/back": hyperedgeDoc(s, edge("back", ["check"], ["output"])) };
  const l: string[] = [];
  const add = (e: Unplaced) => l.push(j.append(e));
  add(startedRun({ nodes: { t: team.node, "t/check": check }, hyperedges: h, teams: { t: team.own }, labels: { t: { id: "t" }, "t/check": label } })); // 1
  add(started({ path: "t", node: team.node })); // 2
  add(delivered({ n: 3, path: "t/in", parent: l[1]!, hyperedge: h["t/in"], items: [{ instance: "input", record: l[1]!, value: {} }], heads: ["check"], value: {} })); // 3
  add(started({ path: "t/check", node: check, parent: l[1]!, firing: id(3) })); // 4
  add({ ...ended({ path: "t/check", started: l[3]!, output }), files } as Unplaced); // 5
  add(delivered({ n: 6, path: "t/back", parent: l[1]!, hyperedge: h["t/back"], items: [{ instance: "check", record: l[4]!, value: output }], heads: ["output"], value: output })); // 6
  add(ended({ path: "t", started: l[1]!, output })); // 7
  add({ kind: "run_ended", at: AT, state: "succeeded" }); // 8
  return { dir: j.dir, store: s };
}

/** The example's journal through sim-a's end (line 5), then a resume that took a new definition of sim-a: run again, or accepted. */
export function simAChanged(how: "rerun" | "accepted") {
  const cut = exampleCut(5);
  const store = ContentStore.create(cut.dir);
  const old = "sha256:8dffebb8f36697b19eaeca46f66b57253b88639a4e84533c618361bc48b3cec0";
  const node = store.readJson(old) as { interface: string; implementation: string };
  const implementation = store.readJson(node.implementation) as { driver: { sources: Record<string, string> } };
  const edited = store.putJson({ ...implementation, driver: { ...implementation.driver, sources: { "simulate.py": `sha256:${"5".repeat(64)}` } } }).digest;
  const now = store.putJson({ ...node, implementation: edited }).digest;
  const writer = cut.writer();
  const pair = how === "rerun" ? { rerun: { "best-of-three/sim-a": [old, now] } } : { accepted: { "best-of-three/sim-a": { old, new: now } } };
  writer.append(control(pair));
  return { ...cut, old, now };
}

/** The example through summarize's end (line 12), then a resume that ran keep-most-precise again under `order: max` (13, 14) and summarize on it (15, 16). */
export function summarizeRunAgain() {
  const cut = exampleCut(12);
  const keepMin = "sha256:80ec915091a428cef194b07f07971e47494cbc3046aa907df580cd1040f33210";
  const keepMax = "sha256:e4023d669159dfe314dc1b9ae455df7564a83019431d2b1577ca880a4edd034a";
  const hex = keepMax.slice("sha256:".length);
  cpSync(join(RESUMED("rerun"), "store/sha256", hex), join(cut.dir, "store/sha256", hex));
  const { seq: _s, prev: _p, ...line10 } = JSON.parse(readFileSync(join(FIXTURE, "journal.jsonl"), "utf8").split("\n")[9]!) as Record<string, unknown>;
  const at = "2026-12-17T00:22:40.000Z";
  const writer = cut.writer();
  writer.append({ ...control({ rerun: { "best-of-three/keep-most-precise": [keepMin, keepMax] } }), at }); // 13
  writer.append({ ...line10, hyperedge: keepMax, id: id(14), at } as Unplaced); // 14
  const summarize = "sha256:69bc90ba1795f76e404856be7c79773ba4aa19eabc86850a2541ba6c6f9ffe88";
  const again = writer.append({ ...started({ path: "best-of-three/summarize", node: summarize, parent: exampleDigest(2), firing: id(14), input: { estimate: 5.143652, resolution: 2, seed: 1, uncertainty: 0.094547 } }), at }).digest; // 15
  writer.append({ ...ended({ path: "best-of-three/summarize", started: again, output: { text: "x" } }), at }); // 16
  return cut;
}

/** The example through hand-back (line 13), then a resume that ran keep-most-precise again (14, 15), summarize (16, 17) and hand-back (18), and the team's end (19). */
export function handBackRunAgain() {
  const cut = exampleCut(13);
  const keepMin = "sha256:80ec915091a428cef194b07f07971e47494cbc3046aa907df580cd1040f33210";
  const keepMax = "sha256:e4023d669159dfe314dc1b9ae455df7564a83019431d2b1577ca880a4edd034a";
  const hex = keepMax.slice("sha256:".length);
  cpSync(join(RESUMED("rerun"), "store/sha256", hex), join(cut.dir, "store/sha256", hex));
  const fixture = readFileSync(join(FIXTURE, "journal.jsonl"), "utf8").split("\n");
  const entry = (n: number) => {
    const { seq: _s, prev: _p, ...rest } = JSON.parse(fixture[n - 1]!) as Record<string, unknown>;
    return rest;
  };
  const at = "2026-12-17T00:22:40.000Z";
  const output = { estimate: 5.143652, resolution: 2, seed: 1, text: "x", uncertainty: 0.094547 };
  const writer = cut.writer();
  writer.append({ ...control({ rerun: { "best-of-three/keep-most-precise": [keepMin, keepMax] } }), at }); // 14
  writer.append({ ...entry(10), hyperedge: keepMax, id: id(15), at } as Unplaced); // 15
  const summarize = "sha256:69bc90ba1795f76e404856be7c79773ba4aa19eabc86850a2541ba6c6f9ffe88";
  const again = writer.append({ ...started({ path: "best-of-three/summarize", node: summarize, parent: exampleDigest(2), firing: id(15), input: { estimate: 5.143652, resolution: 2, seed: 1, uncertainty: 0.094547 } }), at }).digest; // 16
  const end = writer.append({ ...ended({ path: "best-of-three/summarize", started: again, output }), at }).digest; // 17
  const back = entry(13) as { items: { record: string; value: unknown }[]; deliveries: { value: unknown }[]; combine: { units: { value: unknown }[] } };
  const item = { ...back.items[0]!, record: end, value: output };
  writer.append({ ...back, id: id(18), items: [item], combine: { units: [{ sources: [0], value: output }] }, deliveries: [{ ...back.deliveries[0]!, value: output }], at } as unknown as Unplaced); // 18
  writer.append({ ...ended({ path: "best-of-three", started: exampleDigest(2), output }), at }); // 19
  return cut;
}
