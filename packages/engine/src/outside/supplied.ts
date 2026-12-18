/**
 * Values a caller supplies: a whole input (`--input`), the team's input at a
 * firing (`fire --input`), and fields set on a delivery (`--set`). Such a
 * value is new content from outside: it may carry `{ "$file": <path> }`
 * (relative to the caller's directory, stored by the command, as `pelagus
 * run --input` does), but never a `$content` reference to content already in
 * the run. Files reach a node from another node only through a hand-off.
 */
import { checkLaunchFiles, HASHING, launchFiles, storing } from "../content/references.js";
import type { ContentStore } from "../content/store.js";
import { canonicalJson, EncodingError } from "../digest.js";
import { UseRefused } from "../errors.js";
import { pointer } from "../json-pointer.js";

/** Why a supplied value may not name stored content. */
export const SUPPLIED_CONTENT = "a supplied value may not name content already in the run; files reach a node only through a hand-off";

/** A supplied value as it will be recorded (each `$file` as the content it names, hashed, nothing stored); refused when it cannot be. `what` names the argument. */
export function suppliedValue(value: unknown, files: string | undefined, what: string): unknown {
  try {
    canonicalJson(value);
  } catch (err) {
    if (err instanceof EncodingError) throw new UseRefused(`${what} cannot be recorded: ${err.message}`);
    throw err;
  }
  // Any $content is refused as such, well formed or not: what matters is that a supplied value may not name stored content.
  const named = contentAt(value, "");
  if (named !== undefined) throw new UseRefused(`${what}: ${named || "/"}: ${SUPPLIED_CONTENT}`);
  const checked = checkLaunchFiles(value, files, SUPPLIED_CONTENT);
  if (!checked.ok) throw new UseRefused(`${what}: ${checked.problem}`);
  return files === undefined ? value : launchFiles(value, files, HASHING);
}

/** The value as the caller gave it, with its files stored: the references `suppliedValue` gave, now in the store. */
export function storedSupplied(value: unknown, files: string | undefined, store: ContentStore): unknown {
  return files === undefined ? value : launchFiles(value, files, storing(store));
}

/** The JSON pointer of the first object in `value` that carries `$content`, if any. */
function contentAt(value: unknown, at: string): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  if (!Array.isArray(value) && Object.hasOwn(value, "$content")) return at;
  for (const [key, child] of Object.entries(value)) {
    const found = contentAt(child, pointer(at, key));
    if (found !== undefined) return found;
  }
  return undefined;
}

