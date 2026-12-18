/**
 * A firing's items, checked against the entries they cite. An item that
 * names a `record` must be what that entry recorded: the item is built again
 * from the entry by the engine's own item rule (`buildItem`), so the rule,
 * including a field endpoint's lookup, is not written twice. The entry must
 * be the end of an attempt of the item's instance in the team attempt the
 * firing belongs to, or, for the team's input, the start of that team
 * attempt. A firing's stages are recomputed from its items (`recompute.ts`),
 * so without this check an item could say something its source never did.
 */
import { isDeepStrictEqual } from "node:util";
import type { CanonicalHyperedge, FiringEntry, Item } from "@pelagus/spec";
import { buildItem } from "../firing/items.js";
import type { Source } from "../firing/types.js";
import { definitionOf, type HyperedgeDocument } from "../identity/documents.js";
import { definitionPath, isKind, type Line, type RunModel } from "../journal/model.js";
import type { JournalLine } from "../journal/reader.js";
import { BOUNDARY } from "../model.js";
import type { Report } from "./recompute.js";

/** The fields of an item, in the order a finding names them. */
const ITEM_FIELDS = ["instance", "field", "role", "optional", "state", "value", "failure"] as const;

/** Checks every item of a firing that cites an entry; adds what does not hold to `report`. */
export function checkItems(line: Line<FiringEntry>, model: RunModel, report: Report): void {
  const at = `journal.jsonl line ${line.line}: firing ${line.entry.path}`;
  const definition = definitionOf(model.hyperedgeOf(line.entry) as HyperedgeDocument);
  for (const recorded of line.entry.items) {
    if (recorded.record === undefined) continue;
    const problem = itemProblem(model.resolved(recorded) as Item, line, model, definition);
    if (problem) report.findings.push(`${at}: item ${recorded.index} (${recorded.instance}) ${problem}`);
  }
}

function itemProblem(item: Item, firing: Line<FiringEntry>, model: RunModel, definition: CanonicalHyperedge): string | undefined {
  const cited = model.entry(item.record!);
  if (!cited) return `cites ${item.record}, which is not an entry of this journal`;
  const source = sourceAt(cited, item.instance, firing, model);
  if (typeof source === "string") return `cites line ${cited.line}, ${source}`;
  const tail = definition.from[item.index];
  if (!tail) return `has no tail at its index in the hyperedge's definition`;
  const expected = buildItem(tail, item.index, source);
  const differ = ITEM_FIELDS.filter((key) => !isDeepStrictEqual(item[key], expected[key]));
  if (differ.length === 0) return undefined;
  return `differs from line ${cited.line}, the entry it cites: its ${differ.join(" and ")} ${differ.length === 1 ? "differs" : "differ"}`;
}

/** What the cited entry gives the item's instance, or why that entry cannot be its source. */
function sourceAt(cited: JournalLine, instance: string, firing: Line<FiringEntry>, model: RunModel): Source | string {
  if (instance === BOUNDARY.input) {
    if (cited.digest !== firing.entry.parent || !isKind(cited, "invocation_started")) return "which is not the start of the team attempt the firing belongs to";
    return { state: "succeeded", record: cited.digest, value: model.value(cited.entry, "input") };
  }
  if (!isKind(cited, "invocation_ended")) return "which is not the end of an attempt";
  const started = model.attempts.get(cited.entry.started)?.started.entry;
  const own = cited.entry.path.slice(cited.entry.path.lastIndexOf("/") + 1);
  if (!started || started.parent !== firing.entry.parent || definitionPath(own) !== instance) return `an entry of ${cited.entry.path}, not of ${instance} in the team attempt the firing belongs to`;
  const output = model.value(cited.entry, "output");
  return { state: cited.entry.state, record: cited.digest, ...(output !== undefined ? { value: output } : {}), ...(cited.entry.failure ? { failure: cited.entry.failure } : {}) };
}
