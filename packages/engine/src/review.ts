/** `pelagus review`: every load-time check, and nothing started. */
import { formatProblem, loadManifest } from "./load/index.js";

/** Prints the problems, loose points and command sources of a manifest; returns the exit code (0 clean, 2 problems). */
export function review(manifest: string, print: (line: string) => void): number {
  const result = loadManifest(manifest);
  if (result.problems.length === 0) print(`${manifest}: no problems`);
  else {
    print(`${manifest}: ${result.problems.length} problem(s)`);
    for (const p of result.problems) print(`  ${formatProblem(p)}`);
  }
  if (result.loose.length > 0) {
    print(`loose points (accepted and recorded, listed so they are a visible choice):`);
    for (const l of result.loose) print(`  ${l.file}: ${l.at}: ${l.what}`);
  }
  if (result.information.length > 0) {
    print(`information (allowed in a team with no scheduler of ours, which is driven from outside):`);
    for (const i of result.information) print(`  ${i.file}: ${i.at}: ${i.what}`);
  }
  if (result.sources.length > 0) {
    print(`sources (files whose content is part of a definition's digest):`);
    for (const s of result.sources) print(`  ${s.file}: ${s.at}: ${s.sources.length > 0 ? s.sources.join(", ") : "none"}`);
  }
  return result.problems.length === 0 ? 0 : 2;
}
