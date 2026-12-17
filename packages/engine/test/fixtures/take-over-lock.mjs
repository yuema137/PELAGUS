// Takes over a run's lock at a given moment, for the test of two resumes taking over at once.
// Usage: node take-over-lock.mjs <run dir> <epoch milliseconds to start at> <release file>
// Prints "won", or "refused: <message>". A winner then holds the lock, as a resume would,
// until the test removes the release file (or, should the test die, at most a minute).
import { existsSync } from "node:fs";
import { takeOverLock } from "../../dist/journal/lock.js";

const [runDir, startAt, release] = process.argv.slice(2);
while (Date.now() < Number(startAt));
try {
  takeOverLock(runDir, { assumeStopped: false });
  console.log("won");
} catch (err) {
  console.log(`refused: ${err.message}`);
  process.exit(0);
}
const pause = new Int32Array(new SharedArrayBuffer(4));
for (const until = Date.now() + 60_000; existsSync(release) && Date.now() < until; ) Atomics.wait(pause, 0, 0, 20);
