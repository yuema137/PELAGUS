#!/bin/sh
# Best of three, driven by this shell script instead of the team's scheduler: one PELAGUS command
# per use. Run it from this directory (with the engine as PELAGUS_COMMAND when `pelagus` is not on
# your PATH):
#
#   sh orchestrate.sh              # opens a run under runs/ and drives it to its end
#   sh orchestrate.sh <run dir>    # goes on with that run: what finished is not done again
set -e
PELAGUS=${PELAGUS_COMMAND:-pelagus}
if [ -z "$PELAGUS_ACTOR" ]; then
  PELAGUS_ACTOR='{"kind": "program", "program": "orchestrate.sh"}'
  export PELAGUS_ACTOR
fi

RUN=${1:-$($PELAGUS open team.yaml --json | python3 -c 'import json, sys; print(json.load(sys.stdin)["run"])')}
echo "run: $RUN" >&2

$PELAGUS fire "$RUN" hand-out --input input.json --reason "one study at three resolutions" --key hand-out
$PELAGUS invoke "$RUN" sim-a --key sim-a
# sim-b fails on purpose (exit 1, recorded); keep-most-precise goes on without it. A refusal (exit 2) still stops the script.
$PELAGUS invoke "$RUN" sim-b --key sim-b || [ $? -eq 1 ]
$PELAGUS invoke "$RUN" sim-c --key sim-c
$PELAGUS fire "$RUN" keep-most-precise --reason "two of three succeeded; keep the most precise" --key keep
$PELAGUS invoke "$RUN" summarize --key summarize
$PELAGUS fire "$RUN" hand-back --key hand-back
$PELAGUS end "$RUN" --reason "summary delivered"
