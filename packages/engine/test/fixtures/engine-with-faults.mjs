// Runs a team with fault injection, for tests of what a hard kill leaves behind.
// Usage: node engine-with-faults.mjs <manifest> <input JSON> <runs dir> <faults JSON>
// The engine kills this process at the named point; the test then reads the run directory.
import { runTeam } from "../../dist/index.js";

const [manifest, input, runsDir, faults] = process.argv.slice(2);
await runTeam(manifest, JSON.parse(input), { runsDir, faults: JSON.parse(faults) });
