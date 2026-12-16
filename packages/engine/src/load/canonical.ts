/**
 * Short form to canonical form. A hyperedge entry may leave defaults out and
 * use shorthands (`with`, `rank` + `order` + `keep`, `collect`, `require`);
 * the canonical definition has every stage and default written out, so a
 * record never depends on what a default was at the time.
 */
import type {
  CanonicalAdmit,
  CanonicalCombine,
  CanonicalDistribute,
  CanonicalEndpoint,
  CanonicalHyperedge,
  Combine,
  Distribute,
  Endpoint,
  Hyperedge,
  Select,
} from "@pelagus/spec";
import { canonicalCombine, combineKind } from "../firing/combine.js";
import { canonicalDistribute, distributePassesUnit } from "../firing/distribute.js";
import { canonicalSelect } from "../firing/select.js";
import { withWallSeconds } from "../firing/stage-program.js";
import type { CanonicalContext, StageProblem } from "../firing/types.js";
import { pointer } from "../json-pointer.js";
import type { Findings } from "./problems.js";
import { effectiveSources } from "./sources.js";

/** What the canonical form needs to know about the team around the hyperedge. */
export interface TeamFacts {
  /** True when this head's input schema has an `items` list, so it can take a collection. */
  headTakesList(head: string): boolean;
}

interface Where {
  file: string;
  at: string;
  /** Directory of the team manifest: validators and stage programs run there. */
  dir: string;
  findings: Findings;
}

export function canonicalHyperedge(id: string, entry: Hyperedge, facts: TeamFacts, where: Where): CanonicalHyperedge | undefined {
  const before = where.findings.problems.length;
  const from = endpointList(entry.from);
  const to = endpointList(entry.to);
  const authoredCombine = chooseCombine(entry, from, to, facts, where);
  const combine = authoredCombine && written(canonicalCombine(authoredCombine, stageContext(from, "combine", where)), "combine", where);
  const authoredSelect = chooseSelect(entry, where);
  const select = canonicalSelect(authoredSelect, stageContext(from, "select", where));
  const authoredDistribute = chooseDistribute(entry, from, to, where);
  const distribute = authoredDistribute && canonicalDistribute(authoredDistribute, stageContext(from, "distribute", where));
  const admit = combine && distribute ? canonicalAdmit(entry, combine, distribute, where) : undefined;
  if (where.findings.problems.length > before || !combine || !select || !distribute || !admit) return undefined;
  return {
    id,
    from,
    to,
    when: entry.when ?? { ready: "all" },
    admit,
    combine,
    select,
    distribute,
  };
}

/** What a stage kind needs to write its canonical form; a program stage is placed at the stage's own pointer. */
function stageContext(from: CanonicalEndpoint[], stage: string, where: Where): CanonicalContext {
  return { from, program: (authored) => canonicalProgram(authored, pointer(where.at, stage), where) };
}

/** A validator or stage program with its defaults written out: effective sources and a wall-time limit. */
function canonicalProgram<P extends { command: string[]; sources?: string[]; wall_seconds?: number }>(program: P, at: string, where: Where): P & { sources: string[]; wall_seconds: number } {
  const sources = effectiveSources(program.command, program.sources, { file: where.file, at, dir: where.dir }, where.findings);
  return { ...withWallSeconds(program), sources };
}

/** A stage's canonical form, or its problems reported at the stage's place. */
function written<S>(result: S | StageProblem[], stage: string, where: Where): S | undefined {
  if (!Array.isArray(result)) return result;
  for (const p of result) where.findings.problem(where.file, pointer(where.at, stage, ...(p.at ?? [])), p.message, p.fix);
  return undefined;
}

/** The endpoints of `from` or `to` as a list of canonical endpoints. */
export function endpointList(value: Hyperedge["from"]): CanonicalEndpoint[] {
  const list = Array.isArray(value) ? value : [value];
  return list.map((e) => (typeof e === "string" ? parseEndpoint(e) : canonicalEndpoint(e)));
}

/** `sim-a` or `sim-a.result.score`. */
function parseEndpoint(text: string): CanonicalEndpoint {
  const [instance, ...path] = text.split(".");
  return path.length > 0 ? { instance: instance!, field: path.join("."), optional: false } : { instance: instance!, optional: false };
}

function canonicalEndpoint(e: Endpoint): CanonicalEndpoint {
  return { ...e, optional: e.optional ?? false };
}

/** Reports a shorthand given together with the stage it stands for. */
function conflict(where: Where, shorthand: string, stage: string): void {
  where.findings.problem(where.file, pointer(where.at, shorthand), `'${shorthand}' is a shorthand for '${stage}', and '${stage}' is also given`, `keep one of the two`);
}

/** The combine stage as authored: stated, given by a shorthand, or the default for this many tails and heads. */
function chooseCombine(entry: Hyperedge, from: CanonicalEndpoint[], to: CanonicalEndpoint[], facts: TeamFacts, where: Where): Combine | undefined {
  if (entry.rank !== undefined && entry.combine) conflict(where, "rank", "combine");
  if (entry.collect && entry.combine) conflict(where, "collect", "combine");
  if (entry.rank !== undefined && entry.collect) conflict(where, "rank", "collect");
  if (entry.order !== undefined && entry.rank === undefined) {
    where.findings.problem(where.file, pointer(where.at, "order"), "'order' needs 'rank'", "add rank: <field>, or remove order");
  }
  if (entry.combine) return entry.combine;
  if (entry.rank !== undefined) {
    if (entry.order) return { kind: "rank", field: entry.rank, order: entry.order };
    where.findings.problem(where.file, pointer(where.at, "rank"), "'rank' needs 'order' (min or max)", "add order: min or order: max");
    return undefined;
  }
  if (entry.collect || (from.length > 1 && to.length === 1 && facts.headTakesList(to[0]!.instance))) return { kind: "collect" };
  if (from.length === 1) return { kind: "pass" };
  where.findings.problem(
    where.file,
    where.at,
    `combine must be stated: ${from.length} tails feed ${to.length === 1 ? "a head whose input has no 'items' list" : `${to.length} heads`}`,
    "add combine (pass, collect, map or rank), or the shorthand rank or collect",
  );
  return undefined;
}

function chooseSelect(entry: Hyperedge, where: Where): Select {
  if (entry.keep !== undefined && entry.select) conflict(where, "keep", "select");
  if (entry.select) return entry.select;
  if (entry.keep !== undefined) return { kind: "top-k", k: entry.keep };
  return { kind: "all" };
}

function chooseDistribute(entry: Hyperedge, from: CanonicalEndpoint[], to: CanonicalEndpoint[], where: Where): Distribute | undefined {
  if (entry.with && entry.distribute) conflict(where, "with", "distribute");
  const stated = entry.distribute ?? (entry.with ? { kind: "replicate" as const, with: entry.with } : undefined);
  if (stated) return stated;
  if (to.length === 1) return { kind: "single" };
  if (from.length === 1) return { kind: "replicate" };
  where.findings.problem(
    where.file,
    where.at,
    `distribute must be stated: ${from.length} tails feed ${to.length} heads`,
    "add distribute (replicate or per-item)",
  );
  return undefined;
}

/** Items reach the heads unchanged when combine passes them on and distribute hands its unit on as it is. */
function deliversItemsUnchanged(combine: CanonicalCombine, distribute: CanonicalDistribute): boolean {
  return combineKind(combine.kind).passesItems && distributePassesUnit(distribute);
}

function canonicalAdmit(entry: Hyperedge, combine: CanonicalCombine, distribute: CanonicalDistribute, where: Where): CanonicalAdmit {
  const admit = entry.admit === "open" ? { accepts: "none" as const } : (entry.admit ?? {});
  if (entry.require !== undefined && admit.require !== undefined) conflict(where, "require", "admit.require");
  if (entry.admit === "open") where.findings.loosePoint(where.file, pointer(where.at, "admit"), "admit: open (no schema check before combine)");
  const unchanged = deliversItemsUnchanged(combine, distribute);
  if (admit.accepts === "heads" && !unchanged) {
    where.findings.problem(
      where.file,
      pointer(where.at, "admit", "accepts"),
      "accepts: heads applies only when items reach the heads unchanged (pass with single, or replicate without with)",
      "give accepts a schema, or leave it out and let the delivery check decide",
    );
  }
  return {
    accepts: admit.accepts ?? (unchanged ? "heads" : "none"),
    predicates: admit.predicates ?? [],
    validators: (admit.validators ?? []).map((v, i) => canonicalProgram(v, pointer(where.at, "admit", "validators", i), where)),
    require: entry.require ?? admit.require ?? "all",
  };
}
