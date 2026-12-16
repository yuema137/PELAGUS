/**
 * Select: chooses units by index. The built-in kinds keep the combine order;
 * a select program returns indices in the order it wants, so it may reorder
 * units. Each kind is one descriptor; a new kind is one more entry in `kinds`.
 */
import { type CanonicalSelect, type Select, SelectProgramOutput, type Unit } from "@pelagus/spec";
import { runStageProgram } from "./stage-program.js";
import { type CanonicalContext, type StageContext, StageError } from "./types.js";

export interface SelectKind<S extends CanonicalSelect = CanonicalSelect, A extends Select = Select> {
  /** The canonical form of an authored stage of this kind. */
  canonical(authored: A, context: CanonicalContext): S;
  /** The most units it keeps of `units` (undefined: unknown until the run). */
  maxUnits(spec: S, units: number | undefined): number | undefined;
  /** It chooses by rank, so combine must yield a ranking. */
  needsRanking: boolean;
  run(spec: S, units: Unit[], context: StageContext): Promise<number[]>;
}

/** Each select form by its kind, canonical and authored, so a kind's descriptor and its spec are typed together. */
type CanonicalForms = { [S in CanonicalSelect as S["kind"]]: S };
type AuthoredForms = { [S in Select as S["kind"]]: S };
export type SelectKindName = keyof CanonicalForms;
type Kinds = { [K in SelectKindName]: SelectKind<CanonicalForms[K], AuthoredForms[K]> };

const indices = (units: Unit[]) => units.map((_, i) => i);
const atMost = (n: number, units: number | undefined) => (units === undefined ? n : Math.min(n, units));

const asIs = <T>(authored: T) => authored;

const kinds: Kinds = {
  all: { canonical: asIs, maxUnits: (_s, units) => units, needsRanking: false, run: async (_s, units) => indices(units) },
  first: { canonical: asIs, maxUnits: (_s, units) => atMost(1, units), needsRanking: false, run: async (_s, units) => indices(units).slice(0, 1) },
  "top-k": { canonical: asIs, maxUnits: (s, units) => atMost(s.k, units), needsRanking: true, run: async (s, units) => indices(units).slice(0, s.k) },
  program: { canonical: (authored, context) => context.program(authored), maxUnits: () => undefined, needsRanking: false, run: selectProgram },
};

/** The descriptor of a select kind. The loader refuses unknown kinds, so one here is an engine defect. */
export function selectKind<K extends SelectKindName>(kind: K): Kinds[K] {
  const descriptor = Object.hasOwn(kinds, kind) ? kinds[kind] : undefined;
  if (!descriptor) throw new Error(`no select kind '${kind}'`);
  return descriptor;
}

/** The canonical form of an authored select stage. */
export function canonicalSelect<K extends SelectKindName>(authored: AuthoredForms[K] & { kind: K }, context: CanonicalContext): CanonicalForms[K] {
  return selectKind(authored.kind).canonical(authored, context);
}

/** The most units a select stage keeps of `units` (undefined: unknown until the run). */
export function selectMaxUnits<K extends SelectKindName>(spec: CanonicalForms[K] & { kind: K }, units: number | undefined): number | undefined {
  return selectKind(spec.kind).maxUnits(spec, units);
}

export function select<K extends SelectKindName>(spec: CanonicalForms[K] & { kind: K }, units: Unit[], context: StageContext): Promise<number[]> {
  return selectKind(spec.kind).run(spec, units, context);
}

async function selectProgram(spec: CanonicalForms["program"], units: Unit[], context: StageContext): Promise<number[]> {
  const { selected } = (await runStageProgram("select", spec, { units }, { schema: SelectProgramOutput, expected: '{"selected": [unit indices]}' }, context)) as { selected: number[] };
  const wrong = selected.find((i, at) => i >= units.length || selected.indexOf(i) !== at);
  if (wrong !== undefined) throw new StageError(`select program chose unit ${wrong}, which does not exist or is chosen twice`);
  return selected;
}
