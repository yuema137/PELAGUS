// What writing the pages costs, run by hand after `npm run build`:
//   node packages/engine/test/bench/pages.mjs [members]
// Builds a run of one team with `members` program nodes, each fed by its own
// hand-off (about 3 entries per member: about 1,000 entries for 332), then
// times rebuilding the view, the records alone, the pages alone and the
// journal read that both include, and states what the pages add.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { ContentStore } from "../../dist/content/store.js";
import { JournalWriter } from "../../dist/journal/writer.js";
import { readRunDirectory } from "../../dist/read-run.js";
import { buildView } from "../../dist/view/index.js";
import { pageContext, renderPages } from "../../dist/view/mirrors/index.js";
import { renderView } from "../../dist/view/records.js";

const members = Number(process.argv[2] ?? 332);
const AT = "2026-12-16T00:00:00.000Z";
const ZERO = `sha256:${"0".repeat(64)}`;
const dir = mkdtempSync(join(tmpdir(), "pelagus-bench-"));
try {
  writeFileSync(join(dir, "journal.jsonl"), "");
  const store = ContentStore.create(dir);
  const writer = JournalWriter.create(join(dir, "journal.jsonl"), { sync: () => {} });
  const put = (doc) => store.putJson(doc).digest;
  const schema = put({ type: "object", properties: { x: { type: "number", description: "A number." } } });
  const iface = put({ format: "pelagus-interface/1", input: schema, output: schema });
  const implementation = put({ format: "pelagus-implementation/1", driver: { kind: "program", command: ["python3", "x.py"], sources: { "x.py": ZERO } }, runtime: { where: "local", resources: {} }, extensions: {} });
  const leaf = put({ format: "pelagus-node/1", interface: iface, implementation });
  const ids = Array.from({ length: members }, (_, i) => `m${i}`);
  const edge = (id, from, to) => put({ format: "pelagus-hyperedge/1", accepts: [], heads: {}, definition: { id, from: [{ instance: from, optional: false }], to: [{ instance: to, optional: false }], when: { ready: "all" }, admit: { accepts: "none", predicates: [], validators: [], require: "all" }, combine: { kind: "pass" }, select: { kind: "all" }, distribute: { kind: "single" } } });
  const hyperedges = Object.fromEntries([...ids.map((m) => [`t/to-${m}`, edge(`to-${m}`, "input", m)]), ["t/back", edge("back", "m0", "output")]]);
  const structure = put({ format: "pelagus-structure/1", interface: iface, nodes: {}, hyperedges: Object.fromEntries(Object.entries(hyperedges).map(([p, d]) => [p.slice(2), d])), schedule: { kind: "graph" } });
  const team = put({ format: "pelagus-team-node/1", structure, implementations: ZERO });
  const own = put({ format: "pelagus-team-own/1", interface: iface, schedule: { kind: "graph" }, instances: Object.fromEntries(ids.map((m) => [m, { attempts: 1 }])), hyperedges: [...ids.map((m) => `to-${m}`), "back"] });
  const nodes = Object.fromEntries([["t", team], ...ids.map((m) => [`t/${m}`, leaf])]);
  const labels = Object.fromEntries([["t", { id: "t", description: "A wide team." }], ...ids.map((m) => [`t/${m}`, { id: "leaf", description: "Copies x." }])]);
  const lock = { compared: { context: null, schedule: "serial", seed: null, retention: {} }, definitions: { team: ZERO, implementations: ZERO }, recorded: { engine: "0.0.0", host: "h", manifest: "/m", node: "v", platform: "p" } };
  const add = (entry) => writer.append({ at: AT, ...entry }).digest;
  add({ kind: "run_started", journal: "pelagus-journal/1", run: "bench", lock, definitions: { nodes, hyperedges, teams: { t: own }, labels } });
  const root = add({ kind: "invocation_started", path: "t", attempt: 1, node: team, firing: null, parent: null, idempotency_key: ZERO, work: "work/t", input: { x: 1 } });
  const item = (instance, record) => ({ index: 0, instance, optional: false, state: "succeeded", record, value: { x: 1 } });
  const fire = (n, path, hyperedge, instance, record, head) =>
    add({ kind: "firing", started_at: AT, id: `sha256:${String(n).padStart(64, "f")}`, path, parent: root, hyperedge, items: [item(instance, record)], admissions: [{ item: 0, admission: "admissible", reasons: [] }], combine: { units: [{ sources: [0], value: { x: 1 } }] }, selection: [0], programs: [], deliveries: [{ head, status: "delivered", value: { x: 1 } }], outcome: "delivered" });
  let first;
  ids.forEach((m, i) => {
    fire(i + 1, `t/to-${m}`, hyperedges[`t/to-${m}`], "input", root, m);
    const started = add({ kind: "invocation_started", path: `t/${m}`, attempt: 1, node: leaf, firing: `sha256:${String(i + 1).padStart(64, "f")}`, parent: root, idempotency_key: ZERO, work: `work/${m}`, input: { x: 1 } });
    const ended = add({ kind: "invocation_ended", path: `t/${m}`, attempt: 1, started, state: "succeeded", output: { x: 1 }, evidence: { notes: [] }, files: null, logs: { stdout: null, stderr: null } });
    first ??= ended;
  });
  fire(members + 1, "t/back", hyperedges["t/back"], "m0", first, "output");
  add({ kind: "invocation_ended", path: "t", attempt: 1, started: root, state: "succeeded", output: { x: 1 }, evidence: { notes: [] }, files: null, logs: { stdout: null, stderr: null } });
  const last = add({ kind: "run_ended", state: "succeeded" });
  void last;

  const time = (what, f) => {
    const runs = [];
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      f();
      runs.push(performance.now() - t0);
    }
    runs.sort((a, b) => a - b);
    console.log(`${what}: median ${runs[2].toFixed(0)} ms (min ${runs[0].toFixed(0)}, max ${runs[4].toFixed(0)})`);
    return runs[2];
  };
  const read = readRunDirectory(dir, false);
  console.log(`journal: ${read.model.read.lines.length} entries, ${members} members`);
  const view = time("buildView (records and pages, written)", () => buildView(dir, false));
  const records = time("renderView (records, not written)", () => renderView(readRunDirectory(dir, false).model, []));
  const pages = time("renderPages (pages, not written)", () => renderPages(pageContext(readRunDirectory(dir, false), "runs/bench")));
  const reading = time("readRunDirectory (the journal through the run model)", () => readRunDirectory(dir, false));
  const added = pages - reading;
  console.log(`pages add about ${added.toFixed(0)} ms to a view that takes about ${(view - added).toFixed(0)} ms without them (${(view / (view - added)).toFixed(2)} times)`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
