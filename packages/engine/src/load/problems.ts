/**
 * Load problems. The loader collects every problem it finds and reports them
 * together, so an author (or a coding agent) can fix a manifest in one pass.
 * It also collects loose points, information (what a team with no scheduler
 * of ours may do that a scheduled team may not) and the sources of every
 * command, which `review` lists.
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

/** Something `review` lists at a place without refusing it. */
export interface Note {
  file: string;
  at: string;
  what: string;
}

/** A point the author left loose on purpose (`any`, `admit: open`). */
export type LoosePoint = Note;

/** The effective sources of one command (see `sources.ts`), so `review` can show them. */
export interface CommandSources {
  file: string;
  at: string;
  sources: string[];
}

/** Collects problems, loose points and the sources of every command during one load. */
export class Findings {
  readonly problems: Problem[] = [];
  readonly loose: LoosePoint[] = [];
  /** What a team with no scheduler of ours does that would be a problem in a scheduled team. */
  readonly information: Note[] = [];
  readonly sources: CommandSources[] = [];

  problem(file: string, at: string, message: string, fix: string): void {
    this.problems.push({ file, at: at || "/", message, fix });
  }

  loosePoint(file: string, at: string, what: string): void {
    this.loose.push({ file, at: at || "/", what });
  }

  inform(file: string, at: string, what: string): void {
    this.information.push({ file, at: at || "/", what });
  }

  sourcesOf(file: string, at: string, sources: string[]): void {
    this.sources.push({ file, at: at || "/", sources });
  }
}

export function formatProblem(p: Problem): string {
  return `${p.file}: ${p.at}: ${p.message}. Fix: ${p.fix}`;
}
