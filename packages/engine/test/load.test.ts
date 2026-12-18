import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { compat, propertySchema, subSchema } from "../src/load/compat.js";
import { createValidator } from "../src/validate.js";
import { loadManifest } from "../src/load/index.js";
import { review } from "../src/review.js";
import { numbers, programNode, removeTempDirs, teamNode, writeFiles } from "./fixtures.js";

afterAll(removeTempDirs);

const repo = resolve(import.meta.dirname, "../../..");

/**
 * A small world: `a` maps {x} to {x, score}; `list` takes {items: [...]};
 * `p` takes {score}. Schemas are closed unless named open.
 */
function world(team: object, extra: Record<string, unknown> = {}): string {
  const dir = writeFiles({
    "s/x.json": numbers("x"),
    "s/xs.json": numbers("x", "score"),
    "s/score.json": numbers("score"),
    "s/list.json": { type: "object", required: ["items"], properties: { items: { type: "array" } } },
    "s/open.json": { type: "object" },
    "a.yaml": programNode("a", "s/x.json", "s/xs.json"),
    "p.yaml": programNode("p", "s/score.json", "s/score.json"),
    "list.yaml": programNode("list", "s/list.json", "s/score.json"),
    "team.yaml": team,
    ...extra,
  });
  return join(dir, "team.yaml");
}

function problems(team: object, extra?: Record<string, unknown>): string[] {
  return loadManifest(world(team, extra)).problems.map((p) => `${p.at}: ${p.message}`);
}

const NO_SOURCE = "no source detected: the digest covers the command but no program file (list the files it runs in sources, or write sources: [])";

const chain = (hyperedges: object, nodes: Record<string, string> = { a1: "a.yaml" }) =>
  teamNode("t", "s/x.json", "s/xs.json", nodes, hyperedges);

describe("short form and canonical form", () => {
  it("loads the best-of-three hand-offs to the hand-written canonical definition", () => {
    const file = world(
      teamNode("t", "s/x.json", "s/xs.json", { "sim-a": "a.yaml", "sim-b": "a.yaml", pick: "a.yaml" }, {
        "hand-out": { from: "input", to: ["sim-a", "sim-b"], with: { "sim-a": { seed: 1 }, "sim-b": { seed: 2, x: 9 } } },
        keep: { from: ["sim-a", "sim-b"], to: "pick", require: "any", rank: "score", order: "min", keep: 1 },
        back: { from: "pick", to: "output" },
      }),
    );
    const loaded = loadManifest(file);
    expect(loaded.problems).toEqual([]);
    const defs = loaded.node!.team!.hyperedges.map((h) => h.definition);
    const endpoint = (instance: string) => ({ instance, optional: false });
    const admit = (accepts: string, require: string) => ({ accepts, predicates: [], validators: [], require });
    expect(defs).toEqual([
      {
        id: "hand-out",
        from: [endpoint("input")],
        to: [endpoint("sim-a"), endpoint("sim-b")],
        when: { ready: "all" },
        admit: admit("none", "all"),
        combine: { kind: "pass" },
        select: { kind: "all" },
        distribute: { kind: "replicate", with: { "sim-a": { seed: 1 }, "sim-b": { seed: 2, x: 9 } } },
      },
      {
        id: "keep",
        from: [endpoint("sim-a"), endpoint("sim-b")],
        to: [endpoint("pick")],
        when: { ready: "all" },
        admit: admit("none", "any"),
        combine: { kind: "rank", field: "score", order: "min" },
        select: { kind: "top-k", k: 1 },
        distribute: { kind: "single" },
      },
      {
        id: "back",
        from: [endpoint("pick")],
        to: [endpoint("output")],
        when: { ready: "all" },
        admit: admit("heads", "all"),
        combine: { kind: "pass" },
        select: { kind: "all" },
        distribute: { kind: "single" },
      },
    ]);
    expect(loaded.node!.team!.hyperedges.map((h) => h.accepts.length)).toEqual([0, 0, 1]);
  });

  it("gives the same canonical definition for the short and the long form", () => {
    const nodes = { b1: "a.yaml", b2: "a.yaml", pick: "a.yaml" };
    const short = {
      out: { from: "input", to: ["b1", "b2"] },
      keep: { from: ["b1", "b2"], to: "pick", require: "any", rank: "score", order: "max", keep: 1 },
      back: { from: "pick", to: "output" },
    };
    const long = {
      out: { from: [{ instance: "input" }], to: ["b1", { instance: "b2", optional: false }], distribute: { kind: "replicate" } },
      keep: {
        from: ["b1", "b2"],
        to: ["pick"],
        when: { ready: "all" },
        admit: { require: "any" },
        combine: { kind: "rank", field: "score", order: "max" },
        select: { kind: "top-k", k: 1 },
        distribute: { kind: "single" },
      },
      back: { from: "pick", to: "output", admit: { accepts: "heads", require: "all" }, combine: { kind: "pass" } },
    };
    const defs = (h: object) => loadManifest(world(chain(h, nodes))).node!.team!.hyperedges.map((e) => e.definition);
    expect(defs(long)).toEqual(defs(short));
  });

  it("lists an unknown schema keyword as a loose point, with its place, and still loads", () => {
    const typo = { type: "object", properties: { x: { type: "number", minimun: 0 } }, requird: ["x"] };
    const result = loadManifest(world(chain({ in: { from: "input", to: "a1" }, back: { from: "a1", to: "output" } }), { "s/x.json": typo }));
    expect(result.problems).toEqual([]);
    expect(result.loose.map((l) => `${l.file.split("/").pop()} ${l.at}: ${l.what}`)).toEqual([
      "x.json /properties/x/minimun: unknown schema keyword 'minimun' (ignored by validation; a misspelling?)",
      "x.json /requird: unknown schema keyword 'requird' (ignored by validation; a misspelling?)",
      `a.yaml /driver/command: ${NO_SOURCE}`,
    ]);
  });

  it("has wall_seconds required on canonical validators, in the exported schema", () => {
    const schema = JSON.parse(readFileSync(join(repo, "packages/spec/schemas/canonical-hyperedge.schema.json"), "utf8"));
    const endpoint = (instance: string) => ({ instance, optional: false });
    const withValidator = (validator: object) => ({
      id: "h",
      from: [endpoint("a")],
      to: [endpoint("b")],
      when: { ready: "all" },
      admit: { accepts: "none", predicates: [], validators: [validator], require: "all" },
      combine: { kind: "pass" },
      select: { kind: "all" },
      distribute: { kind: "single" },
    });
    const validator = createValidator();
    expect(validator.check(schema, withValidator({ id: "v", command: ["true"], sources: [], wall_seconds: 60 })).errors).toEqual([]);
    expect(validator.check(schema, withValidator({ id: "v", command: ["true"] })).errors).toContain("/admit/validators/0: must have required property 'wall_seconds'");
  });

  it("lists loose points: any schemas and admit: open", () => {
    const team = { ...(chain({ in: { from: "input", to: "a1", admit: "open" }, back: { from: "a1", to: "output" } }) as object), output: "any" };
    const loose = loadManifest(world(team)).loose.map((l) => `${l.at}: ${l.what}`);
    expect(loose).toEqual([
      "/output: output: any (no schema)",
      `/driver/command: ${NO_SOURCE}`,
      "/driver/hyperedges/in/admit: admit: open (no schema check before combine)",
    ]);
  });
});

describe("load checks", () => {
  const ok = { in: { from: "input", to: "a1" }, back: { from: "a1", to: "output" } };

  it("accepts a correct team", () => {
    expect(problems(chain(ok))).toEqual([]);
  });

  it("reports an unknown endpoint", () => {
    expect(problems(chain({ ...ok, back: { from: "a2", to: "output" } }))).toContain(
      "/driver/hyperedges/back/from/0: unknown endpoint 'a2'",
    );
  });

  it("reports an unknown node file at the place that names it", () => {
    const found = loadManifest(world(chain(ok, { a1: "missing.yaml" }))).problems;
    expect(found).toHaveLength(1);
    expect(found[0]!.at).toBe("/driver/nodes/a1/use");
    expect(found[0]!.message).toContain("missing.yaml does not exist");
  });

  it("reports a head with no hyperedge and a head with two", () => {
    expect(problems(chain({ in: { from: "input", to: "a1" } }))).toEqual([
      "/driver/hyperedges: 'output' is the head of no hyperedge, so it would never be invoked",
    ]);
    expect(problems(chain({ ...ok, again: { from: "input", to: "a1" } }))).toEqual([
      "/driver/nodes/a1: 'a1' is the head of 2 hyperedges (in, again); in a team without loops each head has exactly one",
    ]);
  });

  it("reports an id that names both an instance and a hyperedge, with its fix", () => {
    const found = loadManifest(world(chain({ in: { from: "input", to: "check" }, check: { from: "check", to: "output" } }, { check: "a.yaml" }))).problems;
    expect(found.map((p) => [p.at, p.message, p.fix])).toEqual([["/driver/hyperedges/check", "'check' names both a node instance and a hyperedge; ids in one team are unique", "rename one"]]);
  });

  it("reports a cycle", () => {
    const team = chain(
      { in: { from: ["input", "a2"], to: "a1", combine: { kind: "map", fields: { x: "input.x" } } }, mid: { from: "a1", to: "a2" }, back: { from: "a1", to: "output" } },
      { a1: "a.yaml", a2: "a.yaml" },
    );
    expect(problems(team)).toEqual(["/driver/hyperedges: the hyperedges form a cycle: a1 -> a2 -> a1"]);
  });

  it("reports a team that uses itself", () => {
    const found = problems(chain(ok, { a1: "team.yaml" }));
    expect(found.some((p) => p.startsWith("/driver/nodes/a1/use: a team uses itself"))).toBe(true);
  });

  it("reports a sequence that names an unknown hyperedge, one out of order, and one left out", () => {
    const team = { ...(chain(ok) as { driver: object }) };
    (team.driver as Record<string, unknown>).schedule = { kind: "sequence", order: ["back", "nope"] };
    expect(problems(team)).toEqual([
      "/driver/schedule/order/0: 'back' is not ready at its turn: a1 not yet invoked",
      "/driver/schedule/order/1: unknown hyperedge 'nope'",
      "/driver/hyperedges/in: hyperedge 'in' is not in the sequence, so it would never fire",
    ].map((p) => p.replace("/driver/hyperedges/in:", "/driver/schedule/order:")));
  });

  it("requires combine and distribute to be stated when no default applies", () => {
    const team = chain(
      { in: { from: "input", to: ["a1", "a2"] }, two: { from: ["a1", "a2"], to: ["a3", "a4"] }, back: { from: ["a3", "a4"], to: "output", rank: "score", order: "max", keep: 1 } },
      { a1: "a.yaml", a2: "a.yaml", a3: "a.yaml", a4: "a.yaml" },
    );
    expect(problems(team)).toEqual([
      "/driver/hyperedges/two: combine must be stated: 2 tails feed 2 heads",
      "/driver/hyperedges/two: distribute must be stated: 2 tails feed 2 heads",
    ]);
  });

  it("defaults combine to collect when the one head takes a list", () => {
    const team = teamNode("t", "s/x.json", "s/score.json", { a1: "a.yaml", a2: "a.yaml", l: "list.yaml" }, {
      in: { from: "input", to: ["a1", "a2"] },
      gather: { from: ["a1", "a2"], to: "l" },
      back: { from: "l", to: "output" },
    });
    const loaded = loadManifest(world(team));
    expect(loaded.problems).toEqual([]);
    expect(loaded.node!.team!.hyperedges[1]!.definition.combine).toEqual({ kind: "collect" });
  });

  it("refuses a cardinality that cannot be met", () => {
    const team = chain(
      { in: { from: "input", to: ["a1", "a2"] }, back: { from: ["a1", "a2"], to: "output", combine: { kind: "pass" } } },
      { a1: "a.yaml", a2: "a.yaml" },
    );
    expect(problems(team)).toEqual([
      "/driver/hyperedges/back/distribute: single delivers one unit, but combine and select can produce up to 2 units",
    ]);
  });

  it("refuses top-k without a ranking, per-item with unequal tails and heads, and with for a non-head", () => {
    const team = chain(
      {
        in: { from: "input", to: ["a1", "a2"], with: { a3: { x: 1 } } },
        pair: { from: ["a1", "a2"], to: ["a3", "a4", "a5"], combine: { kind: "pass" }, distribute: { kind: "per-item" } },
        back: { from: ["a3", "a4", "a5"], to: "output", combine: { kind: "pass" }, select: { kind: "top-k", k: 1 } },
      },
      { a1: "a.yaml", a2: "a.yaml", a3: "a.yaml", a4: "a.yaml", a5: "a.yaml" },
    );
    expect(problems(team)).toEqual([
      "/driver/hyperedges/in/distribute/with/a3: 'a3' is not a head of this hyperedge",
      "/driver/hyperedges/pair/distribute: per-item pairs tail i with head i here, but there are 2 tails and 3 heads",
      "/driver/hyperedges/back/select: top-k needs a ranking, but combine is 'pass'",
    ]);
  });

  it("leaves the number of units of a program stage to the run", () => {
    const team = chain(
      { in: { from: "input", to: ["a1", "a2"] }, back: { from: ["a1", "a2"], to: "output", combine: { kind: "program", command: ["true"] } } },
      { a1: "a.yaml", a2: "a.yaml" },
    );
    expect(problems(team)).toEqual([]);
  });

  it("refuses a tail whose output can never be admitted", () => {
    // p's output {score} lacks the x that a1's input requires, and p's output schema is closed.
    const team = chain(
      { in: { from: "input", to: "a1" }, first: { from: "a1", to: "p" }, bad: { from: "p", to: "a2" }, back: { from: "a2", to: "output" } },
      { a1: "a.yaml", p: "p.yaml", a2: "a.yaml" },
    );
    expect(problems(team)).toEqual([
      "/driver/hyperedges/bad/from/0: tail 'p' can never be admitted: required property 'x' is not in the closed output schema",
    ]);
  });

  it("reports a rank field that the tails' closed output does not have", () => {
    const team = chain(
      { in: { from: "input", to: ["a1", "a2"] }, back: { from: ["a1", "a2"], to: "output", rank: "scor", order: "max", keep: 1 } },
      { a1: "a.yaml", a2: "a.yaml" },
    );
    expect(problems(team)).toEqual([
      "/driver/hyperedges/back/combine: 'scor' is not in the output schema of tail 'a1'",
      "/driver/hyperedges/back/combine: 'scor' is not in the output schema of tail 'a2'",
    ]);
  });

  it("reports three independent mistakes at once", () => {
    // A missing schema file, an unknown endpoint and a cardinality that cannot be met.
    const team = chain(
      { in: { from: "input", to: ["a1", "a2"] }, back: { from: ["a1", "a2", "a9"], to: "output", combine: { kind: "pass" } } },
      { a1: "a.yaml", a2: "a.yaml" },
    );
    (team as { input: string }).input = "s/none.json";
    const found = problems(team);
    expect(found).toHaveLength(3);
    expect(found[0]).toMatch(/^\/input: schema file .*none\.json cannot be read$/);
    expect(found[1]).toBe("/driver/hyperedges/back/from/2: unknown endpoint 'a9'");
    expect(found[2]).toBe("/driver/hyperedges/back/distribute: single delivers one unit, but combine and select can produce up to 3 units");
  });

  it("stops at structural mistakes of a file and still reports the other files", () => {
    const team = chain({ in: { from: "input", to: "a1" }, back: { from: "a1", to: "output", combine: { kind: "rank" } } });
    const found = problems(team, { "a.yaml": { ...(programNode("a", "s/x.json", "s/xs.json") as object), id: "A" } });
    expect(found).toEqual([
      "/driver/hyperedges/back/combine: missing required field 'field'",
      "/driver/hyperedges/back/combine: missing required field 'order'",
      "/id: must match pattern \"^[a-z][a-z0-9-]*$\" (got \"A\")",
    ]);
  });
});

describe("a team with no scheduler of ours (schedule: none)", () => {
  const none = (hyperedges: object, nodes: Record<string, string> = { a1: "a.yaml" }) => ({ ...(chain(hyperedges, nodes) as { driver: object }), driver: { ...(chain(hyperedges, nodes) as { driver: object }).driver, schedule: { kind: "none" } } });
  const information = (team: object) => loadManifest(world(team)).information.map((i) => `${i.at}: ${i.what}`);

  it("loads the example as an open team, with nothing to say", () => {
    const dir = writeFiles({});
    cpSync(join(repo, "examples/best-of-three"), dir, { recursive: true });
    const team = join(dir, "team.yaml");
    writeFileSync(team, readFileSync(team, "utf8").replace("  kind: team\n", "  kind: team\n  schedule: { kind: none }\n"));
    const loaded = loadManifest(team);
    expect([loaded.problems, loaded.information, loaded.node?.team?.schedule]).toEqual([[], [], { kind: "none" }]);
  });

  it("takes a second hand-off into one node, a node no hand-off feeds, and a cycle as information; a scheduled team is refused them with today's messages", () => {
    // The repair loop of the design: implement is fed by first-try and by repair, which takes implement's attempt and check's verdict.
    const repair = {
      "first-try": { from: "input", to: "a1" },
      "check-it": { from: "a1", to: "a2" },
      repair: { from: [{ instance: "a1", role: "attempt" }, { instance: "a2", role: "verdict" }], to: "a1", combine: { kind: "map", fields: { x: "attempt.x" } } },
      back: { from: "a1", to: "output" },
    };
    const nodes = { a1: "a.yaml", a2: "a.yaml", p: "p.yaml" };
    expect(problems(none(repair, nodes))).toEqual([]);
    expect(information(none(repair, nodes))).toEqual([
      "/driver/nodes/a1: 'a1' is the head of 2 hyperedges (first-try, repair): a scheduled team would need a loop to use them all",
      "/driver/nodes/p: 'p' is the head of no hyperedge: it takes an input supplied from outside",
      "/driver/hyperedges: the hyperedges form a cycle: a1 -> a2 -> a1: a scheduled team would need a loop to follow it",
    ]);
    expect(problems(chain(repair, nodes))).toEqual([
      "/driver/nodes/a1: 'a1' is the head of 2 hyperedges (first-try, repair); in a team without loops each head has exactly one",
      "/driver/nodes/p: 'p' is the head of no hyperedge, so it would never be invoked",
      "/driver/hyperedges: the hyperedges form a cycle: a1 -> a2 -> a1",
    ]);
    expect(information(chain(repair, nodes))).toEqual([]);
  });

  it("says that nothing can reach the output of a team without a hand-off to it", () => {
    expect(information(none({ in: { from: "input", to: "a1" } }))).toEqual(["/driver/hyperedges: 'output' is the head of no hyperedge: nothing can be handed to the team's output, so a run of it can only end failed"]);
  });

  it("cannot be a member of another team, and takes no order", () => {
    const open = none({ in: { from: "input", to: "a1" }, back: { from: "a1", to: "output" } });
    const found = loadManifest(world(chain({ in: { from: "input", to: "sub" }, back: { from: "sub", to: "output" } }, { sub: "open.yaml" }), { "open.yaml": open })).problems;
    expect(found.map((p) => [p.at, p.message, p.fix])).toEqual([
      ["/driver/nodes/sub/use", "'sub' uses the team t, which has no scheduler of ours (schedule: none), so it cannot be invoked as a node", "give t a schedule ({ kind: graph }), or drive it from outside with pelagus open"],
    ]);
    const ordered = { ...open, driver: { ...open.driver, schedule: { kind: "none", order: ["in"] } } };
    expect(problems(ordered)).toEqual([expect.stringMatching(/^\/driver\/schedule.*order/)]);
  });

  it("is listed by review as information", () => {
    const lines: string[] = [];
    expect(review(world(none({ in: { from: "input", to: "a1" } })), (l) => lines.push(l))).toBe(0);
    const header = "information (allowed in a team with no scheduler of ours, which is driven from outside):";
    expect(lines.slice(lines.indexOf(header), lines.indexOf(header) + 2)).toEqual([
      header,
      expect.stringMatching(/team\.yaml: \/driver\/hyperedges: 'output' is the head of no hyperedge: nothing can be handed to the team's output, so a run of it can only end failed$/),
    ]);
  });

  it("is not information in a scheduled team: the example", () => {
    expect(loadManifest(join(repo, "examples/best-of-three/team.yaml")).information).toEqual([]);
  });
});

describe("refusals of what this version does not support", () => {
  const ok = { in: { from: "input", to: "a1" }, back: { from: "a1", to: "output" } };
  const node = (extra: object) => ({ ...(programNode("a", "s/x.json", "s/xs.json") as object), ...extra });

  it.each([
    ["an agent driver", { driver: { kind: "agent", harness: "pi" } }, "/driver/kind: 'agent' is not supported yet"],
    ["an unknown driver kind", { driver: { kind: "robot" } }, "/driver/kind: unknown kind 'robot'; expected one of program, team"],
    ["an extension", { extensions: { memory: { scope: "run" } } }, "/extensions/memory: driver 'program' cannot honour extension 'memory'; no driver supports extensions yet"],
    ["reads", { reads: ["task"] }, "/reads: context (`reads`) is not supported yet"],
    ["a batch runtime", { runtime: { where: "batch" } }, "/runtime/where: 'batch' is not supported yet"],
    ["sees", { runtime: { sees: { network: false } } }, "/runtime/sees: `sees` (what a node may reach) is not supported yet"],
    ["another resource", { runtime: { resources: { gpus: 1 } } }, "/runtime/resources/gpus: unknown field 'gpus'"],
  ])("refuses %s in a node", (_name, extra, expected) => {
    const found = problems(chain(ok), { "a.yaml": node(extra) });
    expect(found).toEqual([expected]);
  });

  it.each([
    ["concat", { combine: { kind: "concat", field: "x" } }, "/driver/hyperedges/back/combine/kind: 'concat' is not supported yet"],
    ["threshold", { select: { kind: "threshold", field: "x" } }, "/driver/hyperedges/back/select/kind: 'threshold' is not supported yet"],
    ["split", { distribute: { kind: "split", field: "x" } }, "/driver/hyperedges/back/distribute/kind: 'split' is not supported yet"],
    ["project", { distribute: { kind: "project" } }, "/driver/hyperedges/back/distribute/kind: 'project' is not supported yet"],
    ["readiness quorum", { when: { ready: "quorum" } }, "/driver/hyperedges/back/when/ready: must be 'all'"],
  ])("refuses %s in a hyperedge", (_name, extra, expected) => {
    expect(problems(chain({ ...ok, back: { from: "a1", to: "output", ...extra } }))).toEqual([expected]);
  });
});

describe("sources", () => {
  const team = chain({ in: { from: "input", to: "a1" }, back: { from: "a1", to: "output" } });
  const withCommand = (command: string[], sources?: string[]) => ({ ...(programNode("a", "s/x.json", "s/xs.json", command) as { driver: object }), ...(sources ? { driver: { kind: "program", command, sources } } : {}) });
  const loaded = (node: object, extra: Record<string, unknown> = {}) => loadManifest(world(team, { "a.yaml": node, ...extra }));

  it("are the command arguments that name a file next to the manifest, when not listed", () => {
    const result = loaded(withCommand(["python3", "run.py", "--config", "conf/a.toml", "run.py"]), { "run.py": "print(1)", "conf/a.toml": "x = 1" });
    expect(result.problems).toEqual([]);
    expect(result.node!.team!.instances.a1!.node.sources).toEqual(["run.py", "conf/a.toml"]);
    expect(result.loose).toEqual([]);
  });

  it("are none for an inline program, which is a loose point", () => {
    const result = loaded(withCommand(["python3", "-c", "print(1)"]));
    expect(result.node!.team!.instances.a1!.node.sources).toEqual([]);
    expect(result.loose.map((l) => `${l.file.split("/").pop()} ${l.at}: ${l.what}`)).toEqual([`a.yaml /driver/command: ${NO_SOURCE}`]);
  });

  /** The node manifest one directory down, so a path can leave its directory and stay inside the test's own. */
  const nested = (node: object, extra: Record<string, unknown> = {}) =>
    loadManifest(world(teamNode("t", "s/x.json", "s/xs.json", { a1: "n/a.yaml" }, { in: { from: "input", to: "a1" }, back: { from: "a1", to: "output" } }), { "n/a.yaml": node, ...extra }));
  const nestedNode = (command: string[], sources?: string[]) => ({ ...(withCommand(command, sources) as object), input: "../s/x.json", output: "../s/xs.json" });

  it("do not include a directory, or a file outside the manifest's directory, unless listed", () => {
    const result = nested(nestedNode(["python3", "lib", "../outside.py"]), { "n/lib/m.py": "", "outside.py": "" });
    expect(result.problems).toEqual([]);
    expect(result.node!.team!.instances.a1!.node.sources).toEqual([]);
  });

  it("may be listed anywhere, and a listed source must exist", () => {
    expect(nested(nestedNode(["python3", "x.py"], ["../lib/x.py"]), { "lib/x.py": "" }).problems).toEqual([]);
    expect(loaded(withCommand(["python3", "x.py"], [])).loose).toEqual([]);
    expect(loaded(withCommand(["python3", "x.py"], ["missing.py"])).problems.map((p) => `${p.at}: ${p.message}`)).toEqual(["/driver/sources/0: source missing.py does not exist"]);
  });

  it("of validators and stage programs are written into the canonical hyperedge", () => {
    const edges = {
      in: { from: "input", to: "a1" },
      back: {
        from: "a1",
        to: "output",
        admit: { validators: [{ id: "r", command: ["python3", "checks/r.py"] }] },
        combine: { kind: "program", command: ["python3", "combine.py"] },
      },
    };
    const result = loadManifest(world(chain(edges), { "checks/r.py": "", "combine.py": "", "a.yaml": withCommand(["true"], []) }));
    expect(result.problems).toEqual([]);
    const back = result.node!.team!.hyperedges[1]!.definition;
    expect(back.admit.validators).toEqual([{ id: "r", command: ["python3", "checks/r.py"], sources: ["checks/r.py"], wall_seconds: 60 }]);
    expect(back.combine).toEqual({ kind: "program", command: ["python3", "combine.py"], sources: ["combine.py"], wall_seconds: 60 });
  });
});

describe("schemas with an $id", () => {
  const withId = { ...numbers("x"), $id: "https://example.org/x.json" };

  it("load when one file is the team input, a node input and a node output", () => {
    const team = teamNode("t", "s/id.json", "s/id.json", { a: "n.yaml" }, { in: { from: "input", to: "a" }, back: { from: "a", to: "output" } });
    expect(problems(team, { "s/id.json": withId, "n.yaml": programNode("n", "s/id.json", "s/id.json") })).toEqual([]);
  });

  it("load twice in one process, each load on its own", () => {
    const file = world(
      teamNode("t", "s/id.json", "s/id.json", { a: "n.yaml" }, { in: { from: "input", to: "a" }, back: { from: "a", to: "output" } }),
      { "s/id.json": withId, "n.yaml": programNode("n", "s/id.json", "s/id.json") },
    );
    expect(loadManifest(file).problems).toEqual([]);
    expect(loadManifest(file).problems).toEqual([]);
  });
});

describe("one $id names one schema within a load", () => {
  const schema = (extra: object = {}) => ({ ...numbers("x"), $id: "https://example.org/inline.json", ...extra });
  const team = (input: object, output: object) =>
    teamNode("t", input as unknown as string, output as unknown as string, { a: "a.yaml" }, { in: { from: "input", to: "a" }, back: { from: "a", to: "output" } });

  it("accepts two inline schemas with the same $id and the same content", () => {
    const a = programNode("a", "s/x.json", "s/x.json");
    expect(problems(team(schema(), schema()), { "s/x.json": numbers("x"), "a.yaml": a })).toEqual([]);
  });

  it("accepts two schema files with the same $id and the same content in another key order", () => {
    const id = "https://example.org/x.json";
    const one = `{"$id": "${id}", "type": "object", "required": ["x"], "properties": {"x": {"type": "number"}}, "additionalProperties": false}`;
    const other = `{"additionalProperties": false, "properties": {"x": {"type": "number"}}, "required": ["x"], "type": "object", "$id": "${id}"}`;
    const files = { "s/one.json": one, "s/other.json": other, "a.yaml": programNode("a", "s/one.json", "s/other.json") };
    expect(problems(teamNode("t", "s/one.json", "s/other.json", { a: "a.yaml" }, { in: { from: "input", to: "a" }, back: { from: "a", to: "output" } }), files)).toEqual([]);
  });

  it("refuses two with the same $id and different content, naming both places", () => {
    const found = loadManifest(world(team(schema(), schema({ title: "other" })))).problems;
    expect(found).toHaveLength(1);
    expect(found[0]!.at).toBe("/output");
    expect(found[0]!.message).toMatch(/^\$id 'https:\/\/example\.org\/inline\.json' is already used by a different schema, at .*team\.yaml at \/input$/);
  });

  it("lets two teams use one $id for different schemas when they are loaded apart", () => {
    const first = world(team(schema(), schema()));
    const second = world(team(schema({ title: "other" }), schema({ title: "other" })));
    expect(loadManifest(first).problems).toEqual([]);
    expect(loadManifest(second).problems).toEqual([]);
  });
});

describe("unreadable files are problems, not crashes", () => {
  it("reports a directory given as the manifest as a directory", () => {
    const dir = writeFiles({ "sub/keep.txt": "x" });
    expect(loadManifest(join(dir, "sub")).problems.map((p) => `${p.at}: ${p.message}. Fix: ${p.fix}`)).toEqual([
      "/: this is a directory, not a file. Fix: give the path of a manifest file",
    ]);
  });

  it("reports invalid YAML, a schema that is not JSON, and a schema that is not an object", () => {
    const dir = writeFiles({ "bad.yaml": "id: [unclosed\n", "s/broken.json": "{ nope", "s/list.json": "[1]" });
    expect(loadManifest(join(dir, "bad.yaml")).problems[0]!.message).toMatch(/^not readable as YAML/);
    const team = chain({ in: { from: "input", to: "a1" }, back: { from: "a1", to: "output" } });
    const found = problems({ ...(team as object), input: "s/broken.json", output: "s/list2.json" }, { "s/broken.json": "{ nope", "s/list2.json": "[1]" });
    expect(found.map((p) => p.replace(/^.*?: /, ""))).toEqual(["not valid JSON: Expected property name or '}' in JSON at position 2 (line 1 column 3)", "a JSON Schema must be a JSON object"]);
  });
});

describe("static compatibility", () => {
  const closedX = numbers("x");
  it("fits when the schemas are the same", () => expect(compat(closedX, numbers("x"))).toEqual({ verdict: "fits" }));
  it("fits anything into an empty schema", () => expect(compat(closedX, {})).toEqual({ verdict: "fits" }));
  it("fits when the schemas are equal with their keys in another order", () => {
    const producer = { type: "object", required: ["a"], properties: { a: { type: "number" } } };
    const consumer = { properties: { a: { type: "number" } }, required: ["a"], type: "object" };
    expect(compat(producer, consumer)).toEqual({ verdict: "fits" });
  });
  it("cannot when a closed producer lacks a required property", () =>
    expect(compat(closedX, numbers("y"))).toEqual({ verdict: "cannot", reason: "required property 'y' is not in the closed output schema" }));
  it("cannot when declared types share no value", () =>
    expect(compat({ type: "string" }, { type: "object" })).toEqual({ verdict: "cannot", reason: "the output is string, but object is needed" }));
  it("cannot when a nested property type disagrees", () =>
    expect(compat(numbers("x"), { type: "object", properties: { x: { type: "string" } } })).toEqual({
      verdict: "cannot",
      reason: "'x' is number, but string is needed",
    }));
  it("treats integer and number as overlapping", () => expect(compat({ type: "integer" }, { type: "number" })).toEqual({ verdict: "unknown" }));
  it("is unknown for an open producer missing a property", () =>
    expect(compat({ type: "object" }, numbers("y"))).toEqual({ verdict: "unknown" }));
  it("is unknown when a closed producer may add properties through patternProperties", () =>
    expect(compat({ type: "object", patternProperties: { "^x_": { type: "number" } }, additionalProperties: false }, { type: "object", required: ["x_1"] })).toEqual({
      verdict: "unknown",
    }));
  it.each(["dependentSchemas", "unevaluatedProperties"])("is unknown when the producer uses %s", (keyword) =>
    expect(compat({ type: "object", additionalProperties: false, [keyword]: {} }, { type: "object", required: ["y"] })).toEqual({ verdict: "unknown" }));
  it("does not take an inherited name such as constructor for a declared property", () =>
    expect(compat(numbers("x"), { type: "object", required: ["constructor"] })).toEqual({
      verdict: "cannot",
      reason: "required property 'constructor' is not in the closed output schema",
    }));
  it("is unknown when a schema uses a composition keyword", () =>
    expect(compat({ anyOf: [{ type: "string" }] }, { type: "object" })).toEqual({ verdict: "unknown" }));
});

describe("static compatibility never says cannot when a value satisfies both", () => {
  const str = { type: "string" };
  const num = { type: "number" };
  // [name, producer, consumer, a value written by hand]
  const pairs: [string, object, object, unknown][] = [
    ["optional property of clashing types", { type: "object", properties: { x: str } }, { type: "object", properties: { x: num } }, {}],
    ["closed schema without a type, against a required property", { additionalProperties: false, properties: { a: {} } }, { required: ["x"] }, 5],
    ["closed schema that may be null", { type: ["object", "null"], additionalProperties: false, properties: { a: {} } }, { required: ["x"] }, null],
    ["nested optional property of clashing types", { type: "object", properties: { m: { type: "object", properties: { s: str } } } }, { type: "object", properties: { m: { type: "object", properties: { s: { type: "integer" } } } } }, { m: {} }],
    ["optional null against number", { type: "object", properties: { x: { type: "null" } } }, { type: "object", properties: { x: num } }, {}],
    ["required in the consumer only", { type: "object", properties: { x: str } }, { type: "object", required: ["x"], properties: { x: str } }, { x: "a" }],
    ["integer against number", { type: "integer" }, num, 3],
    ["closed object that declares the required property", numbers("x"), { type: "object", required: ["x"] }, { x: 1 }],
  ];
  it.each(pairs)("%s", (_name, producer, consumer, witness) => {
    const schemas = createValidator();
    expect(schemas.check(producer, witness).ok && schemas.check(consumer, witness).ok).toBe(true);
    expect(compat(producer, consumer).verdict).not.toBe("cannot");
  });

  it("still says cannot when every produced value fails", () => {
    const required = { type: "object", required: ["x"], properties: { x: str }, additionalProperties: false };
    expect(compat(required, { type: "object", properties: { x: num } })).toEqual({ verdict: "cannot", reason: "'x' is string, but number is needed" });
    expect(compat(str, num)).toEqual({ verdict: "cannot", reason: "the output is string, but number is needed" });
    expect(compat({ type: "object", additionalProperties: false, properties: { a: {} } }, { required: ["x"] })).toEqual({
      verdict: "cannot",
      reason: "required property 'x' is not in the closed output schema",
    });
  });
});

describe("property schemas are read from own properties only", () => {
  const schema = JSON.parse('{"type":"object","properties":{"x":{"type":"number"}}}') as object;
  it.each(["__proto__", "constructor", "toString"])("%s is not a declared property", (name) => {
    expect(propertySchema(schema, name)).toBeUndefined();
  });
  it("finds a declared one", () => expect(propertySchema(schema, "x")).toEqual({ type: "number" }));
  it("does not take __proto__ for a field of a closed schema", () => expect(subSchema(numbers("x"), "__proto__")).toEqual({ absent: true }));
});

describe("pelagus review", () => {
  it("prints no problems and the loose points, and returns 0", () => {
    const team = { ...(chain({ in: { from: "input", to: "a1", admit: "open" }, back: { from: "a1", to: "output" } }) as object) };
    const lines: string[] = [];
    expect(review(world(team), (l) => lines.push(l))).toBe(0);
    expect(lines[0]).toMatch(/team\.yaml: no problems$/);
    expect(lines.slice(1)).toEqual([
      "loose points (accepted and recorded, listed so they are a visible choice):",
      expect.stringMatching(/a\.yaml: \/driver\/command: no source detected/),
      expect.stringMatching(/team\.yaml: \/driver\/hyperedges\/in\/admit: admit: open/),
      "sources (files whose content is part of a definition's digest):",
      expect.stringMatching(/a\.yaml: \/driver: none$/),
    ]);
  });

  it("prints every problem with its place and fix, and returns 2", () => {
    const team = chain({ in: { from: "input", to: "a1", collect: true, combine: { kind: "pass" } }, back: { from: "a9", to: "output" } });
    const lines: string[] = [];
    expect(review(world(team), (l) => lines.push(l))).toBe(2);
    expect(lines[0]).toMatch(/2 problem\(s\)$/);
    expect(lines[1]).toMatch(/team\.yaml: \/driver\/hyperedges\/in\/collect: 'collect' is a shorthand for 'combine', and 'combine' is also given\. Fix: keep one of the two$/);
    expect(lines[2]).toMatch(/team\.yaml: \/driver\/hyperedges\/back\/from\/0: unknown endpoint 'a9'\. Fix: use input or one of: a1$/);
  });
});

describe("the outcome annotation", () => {
  const X = "x-pelagus-outcome";
  const ok = { in: { from: "input", to: "a1" }, back: { from: "a1", to: "output" } };
  /** The world's `a` and the team, with `xs.json` (the output schema of both) replaced. */
  const withOutput = (schema: object) => loadManifest(world(chain(ok), { "s/xs.json": schema }));
  const scoreField = (annotation: unknown) => ({ type: "object", required: ["x"], properties: { x: { type: "number" }, health: { enum: ["valid", "invalid", "unknown"], [X]: annotation } } });
  const placed = (result: ReturnType<typeof loadManifest>) => result.problems.map((p) => `${p.at}: ${p.message}. Fix: ${p.fix}`);
  const FORMS = "x-pelagus-outcome must be { kind: verdict, pass: [values], fail: [values] } or { kind: score, metric: <name>, standing: validated | unvalidated }. Fix: write one of the two forms; see the annotation in packages/spec/REFERENCE.md";

  it("is a known keyword: the example's summary with an annotation loads with no loose point for it", () => {
    const summary = JSON.parse(readFileSync(join(repo, "examples/best-of-three/schemas/summary.json"), "utf8"));
    summary.properties.uncertainty[X] = { kind: "score", metric: "uncertainty", standing: "validated" };
    const result = withOutput({ ...summary, required: ["x"], properties: { ...summary.properties, x: { type: "number" } } });
    expect(result.problems).toEqual([]);
    expect(result.loose.map((l) => l.what)).toEqual([NO_SOURCE]);
  });

  it("refuses each misformed annotation, at its place", () => {
    const cases: unknown[] = [
      "verdict",
      { kind: "grade", pass: ["valid"], fail: ["invalid"] },
      { kind: "verdict", pass: ["valid"] },
      { kind: "verdict", pass: [], fail: ["invalid"] },
      { kind: "score", metric: "m", standing: "maybe" },
      { kind: "score", metric: "m", standing: "validated", note: "extra" },
    ];
    for (const annotation of cases) expect(placed(withOutput(scoreField(annotation)))).toEqual([`/properties/health/x-pelagus-outcome: ${FORMS}`]);
    expect(placed(withOutput(scoreField({ kind: "verdict", pass: ["valid", "unknown"], fail: ["invalid", "unknown"] })))).toEqual([
      '/properties/health/x-pelagus-outcome: "unknown" is in both pass and fail. Fix: list each value in pass or in fail, not in both',
    ]);
    expect(placed(withOutput(scoreField({ kind: "verdict", pass: ["valid"], fail: ["invalid"] })))).toEqual([]);
  });

  it("refuses two different annotations of one place in the branches of an allOf", () => {
    const schema = {
      type: "object",
      required: ["x"],
      properties: { x: { type: "number" } },
      allOf: [{ properties: { health: { [X]: { kind: "verdict", pass: ["valid"], fail: ["invalid"] } } } }, { properties: { health: { [X]: { kind: "verdict", pass: ["valid"], fail: ["invalid", "unknown"] } } } }],
    };
    expect(placed(withOutput(schema))).toEqual([
      "/allOf/1/properties/health/x-pelagus-outcome: this x-pelagus-outcome differs from the one at /allOf/0/properties/health/x-pelagus-outcome, which annotates the same place. Fix: keep one of the two annotations",
    ]);
  });

  it("lists output fields that look like a verdict without it, once per schema file, and not on an input schema", () => {
    const verdictLike = { type: "object", required: ["x"], properties: { x: { type: "number" }, health: { enum: ["valid", "invalid", "unknown"] }, passed: { type: "boolean" } } };
    const looks = (name: string) => `output field '${name}' looks like a verdict but has no x-pelagus-outcome annotation (pages show it as an ordinary value)`;
    expect(withOutput(verdictLike).loose.map((l) => `${l.file.split("/").pop()} ${l.at}: ${l.what}`)).toEqual([
      `xs.json /properties/health: ${looks("health")}`,
      `xs.json /properties/passed: ${looks("passed")}`,
      `a.yaml /driver/command: ${NO_SOURCE}`,
    ]);
    expect(withOutput(scoreField({ kind: "verdict", pass: ["valid"], fail: ["invalid"] })).loose.map((l) => l.what)).toEqual([NO_SOURCE]);
    const asInput = loadManifest(world(chain(ok), { "s/x.json": { ...verdictLike, required: ["x"] }, "s/xs.json": { ...numbers("x", "score"), properties: { x: { type: "number" }, score: { type: "number" }, health: { enum: ["valid", "invalid"] } } } }));
    expect(asInput.loose.map((l) => `${l.file.split("/").pop()} ${l.at}`)).toEqual(["xs.json /properties/health", "a.yaml /driver/command"]);
  });
});
