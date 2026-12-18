import { describe, expect, it } from "vitest";
import { judged, outcomeAt } from "../src/outcome.js";
import { createValidator } from "../src/validate.js";

const validator = createValidator();
const at = (schema: unknown, path: (string | number)[], value: unknown) => outcomeAt(schema, path, value, validator);

const PASS_FAIL = { kind: "verdict", pass: ["valid"], fail: ["invalid"] };
const VALIDATED = { kind: "score", metric: "metric", standing: "validated" };
const UNVALIDATED = { kind: "score", metric: "metric", standing: "unvalidated" };
const X = "x-pelagus-outcome";

describe("which outcome annotation applies to a value", () => {
  it("is found through properties", () => {
    expect(at({ properties: { v: { enum: ["valid", "invalid"], [X]: PASS_FAIL } } }, ["v"], { v: "valid" })).toEqual({ annotation: PASS_FAIL });
  });

  it("is found through additionalProperties, as on a map of experiments", () => {
    const schema = { properties: { health: { additionalProperties: { properties: { health_validity: { [X]: PASS_FAIL } } } } } };
    const value = { health: { exp_0006: { health_validity: "invalid" } } };
    expect(at(schema, ["health", "exp_0006", "health_validity"], value)).toEqual({ annotation: PASS_FAIL });
  });

  it("is found through items and prefixItems, by index", () => {
    const schema = { prefixItems: [{ [X]: VALIDATED }, { [X]: UNVALIDATED }], items: { [X]: PASS_FAIL } };
    expect(at(schema, [0], [1, 2, "valid"])).toEqual({ annotation: VALIDATED });
    expect(at(schema, [1], [1, 2, "valid"])).toEqual({ annotation: UNVALIDATED });
    expect(at(schema, [2], [1, 2, "valid"])).toEqual({ annotation: PASS_FAIL });
    expect(at({ properties: { runs: { items: { properties: { ok: { [X]: PASS_FAIL } } } } } }, ["runs", 1, "ok"], { runs: [{}, { ok: "valid" }] })).toEqual({ annotation: PASS_FAIL });
  });

  it("follows a local $ref, and is unknown through a reference to another file", () => {
    expect(at({ $defs: { v: { [X]: VALIDATED } }, properties: { v: { $ref: "#/$defs/v" } } }, ["v"], { v: 1 })).toEqual({ annotation: VALIDATED });
    expect(at({ properties: { v: { $ref: "other.json" } } }, ["v"], { v: 1 })).toEqual({ unknown: "its schema refers to another file" });
    expect(at({ properties: { v: { $ref: "#/$defs/missing" } } }, ["v"], { v: 1 })).toEqual({ unknown: "its schema refers to #/$defs/missing, which is not there" });
  });

  it("applies under anyOf only when every branch the value matches agrees", () => {
    const agreeing = { properties: { v: { anyOf: [{ type: "string", [X]: PASS_FAIL }, { type: "null", [X]: PASS_FAIL }] } } };
    expect(at(agreeing, ["v"], { v: null })).toEqual({ annotation: PASS_FAIL });
    const disagreeing = { properties: { v: { anyOf: [{ type: "number", [X]: VALIDATED }, { type: "integer", [X]: UNVALIDATED }] } } };
    expect(at(disagreeing, ["v"], { v: 3 })).toEqual({ unknown: "its schema gives different meanings in different branches" });
    expect(at(disagreeing, ["v"], { v: 3.5 })).toEqual({ annotation: VALIDATED });
    const oneOf = { properties: { v: { oneOf: [{ type: "string", [X]: PASS_FAIL }, { type: "number" }] } } };
    expect(at(oneOf, ["v"], { v: 2 })).toEqual({ none: true });
  });

  it("matches anyOf branches that refer to the root's definitions", () => {
    const schema = { $defs: { n: { type: "number" } }, properties: { v: { anyOf: [{ $ref: "#/$defs/n", [X]: VALIDATED }, { type: "string" }] } } };
    expect(at(schema, ["v"], { v: 2 })).toEqual({ annotation: VALIDATED });
  });

  it("applies under allOf from the one branch that carries it", () => {
    expect(at({ allOf: [{ properties: { v: { [X]: PASS_FAIL } } }, { properties: { v: { type: "string" } } }] }, ["v"], { v: "valid" })).toEqual({ annotation: PASS_FAIL });
  });

  it("is none for an ordinary field, a boolean schema and a schema that refers to itself", () => {
    expect(at({ properties: { v: { type: "number" } } }, ["v"], { v: 1 })).toEqual({ none: true });
    expect(at(true, ["v"], { v: 1 })).toEqual({ none: true });
    expect(at({ $ref: "#" }, ["v"], { v: 1 })).toEqual({ none: true });
  });
});

describe("how a verdict judges a value", () => {
  it("is pass, fail, or unknown for a value in neither list and for null", () => {
    const verdict = { kind: "verdict" as const, pass: ["valid"], fail: ["invalid"] };
    expect([judged(verdict, "valid"), judged(verdict, "invalid"), judged(verdict, "unknown"), judged(verdict, null)]).toEqual(["pass", "fail", "unknown", "unknown"]);
  });
});
