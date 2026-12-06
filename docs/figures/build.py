# /// script
# requires-python = ">=3.11"
# dependencies = [
#     "pillow>=10",
#     "cairosvg>=2.7",
# ]
# ///
"""Build the README figures from their TOML specs.

Usage (add `--with matplotlib` after `uv run` on machines without DejaVu Sans;
the text is then measured with matplotlib's bundled copy of the font):
    uv run --python 3.12 docs/figures/build.py              # all figures
    uv run --python 3.12 docs/figures/build.py fig3-workflow  # selected figures
    uv run --python 3.12 docs/figures/build.py --no-preview

Each spec in specs/*.toml lists its elements in draw order. Every element has a
`type` (one of RENDERERS below) and an `id`; the remaining keys are passed to the
matching primitive in components.py. After rendering, the layout check in
checks.py runs; the SVG is written to out/ only if the check passes. PNG
previews go to a temporary directory, never into the repository.
"""

from __future__ import annotations

import argparse
import sys
import tempfile
import tomllib
from pathlib import Path
from typing import Any, Callable

sys.dont_write_bytecode = True  # keep __pycache__ out of the repository

import components as c  # noqa: E402
from checks import check_layout, smallest_effective_font, smallest_font

HERE = Path(__file__).resolve().parent
PREVIEW_DIR = Path(tempfile.gettempdir()) / "readme-figure-previews"

Spec = dict[str, Any]


def _place(spec: Spec, grids: dict[str, Spec]) -> Spec:
    """Resolve `grid` + `cell = [col, row]` (+ optional `span`) into x, y, w, h."""
    if "grid" not in spec:
        return spec
    g = grids[spec["grid"]]
    col, row = spec["cell"]
    span = spec.get("span", 1)
    placed = {k: v for k, v in spec.items() if k not in ("grid", "cell", "span")}
    placed["x"] = g["x"] + col * (g["cell_w"] + g["gap_x"])
    placed["y"] = g["y"] + row * (g["cell_h"] + g["gap_y"])
    placed["w"] = span * g["cell_w"] + (span - 1) * g["gap_x"]
    placed.setdefault("h", g["cell_h"])
    return placed


def _text(scene: c.Scene, spec: Spec) -> None:
    content = spec.pop("text")
    c.text(scene, spec.pop("id"), spec.pop("x"), spec.pop("y"), content, **spec)


def _rect(scene: c.Scene, spec: Spec) -> None:
    c.rect(scene, spec.pop("id"), spec.pop("x"), spec.pop("y"), spec.pop("w"), spec.pop("h"), **spec)


def _dot(scene: c.Scene, spec: Spec) -> None:
    c.circle(scene, spec.pop("id"), spec.pop("cx"), spec.pop("cy"), spec.pop("r"), layer="icons", kind="icon", **spec)


def _blob(scene: c.Scene, spec: Spec) -> None:
    c.blob(scene, spec.pop("id"), spec.pop("cx"), spec.pop("cy"), spec.pop("rx"), spec.pop("ry"), **spec)


def _icon(scene: c.Scene, spec: Spec) -> None:
    c.icon(scene, spec.pop("id"), spec.pop("name"), spec.pop("cx"), spec.pop("cy"), spec.pop("width"), **spec)


def _card(scene: c.Scene, spec: Spec) -> None:
    c.card(scene, spec.pop("id"), spec.pop("x"), spec.pop("y"), spec.pop("w"), spec.pop("h"), spec.pop("title"),
           icon_name=spec.pop("icon", None), **spec)


def _tile(scene: c.Scene, spec: Spec) -> None:
    c.tile(scene, spec.pop("id"), spec.pop("x"), spec.pop("y"), spec.pop("w"), spec.pop("h"),
           spec.pop("glyph"), spec.pop("caption"), **spec)


def _node(scene: c.Scene, spec: Spec) -> None:
    c.node(scene, spec.pop("id"), spec.pop("shape", "box"), spec.pop("cx"), spec.pop("cy"), spec.pop("w"),
           spec.pop("h"), spec.pop("title"), icon_name=spec.pop("icon", None), **spec)


def _chip(scene: c.Scene, spec: Spec) -> None:
    c.chip(scene, spec.pop("id"), spec.pop("x"), spec.pop("y"), spec.pop("text"), **spec)


def _chip_grid(scene: c.Scene, spec: Spec) -> None:
    c.chip_grid(scene, spec.pop("id"), spec.pop("x"), spec.pop("y"), spec.pop("items"), **spec)


def _arrow(scene: c.Scene, spec: Spec) -> None:
    c.arrow(scene, spec.pop("id"), spec.pop("from"), spec.pop("to"), **spec)


def _step(scene: c.Scene, spec: Spec) -> None:
    c.step(scene, spec.pop("id"), spec.pop("x"), spec.pop("y"), spec.pop("number"), spec.pop("label"), **spec)


def _entry(scene: c.Scene, spec: Spec) -> None:
    c.entry(scene, spec.pop("id"), spec.pop("x"), spec.pop("y"), spec.pop("title"),
            icon_name=spec.pop("icon", "doc"), **spec)


def _callout(scene: c.Scene, spec: Spec) -> None:
    c.callout(scene, spec.pop("id"), spec.pop("x"), spec.pop("y"), spec.pop("w"), spec.pop("h"),
              spec.pop("lines"), **spec)


def _tree(scene: c.Scene, spec: Spec) -> None:
    c.tree(scene, spec.pop("id"), spec.pop("root"), spec.pop("branches"), **spec)


RENDERERS: dict[str, Callable[[c.Scene, Spec], None]] = {
    "text": _text,
    "rect": _rect,
    "dot": _dot,
    "blob": _blob,
    "icon": _icon,
    "card": _card,
    "tile": _tile,
    "node": _node,
    "chip": _chip,
    "chip_grid": _chip_grid,
    "arrow": _arrow,
    "tree": _tree,
    "step": _step,
    "entry": _entry,
    "callout": _callout,
}


def render(spec: Spec, theme: c.Theme) -> c.Scene:
    canvas = spec["canvas"]
    scene = c.Scene(canvas["name"], canvas["width"], canvas["height"], theme,
                    title=canvas.get("title", ""), desc=canvas.get("desc", ""))
    scene.add("background",
              f'<rect id="{scene.name}-background" width="{scene.width}" height="{scene.height}" '
              f'fill="{theme.color(canvas.get("background", "white"))}"/>',
              c.Item(f"{scene.name}-background", "canvas", c.Box(0, 0, scene.width, scene.height)))
    grids = spec.get("grids", {})
    for raw in spec.get("elements", []):
        element = _place(dict(raw), grids)
        kind = element.pop("type")
        if kind not in RENDERERS:
            raise ValueError(f"{scene.name}: unknown element type '{kind}' (known: {', '.join(RENDERERS)})")
        try:
            RENDERERS[kind](scene, element)
        except TypeError as err:
            raise ValueError(f"{scene.name}: bad keys in {kind} '{raw.get('id')}': {err}") from err
    return scene


def write_previews(scene: c.Scene, svg: str, display_width: int) -> list[Path]:
    import cairosvg

    PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
    paths = [PREVIEW_DIR / f"{scene.name}.png", PREVIEW_DIR / f"{scene.name}-{display_width}px.png"]
    cairosvg.svg2png(bytestring=svg.encode(), write_to=str(paths[0]))
    cairosvg.svg2png(bytestring=svg.encode(), write_to=str(paths[1]), output_width=display_width)
    return paths


def build_one(spec_path: Path, theme: c.Theme, preview: bool) -> bool:
    spec = tomllib.loads(spec_path.read_text(encoding="utf-8"))
    scene = render(spec, theme)
    svg = scene.to_svg()
    errors = check_layout(scene)
    display = int(theme.layout["display_width"])
    print(f"{scene.name}: canvas {scene.width}x{scene.height}, smallest text {smallest_font(scene):g}px, "
          f"displayed at {display}px wide: {smallest_effective_font(scene, display):.2f}px")
    if preview:
        for path in write_previews(scene, svg, display):
            print(f"  preview: {path}")
    if errors:
        print(f"  LAYOUT CHECK FAILED ({len(errors)} problems); {scene.name}.svg not written:")
        for err in errors:
            print(f"    - {err}")
        return False
    out = HERE / "out" / f"{scene.name}.svg"
    out.parent.mkdir(exist_ok=True)
    out.write_text(svg, encoding="utf-8")
    print(f"  layout check passed; wrote {out.relative_to(HERE.parent.parent)}")
    return True


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("figures", nargs="*", help="spec names without extension (default: all)")
    parser.add_argument("--no-preview", action="store_true", help="skip PNG previews")
    args = parser.parse_args(argv)
    theme = c.Theme.from_toml(tomllib.loads((HERE / "theme.toml").read_text(encoding="utf-8")))
    specs = sorted((HERE / "specs").glob("*.toml"))
    if args.figures:
        specs = [p for p in specs if p.stem in args.figures]
    if not specs:
        print("no matching specs found", file=sys.stderr)
        return 2
    results = [build_one(p, theme, not args.no_preview) for p in specs]
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
