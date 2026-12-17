/**
 * The sources of a command: the files whose content is part of its
 * definition's digest, so editing a script changes the digest even though
 * the manifest did not change. Listed sources must exist; they may be files
 * or directories, anywhere. When none are listed, every command argument
 * that names an existing regular file in or below the manifest's directory
 * is taken (`python3 simulate.py` gives `simulate.py`). A command with no
 * source at all is a loose point: its digest covers the command line and no
 * program file.
 */
import { existsSync, lstatSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { pointer } from "../json-pointer.js";
import type { Findings } from "./problems.js";

/** Where a command is declared: the manifest, the place in it, and the directory it runs in. */
export interface CommandPlace {
  file: string;
  at: string;
  dir: string;
}

/** The effective sources of a command, as paths relative to `place.dir`; reported in `findings`. */
export function effectiveSources(command: string[], listed: string[] | undefined, place: CommandPlace, findings: Findings): string[] {
  const sources = listed ?? detected(command, place.dir);
  if (listed) {
    listed.forEach((source, i) => {
      if (!existsSync(resolve(place.dir, source))) {
        findings.problem(place.file, pointer(place.at, "sources", i), `source ${source} does not exist`, "correct the path; it is relative to this manifest");
      }
    });
  } else if (sources.length === 0) {
    findings.loosePoint(
      place.file,
      pointer(place.at, "command"),
      "no source detected: the digest covers the command but no program file (list the files it runs in sources, or write sources: [])",
    );
  }
  findings.sourcesOf(place.file, place.at, sources);
  return sources;
}

function detected(command: string[], dir: string): string[] {
  return [...new Set(command.filter((arg) => namesFileHere(arg, dir)))];
}

/** True when `arg` is a relative path to an existing regular file in or below `dir`. */
function namesFileHere(arg: string, dir: string): boolean {
  if (arg === "" || isAbsolute(arg)) return false;
  const path = resolve(dir, arg);
  const inside = relative(dir, path);
  if (inside === "" || inside === ".." || inside.startsWith(`..${sep}`)) return false;
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
}
