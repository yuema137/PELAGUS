/**
 * Checks on the stages of one hyperedge: names they refer to, fields they
 * read, the number of units they can produce for their heads, and the static
 * compatibility of each tail with what admit accepts (K1).
 */
import type { CanonicalEndpoint, CanonicalHyperedge } from "@pelagus/spec";
import type { LoadedHyperedge } from "../model.js";
import { tailNamed } from "../values.js";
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
  checkNames(h, scope, report);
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

function checkNames(h: CanonicalHyperedge, scope: StageScope, report: Report): void {
  const heads = new Set(h.to.map((e) => e.instance));
  if (h.distribute.kind === "replicate") {
    for (const head of Object.keys(h.distribute.with)) {
      if (!heads.has(head)) report(pointer(scope.at, "with", head), `'${head}' is not a head of this hyperedge`, `use one of: ${[...heads].join(", ")}`);
    }
  }
  if (h.combine.kind === "map") {
    for (const [field, source] of Object.entries(h.combine.fields)) {
      if (!tailNamed(h, source.split(".")[0]!)) {
        report(pointer(scope.at, "combine", "fields", field), `'${source}' names no tail or role of this hyperedge`, "name a tail id or a role");
      }
    }
  }
  if (h.select.kind === "top-k" && h.combine.kind !== "rank" && h.combine.kind !== "program") {
    report(pointer(scope.at, "select"), `top-k needs a ranking, but combine is '${h.combine.kind}'`, "rank first (rank: <field>, order: min|max), or use select: first");
  }
}

/** How many units combine and select can produce at most; Infinity when a program decides. */
function maxUnits(h: CanonicalHyperedge): number {
  const combined = { pass: h.from.length, rank: h.from.length, collect: 1, map: 1, program: Infinity }[h.combine.kind];
  if (h.select.kind === "first") return Math.min(combined, 1);
  if (h.select.kind === "top-k") return Math.min(combined, h.select.k);
  return h.select.kind === "program" ? Infinity : combined;
}

function checkCardinality(h: CanonicalHyperedge, scope: StageScope, report: Report): void {
  const at = pointer(scope.at, "distribute");
  const units = maxUnits(h);
  const heads = h.to.length;
  const kind = h.distribute.kind;
  if (kind === "single" && heads !== 1) report(at, `single delivers to one head, but there are ${heads}`, "use replicate or per-item");
  if ((kind === "single" || kind === "replicate") && units > 1) {
    const many = units === Infinity ? "any number of" : `up to ${units}`;
    report(at, `${kind} delivers one unit, but combine and select can produce ${many} units`, "add keep: 1 (with rank), select: first, or collect");
  }
  if (kind === "per-item" && h.combine.kind === "pass" && h.from.length !== heads) {
    report(at, `per-item after pass pairs tail i with head i, but there are ${h.from.length} tails and ${heads} heads`, "list as many tails as heads");
  } else if (kind === "per-item" && units !== Infinity && units > heads) {
    report(at, `per-item can receive up to ${units} units for ${heads} heads`, `select at most ${heads} units (keep: ${heads})`);
  }
}

/** Fields read by rank, predicates and map must exist in the tails' output, when that can be told. */
function checkFields(h: CanonicalHyperedge, scope: StageScope, report: Report): void {
  const readByAll: { at: string; field: string }[] = h.admit.predicates.map((p, i) => ({ at: pointer(scope.at, "admit", "predicates", i), field: p.field }));
  if (h.combine.kind === "rank") readByAll.push({ at: pointer(scope.at, "combine"), field: h.combine.field });
  h.from.forEach((tail) => {
    const schema = tailSchema(tail, scope);
    for (const { at, field } of readByAll) {
      if (schema && "absent" in subSchema(schema, field)) report(at, `'${field}' is not in the output schema of tail '${tail.instance}'`, "correct the field name");
    }
  });
  if (h.combine.kind !== "map") return;
  for (const [field, source] of Object.entries(h.combine.fields)) {
    const [name, ...path] = source.split(".");
    const tail = tailNamed(h, name!);
    const schema = tail && tailSchema(tail, scope);
    if (schema && path.length > 0 && "absent" in subSchema(schema, path.join("."))) {
      report(pointer(scope.at, "combine", "fields", field), `'${path.join(".")}' is not in the output schema of '${name}'`, "correct the path");
    }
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
