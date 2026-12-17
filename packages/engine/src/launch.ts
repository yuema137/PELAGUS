/**
 * Starting a program so that its process group is on record before it does
 * any work. The engine first resolves the command itself (a first word with
 * `/` against the working directory, otherwise on the PATH the program will
 * receive) and requires an executable regular file; a command that does not
 * resolve never reaches the shell and "cannot start".
 *
 * The program is then started through `/bin/sh` as the leader of a new
 * process group. The shell writes its pid (the group id) to `<work>/pgid` and
 * replaces itself by the program (same pid), so the group holds only the
 * program and its children. If that replacement still fails (the file
 * changed after the check), the shell's exit trap writes `<work>/exec-failed`;
 * a program that ran replaces the shell and its trap, so the marker is never
 * written for it. "Cannot start" is decided by the marker, or by a missing
 * `pgid` file, never by an exit code: a program may exit 126 or 127 itself.
 */
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join, resolve } from "node:path";

/** The shell's script: `$0` is the work directory, the rest is the command. */
const WRAPPER = `trap 'echo $? > "$0/exec-failed"' EXIT; echo $$ > "$0/pgid" || exit 1; exec "$@"`;

export const SHELL = "/bin/sh";

/** The shell command line that starts `command` with its markers in `markerDir`. */
export function wrapperArgs(command: string[], markerDir: string): string[] {
  return ["-c", WRAPPER, markerDir, ...command];
}

/** Why `program` cannot be started from `cwd` with this PATH, or undefined when it resolves to an executable file. */
export function unstartable(program: string, cwd: string, path: string | undefined): string | undefined {
  if (program.includes("/")) return notExecutable(isAbsolute(program) ? program : resolve(cwd, program));
  const found = (path ?? "")
    .split(delimiter)
    .filter((dir) => dir !== "")
    .map((dir) => join(isAbsolute(dir) ? dir : resolve(cwd, dir), program))
    .find((candidate) => notExecutable(candidate) === undefined);
  return found ? undefined : "not found on PATH";
}

function notExecutable(file: string): string | undefined {
  const stat = statSync(file, { throwIfNoEntry: false });
  if (!stat) return "no such file";
  if (!stat.isFile()) return "not a regular file";
  try {
    accessSync(file, constants.X_OK);
    return undefined;
  } catch {
    return "not executable";
  }
}

/** Why the wrapper did not run the program, from its markers; undefined when the program ran. */
export function launchFailure(markerDir: string): string | undefined {
  if (existsSync(join(markerDir, "exec-failed"))) return "the shell could not run it";
  if (!existsSync(join(markerDir, "pgid"))) return `the launch could not record the process group in ${markerDir}`;
  return undefined;
}
