/**
 * What every page is written from: the run model and its store, the
 * validator that reads schemas, the view's record ids, and the run directory
 * as the commands on a page name it: as seen from the working directory of
 * the command that writes the page (`runs/<id>` for `pelagus run` in a
 * project directory), or absolute when it lies elsewhere.
 */
import { isAbsolute, relative, resolve } from "node:path";
import type { ContentStore } from "../../content/store.js";
import type { RunModel } from "../../journal/model.js";
import type { BadFinalLine } from "../../journal/reader.js";
import { lastEntry, type RunRead } from "../../read-run.js";
import type { SchemaValidator } from "../../validate.js";
import { recordIds, type RecordIds } from "../records.js";
import { code } from "./page.js";

export interface PageContext {
  model: RunModel;
  store: ContentStore;
  validator: SchemaValidator;
  ids: RecordIds;
  /** The run directory, as the commands on a page name it. */
  run: string;
  /** The journal's last entry: what "as of" means on a page. */
  last: { line: number; at: string };
  /** A bad final line the journal has, which the pages leave out. */
  finalLine?: BadFinalLine;
}

/**
 * The context of one rendering. Its model reads each stored object once:
 * every page of a run reads the same few definition documents, and each read
 * of the store checks the object against its digest.
 */
export function pageContext(read: Pick<RunRead, "model" | "store" | "validator" | "finalLine">, run: string): PageContext {
  const { store, validator, finalLine } = read;
  const objects = new Map<string, unknown>();
  const object = (digest: string) => {
    if (!objects.has(digest)) objects.set(digest, read.model.object(digest));
    return objects.get(digest);
  };
  const model: RunModel = { ...read.model, object };
  return { model, store, validator, ids: recordIds(model), run, last: lastEntry(model), ...(finalLine ? { finalLine } : {}) };
}

/** A run directory as seen from the current working directory, or absolute when it lies outside it. */
export function runName(runDir: string): string {
  const seen = relative(process.cwd(), resolve(runDir));
  return seen === "" ? "." : seen.startsWith("..") || isAbsolute(seen) ? resolve(runDir) : seen;
}

/** A command a reader can run next: `pelagus <verb> <run> <arguments>`. */
export function command(ctx: PageContext, verb: string, ...args: string[]): string {
  return code(["pelagus", verb, ctx.run, ...args].join(" "));
}

/** The link to a record's file from a page beside another record, or from the run page. */
export function recordLink(id: string, file: "mirror.md" | "record.json", from: "record" | "run"): string {
  return `${from === "record" ? ".." : "records"}/${id}/${file}`;
}
