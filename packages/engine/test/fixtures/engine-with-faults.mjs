// Runs or resumes a team with fault injection, for tests of what a hard kill leaves behind.
// Usage: node engine-with-faults.mjs <manifest> <input JSON> <runs dir> <faults JSON>
//        node engine-with-faults.mjs resume <run dir> <faults JSON> [<resume options JSON>]
// The engine kills this process at the named point; the test then reads the run directory.
// Both modes run with the differential check on.
import { resumeRun, runTeam } from "../../dist/index.js";

const args = process.argv.slice(2);
if (args[0] === "resume") {
  const [, runDir, faults, options] = args;
  await resumeRun(runDir, { ...JSON.parse(options ?? "{}"), faults: JSON.parse(faults), differential: true });
} else {
  const [manifest, input, runsDir, faults] = args;
  await runTeam(manifest, JSON.parse(input), { runsDir, faults: JSON.parse(faults), differential: true });
}
