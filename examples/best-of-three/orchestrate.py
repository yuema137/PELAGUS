"""Best of three, driven by this script instead of the team's scheduler: one PELAGUS command per use.

Run it from this directory (with the engine as PELAGUS_COMMAND when `pelagus` is not on your PATH):

    python3 orchestrate.py              # opens a run under runs/ and drives it to its end
    python3 orchestrate.py <run dir>    # goes on with that run: what finished is not done again
"""

import sys

from pelagus_sdk.orchestrate import Run

run = Run(sys.argv[1]) if len(sys.argv) > 1 else Run.open("team.yaml")
print(f"run: {run.path}", file=sys.stderr)

run.fire("hand-out", input={"samples": 400, "truth": 5.0}, reason="one study at three resolutions", key="hand-out")
for sim in ("sim-a", "sim-b", "sim-c"):
    result = run.invoke(sim, key=sim)
    print(f"{sim}: {result['state']}", file=sys.stderr)
run.fire("keep-most-precise", reason="two of three succeeded; keep the most precise", key="keep")
summary = run.invoke("summarize", key="summarize")
run.fire("hand-back", key="hand-back")
run.end(reason="summary delivered")
print(summary["output"]["text"])
