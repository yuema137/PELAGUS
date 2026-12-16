/**
 * Distribute: decides what each head receives from the chosen units. It never
 * truncates: more units than heads fails the firing. Each kind is one
 * descriptor; a new kind is one more entry in `kinds`.
 */
import { type CanonicalDistribute, type Delivery, type Distribute, DistributeProgramOutput, type Unit } from "@pelagus/spec";
import { runStageProgram } from "./stage-program.js";
import { type CanonicalContext, type StageContext, StageError, type StageProblem } from "./types.js";

/** Per head, delivered with a value or skipped with a reason; or the reason the firing fails. */
export type Distribution = { ok: true; deliveries: Delivery[] } | { ok: false; reason: string };

/** What the earlier stages of a hyperedge can hand to distribute, as known when the team loads. */
export interface Shape {
  tails: number;
  heads: string[];
  /** The most units combine and select can yield; undefined when only the run can tell. */
  units: number | undefined;
  /** Units keep their tail's position (see the combine descriptors). */
  keepsPosition: boolean;
}

/** Where units go at run time. */
export interface Placement {
  heads: string[];
  keepsPosition: boolean;
  /** Why the head at position k has no unit, naming the cause. */
  holeReason(k: number): string;
}

export interface DistributeKind<S extends CanonicalDistribute = CanonicalDistribute, A extends Distribute = Distribute> {
  /** The canonical form of an authored stage of this kind, with its defaults written out. */
  canonical(authored: A, context: CanonicalContext): S;
  /** It hands the one unit to its heads unchanged, so admit may default to the heads' schemas. */
  passesUnit(spec: S): boolean;
  /** What cannot work for this shape, as { message, fix }; checked when the team loads. */
  problems(spec: S, shape: Shape): StageProblem[];
  run(spec: S, units: Unit[], placement: Placement, context: StageContext): Promise<Distribution>;
}

/** Each distribute form by its kind, canonical and authored, so a kind's descriptor and its spec are typed together. */
type CanonicalForms = { [S in CanonicalDistribute as S["kind"]]: S };
type AuthoredForms = { [S in Distribute as S["kind"]]: S };
export type DistributeKindName = keyof CanonicalForms;
type Kinds = { [K in DistributeKindName]: DistributeKind<CanonicalForms[K], AuthoredForms[K]> };

const kinds: Kinds = {
  single: {
    canonical: (authored) => authored,
    passesUnit: () => true,
    problems: (_s, shape) => [
      ...(shape.heads.length !== 1 ? [{ message: `single delivers to one head, but there are ${shape.heads.length}`, fix: "use replicate or per-item" }] : []),
      ...oneUnitProblems("single", shape),
    ],
    run: async (_s, units, placement) => oneUnit(units, "single", (unit) => [{ head: placement.heads[0]!, status: "delivered", value: unit.value }]),
  },
  replicate: {
    canonical: (authored) => ({ kind: "replicate", with: authored.with ?? {} }),
    passesUnit: (s) => Object.keys(s.with).length === 0,
    problems: (s, shape) => [
      ...Object.keys(s.with)
        .filter((head) => !shape.heads.includes(head))
        .map((head) => ({ message: `'${head}' is not a head of this hyperedge`, fix: `use one of: ${shape.heads.join(", ")}`, at: ["with", head] })),
      ...oneUnitProblems("replicate", shape),
    ],
    run: async (s, units, placement) =>
      oneUnit(units, "replicate", (unit) => placement.heads.map((head) => ({ head, status: "delivered", value: withAdditions(unit.value, s.with[head]) }))),
  },
  "per-item": {
    canonical: (authored) => ({ kind: "per-item", on_short: authored.on_short ?? "fail" }),
    passesUnit: () => false,
    problems: (_s, shape) => {
      const heads = shape.heads.length;
      if (shape.keepsPosition && shape.tails !== heads) {
        return [{ message: `per-item pairs tail i with head i here, but there are ${shape.tails} tails and ${heads} heads`, fix: "list as many tails as heads" }];
      }
      if (shape.units !== undefined && shape.units > heads) {
        return [{ message: `per-item can receive up to ${shape.units} units for ${heads} heads`, fix: `select at most ${heads} units (keep: ${heads})` }];
      }
      return [];
    },
    run: async (s, units, placement) => perItem(units, placement, s.on_short),
  },
  program: { canonical: (authored, context) => context.program(authored), passesUnit: () => false, problems: () => [], run: distributeProgram },
};

/** The descriptor of a distribute kind. The loader refuses unknown kinds, so one here is an engine defect. */
export function distributeKind<K extends DistributeKindName>(kind: K): Kinds[K] {
  const descriptor = Object.hasOwn(kinds, kind) ? kinds[kind] : undefined;
  if (!descriptor) throw new Error(`no distribute kind '${kind}'`);
  return descriptor;
}

/** The canonical form of an authored distribute stage. */
export function canonicalDistribute<K extends DistributeKindName>(authored: AuthoredForms[K] & { kind: K }, context: CanonicalContext): CanonicalForms[K] {
  return distributeKind(authored.kind).canonical(authored, context);
}

/** Whether a distribute stage hands its one unit to the heads unchanged. */
export function distributePassesUnit<K extends DistributeKindName>(spec: CanonicalForms[K] & { kind: K }): boolean {
  return distributeKind(spec.kind).passesUnit(spec);
}

/** What cannot work for this shape, checked when the team loads. */
export function distributeProblems<K extends DistributeKindName>(spec: CanonicalForms[K] & { kind: K }, shape: Shape): StageProblem[] {
  return distributeKind(spec.kind).problems(spec, shape);
}

export function distribute<K extends DistributeKindName>(spec: CanonicalForms[K] & { kind: K }, units: Unit[], placement: Placement, context: StageContext): Promise<Distribution> {
  return distributeKind(spec.kind).run(spec, units, placement, context);
}

/** A kind that delivers one unit cannot follow stages that may yield more; unknown counts are checked at run time. */
function oneUnitProblems(kind: string, shape: Shape): StageProblem[] {
  if (shape.units === undefined || shape.units <= 1) return [];
  return [{ message: `${kind} delivers one unit, but combine and select can produce up to ${shape.units} units`, fix: "add keep: 1 (with rank), select: first, or collect" }];
}

function oneUnit(units: Unit[], kind: string, deliver: (unit: Unit) => Delivery[]): Distribution {
  if (units.length !== 1) return { ok: false, reason: `${kind} delivers one unit, but ${units.length} were selected` };
  return { ok: true, deliveries: deliver(units[0]!) };
}

/** A shallow merge in which an added field replaces an existing one. */
function withAdditions(value: unknown, additions: object | undefined): unknown {
  if (!additions || Object.keys(additions).length === 0) return value;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new StageError(`replicate cannot add fields to a value that is not an object (${JSON.stringify(value)})`);
  }
  return { ...value, ...additions };
}

/**
 * When units keep their tail's position, tail i pairs with head i and a tail
 * whose item was dropped leaves a hole at its own position, so one producer's
 * result never reaches another producer's consumer. Otherwise the k-th unit
 * goes to head k.
 */
function perItem(units: Unit[], placement: Placement, onShort: "fail" | "skip"): Distribution {
  const { heads } = placement;
  if (units.length > heads.length) return { ok: false, reason: `per-item has ${units.length} units for ${heads.length} heads` };
  const unitFor = (k: number) => (placement.keepsPosition ? units.find((u) => u.sources[0] === k) : units[k]);
  const deliveries: Delivery[] = heads.map((head, k) => {
    const unit = unitFor(k);
    return unit ? { head, status: "delivered", value: unit.value } : { head, status: "skipped", reason: placement.holeReason(k) };
  });
  const holes = deliveries.filter((d) => d.status === "skipped");
  if (holes.length > 0 && onShort === "fail") {
    return { ok: false, reason: `per-item has no unit for ${holes.map((d) => `${d.head} (${d.reason})`).join(", ")}; on_short is fail` };
  }
  return { ok: true, deliveries };
}

async function distributeProgram(spec: CanonicalForms["program"], units: Unit[], placement: Placement, context: StageContext): Promise<Distribution> {
  const { heads } = placement;
  const output = (await runStageProgram("distribute", spec, { units, heads }, { schema: DistributeProgramOutput, expected: '{"deliveries": {"<head>": value}}' }, context)) as { deliveries: Record<string, unknown> };
  const unknown = Object.keys(output.deliveries).filter((h) => !heads.includes(h));
  if (unknown.length > 0) throw new StageError(`distribute program delivered to ${unknown.join(", ")}, which are not heads`);
  return {
    ok: true,
    deliveries: heads.map((head) =>
      Object.hasOwn(output.deliveries, head) ? { head, status: "delivered", value: output.deliveries[head] } : { head, status: "skipped", reason: "the distribute program gave it nothing" },
    ),
  };
}
