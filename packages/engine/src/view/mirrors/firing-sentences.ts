/**
 * The firing sentence table: for every stage kind, how its setting is shown
 * and what that setting does, in a plain sentence for a reader who has never
 * seen PELAGUS; and the clauses a hand-off's rule and decision are told in.
 * These are not the spec's descriptions: those describe each form's type for
 * agents (tails, units, heads); a page says what this setting did with these
 * results. A kind added to the spec without an entry here fails to
 * type-check, and its test.
 */
import type { CanonicalAdmit, CanonicalCombine, CanonicalDistribute, CanonicalEndpoint, CanonicalHyperedge, CanonicalSelect } from "@pelagus/spec";
import { code } from "./page.js";
import { orderWords } from "./vocabulary.js";

type Kind<U> = U extends { kind: infer K } ? K & string : never;
type Spec<U, K> = Extract<U, { kind: K }>;
/** A stage's setting as shown, and what it does. */
type Row = [setting: string, meaning: string];
type Table<U> = { [K in Kind<U>]: (spec: Spec<U, K>, definition: CanonicalHyperedge) => Row };

const program = (spec: { command: string[] }, does: string): Row => [`${code("program")}: ${code(spec.command.join(" "))}`, `a program of the team's own ${does}`];

/** How each combine kind's setting is shown, and what it does. */
export const COMBINE: Table<CanonicalCombine> = {
  pass: () => [code("pass"), "passes each accepted result on as it is"],
  collect: () => [code("collect"), "gathers every accepted result into one list"],
  map: (spec, definition) => [
    `${code("map")}: ${Object.entries(spec.fields).map(([field, source]) => `${field} ← ${tailName(definition.from[source.tail])}${source.path ? `.${source.path}` : ""}`).join(", ")}`,
    "builds one result, each field taken from the named source",
  ],
  rank: (spec) => [`${code(`rank: ${spec.field}`)}, ${code(`order: ${spec.order}`)}`, `orders the accepted results by ${spec.field}, ${orderWords(spec.order)}`],
  program: (spec) => program(spec, "makes the results from the accepted ones"),
};

export const SELECT: Table<CanonicalSelect> = {
  all: () => [code("all"), "keeps every result"],
  first: () => [code("first"), "keeps the first result"],
  "top-k": (spec) => [`${code("top-k")}, ${code(`k: ${spec.k}`)}`, `keeps the first ${spec.k} of that order`],
  program: (spec) => program(spec, "chooses which results to keep"),
};

export const DISTRIBUTE: Table<CanonicalDistribute> = {
  single: () => [code("single"), "hands the one result to the one receiver"],
  replicate: (spec) =>
    Object.keys(spec.with).length === 0
      ? [code("replicate"), "hands the same result to every receiver"]
      : [`${code("replicate")}, ${code("with")} ${Object.entries(spec.with).map(([head, add]) => `${head}: ${code(JSON.stringify(add))}`).join(", ")}`, "hands the same result to every receiver, adding each receiver's own settings"],
  "per-item": (spec) => [`${code("per-item")}, ${code(`on_short: ${spec.on_short}`)}`, `hands each result to its own receiver; a receiver left without one ${spec.on_short === "fail" ? "makes the hand-off fail" : "is not run"}`],
  program: (spec) => program(spec, "decides what each receiver gets"),
};

/** The admit stage: how many sources must have succeeded, and what else it checks. */
function admitRow(admit: CanonicalAdmit): Row {
  const accepts = admit.accepts === "none" ? [] : [code(`accepts: ${typeof admit.accepts === "string" ? admit.accepts : "a schema"}`)];
  const checks = [...admit.predicates.map((p) => code(`${p.field} ${p.op} ${JSON.stringify(p.value)}`)), ...admit.validators.map((v) => `check ${code(v.id)}`)];
  const enough = admit.require === "all" ? "every source succeeded" : admit.require === "any" ? "at least one source succeeded" : `at least ${admit.require} sources succeeded`;
  const also = [...(admit.accepts === "none" ? [] : ["checks each result against what the receivers accept"]), ...(checks.length > 0 ? ["keeps only results that pass the listed checks"] : [])];
  return [[code(`require: ${admit.require}`), ...accepts, ...checks].join(", "), [`goes ahead when ${enough}`, ...also].join("; ")];
}

/** A stage's row, by its kind's entry in the table. */
function row<U extends { kind: string }>(table: Table<U>, spec: U, definition: CanonicalHyperedge): Row {
  return (table[spec.kind as Kind<U>] as (spec: U, definition: CanonicalHyperedge) => Row)(spec, definition);
}

/** The rule of a hand-off, one row per stage: the stage, its setting, and what that setting does. */
export function ruleRows(definition: CanonicalHyperedge): [stage: string, setting: string, meaning: string][] {
  return [
    ["admit", ...admitRow(definition.admit)],
    ["combine", ...row(COMBINE, definition.combine, definition)],
    ["select", ...row(SELECT, definition.select, definition)],
    ["distribute", ...row(DISTRIBUTE, definition.distribute, definition)],
  ];
}

/** The rule of a hand-off as clauses: "ranked by uncertainty, smaller first", "kept 1". */
export function ruleClauses(definition: CanonicalHyperedge): string[] {
  const { combine, select } = definition;
  const ranked = combine.kind === "rank" ? [`ranked by ${combine.field}, ${orderWords(combine.order)}`] : combine.kind === "program" ? ["combined by a program"] : [];
  const kept = select.kind === "top-k" ? [`kept ${select.k}`] : select.kind === "first" ? ["kept the first"] : select.kind === "program" ? ["chosen by a program"] : [];
  return [...ranked, ...kept];
}

/** The rule in one phrase: "ranked by uncertainty, smaller first, kept 1"; "everything handed on as it was" when it chooses nothing. */
export function ruleSummary(definition: CanonicalHyperedge): string {
  const clauses = ruleClauses(definition);
  return clauses.length > 0 ? clauses.join(", ") : "everything handed on as it was";
}

/** A tail by name: an instance id, or the team's input. */
export function tailName(endpoint: CanonicalEndpoint | undefined): string {
  if (!endpoint) return "an unknown tail";
  return endpoint.instance === "input" ? "the team's input" : endpoint.instance;
}

/** A head by name: an instance id, or the team's output. */
export function headName(head: string): string {
  return head === "output" ? "the team's output" : head;
}
