/**
 * Checks on the stages of one hyperedge: names they refer to, fields they
 * read, the number of units they can produce for their heads, and the static
 * compatibility of each tail with what admit accepts (K1).
 */
import type { CanonicalEndpoint, CanonicalHyperedge } from "@pelagus/spec";
import type { LoadedHyperedge } from "../model.js";
import { combineKind } from "../firing/combine.js";
import { distributeKind } from "../firing/distribute.js";
import { selectKind } from "../firing/select.js";
import { compat, subSchema } from "./compat.js";
import { type Findings, pointer } from "./problems.js";

export interface StageScope {
  file: string;
  at: string;
  /** Output schema of a tail instance (`input`: the team's input schema). */
  outputOf(instance: string): object | undefined;
}

export function checkStages(hyperedge: LoadedHyperedge, scope: StageScope, findings: Findings): void {
  const h = hyperedge.definition;
  const report = (at: string, message: string, fix: string) => findings.problem(scope.file, at, message, fix);
  checkRoles(h, scope, report);
  checkAdmit(h, scope, report);
  checkRanking(h, scope, report);
  checkCardinality(h, scope, report);
  checkFields(h, scope, report);
  checkAccepts(hyperedge, scope, report);
}

type Report = (at: string, message: string, fix: string) => void;

function checkRoles(h: CanonicalHyperedge, scope: StageScope, report: Report): void {
  const names = new Set<string>();
  h.from.forEach((t, i) => {
    if (!t.role) return;
    if (names.has(t.role) || h.from.some((o) => o !== t && o.instance === t.role)) {
      report(pointer(scope.at, "from", i, "role"), `role '${t.role}' names another tail too`, "give each tail a distinct role");
    }
    names.add(t.role);
  });
}

function checkAdmit(h: CanonicalHyperedge, scope: StageScope, report: Report): void {
  const required = h.from.filter((t) => !t.optional).length;
  if (typeof h.admit.require === "number" && h.admit.require > required) {
    report(pointer(scope.at, "require"), `require: ${h.admit.require} can never be met with ${required} non-optional tails`, `use a number from 1 to ${required}, any, or all`);
  }
  h.admit.predicates.forEach((p, i) => {
    if (p.op === "in" && !Array.isArray(p.value)) report(pointer(scope.at, "admit", "predicates", i, "value"), "op 'in' needs a list of values", "make value a list");
  });
}

function checkRanking(h: CanonicalHyperedge, scope: StageScope, report: Report): void {
  const combine = combineKind(h.combine);
  if (selectKind(h.select).needsRanking && !combine.ranks) {
    report(pointer(scope.at, "select"), `${h.select.kind} needs a ranking, but combine is '${h.combine.kind}'`, "rank first (rank: <field>, order: min|max), or use select: first");
  }
}

/** Whether distribute can work with what combine and select can yield, as their descriptors state it. */
function checkCardinality(h: CanonicalHyperedge, scope: StageScope, report: Report): void {
  const combine = combineKind(h.combine);
  const shape = {
    tails: h.from.length,
    heads: h.to.map((e) => e.instance),
    units: selectKind(h.select).maxUnits(h.select, combine.maxUnits(h.from.length)),
    keepsPosition: combine.keepsPosition,
  };
  for (const p of distributeKind(h.distribute).problems(h.distribute, shape)) report(pointer(scope.at, "distribute", ...(p.at ?? [])), p.message, p.fix);
}

/** Fields read by predicates and by the combine stage must exist in the tails' output, when that can be told. */
function checkFields(h: CanonicalHyperedge, scope: StageScope, report: Report): void {
  const reads = [
    ...h.admit.predicates.map((p, i) => ({ field: p.field, tail: undefined as number | undefined, at: pointer(scope.at, "admit", "predicates", i) })),
    ...(combineKind(h.combine).fieldsRead?.(h.combine) ?? []).map((r) => ({ field: r.field, tail: r.tail, at: pointer(scope.at, "combine", ...r.at) })),
  ];
  for (const read of reads) {
    h.from.forEach((tail, i) => {
      if (read.tail !== undefined && read.tail !== i) return;
      const schema = tailSchema(tail, scope);
      if (schema && "absent" in subSchema(schema, read.field)) report(read.at, `'${read.field}' is not in the output schema of tail '${tail.instance}'`, "correct the field name");
    });
  }
}

function tailSchema(tail: CanonicalEndpoint, scope: StageScope): object | undefined {
  const output = scope.outputOf(tail.instance);
  if (!output || !tail.field) return output;
  const sub = subSchema(output, tail.field);
  return "found" in sub ? sub.found : undefined;
}

/** K1: a tail whose output can never satisfy what admit accepts is refused before any run. */
function checkAccepts(hyperedge: LoadedHyperedge, scope: StageScope, report: Report): void {
  hyperedge.definition.from.forEach((tail, i) => {
    const output = scope.outputOf(tail.instance);
    if (!output) return;
    const produced = tail.field ? subSchema(output, tail.field) : { found: output };
    if ("absent" in produced) {
      report(pointer(scope.at, "from", i), `field '${tail.field}' is not in the output schema of '${tail.instance}'`, "correct the field path");
    }
    if (!("found" in produced)) return;
    for (const accepts of hyperedge.accepts) {
      const result = compat(produced.found, accepts);
      if (result.verdict === "cannot") {
        report(pointer(scope.at, "from", i), `tail '${tail.instance}' can never be admitted: ${result.reason}`, "change the tail, the head, or give admit an accepts schema that the tail can satisfy");
      }
    }
  });
}
