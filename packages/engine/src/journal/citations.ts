/**
 * What each journal entry cites, and what cites it: entries (the attempt an
 * end closes, the firing that caused an attempt, the team attempt something
 * belongs to, the entries a firing's items came from) and objects (node and
 * hyperedge definitions, stored values, content references, and for a run
 * driven from outside the actor and call documents). Built by the run model;
 * read by verification and by provenance queries.
 */
import type { JournalEntry } from "@pelagus/spec";
import { DIRECTORY_MEDIA_TYPE } from "../content/references.js";
import { pointer } from "../json-pointer.js";

export interface Citation {
  /** Digest of the citing entry. */
  from: string;
  /** Digest of the cited entry or object. */
  to: string;
  /** Where in the citing entry, as a JSON pointer. */
  field: string;
  /** The cited object is a tree manifest (a directory's reference), whose files are objects too. */
  tree?: true;
}

export interface CitationIndex {
  cites(digest: string): Citation[];
  citedBy(digest: string): Citation[];
}

export class Citations implements CitationIndex {
  private readonly backward = new Map<string, Citation[]>();
  private readonly forward = new Map<string, Citation[]>();

  cites(digest: string): Citation[] {
    return this.backward.get(digest) ?? [];
  }

  citedBy(digest: string): Citation[] {
    return this.forward.get(digest) ?? [];
  }

  /** Records what `entry` cites; `firingEntry` finds the entry of a firing by its id, `stored` reads a stored value. */
  add(entry: JournalEntry, digest: string, firingEntry: (id: string) => string | undefined, stored: (digest: string) => unknown): void {
    for (const [field, to, tree] of citationsOf(entry, { firingEntry, stored })) {
      const citation: Citation = { from: digest, to, field, ...(tree ? { tree } : {}) };
      push(this.backward, digest, citation);
      push(this.forward, to, citation);
    }
  }
}

function push(map: Map<string, Citation[]>, key: string, citation: Citation): void {
  const list = map.get(key);
  if (list) list.push(citation);
  else map.set(key, [citation]);
}

type Link = [field: string, digest: string | null | undefined, tree?: true];

interface Lookups {
  firingEntry(id: string): string | undefined;
  stored(digest: string): unknown;
}

/** [field, digest, tree] for everything an entry names by digest, field by field. */
function citationsOf(entry: JournalEntry, lookups: Lookups): [string, string, true?][] {
  const { firingEntry } = lookups;
  const valueLinks = (holder: object, field: string, at: string) => linksOfValue(holder, field, at, lookups.stored);
  const links: Link[] = [];
  switch (entry.kind) {
    case "run_started":
      for (const key of ["nodes", "hyperedges", "teams"] as const) {
        for (const [path, digest] of Object.entries(entry.definitions[key])) links.push([pointer("/definitions", key, path), digest]);
      }
      links.push(["/lock/definitions/team", entry.lock.definitions.team], ["/lock/definitions/implementations", entry.lock.definitions.implementations]);
      break;
    case "invocation_started":
      links.push(["/parent", entry.parent], ["/node", entry.node], ["/firing", entry.firing === null ? null : firingEntry(entry.firing)]);
      links.push(...valueLinks(entry, "input", ""), ["/call", entry.call]);
      break;
    case "invocation_ended":
      links.push(["/started", entry.started], ["/files", entry.files?.$content, true], ["/logs/stdout", entry.logs.stdout?.$content], ["/logs/stderr", entry.logs.stderr?.$content]);
      links.push(...valueLinks(entry, "output", ""));
      break;
    case "firing":
      links.push(["/parent", entry.parent], ["/hyperedge", entry.hyperedge]);
      entry.items.forEach((item, i) => links.push([pointer("/items", i, "record"), item.record], ...valueLinks(item, "value", pointer("/items", i))));
      entry.combine?.units.forEach((unit, i) => links.push(...valueLinks(unit, "value", pointer("/combine/units", i))));
      entry.deliveries.forEach((d, i) => links.push(...valueLinks(d, "value", pointer("/deliveries", i))));
      entry.programs.forEach((p, i) => links.push(...valueLinks(p, "output", pointer("/programs", i))));
      links.push(["/call", entry.call]);
      break;
    case "journal_repaired":
      links.push(["/dropped", entry.dropped]);
      break;
  }
  if ("by" in entry) links.push(["/by", entry.by]);
  return links.filter((l): l is [string, string, true?] => typeof l[1] === "string");
}

/** A value field's citations: the stored value when it is stored, and the content references inside the value. */
function linksOfValue(holder: object, field: string, at: string, read: (digest: string) => unknown): Link[] {
  const stored = (holder as Record<string, { digest: string } | undefined>)[`${field}_stored`];
  if (!stored) return referencesIn((holder as Record<string, unknown>)[field], pointer(at, field));
  const place = pointer(at, `${field}_stored`, "digest");
  return [[place, stored.digest], ...referencesIn(read(stored.digest), place)];
}

/** The `$content` of every content reference inside a value. */
function referencesIn(value: unknown, at: string): Link[] {
  if (typeof value !== "object" || value === null) return [];
  if (!Array.isArray(value) && Object.hasOwn(value, "$content")) {
    const reference = value as { $content: string; media_type?: unknown };
    const field = pointer(at, "$content");
    return [reference.media_type === DIRECTORY_MEDIA_TYPE ? [field, reference.$content, true] : [field, reference.$content]];
  }
  const entries = Array.isArray(value) ? value.map((v, i) => [String(i), v] as const) : Object.entries(value);
  return entries.flatMap(([key, child]) => referencesIn(child, pointer(at, key)));
}
