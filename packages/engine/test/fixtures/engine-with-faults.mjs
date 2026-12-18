// Runs or resumes a team, or makes one use of a run driven from outside, with fault injection,
// for tests of what a hard kill leaves behind.
// Usage: node engine-with-faults.mjs <manifest> <input JSON> <runs dir> <faults JSON>
//        node engine-with-faults.mjs resume <run dir> <faults JSON> [<resume options JSON>]
//        node engine-with-faults.mjs outside <verb: invoke | fire | end> <run dir> <target or ""> <faults JSON> [<options JSON>]
// The engine kills this process at the named point (or waits there for the test's signal);
// the test then reads the run directory. Every mode runs with the differential check on.
import { endOutside, fireIn, invokeIn, resumeRun, runTeam } from "../../dist/index.js";

const args = process.argv.slice(2);
if (args[0] === "resume") {
  const [, runDir, faults, options] = args;
  await resumeRun(runDir, { ...JSON.parse(options ?? "{}"), faults: JSON.parse(faults), differential: true });
} else if (args[0] === "outside") {
  const [, verb, runDir, target, faults, options] = args;
  const given = { ...JSON.parse(options ?? "{}"), faults: JSON.parse(faults), differential: true };
  if (verb === "invoke") await invokeIn(runDir, target, given);
  else if (verb === "fire") await fireIn(runDir, target, given);
  else await endOutside(runDir, given);
} else {
  const [manifest, input, runsDir, faults] = args;
  await runTeam(manifest, JSON.parse(input), { runsDir, faults: JSON.parse(faults), differential: true });
}
