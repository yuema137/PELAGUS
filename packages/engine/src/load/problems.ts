/**
 * Load problems. The loader collects every problem it finds and reports them
 * together, so an author (or a coding agent) can fix a manifest in one pass.
 */

export interface Problem {
  /** Manifest or schema file the problem is in. */
  file: string;
  /** Location inside the file, as a JSON pointer such as /driver/hyperedges/hand-out. */
  at: string;
  /** What is wrong, stated as what was expected. */
  message: string;
  /** How to fix it. */
  fix: string;
}

/** A point the author left loose on purpose (`any`, `admit: open`); `review` lists them. */
export interface LoosePoint {
  file: string;
  at: string;
  what: string;
}

/** Collects problems and loose points during one load. */
export class Findings {
  readonly problems: Problem[] = [];
  readonly loose: LoosePoint[] = [];

  problem(file: string, at: string, message: string, fix: string): void {
    this.problems.push({ file, at: at || "/", message, fix });
  }

  loosePoint(file: string, at: string, what: string): void {
    this.loose.push({ file, at: at || "/", what });
  }
}

export function formatProblem(p: Problem): string {
  return `${p.file}: ${p.at}: ${p.message}. Fix: ${p.fix}`;
}

/** Appends a key to a JSON pointer, escaping as RFC 6901 requires. */
export function pointer(base: string, ...keys: (string | number)[]): string {
  return keys.reduce<string>((at, k) => `${at}/${String(k).replace(/~/g, "~0").replace(/\//g, "~1")}`, base);
}
