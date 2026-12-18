/**
 * What every page is written from: the run model, the validator that reads
 * schemas, and the run directory as the commands on a page name it. A page
 * names the run directory as seen from where it was written (`runs/<id>`
 * for `pelagus run` from a project directory), so its commands can be run
 * from there.
 */
import type { RunModel } from "../../journal/model.js";
import type { SchemaValidator } from "../../validate.js";
import { code } from "./page.js";

export interface PageContext {
  model: RunModel;
  validator: SchemaValidator;
  /** The run directory, as the commands on a page name it. */
  run: string;
}

/** A command a reader can run next: `pelagus <verb> <run> <arguments>`. */
export function command(ctx: PageContext, verb: string, ...args: string[]): string {
  return code(["pelagus", verb, ctx.run, ...args].join(" "));
}

/** The link to a record's file from a page beside another record, or from the run page. */
export function recordLink(id: string, file: "mirror.md" | "record.json", from: "record" | "run"): string {
  return `${from === "record" ? ".." : "records"}/${id}/${file}`;
}
