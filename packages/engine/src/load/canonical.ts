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
  Endpoint,
  Hyperedge,
  Select,
  StageProgram,
  Validator,
} from "@pelagus/spec";
import { combineKind } from "../firing/combine.js";
import { distributeKind } from "../firing/distribute.js";
import { type Findings, pointer } from "./problems.js";

/** Wall-time limit of a validator or stage program that declares none. */
export const DEFAULT_STAGE_WALL_SECONDS = 60;

/** What the canonical form needs to know about the team around the hyperedge. */
export interface TeamFacts {
  /** True when this head's input schema has an `items` list, so it can take a collection. */
  headTakesList(head: string): boolean;
}

interface Where {
  file: string;
  at: string;
  findings: Findings;
}

export function canonicalHyperedge(id: string, entry: Hyperedge, facts: TeamFacts, where: Where): CanonicalHyperedge | undefined {
  const before = where.findings.problems.length;
  const from = endpointList(entry.from);
  const to = endpointList(entry.to);
  const authored = canonicalCombine(entry, from, to, facts, where);
  const combine = authored && resolveMap(authored, from, where);
  const select = canonicalSelect(entry, where);
  const distribute = canonicalDistribute(entry, from, to, where);
  const admit = combine && distribute ? canonicalAdmit(entry, combine, distribute, where) : undefined;
  if (where.findings.problems.length > before || !combine || !select || !distribute || !admit) return undefined;
  return {
    id,
    from,
    to,
    when: entry.when ?? { ready: "all" },
    admit,
    combine: withStageDefaults(combine),
    select: withStageDefaults(select),
    distribute: withStageDefaults(distribute),
  };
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

function canonicalCombine(entry: Hyperedge, from: CanonicalEndpoint[], to: CanonicalEndpoint[], facts: TeamFacts, where: Where): Combine | undefined {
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

function canonicalSelect(entry: Hyperedge, where: Where): Select | undefined {
  if (entry.keep !== undefined && entry.select) conflict(where, "keep", "select");
  if (entry.select) return entry.select;
  if (entry.keep !== undefined) return { kind: "top-k", k: entry.keep };
  return { kind: "all" };
}

function canonicalDistribute(entry: Hyperedge, from: CanonicalEndpoint[], to: CanonicalEndpoint[], where: Where): CanonicalDistribute | undefined {
  if (entry.with && entry.distribute) conflict(where, "with", "distribute");
  const stated = entry.distribute ?? (entry.with ? { kind: "replicate" as const, with: entry.with } : undefined);
  if (stated) {
    if (stated.kind === "replicate") return { kind: "replicate", with: stated.with ?? {} };
    if (stated.kind === "per-item") return { kind: "per-item", on_short: stated.on_short ?? "fail" };
    return stated;
  }
  if (to.length === 1) return { kind: "single" };
  if (from.length === 1) return { kind: "replicate", with: {} };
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
  return combineKind(combine).passesItems && distributeKind(distribute).passesUnit(distribute);
}

/**
 * `map` names its sources as `<tail id or role>` or `<tail id or role>.<path>`.
 * They are resolved here, once, to the tail's position and the path.
 */
function resolveMap(combine: Combine, from: CanonicalEndpoint[], where: Where): CanonicalCombine | undefined {
  if (combine.kind !== "map") return combine;
  const fields: Record<string, { tail: number; path?: string }> = {};
  for (const [field, ref] of Object.entries(combine.fields)) {
    const [name, ...path] = ref.split(".");
    const byRole = from.findIndex((t) => t.role === name);
    const tail = byRole >= 0 ? byRole : from.findIndex((t) => t.instance === name && !t.role);
    if (tail < 0) {
      where.findings.problem(where.file, pointer(where.at, "combine", "fields", field), `'${ref}' names no tail or role of this hyperedge`, "name a tail id or a role");
      continue;
    }
    fields[field] = path.length > 0 ? { tail, path: path.join(".") } : { tail };
  }
  return { kind: "map", fields };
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
    validators: (admit.validators ?? []).map(withWallSeconds),
    require: entry.require ?? admit.require ?? "all",
  };
}

function withWallSeconds<T extends Validator | StageProgram>(program: T): T {
  return { ...program, wall_seconds: program.wall_seconds ?? DEFAULT_STAGE_WALL_SECONDS };
}

function withStageDefaults<T extends CanonicalCombine | Select | CanonicalDistribute>(stage: T): T {
  return stage.kind === "program" ? (withWallSeconds(stage) as T) : stage;
}
