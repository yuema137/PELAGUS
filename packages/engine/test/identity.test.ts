import { execFileSync } from "node:child_process";
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { canonicalJson } from "../src/digest.js";
import { type Definitions, identify } from "../src/identity/documents.js";
import { changedDefinitions } from "../src/identity/lock.js";
import { loadManifestOrThrow } from "../src/load/index.js";
import { programNode, removeTempDirs, teamNode, tempDir, writeFiles } from "./fixtures.js";

afterAll(removeTempDirs);

const repo = resolve(import.meta.dirname, "../../..");
const example = join(repo, "examples/best-of-three");

/** A copy of the example, with `edit` applied to its team manifest and `files` written over it. */
function exampleCopy(edit: (team: Record<string, any>) => void = () => {}, files: Record<string, string> = {}): string {
  const dir = tempDir("pelagus-identity-");
  cpSync(example, dir, { recursive: true });
  const teamFile = join(dir, "team.yaml");
  const team = parse(readFileSync(teamFile, "utf8"));
  edit(team);
  writeFileSync(teamFile, stringify(team));
  for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text);
  return teamFile;
}

const identityOf = (teamFile: string) => identify(loadManifestOrThrow(teamFile));
const definitionsOf = (teamFile: string) => identityOf(teamFile).definitions;
const original = identityOf(exampleCopy());

describe("identity documents", () => {
  it("of a tiny leaf are the documents written out by hand", () => {
    const dir = writeFiles({ "leaf.yaml": { ...(programNode("tiny", "s.json", "s.json", ["true"]) as object), input: {}, output: {}, driver: { kind: "program", command: ["true"], sources: [] } } });
    const identity = identityOf(join(dir, "leaf.yaml"));
    const empty = "sha256:44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a";
    const iface = "sha256:57b296c4eab1db1ea261ff6c1a1e87de2e908b393f6dd5b916b71ae94f865d2c";
    const implementation = "sha256:83ae1a14f237877dc403be1c0318ebab811f08c615b5a7281c87bb0d6fe694dd";
    expect(canonicalJson(identity.documents.get(iface))).toBe(`{"format":"pelagus-interface/1","input":"${empty}","output":"${empty}"}`);
    expect(canonicalJson(identity.documents.get(implementation))).toBe(
      '{"driver":{"command":["true"],"kind":"program","sources":{}},"extensions":{},"format":"pelagus-implementation/1","runtime":{"resources":{},"where":"local"}}',
    );
    expect(identity.definitions.nodes).toEqual({ tiny: "sha256:cf10063236f7b3b9c15afdef634d6e7b9e3e9a244d3d841d541eb8753a490cb8" });
    expect(identity.documents.get(empty)).toEqual({});
  });

  it("give three instances of one node file one digest under three paths", () => {
    const nodes = original.definitions.nodes;
    expect(nodes["best-of-three/sim-a"]).toBe(nodes["best-of-three/sim-b"]);
    expect(nodes["best-of-three/sim-a"]).toBe(nodes["best-of-three/sim-c"]);
    expect(nodes["best-of-three/sim-a"]).not.toBe(nodes["best-of-three/summarize"]);
    expect(Object.keys(original.definitions.hyperedges)).toEqual(["best-of-three/hand-out", "best-of-three/keep-most-precise", "best-of-three/hand-back"]);
    expect(Object.keys(original.definitions.teams)).toEqual(["best-of-three"]);
  });

  it("name a source that disappeared after the load", () => {
    const teamFile = exampleCopy();
    const loaded = loadManifestOrThrow(teamFile);
    rmSync(join(teamFile, "..", "nodes/simulate.py"));
    expect(() => identify(loaded)).toThrow(/^source simulate\.py of .*nodes\/simulate\.yaml cannot be read: ENOENT$/);
  });
});

describe("what changes a digest, on copies of the example", () => {
  it("is not the form of writing: short and long forms, a moved directory, schema whitespace", () => {
    const longForm = exampleCopy((t) => {
      const h = t.driver.hyperedges;
      const replicate = { kind: "replicate", with: h["hand-out"].with };
      h["hand-out"] = { from: "input", to: ["sim-a", "sim-b", "sim-c"], admit: { accepts: "none" }, combine: { kind: "pass" }, select: { kind: "all" }, distribute: replicate };
      h["keep-most-precise"] = {
        from: ["sim-a", "sim-b", "sim-c"],
        to: "summarize",
        admit: { require: "any" },
        combine: { kind: "rank", field: "uncertainty", order: "min" },
        select: { kind: "top-k", k: 1 },
        distribute: { kind: "single" },
      };
      h["hand-back"] = { from: "summarize", to: "output", admit: { accepts: "heads" }, combine: { kind: "pass" }, select: { kind: "all" }, distribute: { kind: "single" } };
    });
    const schema = JSON.parse(readFileSync(join(example, "schemas/study.json"), "utf8"));
    const spaced = exampleCopy(() => {}, { "schemas/study.json": JSON.stringify(schema, null, 8) });
    for (const copy of [longForm, exampleCopy(), spaced]) expect(identityOf(copy).definitions).toEqual(original.definitions);
  });

  it("is the schedule, for the team only: with schedule none every node and hyperedge keeps its digest, and the structure is the graph's with that schedule", () => {
    const open = identityOf(exampleCopy((t) => (t.driver.schedule = { kind: "none" })));
    const leaves = (d: Definitions) => Object.fromEntries(Object.entries(d.nodes).filter(([path]) => path !== "best-of-three"));
    expect([leaves(open.definitions), open.definitions.hyperedges]).toEqual([leaves(original.definitions), original.definitions.hyperedges]);
    expect(changedDefinitions(original.definitions, open.definitions).changed.map((c) => `${c.kind} ${c.path}`)).toEqual(["node best-of-three", "team best-of-three"]);
    // The graph team's structure document with its schedule replaced, hashed by Python (sorted keys, no spaces: canonical for these strings and integers).
    const graph = original.documents.get(original.root.structure) as Record<string, unknown>;
    const hash = "import hashlib,json,sys; print('sha256:' + hashlib.sha256(json.dumps(json.load(sys.stdin), sort_keys=True, separators=(',', ':')).encode()).hexdigest())";
    const expected = execFileSync("python3", ["-c", hash], { input: JSON.stringify({ ...graph, schedule: { kind: "none" } }), encoding: "utf8" }).trim();
    expect(open.root.structure).toBe(expected);
    expect(open.root.structure).not.toBe(original.root.structure);
  });

  it("is not a label: a description or an id is a note", () => {
    const described = exampleCopy((t) => (t.description = "Another description."));
    expect(identityOf(described).root).toEqual(original.root);
    const changes = changedDefinitions(original.definitions, definitionsOf(described));
    expect(changes.changed).toEqual([]);
    expect(changes.labels.map((l) => l.path)).toEqual(["best-of-three"]);
    const renamed = exampleCopy(() => {}, { "nodes/summarize.yaml": readFileSync(join(example, "nodes/summarize.yaml"), "utf8").replace("id: summarize", "id: summarise") });
    const notes = changedDefinitions(original.definitions, definitionsOf(renamed));
    expect([notes.changed, notes.labels.map((l) => l.path)]).toEqual([[], ["best-of-three/summarize"]]);
  });

  it("is a source edit: implementations change, the structure does not", () => {
    const edited = exampleCopy(() => {}, { "nodes/simulate.py": `${readFileSync(join(example, "nodes/simulate.py"), "utf8")}\n# a comment\n` });
    const identity = identityOf(edited);
    expect(identity.root.structure).toBe(original.root.structure);
    expect(identity.root.implementations).not.toBe(original.root.implementations);
    const changed = changedDefinitions(original.definitions, identity.definitions).changed.map((c) => `${c.kind} ${c.path}`);
    expect(changed).toEqual(["node best-of-three", "node best-of-three/sim-a", "node best-of-three/sim-b", "node best-of-three/sim-c"]);
  });

  it("is a rank order: that hyperedge and the structure change, the implementations do not", () => {
    const identity = identityOf(exampleCopy((t) => (t.driver.hyperedges["keep-most-precise"].order = "max")));
    expect(identity.root.structure).not.toBe(original.root.structure);
    expect(identity.root.implementations).toBe(original.root.implementations);
    const changed = changedDefinitions(original.definitions, identity.definitions).changed.map((c) => `${c.kind} ${c.path}`);
    expect(changed).toEqual(["node best-of-three", "hyperedge best-of-three/keep-most-precise"]);
  });

  it("is a schema a head reads: the hyperedge delivering to it and the structure change", () => {
    const summary = JSON.parse(readFileSync(join(example, "schemas/summary.json"), "utf8"));
    const identity = identityOf(exampleCopy(() => {}, { "schemas/summary.json": JSON.stringify({ ...summary, title: "Summary" }) }));
    expect(identity.root.structure).not.toBe(original.root.structure);
    const changed = changedDefinitions(original.definitions, identity.definitions).changed.map((c) => `${c.kind} ${c.path}`);
    expect(changed).toContain("hyperedge best-of-three/hand-back");
    expect(changed).not.toContain("hyperedge best-of-three/keep-most-precise");
  });

  it("is an attempts budget: the structure and the team's own definition change", () => {
    const identity = identityOf(exampleCopy((t) => (t.driver.nodes["sim-b"].attempts = 3)));
    expect(identity.root.structure).not.toBe(original.root.structure);
    expect(identity.root.implementations).toBe(original.root.implementations);
    const changed = changedDefinitions(original.definitions, identity.definitions).changed.map((c) => `${c.kind} ${c.path}`);
    expect(changed).toEqual(["node best-of-three", "team best-of-three"]);
  });

  it("is a nested team's hyperedge: the outer structure names the inner one", () => {
    const object = { type: "object" };
    const files = (innerRequire: string) => ({
      "o.json": object,
      "w.yaml": programNode("w", "o.json", "o.json", ["true"]),
      "sub.yaml": teamNode("sub", "o.json", "o.json", { w: "w.yaml" }, { in: { from: "input", to: "w" }, out: { from: "w", to: "output", require: innerRequire } }),
      "t.yaml": teamNode("t", "o.json", "o.json", { sub: "sub.yaml" }, { in: { from: "input", to: "sub" }, out: { from: "sub", to: "output" } }),
    });
    const all = identityOf(join(writeFiles(files("all")), "t.yaml"));
    const any = identityOf(join(writeFiles(files("any")), "t.yaml"));
    expect(any.root.structure).not.toBe(all.root.structure);
    expect(any.root.implementations).toBe(all.root.implementations);
  });
});

describe("a source directory", () => {
  it("keeps its digest when Python writes __pycache__ into it, and changes when a module is edited", () => {
    const dir = writeFiles({
      "o.json": { type: "object" },
      "lib/helper.py": "VALUE = 1\n",
      "n.yaml": { ...(programNode("n", "o.json", "o.json") as object), driver: { kind: "program", command: ["python3", "-c", "import helper"], sources: ["lib"] } },
    });
    const before = identityOf(join(dir, "n.yaml")).definitions.nodes;
    execFileSync("python3", ["-c", "import helper"], { cwd: join(dir, "lib"), env: { ...process.env, PYTHONDONTWRITEBYTECODE: "" } });
    expect(readFileSync(join(dir, "lib/__pycache__", execFileSync("ls", [join(dir, "lib/__pycache__")], { encoding: "utf8" }).trim())).length).toBeGreaterThan(0);
    expect(identityOf(join(dir, "n.yaml")).definitions.nodes).toEqual(before);
    writeFileSync(join(dir, "lib/helper.py"), "VALUE = 2\n");
    expect(identityOf(join(dir, "n.yaml")).definitions.nodes).not.toEqual(before);
  });
});

describe("changed definitions (hand-written tables)", () => {
  const d = (n: string) => `sha256:${n.repeat(64)}`;
  const base: Definitions = {
    nodes: { t: d("1"), "t/a": d("2") },
    hyperedges: { "t/in": d("3") },
    teams: { t: d("4") },
    labels: { t: { id: "t" }, "t/a": { id: "a", description: "x" } },
  };

  it("list a changed digest by kind and path", () => {
    const after = { ...base, hyperedges: { "t/in": d("5") } };
    expect(changedDefinitions(base, after)).toEqual({ changed: [{ kind: "hyperedge", path: "t/in", old: d("3"), new: d("5") }], topology: [], labels: [] });
  });

  it("list an added instance and a removed hyperedge as topology changes", () => {
    const after = { ...base, nodes: { ...base.nodes, "t/b": d("6") }, hyperedges: {} };
    expect(changedDefinitions(base, after).topology).toEqual([
      { kind: "node", path: "t/b", change: "added" },
      { kind: "hyperedge", path: "t/in", change: "removed" },
    ]);
  });

  it("list a label change as a note only", () => {
    const after = { ...base, labels: { ...base.labels, "t/a": { id: "a", description: "y" } } };
    expect(changedDefinitions(base, after)).toEqual({ changed: [], topology: [], labels: [{ path: "t/a", old: { id: "a", description: "x" }, new: { id: "a", description: "y" } }] });
  });
});
