/**
 * Combine: builds units from the admissible items, in declared order. Ties
 * keep declared order; completion order is never an input.
 *
 * Each kind is one descriptor: what it does, and the facts the loader and the
 * other stages need about it. A new kind is one more entry in `kinds`.
 */
import { type CanonicalCombine, type CanonicalEndpoint, type CanonicalHyperedge, type Combine, CombineProgramOutput, type CombineResult, type Item, type Unit } from "@pelagus/spec";
import { valueAt } from "../values.js";
import { runStageProgram } from "./stage-program.js";
import { type CanonicalContext, type StageContext, StageError, type StageProblem } from "./types.js";

/** The result, and the reason the firing is rejected when combine has nothing to build from. */
export interface Combined {
  result: CombineResult;
  shortfall?: string;
}

export interface CombineKind<S extends CanonicalCombine = CanonicalCombine, A extends Combine = Combine> {
  /** The canonical form of an authored stage of this kind, or what is wrong with it. */
  canonical(authored: A, context: CanonicalContext): S | StageProblem[];
  /** The most units it can yield from this many tails; undefined when only the run can tell. */
  maxUnits(tails: number): number | undefined;
  /** Each unit is one item and keeps its tail's position, so `per-item` pairs tail i with head i. */
  keepsPosition: boolean;
  /** Units come best first, so `top-k` can choose among them. */
  ranks: boolean;
  /** Each admissible item becomes a unit unchanged and in order, so admit may default to the heads' schemas. */
  passesItems: boolean;
  /** Fields it reads in the tails' values (`tail` undefined: in every tail), with where they are declared, for the load check. */
  fieldsRead?(spec: S): FieldRead[];
  /** Why an item's value cannot be combined, checked at admit so a dropped item is one rejected admission. */
  admission?(spec: S, value: unknown): string | undefined;
  run(spec: S, hyperedge: CanonicalHyperedge, admissible: Item[], context: StageContext): Promise<Combined>;
}

export interface FieldRead {
  field: string;
  tail?: number;
  /** Place of the declaration, relative to the combine stage. */
  at: string[];
}

const COMBINE_OUTPUT = { schema: CombineProgramOutput, expected: '{"units": [{"value": ..., "sources": [indices of admissible items]}]}' };

/** Each combine form by its kind, canonical and authored, so a kind's descriptor and its spec are typed together. */
type CanonicalForms = { [S in CanonicalCombine as S["kind"]]: S };
type AuthoredForms = { [S in Combine as S["kind"]]: S };
export type CombineKindName = keyof CanonicalForms;
type Kinds = { [K in CombineKindName]: CombineKind<CanonicalForms[K], AuthoredForms[K]> };

const asIs = <T>(authored: T) => authored;

const kinds: Kinds = {
  pass: {
    canonical: asIs,
    maxUnits: (tails) => tails,
    keepsPosition: true,
    ranks: false,
    passesItems: true,
    run: async (_spec, _h, admissible) => ({ result: { units: admissible.map(unitOf) } }),
  },
  collect: {
    canonical: asIs,
    maxUnits: () => 1,
    keepsPosition: false,
    ranks: false,
    passesItems: false,
    run: async (_spec, _h, admissible) => ({
      result: { units: [{ sources: admissible.map((i) => i.index), value: { items: admissible.map((i) => i.value) } }] },
    }),
  },
  map: {
    canonical: (authored, context) => resolveMap(authored, context.from),
    maxUnits: () => 1,
    keepsPosition: false,
    ranks: false,
    passesItems: false,
    fieldsRead: (spec) =>
      Object.entries(spec.fields).flatMap(([field, source]) => (source.path ? [{ field: source.path, tail: source.tail, at: ["fields", field] }] : [])),
    run: async (spec, _h, admissible) => combineMap(spec.fields, admissible),
  },
  rank: {
    canonical: asIs,
    maxUnits: (tails) => tails,
    keepsPosition: false,
    ranks: true,
    passesItems: false,
    fieldsRead: (spec) => [{ field: spec.field, at: [] }],
    admission: (spec, value) => (numberAt(value, spec.field) === undefined ? `rank: '${spec.field}' is missing or not a number` : undefined),
    run: async (spec, _h, admissible) => combineRank(admissible, spec.field, spec.order),
  },
  program: {
    canonical: (authored, context) => context.program(authored),
    maxUnits: () => undefined,
    keepsPosition: false,
    // A program may order its units, so top-k after it is allowed.
    ranks: true,
    passesItems: false,
    run: async (spec, _h, admissible, context) => {
      const output = (await runStageProgram("combine", spec, { items: admissible }, COMBINE_OUTPUT, context)) as { units: Unit[] };
      const all = admissible.map((i) => i.index);
      const units = output.units.map((u) => ({ sources: u.sources ?? all, value: u.value }));
      for (const unit of units) checkSources(unit.sources, all);
      return { result: { units } };
    },
  },
};

/** The descriptor of a combine kind. The loader refuses unknown kinds, so one here is an engine defect. */
export function combineKind<K extends CombineKindName>(kind: K): Kinds[K] {
  const descriptor = Object.hasOwn(kinds, kind) ? kinds[kind] : undefined;
  if (!descriptor) throw new Error(`no combine kind '${kind}'`);
  return descriptor;
}

/** The canonical form of an authored combine stage, or what is wrong with it. */
export function canonicalCombine<K extends CombineKindName>(authored: AuthoredForms[K] & { kind: K }, context: CanonicalContext): CanonicalForms[K] | StageProblem[] {
  return combineKind(authored.kind).canonical(authored, context);
}

/** The fields a combine stage reads in the tails' values. */
export function combineFieldsRead<K extends CombineKindName>(spec: CanonicalForms[K] & { kind: K }): FieldRead[] {
  return combineKind(spec.kind).fieldsRead?.(spec) ?? [];
}

/** Why a value cannot be combined by this stage, or undefined. */
export function combineAdmission<K extends CombineKindName>(spec: CanonicalForms[K] & { kind: K }, value: unknown): string | undefined {
  return combineKind(spec.kind).admission?.(spec, value);
}

/**
 * `map` names its sources as `<tail id or role>` or `<tail id or role>.<path>`.
 * They are resolved here, once, when the team loads, to the tail's position
 * and the path.
 */
function resolveMap(authored: Extract<Combine, { kind: "map" }>, from: CanonicalEndpoint[]): Extract<CanonicalCombine, { kind: "map" }> | StageProblem[] {
  const fields: Record<string, { tail: number; path?: string }> = {};
  const problems: StageProblem[] = [];
  for (const [field, ref] of Object.entries(authored.fields)) {
    const [name, ...path] = ref.split(".");
    const byRole = from.findIndex((t) => t.role === name);
    const tail = byRole >= 0 ? byRole : from.findIndex((t) => t.instance === name && !t.role);
    if (tail < 0) problems.push({ message: `'${ref}' names no tail or role of this hyperedge`, fix: "name a tail id or a role", at: ["fields", field] });
    else fields[field] = path.length > 0 ? { tail, path: path.join(".") } : { tail };
  }
  return problems.length > 0 ? problems : { kind: "map", fields };
}

export function combine(hyperedge: CanonicalHyperedge, admissible: Item[], context: StageContext): Promise<Combined> {
  return runCombine(hyperedge.combine, hyperedge, admissible, context);
}

function runCombine<K extends CombineKindName>(spec: CanonicalForms[K] & { kind: K }, hyperedge: CanonicalHyperedge, admissible: Item[], context: StageContext): Promise<Combined> {
  return combineKind(spec.kind).run(spec, hyperedge, admissible, context);
}

/** A program's unit may cite only admissible items, each once. */
function checkSources(sources: number[], admissible: number[]): void {
  const wrong = sources.find((i, at) => !admissible.includes(i) || sources.indexOf(i) !== at);
  if (wrong !== undefined) throw new StageError(`combine program cited item ${wrong} as a source, which is not an admissible item or is cited twice`);
}

function unitOf(item: Item): Unit {
  return { sources: [item.index], value: item.value };
}

/**
 * One unit assembled field by field, each from a tail (by position) and an
 * optional path in its value. A named tail that is not admissible leaves
 * nothing to build, so the firing is rejected; a path that does not resolve in
 * an admissible value is an error and fails the firing.
 */
function combineMap(fields: Record<string, { tail: number; path?: string }>, admissible: Item[]): Combined {
  const value: Record<string, unknown> = {};
  const sources = new Set<number>();
  for (const [field, source] of Object.entries(fields)) {
    const item = admissible.find((i) => i.index === source.tail);
    if (!item) return { result: { units: [] }, shortfall: `map needs tail ${source.tail + 1}, which is not admissible` };
    const lookup = source.path ? valueAt(item.value, source.path) : { found: true as const, value: item.value };
    if (!lookup.found) throw new StageError(`map: '${source.path}' does not resolve in the value of ${item.instance}`);
    value[field] = lookup.value;
    sources.add(item.index);
  }
  return { result: { units: [{ sources: [...sources].sort((a, b) => a - b), value }] } };
}

/** One unit per item, best first by a numeric field. Admit has already refused items without a number there. */
function combineRank(admissible: Item[], field: string, order: "min" | "max"): Combined {
  const ranked = admissible.map((item) => ({ item, value: numberAt(item.value, field)! }));
  // Array.prototype.sort is stable, so equal values keep declared order.
  ranked.sort((a, b) => (order === "min" ? a.value - b.value : b.value - a.value));
  return {
    result: {
      units: ranked.map((r) => unitOf(r.item)),
      ranking: ranked.map((r) => ({ item: r.item.index, value: r.value })),
    },
  };
}

function numberAt(value: unknown, field: string): number | undefined {
  const lookup = valueAt(value, field);
  return lookup.found && typeof lookup.value === "number" && Number.isFinite(lookup.value) ? lookup.value : undefined;
}
