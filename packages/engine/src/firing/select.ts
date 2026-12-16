/**
 * Select: chooses units by index. The built-in kinds keep the combine order;
 * a select program returns indices in the order it wants, so it may reorder
 * units. Each kind is one descriptor; a new kind is one more entry in `kinds`.
 */
import { type Select, SelectProgramOutput, type Unit } from "@pelagus/spec";
import { runStageProgram, withWallSeconds } from "./stage-program.js";
import { type StageContext, StageError } from "./types.js";

export interface SelectKind<S extends Select = Select> {
  /** The canonical form of an authored stage of this kind. */
  canonical(authored: S): S;
  /** The most units it keeps of `units` (undefined: unknown until the run). */
  maxUnits(spec: S, units: number | undefined): number | undefined;
  /** It chooses by rank, so combine must yield a ranking. */
  needsRanking: boolean;
  run(spec: S, units: Unit[], context: StageContext): Promise<number[]>;
}

type Kinds = { [K in Select["kind"]]: SelectKind<Extract<Select, { kind: K }>> };

const indices = (units: Unit[]) => units.map((_, i) => i);
const atMost = (n: number, units: number | undefined) => (units === undefined ? n : Math.min(n, units));

const asIs = <T>(authored: T) => authored;

const kinds: Kinds = {
  all: { canonical: asIs, maxUnits: (_s, units) => units, needsRanking: false, run: async (_s, units) => indices(units) },
  first: { canonical: asIs, maxUnits: (_s, units) => atMost(1, units), needsRanking: false, run: async (_s, units) => indices(units).slice(0, 1) },
  "top-k": { canonical: asIs, maxUnits: (s, units) => atMost(s.k, units), needsRanking: true, run: async (s, units) => indices(units).slice(0, s.k) },
  program: { canonical: withWallSeconds, maxUnits: () => undefined, needsRanking: false, run: selectProgram },
};

export function selectKind(spec: Select): SelectKind {
  return kinds[spec.kind] as SelectKind;
}

export function select(spec: Select, units: Unit[], context: StageContext): Promise<number[]> {
  return selectKind(spec).run(spec, units, context);
}

async function selectProgram(spec: Extract<Select, { kind: "program" }>, units: Unit[], context: StageContext): Promise<number[]> {
  const { selected } = (await runStageProgram("select", spec, { units }, { schema: SelectProgramOutput, expected: '{"selected": [unit indices]}' }, context)) as { selected: number[] };
  const wrong = selected.find((i, at) => i >= units.length || selected.indexOf(i) !== at);
  if (wrong !== undefined) throw new StageError(`select program chose unit ${wrong}, which does not exist or is chosen twice`);
  return selected;
}
