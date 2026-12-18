/**
 * The firing sentence table: for every stage kind, how its setting is shown
 * and what the setting means, and the sentences a hand-off's rule and
 * decision are told in. The meaning of each form is the description the spec
 * gives it (`packages/spec/src/hyperedge.ts`), read from the exported schemas,
 * never restated here. A kind added to the spec without an entry here fails
 * to type-check, and its test.
 */
import { type CanonicalCombine, type CanonicalDistribute, type CanonicalEndpoint, type CanonicalHyperedge, type CanonicalSelect, Combine, Distribute, RankOrder, Require, Select } from "@pelagus/spec";
import { code } from "./page.js";
import { orderWords } from "./vocabulary.js";

type Kind<U> = U extends { kind: infer K } ? K & string : never;
type Spec<U, K> = Extract<U, { kind: K }>;
type Table<U> = { [K in Kind<U>]: (spec: Spec<U, K>, definition: CanonicalHyperedge) => string };

const program = (spec: { command: string[] }) => `${code("program")}: ${code(spec.command.join(" "))}`;

/** How each combine kind's setting is shown. */
export const COMBINE: Table<CanonicalCombine> = {
  pass: () => code("pass"),
  collect: () => code("collect"),
  map: (spec, definition) => `${code("map")}: ${Object.entries(spec.fields).map(([field, source]) => `${field} ← ${tailName(definition.from[source.tail])}${source.path ? `.${source.path}` : ""}`).join(", ")}`,
  rank: (spec) => `${code(`rank: ${spec.field}`)}, ${code(`order: ${spec.order}`)}`,
  program,
};

export const SELECT: Table<CanonicalSelect> = {
  all: () => code("all"),
  first: () => code("first"),
  "top-k": (spec) => `${code("top-k")}, ${code(`k: ${spec.k}`)}`,
  program,
};

export const DISTRIBUTE: Table<CanonicalDistribute> = {
  single: () => code("single"),
  replicate: (spec) => (Object.keys(spec.with).length === 0 ? code("replicate") : `${code("replicate")}, ${code("with")} ${Object.entries(spec.with).map(([head, add]) => `${head}: ${code(JSON.stringify(add))}`).join(", ")}`),
  "per-item": (spec) => `${code("per-item")}, ${code(`on_short: ${spec.on_short}`)}`,
  program,
};

/** The description the spec gives a schema. */
function descriptionOf(schema: unknown): string {
  return (schema as { description?: string }).description ?? "";
}

/** The description the spec gives the member of `union` whose kind is `kind`. */
export function described(union: unknown, kind: string): string {
  const members = (union as { anyOf?: unknown[] }).anyOf ?? [];
  return descriptionOf(members.find((m) => (m as { properties?: { kind?: { const?: unknown } } }).properties?.kind?.const === kind) ?? {});
}

/** A stage's setting, by its kind's entry in the table. */
function setting<U extends { kind: string }>(table: Table<U>, spec: U, definition: CanonicalHyperedge): string {
  return (table[spec.kind as Kind<U>] as (spec: U, definition: CanonicalHyperedge) => string)(spec, definition);
}

/** The rule of a hand-off, one row per stage: the stage, its setting, and what the setting means. */
export function ruleRows(definition: CanonicalHyperedge): [stage: string, setting: string, meaning: string][] {
  const { admit, combine, select, distribute } = definition;
  const admitted = [code(`require: ${admit.require}`), ...(admit.accepts === "none" ? [] : [code(`accepts: ${typeof admit.accepts === "string" ? admit.accepts : "a schema"}`)])];
  const checks = [...admit.predicates.map((p) => code(`${p.field} ${p.op} ${JSON.stringify(p.value)}`)), ...admit.validators.map((v) => `check ${code(v.id)}`)];
  const combineMeaning = combine.kind === "rank" ? `${described(Combine, "rank")} ${descriptionOf(RankOrder)}` : described(Combine, combine.kind);
  return [
    ["admit", [...admitted, ...checks].join(", "), descriptionOf(Require)],
    ["combine", setting(COMBINE, combine, definition), combineMeaning],
    ["select", setting(SELECT, select, definition), described(Select, select.kind)],
    ["distribute", setting(DISTRIBUTE, distribute, definition), described(Distribute, distribute.kind)],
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
