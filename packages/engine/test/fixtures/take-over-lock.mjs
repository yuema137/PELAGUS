// Takes over a run's lock at a given moment, for the test of two resumes taking over at once.
// Usage: node take-over-lock.mjs <run dir> <epoch milliseconds to start at>
// Prints "won", or "refused: <message>". A winner holds the lock for a while before it exits, as a resume would.
import { takeOverLock } from "../../dist/journal/lock.js";

const [runDir, startAt] = process.argv.slice(2);
while (Date.now() < Number(startAt));
try {
  takeOverLock(runDir, { assumeStopped: false });
  console.log("won");
  await new Promise((resolve) => setTimeout(resolve, 1500));
} catch (err) {
  console.log(`refused: ${err.message}`);
}
