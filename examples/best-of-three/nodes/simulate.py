"""Toy simulation: estimate a true value from events smeared by a detector resolution."""

import csv
import math
import random

import pelagus_sdk


def simulate(inp):
    rng = random.Random(inp["seed"])
    events = [rng.gauss(inp["truth"], inp["resolution"]) for _ in range(inp["samples"])]
    estimate = sum(events) / len(events)
    spread = math.sqrt(sum((e - estimate) ** 2 for e in events) / (len(events) - 1))

    with open(pelagus_sdk.files_dir() / "events.csv", "w", newline="") as f:
        csv.writer(f).writerows([["energy"], *([round(e, 6)] for e in events)])

    result = {
        "seed": inp["seed"],
        "resolution": inp["resolution"],
        "estimate": round(estimate, 6),
        "uncertainty": round(spread / math.sqrt(len(events)), 6),
    }
    if inp.get("inject_fault"):
        del result["uncertainty"]
    return result


if __name__ == "__main__":
    pelagus_sdk.run(simulate)
