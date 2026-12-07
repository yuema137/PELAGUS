"""Summarize the chosen simulation result."""

import pelagus_sdk


def summarize(inp):
    return {
        "estimate": inp["estimate"],
        "uncertainty": inp["uncertainty"],
        "seed": inp["seed"],
        "resolution": inp["resolution"],
        "text": (
            f"Estimated value {inp['estimate']:.3f} ± {inp['uncertainty']:.3f}, "
            f"from the run with resolution {inp['resolution']} (seed {inp['seed']})."
        ),
    }


if __name__ == "__main__":
    pelagus_sdk.run(summarize)
