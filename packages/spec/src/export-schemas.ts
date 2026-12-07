/** Writes every PELAGUS type as a JSON Schema file into `schemas/`. Run after building. */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { schemas } from "./index.js";

export function renderSchema(schema: unknown): string {
  return JSON.stringify({ $schema: "https://json-schema.org/draft/2020-12/schema", ...(schema as object) }, null, 2) + "\n";
}

export const schemaDir = join(dirname(fileURLToPath(import.meta.url)), "..", "schemas");

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  mkdirSync(schemaDir, { recursive: true });
  for (const [name, schema] of Object.entries(schemas)) {
    writeFileSync(join(schemaDir, `${name}.schema.json`), renderSchema(schema));
  }
  console.log(`wrote ${Object.keys(schemas).length} schemas to ${schemaDir}`);
}
