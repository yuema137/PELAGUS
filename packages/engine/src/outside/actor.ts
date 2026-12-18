/**
 * Who asks, from outside: what a caller states about itself (`PELAGUS_ACTOR`
 * as JSON, or the file given with `--by`) made into the actor document the
 * run stores, which every entry the command writes names by digest (`by`).
 * Only the form is checked: the engine cannot know who typed a command, and
 * pages say what was stated as stated. A program's file is hashed by the
 * engine, so a page can say which file it was.
 */
import { resolve } from "node:path";
import { type Actor, ActorStatement } from "@pelagus/spec";
import { digestOfFile } from "../digest.js";
import { UseRefused } from "../errors.js";
import type { SchemaValidator } from "../validate.js";

/** The actor document for `statement`; a caller that states nothing is `unknown`. Refused, writing nothing, when the statement has not the form. */
export function actorDocument(statement: unknown, validator: SchemaValidator): Actor {
  if (statement === undefined) return { format: "pelagus-actor/1", kind: "unknown", stated: {} };
  const check = validator.check(ActorStatement, statement);
  if (!check.ok) throw new UseRefused(`who asks is not stated in a known form (${check.errors.join("; ")}); give { "kind": "person", "name": ... }, { "kind": "agent", "harness": ..., "session": ... }, { "kind": "program", "program": <path> } or { "kind": "unknown" }`);
  const said = statement as ActorStatement;
  const stated = said.stated ?? {};
  if (said.kind !== "program") return { format: "pelagus-actor/1", ...said, stated };
  const path = resolve(said.program);
  try {
    return { format: "pelagus-actor/1", kind: "program", program: { path, digest: digestOfFile(path) }, stated };
  } catch (err) {
    throw new UseRefused(`who asks names the program ${path}, which cannot be read (${(err as NodeJS.ErrnoException).code ?? (err as Error).message}); give its file's path`);
  }
}
