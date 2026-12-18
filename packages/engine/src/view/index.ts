/**
 * The view: `records/`, `run.json` and the pages for people (`run.md` and a
 * `mirror.md` beside each record), rebuilt from the journal. Nothing in the
 * engine reads them back.
 *
 * Each build goes into a directory of its own, `views/<n>-<random>` (`n`, the
 * journal's last line), never touching a view a reader may be in. `records`,
 * `run.json` and `run.md` at the top of the run are symbolic links; each is
 * replaced in one step by renaming a new link over it (a directory with
 * content cannot be replaced by a rename). Older views, and temporary links
 * left by an engine that died, are then removed. Attachments and logs in the
 * view are links to the stored files.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { RunRecord } from "@pelagus/spec";
import type { ContentStore } from "../content/store.js";
import { lockHeld } from "../journal/lock.js";
import { readRunDirectory } from "../read-run.js";
import { pageContext, renderPages, runName } from "./mirrors/index.js";
import { finalLineNote } from "./mirrors/vocabulary.js";
import { type RenderedRecord, renderView } from "./records.js";

/** The links the view keeps at the top of a run directory. */
const TOP_LINKS = ["records", "run.json", "run.md"] as const;

/** A view was built, with this run record; or the journal has no entry, there is nothing to show, and no view was written. */
export type BuiltView = { run: RunRecord } | { notStarted: string };

/**
 * Rebuilds the view of the run in `runDir`. `driving` says whether an engine
 * drives the run now; by default the writer lock is asked. The pages name
 * the run directory as seen from the current working directory.
 */
export function buildView(runDir: string, driving: boolean = lockHeld(runDir)): BuiltView {
  const read = readRunDirectory(runDir, driving);
  if ("notStarted" in read) return { notStarted: read.notStarted };
  const { model, store } = read;
  const notes = read.finalLine ? [finalLineNote(read.finalLine, "view")] : [];
  const view = renderView(model, notes);
  const pages = renderPages(pageContext(read, runName(runDir)));
  const name = `${model.read.lines.at(-1)!.line}-${randomBytes(2).toString("hex")}`;
  const dir = join(runDir, "views", name);
  for (const record of view.records) writeRecord(join(dir, "records", record.id), record, store, pages.records.get(record.id)!);
  mkdirSync(join(dir, "records"), { recursive: true });
  writeFileSync(join(dir, "run.json"), JSON.stringify(view.run, null, 2) + "\n");
  writeFileSync(join(dir, "run.md"), pages.run);
  for (const link of TOP_LINKS) swapLink(runDir, link, join("views", name, link));
  removeOtherViews(runDir, name);
  return { run: view.run };
}

function writeRecord(dir: string, rendered: RenderedRecord, store: ContentStore, mirror: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "record.json"), JSON.stringify(rendered.record, null, 2) + "\n");
  writeFileSync(join(dir, "mirror.md"), mirror);
  for (const sub of rendered.dirs) mkdirSync(join(dir, sub), { recursive: true });
  for (const link of rendered.links) {
    const path = join(dir, link.path);
    symlinkSync(relative(dirname(path), store.pathOf(link.object)), path);
  }
}

/** Points `<runDir>/<name>` at `target` in one step: a new link, renamed over the old one. */
function swapLink(runDir: string, name: string, target: string): void {
  const temporary = join(runDir, `${name}.tmp-${process.pid}`);
  rmSync(temporary, { force: true });
  symlinkSync(target, temporary);
  renameSync(temporary, join(runDir, name));
}

/** Removes every view but `keep`, and temporary links left by a process that no longer exists. */
function removeOtherViews(runDir: string, keep: string): void {
  for (const view of readdirSync(join(runDir, "views"))) if (view !== keep) rmSync(join(runDir, "views", view), { recursive: true, force: true });
  for (const entry of readdirSync(runDir)) {
    const pid = /\.tmp-([0-9]+)$/.exec(entry)?.[1];
    if (pid && TOP_LINKS.some((link) => entry.startsWith(`${link}.tmp-`)) && !alive(Number(pid))) rmSync(join(runDir, entry), { force: true });
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}
