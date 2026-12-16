/** `pelagus review`: every load-time check, and nothing started. */
import { formatProblem, loadManifest } from "./load/index.js";

/** Prints the problems and loose points of a manifest; returns the exit code (0 clean, 2 problems). */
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
  return result.problems.length === 0 ? 0 : 2;
}
