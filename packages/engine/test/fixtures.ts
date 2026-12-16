/** Builders for small teams written to a temporary directory. */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { stringify } from "yaml";

/** Writes `files` (path -> text, or an object written as YAML or JSON by extension) and returns the directory. */
export function writeFiles(files: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), "pelagus-test-"));
  for (const [path, content] of Object.entries(files)) {
    const file = join(dir, path);
    mkdirSync(dirname(file), { recursive: true });
    const text = typeof content === "string" ? content : path.endsWith(".json") ? JSON.stringify(content) : stringify(content);
    writeFileSync(file, text);
  }
  return dir;
}

/** A closed schema with the given required number fields. */
export function numbers(...fields: string[]): object {
  return {
    type: "object",
    required: fields,
    properties: Object.fromEntries(fields.map((f) => [f, { type: "number" }])),
    additionalProperties: false,
  };
}

/** A program node manifest. */
export function programNode(id: string, input: string, output: string, command: string[] = ["true"]): object {
  return { pelagus: "v1alpha", id, input, output, driver: { kind: "program", command } };
}

/** A team manifest with the given instances (id -> node file) and hyperedges. */
export function teamNode(id: string, input: string, output: string, nodes: Record<string, string>, hyperedges: object, extra: object = {}): object {
  const instances = Object.fromEntries(Object.entries(nodes).map(([k, use]) => [k, { use }]));
  return { pelagus: "v1alpha", id, input, output, driver: { kind: "team", nodes: instances, hyperedges, ...extra } };
}
