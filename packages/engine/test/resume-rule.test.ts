import { afterAll, describe, expect, it } from "vitest";
import type { Definitions } from "../src/identity/documents.js";
import { interpret, type RunModel } from "../src/journal/model.js";
import { readJournal } from "../src/journal/reader.js";
import { resumeDecision, type ResumeOptions } from "../src/resume/rule.js";
import { createValidator } from "../src/validate.js";
import { removeTempDirs } from "./fixtures.js";
import { control, ended, example, failure, id, started, throughSummarize } from "./journal-fixtures.js";

afterAll(removeTempDirs);

const validator = createValidator();
const N1 = `sha256:${"1".repeat(64)}`;
const N2 = `sha256:${"2".repeat(64)}`;
const N3 = `sha256:${"3".repeat(64)}`;
const KEEP = "best-of-three/keep-most-precise";
/** Where a refusal says a stored definition is: its store path in the run, written out from its digest. */
const at = (digest: string) => `store/sha256/${digest.slice("sha256:".length)}`;

function modelOf(j: { file: string; store: Parameters<typeof interpret>[1] }): RunModel {
  return interpret(readJournal(j.file, validator), j.store, false);
}

/** The rule's verdict for the definitions in force changed by `edit`. */
function decide(model: RunModel, edit: (d: Definitions) => void, options: Partial<ResumeOptions> = {}) {
  const definitions = structuredClone(model.inForce);
  edit(definitions);
  return resumeDecision(model, { lock: model.runStarted.lock, definitions }, { acceptChanged: [], rerunChanged: false, ...options });
}

/** The example killed before keep-most-precise fired: lines 1 to 9. */
function beforeTheChoice() {
  const e = example();
  e.add(ended({ path: "best-of-three/sim-b", started: e.lines[5]!, failure: failure("output_invalid") }));
  e.add(e.sim("sim-c"));
  e.add(ended({ path: "best-of-three/sim-c", started: e.lines[7]!, output: { uncertainty: 0.049911 } }));
  return e;
}

const nothing = { changed: {}, accepted: {}, rerun: {}, notes: [] };

describe("the resume rule", () => {
  it("proceeds with no change, and ignores a team's node digest, which its parts make up", () => {
    const model = modelOf(throughSummarize().j);
    expect(decide(model, () => {})).toEqual(nothing);
    expect(decide(model, (d) => (d.nodes["best-of-three"] = N1))).toEqual(nothing);
  });

  it("proceeds after a change that nothing was produced under, and records it", () => {
    const { j, d } = beforeTheChoice();
    expect(decide(modelOf(j), (defs) => (defs.hyperedges[KEEP] = N1))).toEqual({ ...nothing, changed: { [KEEP]: [d.hyperedge, N1] } });
  });

  it("refuses a change that finished work was produced under, naming its line and the three ways on", () => {
    const { j, d } = throughSummarize();
    expect(decide(modelOf(j), (defs) => (defs.hyperedges[KEEP] = N1)).refusal).toBe(
      [
        "resume refused: a definition changed that finished work depends on.",
        `  hyperedge ${KEEP}`,
        `    in force: ${d.hyperedge} (since journal line 1)`,
        `    stored:   ${at(d.hyperedge)} in the run directory (pelagus-hyperedge/1)`,
        `    now:      ${N1}`,
        "    produced under it: journal line 10",
        "Restore the definition in force to continue this run, resume with --rerun-changed",
        `to run again everything that depends on it, or resume with --accept-changed ${KEEP}`,
        "to keep the finished work as it is.",
      ].join("\n"),
    );
  });

  it("runs it again with --rerun-changed, or keeps it with --accept-changed, and with both accepts what is named", () => {
    const { j, d } = throughSummarize();
    const model = modelOf(j);
    const both = (defs: Definitions) => {
      defs.hyperedges[KEEP] = N1;
      defs.nodes["best-of-three/sim-a"] = N2;
    };
    expect(decide(model, both, { rerunChanged: true })).toEqual({ ...nothing, rerun: { [KEEP]: [d.hyperedge, N1], "best-of-three/sim-a": [d.leaf, N2] } });
    expect(decide(model, both, { acceptChanged: [KEEP, "best-of-three/sim-a"] })).toEqual({
      ...nothing,
      accepted: { [KEEP]: { old: d.hyperedge, new: N1, note: "accepted without re-running" }, "best-of-three/sim-a": { old: d.leaf, new: N2, note: "accepted without re-running" } },
    });
    expect(decide(model, both, { acceptChanged: [KEEP], rerunChanged: true })).toEqual({
      ...nothing,
      accepted: { [KEEP]: { old: d.hyperedge, new: N1, note: "accepted without re-running" } },
      rerun: { "best-of-three/sim-a": [d.leaf, N2] },
    });
  });

  it("still refuses when one changed path is accepted and another, also produced under, is not named", () => {
    const { j, d } = throughSummarize();
    const refusal = decide(modelOf(j), (defs) => {
      for (const sim of ["sim-a", "sim-b", "sim-c"]) defs.nodes[`best-of-three/${sim}`] = N1;
    }, { acceptChanged: ["best-of-three/sim-a"] }).refusal!;
    // The leaf documents of these journals name an implementation the store does not hold, so no sources are named.
    expect(refusal.split("\n").slice(1, 11)).toEqual([
      "  node best-of-three/sim-b",
      `    in force: ${d.leaf} (since journal line 1)`,
      `    stored:   ${at(d.leaf)} in the run directory (pelagus-node/1)`,
      `    now:      ${N1}`,
      "    produced under it: journal line 6",
      "  node best-of-three/sim-c",
      `    in force: ${d.leaf} (since journal line 1)`,
      `    stored:   ${at(d.leaf)} in the run directory (pelagus-node/1)`,
      `    now:      ${N1}`,
      "    produced under it: journal line 8",
    ]);
  });

  it("notes a named path that nothing was produced under, and refuses one that did not change, has an attempt segment or is not in the team", () => {
    const { j, d } = beforeTheChoice();
    const model = modelOf(j);
    const keep = (defs: Definitions) => (defs.hyperedges[KEEP] = N1);
    expect(decide(model, keep, { acceptChanged: [KEEP] })).toEqual({ ...nothing, changed: { [KEEP]: [d.hyperedge, N1] }, notes: [`--accept-changed was not needed for ${KEEP}: nothing finished was produced under its earlier definition`] });
    expect(decide(model, keep, { acceptChanged: ["best-of-three/sim-a"] }).refusal).toBe("resume refused: --accept-changed best-of-three/sim-a: best-of-three/sim-a did not change");
    expect(decide(model, keep, { acceptChanged: ["best-of-three#2/sim-a"] }).refusal).toBe("resume refused: --accept-changed best-of-three#2/sim-a: a definition path has no attempt or body segments");
    expect(decide(model, keep, { acceptChanged: ["best-of-three/sim-a@2"] }).refusal).toBe("resume refused: --accept-changed best-of-three/sim-a@2: a definition path has no attempt or body segments");
    expect(decide(model, keep, { acceptChanged: ["best-of-three/sim-z"] }).refusal).toBe("resume refused: --accept-changed best-of-three/sim-z: there is no such definition path in this team");
  });

  it("refuses an added or removed instance or hyperedge whatever the options", () => {
    const model = modelOf(throughSummarize().j);
    const refusal = decide(model, (defs) => {
      delete defs.nodes["best-of-three/sim-c"];
      defs.hyperedges["best-of-three/extra"] = N1;
    }, { acceptChanged: [], rerunChanged: true }).refusal;
    expect(refusal).toBe(
      [
        "resume refused: the team's shape changed (an instance or a hyperedge was added or removed):",
        "  node best-of-three/sim-c removed",
        "  hyperedge best-of-three/extra added",
        "Restore the recorded team to continue this run, or start a new run.",
      ].join("\n"),
    );
  });

  it("notes a changed label", () => {
    const model = modelOf(throughSummarize().j);
    model.inForce.labels["best-of-three/sim-a"] = { id: "simulate" };
    expect(decide(model, (defs) => (defs.labels["best-of-three/sim-a"] = { id: "simulate", description: "new words" })).notes).toEqual([
      'the label of best-of-three/sim-a changed (labels are in no digest): {"id":"simulate"} -> {"id":"simulate","description":"new words"}',
    ]);
  });

  it("compares with the definitions in force, and counts work produced under any digest ever in force there", () => {
    const { j, lines, d } = throughSummarize();
    const leaf1 = j.store.putJson({ format: "pelagus-node/1", interface: "i", implementation: "m1" }).digest;
    j.append(control({ accepted: { "best-of-three/sim-a": { old: d.leaf, new: leaf1 } } })); // 13
    // A second attempt of sim-a under the accepted definition.
    const s = j.append(started({ path: "best-of-three/sim-a", attempt: 2, node: leaf1, parent: lines[1]!, firing: id(1) })); // 14
    j.append(ended({ path: "best-of-three/sim-a", attempt: 2, started: s, output: { uncertainty: 1 } })); // 15
    const model = modelOf(j);
    // Line 14 was produced under the definition in force (accepted at line 13), line 4 under the run's first one and kept.
    expect(decide(model, (defs) => (defs.nodes["best-of-three/sim-a"] = N2)).refusal).toBe(
      [
        "resume refused: a definition changed that finished work depends on.",
        "  node best-of-three/sim-a",
        `    in force: ${leaf1} (since journal line 13)`,
        `    stored:   ${at(leaf1)} in the run directory (pelagus-node/1)`,
        `    now:      ${N2}`,
        "    produced under it: journal line 14",
        "    kept under it: journal line 4",
        "Restore the definition in force to continue this run, resume with --rerun-changed",
        "to run again everything that depends on it, or resume with --accept-changed best-of-three/sim-a",
        "to keep the finished work as it is.",
      ].join("\n"),
    );
    expect(decide(model, (defs) => (defs.nodes["best-of-three/sim-a"] = leaf1))).toEqual(nothing);
  });

  it("counts work produced under the first digest after a later control put another in force", () => {
    const { j, d } = throughSummarize();
    j.append(control({ accepted: { "best-of-three/sim-c": { old: d.leaf, new: N1 } } }));
    // Nothing was produced under N1 (in force since the control at line 13); line 8 was produced under the first digest and kept.
    expect(decide(modelOf(j), (defs) => (defs.nodes["best-of-three/sim-c"] = N3)).refusal).toBe(
      [
        "resume refused: a definition changed that finished work depends on.",
        "  node best-of-three/sim-c",
        `    in force: ${N1} (since journal line 13)`,
        `    stored:   not in the run's store (it would be ${at(N1)})`,
        `    now:      ${N3}`,
        "    kept under it: journal line 8",
        "Restore the definition in force to continue this run, resume with --rerun-changed",
        "to run again everything that depends on it, or resume with --accept-changed best-of-three/sim-c",
        "to keep the finished work as it is.",
      ].join("\n"),
    );
  });

  it("refuses when a hyperedge and a node instance of the same path both changed (a journal written before ids were unique)", () => {
    const { j, d } = beforeTheChoice();
    const model = modelOf(j);
    model.inForce.nodes[KEEP] = d.leaf;
    expect(decide(model, (defs) => {
      defs.hyperedges[KEEP] = N1;
      defs.nodes[KEEP] = N2;
    }).refusal).toBe(`resume refused: ${KEEP} names both a node instance and a hyperedge, and both changed; a resume records changes by path and cannot tell them apart. Restore one of the two definitions, or start a new run.`);
  });
});
