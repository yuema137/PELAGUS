import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderSchema, schemaDir } from "../src/export-schemas.js";
import { ENTRY_KINDS, InvocationStarted, schemas } from "../src/index.js";

describe("exported JSON Schemas", () => {
  for (const [name, schema] of Object.entries(schemas)) {
    it(`${name}.schema.json is up to date (run \`npm run schemas\` if this fails)`, () => {
      const committed = readFileSync(join(schemaDir, `${name}.schema.json`), "utf8");
      expect(committed).toBe(renderSchema(schema));
    });
  }
});

describe("journal entry kinds", () => {
  it("are the kinds this engine writes or reads, and none of the names set aside for later steps", () => {
    expect(Object.keys(ENTRY_KINDS).sort()).toEqual(["control", "firing", "invocation_ended", "invocation_started", "journal_repaired", "run_ended", "run_started"]);
    for (const later of ["body_started", "body_ended", "loop_ended", "run_halted"]) expect(Object.keys(ENTRY_KINDS)).not.toContain(later);
  });
});

describe("invocation paths", () => {
  // Checked once by hand with Python's re.fullmatch against the exported pattern.
  const path = new RegExp((InvocationStarted.properties.path as unknown as { pattern: string }).pattern);
  it("take @n, #a and [b] on a segment, in that order, with n and a from 2", () => {
    for (const ok of ["best-of-three/sim-a@2", "study/pick@2#2[3]/sim-a", "study/hand-out@12", "t/sub#2/w"]) expect([ok, path.test(ok)]).toEqual([ok, true]);
    for (const bad of ["sim-a@1", "sim-a@0", "sim-a#2@2", "sim-a[1]#2", "a@02"]) expect([bad, path.test(bad)]).toEqual([bad, false]);
  });
});
