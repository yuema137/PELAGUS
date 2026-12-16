/**
 * Distribute: decides what each head receives from the chosen units. It never
 * truncates: more units than heads fails the firing.
 */
import { type CanonicalHyperedge, type Delivery, DistributeProgramOutput, type Unit } from "@pelagus/spec";
import { runStageProgram } from "./stage-program.js";
import { type StageContext, StageError } from "./types.js";

/** Per head, delivered with a value or skipped with a reason. */
export type Distribution = { ok: true; deliveries: Delivery[] } | { ok: false; outcome: "failed"; reason: string };

export async function distribute(hyperedge: CanonicalHyperedge, units: Unit[], context: StageContext): Promise<Distribution> {
  const heads = hyperedge.to.map((e) => e.instance);
  const spec = hyperedge.distribute;
  switch (spec.kind) {
    case "single":
      return oneUnit(units, "single", (unit) => [{ head: heads[0]!, status: "delivered", value: unit.value }]);
    case "replicate":
      return oneUnit(units, "replicate", (unit) => heads.map((head) => ({ head, status: "delivered", value: withAdditions(unit.value, spec.with[head]) })));
    case "per-item":
      return perItem(hyperedge, heads, units, spec.on_short);
    case "program":
      return distributeProgram(heads, units, spec, context);
  }
}

function oneUnit(units: Unit[], kind: string, deliver: (unit: Unit) => Delivery[]): Distribution {
  if (units.length !== 1) return { ok: false, outcome: "failed", reason: `${kind} delivers one unit, but ${units.length} were selected` };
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
 * After `pass`, tail i pairs with head i: a tail whose item was filtered leaves
 * a hole at its own position, so one producer's result never reaches another
 * producer's consumer. After any other combine, the k-th unit goes to head k.
 */
function perItem(hyperedge: CanonicalHyperedge, heads: string[], units: Unit[], onShort: "fail" | "skip"): Distribution {
  if (units.length > heads.length) return { ok: false, outcome: "failed", reason: `per-item has ${units.length} units for ${heads.length} heads` };
  const byPosition = hyperedge.combine.kind === "pass";
  const unitFor = (k: number) => (byPosition ? units.find((u) => u.sources[0] === k) : units[k]);
  const deliveries: Delivery[] = heads.map((head, k) => {
    const unit = unitFor(k);
    return unit ? { head, status: "delivered", value: unit.value } : { head, status: "skipped", reason: `no unit for head ${k + 1} (${head})` };
  });
  const holes = deliveries.filter((d) => d.status === "skipped");
  if (holes.length > 0 && onShort === "fail") {
    return { ok: false, outcome: "failed", reason: `per-item has no unit for ${holes.map((d) => d.head).join(", ")} (on_short: fail)` };
  }
  return { ok: true, deliveries };
}

async function distributeProgram(heads: string[], units: Unit[], spec: { command: string[]; wall_seconds?: number; kind: "program" }, context: StageContext): Promise<Distribution> {
  const output = (await runStageProgram("distribute", spec, { units, heads }, DistributeProgramOutput, context)) as { deliveries: Record<string, unknown> };
  const unknown = Object.keys(output.deliveries).filter((h) => !heads.includes(h));
  if (unknown.length > 0) throw new StageError(`distribute program delivered to ${unknown.join(", ")}, which are not heads`);
  return {
    ok: true,
    deliveries: heads.map((head) =>
      head in output.deliveries ? { head, status: "delivered", value: output.deliveries[head] } : { head, status: "skipped", reason: "the distribute program gave it nothing" },
    ),
  };
}
