import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderSchema, schemaDir } from "../src/export-schemas.js";
import { schemas } from "../src/index.js";

describe("exported JSON Schemas", () => {
  for (const [name, schema] of Object.entries(schemas)) {
    it(`${name}.schema.json is up to date (run \`npm run schemas\` if this fails)`, () => {
      const committed = readFileSync(join(schemaDir, `${name}.schema.json`), "utf8");
      expect(committed).toBe(renderSchema(schema));
    });
  }
});
