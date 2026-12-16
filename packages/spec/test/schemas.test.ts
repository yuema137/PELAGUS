import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderSchema, schemaDir } from "../src/export-schemas.js";
import { ENTRY_KINDS, schemas } from "../src/index.js";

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
