"""Reusable SVG primitives for the README figures.

Every primitive writes SVG markup into a named layer of a `Scene` and registers
the bounding boxes of what it drew as `Item`s, so that `checks.py` can verify
the layout. Primitives never keep state outside the `Scene` they are given.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Sequence
from xml.sax.saxutils import escape

from PIL import ImageFont

Point = tuple[float, float]

LAYERS: tuple[str, ...] = ("background", "cards", "icons", "flow", "labels", "annotations")


# --------------------------------------------------------------------------- geometry


@dataclass(frozen=True)
class Box:
    x0: float
    y0: float
    x1: float
    y1: float

    @property
    def w(self) -> float:
        return self.x1 - self.x0

    @property
    def h(self) -> float:
        return self.y1 - self.y0

    def intersects(self, other: Box) -> bool:
        return self.x0 < other.x1 and other.x0 < self.x1 and self.y0 < other.y1 and other.y0 < self.y1

    def contains(self, other: Box, pad: float = 0.0) -> bool:
        return (
            other.x0 - pad >= self.x0
            and other.y0 - pad >= self.y0
            and other.x1 + pad <= self.x1
            and other.y1 + pad <= self.y1
        )

    def inflate(self, d: float) -> Box:
        return Box(self.x0 - d, self.y0 - d, self.x1 + d, self.y1 + d)


@dataclass(frozen=True)
class Item:
    """A drawn element as seen by the layout check."""

    id: str
    kind: str  # canvas | blob | shape | icon | text | arrow
    box: Box
    container: str | None = None
    path: tuple[Point, ...] = ()
    size: float = 0.0
    role: str = "body"


# --------------------------------------------------------------------------- theme and fonts


def _find_font(candidates: str | Sequence[str]) -> str:
    """Return the first existing font file; fall back to the DejaVu copy bundled with matplotlib."""
    paths = [candidates] if isinstance(candidates, str) else list(candidates)
    for path in paths:
        if Path(path).is_file():
            return path
    try:
        import matplotlib

        bundled = Path(matplotlib.__file__).parent / "mpl-data" / "fonts" / "ttf" / Path(paths[0]).name
        if bundled.is_file():
            return str(bundled)
    except ImportError:
        pass
    raise FileNotFoundError(f"none of the measuring fonts exist: {', '.join(paths)}")


@dataclass(frozen=True)
class Theme:
    colors: dict[str, str]
    family: str
    regular: str
    bold: str
    line_height: float
    sizes: dict[str, float]
    layout: dict[str, float]

    @staticmethod
    def from_toml(data: dict) -> Theme:
        font = data["font"]
        return Theme(
            colors=dict(data["colors"]),
            family=font["family"],
            regular=_find_font(font["regular"]),
            bold=_find_font(font["bold"]),
            line_height=float(font["line_height"]),
            sizes={k: float(v) for k, v in data["sizes"].items()},
            layout={k: float(v) for k, v in data["layout"].items()},
        )

    def color(self, name: str) -> str:
        return self.colors.get(name, name)

    def size(self, key: str | float) -> float:
        return float(key) if isinstance(key, (int, float)) else self.sizes[key]


class Fonts:
    """Measures text with the DejaVu TTFs named in the theme."""

    def __init__(self, theme: Theme) -> None:
        self._paths = {False: theme.regular, True: theme.bold}
        self._cache: dict[tuple[bool, int], ImageFont.FreeTypeFont] = {}

    def _font(self, size: float, bold: bool) -> ImageFont.FreeTypeFont:
        key = (bold, round(size))
        if key not in self._cache:
            self._cache[key] = ImageFont.truetype(self._paths[bold], key[1])
        return self._cache[key]

    def width(self, text: str, size: float, bold: bool) -> float:
        return float(self._font(size, bold).getlength(text))

    def vmetrics(self, size: float, bold: bool) -> tuple[float, float]:
        ascent, descent = self._font(size, bold).getmetrics()
        return float(ascent), float(descent)

    def wrap(self, text: str, size: float, bold: bool, max_width: float | None) -> list[str]:
        if max_width is None:
            return [text]
        lines: list[str] = []
        current = ""
        for word in text.split():
            trial = f"{current} {word}".strip()
            if not current or self.width(trial, size, bold) <= max_width:
                current = trial
            else:
                lines.append(current)
                current = word
        if current:
            lines.append(current)
        return lines


# --------------------------------------------------------------------------- scene


@dataclass
class Scene:
    name: str
    width: int
    height: int
    theme: Theme
    title: str = ""
    desc: str = ""
    fonts: Fonts = field(init=False)
    layers: dict[str, list[str]] = field(init=False)
    items: list[Item] = field(init=False)
    defs: dict[str, str] = field(init=False)

    def __post_init__(self) -> None:
        self.fonts = Fonts(self.theme)
        self.layers = {name: [] for name in LAYERS}
        self.items = []
        self.defs = {}

    def add(self, layer: str, svg: str, *items: Item) -> None:
        if layer not in self.layers:
            raise ValueError(f"{self.name}: unknown layer '{layer}'")
        self.layers[layer].append(svg)
        known = {item.id for item in self.items}
        for item in items:
            if item.id in known:
                raise ValueError(f"{self.name}: duplicate element id '{item.id}'")
            known.add(item.id)
            self.items.append(item)

    def item(self, item_id: str) -> Item:
        for item in self.items:
            if item.id == item_id:
                return item
        raise KeyError(item_id)

    def to_svg(self) -> str:
        defs = "\n    ".join(self.defs.values())
        body = "\n".join(
            f'  <g id="layer-{name}">\n' + "\n".join(f"    {s}" for s in parts) + "\n  </g>"
            for name, parts in self.layers.items()
            if parts
        )
        return (
            f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {self.width} {self.height}" '
            f'width="{self.width}" height="{self.height}" role="img" '
            f'aria-labelledby="{self.name}-title {self.name}-desc" font-family="{escape(self.theme.family)}">\n'
            f'  <title id="{self.name}-title">{escape(self.title)}</title>\n'
            f'  <desc id="{self.name}-desc">{escape(self.desc)}</desc>\n'
            f"  <defs>\n    {defs}\n  </defs>\n{body}\n</svg>\n"
        )


def _f(value: float) -> str:
    return f"{value:.1f}".rstrip("0").rstrip(".")


# --------------------------------------------------------------------------- text


def text(
    scene: Scene,
    id: str,
    x: float,
    y: float,
    content: str | Sequence[str],
    *,
    size: str | float = "body",
    bold: bool = False,
    color: str = "navy",
    anchor: str = "start",
    layer: str = "labels",
    container: str | None = None,
    max_width: float | None = None,
    role: str = "body",
) -> float:
    """Draw wrapped text with its first baseline at y. Returns the bottom of the block."""
    px = scene.theme.size(size)
    paragraphs = [content] if isinstance(content, str) else list(content)
    lines = [line for p in paragraphs for line in scene.fonts.wrap(p, px, bold, max_width)]
    ascent, descent = scene.fonts.vmetrics(px, bold)
    step = px * scene.theme.line_height
    weight = ' font-weight="700"' if bold else ""
    parts: list[str] = []
    items: list[Item] = []
    for i, line in enumerate(lines):
        base = y + i * step
        w = scene.fonts.width(line, px, bold)
        x0 = {"start": x, "middle": x - w / 2, "end": x - w}[anchor]
        line_id = f"{id}-line{i + 1}" if len(lines) > 1 else id
        parts.append(
            f'<text id="{line_id}" x="{_f(x)}" y="{_f(base)}" font-size="{_f(px)}"{weight} '
            f'fill="{scene.theme.color(color)}" text-anchor="{anchor}">{escape(line)}</text>'
        )
        items.append(
            Item(line_id, "text", Box(x0, base - ascent, x0 + w, base + descent), container, size=px, role=role)
        )
    svg = parts[0] if len(parts) == 1 else f'<g id="{id}">' + "".join(parts) + "</g>"
    scene.add(layer, svg, *items)
    return y + (len(lines) - 1) * step + descent


def text_height(scene: Scene, content: str, size: str | float, bold: bool, max_width: float | None) -> float:
    """Height from the first baseline to the bottom of the last line."""
    px = scene.theme.size(size)
    n = len(scene.fonts.wrap(content, px, bold, max_width))
    return (n - 1) * px * scene.theme.line_height + scene.fonts.vmetrics(px, bold)[1]


# --------------------------------------------------------------------------- shapes


def rect(
    scene: Scene,
    id: str,
    x: float,
    y: float,
    w: float,
    h: float,
    *,
    fill: str = "white",
    stroke: str | None = None,
    stroke_width: float = 2.0,
    radius: float = 18.0,
    dashed: bool = False,
    layer: str = "cards",
) -> Box:
    t = scene.theme
    stroke_attr = (
        f' stroke="{t.color(stroke)}" stroke-width="{_f(stroke_width)}"' if stroke else ""
    ) + (' stroke-dasharray="12 9"' if dashed and stroke else "")
    scene.add(
        layer,
        f'<rect id="{id}" x="{_f(x)}" y="{_f(y)}" width="{_f(w)}" height="{_f(h)}" rx="{_f(radius)}" '
        f'fill="{t.color(fill)}"{stroke_attr}/>',
        Item(id, "shape", Box(x, y, x + w, y + h)),
    )
    return Box(x, y, x + w, y + h)


def circle(
    scene: Scene,
    id: str,
    cx: float,
    cy: float,
    r: float,
    *,
    fill: str = "white",
    stroke: str | None = None,
    stroke_width: float = 2.0,
    layer: str = "cards",
    kind: str = "shape",
) -> Box:
    t = scene.theme
    stroke_attr = f' stroke="{t.color(stroke)}" stroke-width="{_f(stroke_width)}"' if stroke else ""
    scene.add(
        layer,
        f'<circle id="{id}" cx="{_f(cx)}" cy="{_f(cy)}" r="{_f(r)}" fill="{t.color(fill)}"{stroke_attr}/>',
        Item(id, kind, Box(cx - r, cy - r, cx + r, cy + r)),
    )
    return Box(cx - r, cy - r, cx + r, cy + r)


def hexagon(
    scene: Scene,
    id: str,
    cx: float,
    cy: float,
    r: float,
    *,
    fill: str = "white",
    stroke: str | None = None,
    stroke_width: float = 2.0,
    layer: str = "cards",
) -> Box:
    t = scene.theme
    pts = [(cx + r * math.cos(math.radians(60 * k - 90)), cy + r * math.sin(math.radians(60 * k - 90))) for k in range(6)]
    stroke_attr = f' stroke="{t.color(stroke)}" stroke-width="{_f(stroke_width)}"' if stroke else ""
    scene.add(
        layer,
        f'<polygon id="{id}" points="{" ".join(f"{_f(px)},{_f(py)}" for px, py in pts)}" '
        f'fill="{t.color(fill)}" stroke-linejoin="round"{stroke_attr}/>',
        Item(id, "shape", Box(min(p[0] for p in pts), cy - r, max(p[0] for p in pts), cy + r)),
    )
    return Box(min(p[0] for p in pts), cy - r, max(p[0] for p in pts), cy + r)


def blob(
    scene: Scene,
    id: str,
    cx: float,
    cy: float,
    rx: float,
    ry: float,
    *,
    color: str = "peach",
    opacity: float = 0.7,
    wobble: Sequence[float] = (1.0, 0.92, 1.05, 0.95, 1.02, 0.9, 1.04, 0.97),
) -> None:
    """A soft organic background shape: a smooth closed curve through jittered ellipse points."""
    n = len(wobble)
    pts = [
        (cx + rx * wobble[k] * math.cos(2 * math.pi * k / n), cy + ry * wobble[k] * math.sin(2 * math.pi * k / n))
        for k in range(n)
    ]
    d = f"M{_f(pts[0][0])},{_f(pts[0][1])}"
    for k in range(n):
        p0, p1, p2, p3 = pts[k - 1], pts[k], pts[(k + 1) % n], pts[(k + 2) % n]
        c1 = (p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6)
        c2 = (p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6)
        d += f" C{_f(c1[0])},{_f(c1[1])} {_f(c2[0])},{_f(c2[1])} {_f(p2[0])},{_f(p2[1])}"
    reach = max(wobble) * 1.06
    scene.add(
        "background",
        f'<path id="{id}" d="{d} Z" fill="{scene.theme.color(color)}" opacity="{_f(opacity)}"/>',
        Item(id, "blob", Box(cx - rx * reach, cy - ry * reach, cx + rx * reach, cy + ry * reach)),
    )


# --------------------------------------------------------------------------- icons
# Each icon is drawn in its own view box (vw x vh units) and scaled to the requested width.

IconFn = Callable[[str, str], str]


def _wave_points(x0: float, x1: float, y: float, amp: float, periods: float, noise: float, n: int = 60) -> str:
    pts = []
    for i in range(n + 1):
        t = i / n
        jitter = noise * (math.sin(i * 2.71) * 0.6 + math.sin(i * 5.13 + 1.0) * 0.4)
        pts.append(f"{_f(x0 + (x1 - x0) * t)},{_f(y + amp * math.sin(2 * math.pi * periods * t) + jitter)}")
    return " ".join(pts)


def _robot(c: str, a: str, badge: str) -> str:
    return (
        f'<line x1="50" y1="10" x2="50" y2="24" stroke="{c}" stroke-width="6" stroke-linecap="round"/>'
        f'<circle cx="50" cy="9" r="6" fill="{a}"/>'
        f'<rect x="16" y="24" width="68" height="54" rx="16" fill="{c}"/>'
        f'<rect x="8" y="42" width="8" height="18" rx="3" fill="{c}"/><rect x="84" y="42" width="8" height="18" rx="3" fill="{c}"/>'
        f'<circle cx="37" cy="47" r="7" fill="#FFFFFF"/><circle cx="63" cy="47" r="7" fill="#FFFFFF"/>'
        f'<rect x="36" y="62" width="28" height="5" rx="2.5" fill="#FFFFFF"/>' + badge
    )


def _badge_cross(color: str) -> str:
    return (
        f'<circle cx="80" cy="80" r="17" fill="{color}" stroke="#FFFFFF" stroke-width="4"/>'
        '<path d="M73,73 L87,87 M87,73 L73,87" stroke="#FFFFFF" stroke-width="5" stroke-linecap="round"/>'
    )


def _badge_check(color: str) -> str:
    return (
        f'<circle cx="80" cy="80" r="17" fill="{color}" stroke="#FFFFFF" stroke-width="4"/>'
        '<path d="M71,80 L78,87 L89,73" stroke="#FFFFFF" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round"/>'
    )


ICONS: dict[str, tuple[float, float, Callable[[str, str], str]]] = {
    "robot_breaks_rules": (100, 100, lambda c, a: _robot(c, a, _badge_cross("#E07A52"))),
    "robot_follows_rules": (100, 100, lambda c, a: _robot(c, a, _badge_check("#3F8A8C"))),
    "robot": (100, 100, lambda c, a: _robot(c, a, "")),
    "database": (100, 100, lambda c, a: (
        f'<path d="M20,22 V78 A30,11 0 0 0 80,78 V22" fill="{c}"/>'
        f'<ellipse cx="50" cy="22" rx="30" ry="11" fill="{a}"/>'
        f'<path d="M20,41 A30,11 0 0 0 80,41 M20,60 A30,11 0 0 0 80,60" stroke="#FFFFFF" stroke-width="4" fill="none"/>'
    )),
    "flask": (100, 100, lambda c, a: (
        f'<path d="M38,10 H62 M42,10 V40 L18,82 Q14,90 24,90 H76 Q86,90 82,82 L58,40 V10" fill="none" stroke="{c}" stroke-width="7" stroke-linejoin="round" stroke-linecap="round"/>'
        f'<path d="M29,64 H71 L79,82 Q81,86 76,86 H24 Q19,86 21,82 Z" fill="{a}"/>'
        f'<circle cx="46" cy="76" r="4" fill="#FFFFFF"/><circle cx="58" cy="70" r="3" fill="#FFFFFF"/>'
    )),
    "trophy": (100, 100, lambda c, a: (
        f'<path d="M28,14 H72 V40 Q72,62 50,62 Q28,62 28,40 Z" fill="{a}"/>'
        f'<path d="M28,22 H14 Q14,44 30,46 M72,22 H86 Q86,44 70,46" fill="none" stroke="{a}" stroke-width="6" stroke-linecap="round"/>'
        f'<rect x="44" y="60" width="12" height="16" fill="{c}"/><rect x="28" y="76" width="44" height="12" rx="4" fill="{c}"/>'
    )),
    "magnifier": (100, 100, lambda c, a: (
        f'<circle cx="42" cy="42" r="26" fill="{a}" stroke="{c}" stroke-width="8"/>'
        f'<path d="M61,61 L86,86" stroke="{c}" stroke-width="12" stroke-linecap="round"/>'
    )),
    "check": (100, 100, lambda c, a: (
        f'<circle cx="50" cy="50" r="40" fill="{a}"/>'
        '<path d="M30,52 L45,66 L72,36" stroke="#FFFFFF" stroke-width="10" fill="none" stroke-linecap="round" stroke-linejoin="round"/>'
    )),
    "cross": (100, 100, lambda c, a: (
        f'<circle cx="50" cy="50" r="40" fill="{a}"/>'
        '<path d="M34,34 L66,66 M66,34 L34,66" stroke="#FFFFFF" stroke-width="10" stroke-linecap="round"/>'
    )),
    "map": (100, 100, lambda c, a: (
        f'<path d="M12,24 L36,14 L64,24 L88,14 V76 L64,86 L36,76 L12,86 Z" fill="{c}" stroke-linejoin="round"/>'
        '<path d="M36,14 V76 M64,24 V86" stroke="#FFFFFF" stroke-width="3"/>'
        f'<circle cx="50" cy="46" r="8" fill="{a}"/><circle cx="24" cy="58" r="5" fill="{a}"/><circle cx="76" cy="40" r="5" fill="{a}"/>'
    )),
    "plus": (100, 100, lambda c, a: (
        f'<path d="M50,20 V80 M20,50 H80" stroke="{c}" stroke-width="12" stroke-linecap="round"/>'
    )),
    "wave": (100, 100, lambda c, a: (
        f'<polyline points="{_wave_points(10, 90, 50, 24, 1.5, 0)}" fill="none" stroke="{c}" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/>'
        f'<circle cx="90" cy="50" r="7" fill="{a}"/>'
    )),
    "shift": (100, 100, lambda c, a: (
        f'<path d="M6,80 C22,80 24,30 36,30 C48,30 50,80 66,80" fill="none" stroke="{c}" stroke-width="7" stroke-linecap="round"/>'
        f'<path d="M34,80 C50,80 52,30 64,30 C76,30 78,80 94,80" fill="none" stroke="{a}" stroke-width="7" stroke-dasharray="9 8" stroke-linecap="round"/>'
    )),
    "podium": (100, 100, lambda c, a: (
        f'<rect x="12" y="52" width="24" height="36" rx="3" fill="{c}"/>'
        f'<rect x="38" y="30" width="24" height="58" rx="3" fill="{a}"/>'
        f'<rect x="64" y="64" width="24" height="24" rx="3" fill="{c}"/>'
    )),
    "gauge": (100, 100, lambda c, a: (
        f'<path d="M14,70 A36,36 0 0 1 86,70" fill="none" stroke="{c}" stroke-width="10" stroke-linecap="round"/>'
        f'<path d="M50,70 L72,42" stroke="{a}" stroke-width="8" stroke-linecap="round"/><circle cx="50" cy="70" r="8" fill="{c}"/>'
    )),
    "atom": (100, 100, lambda c, a: (
        f'<ellipse cx="50" cy="50" rx="40" ry="15" fill="none" stroke="{c}" stroke-width="6"/>'
        f'<ellipse cx="50" cy="50" rx="40" ry="15" fill="none" stroke="{c}" stroke-width="6" transform="rotate(60 50 50)"/>'
        f'<ellipse cx="50" cy="50" rx="40" ry="15" fill="none" stroke="{c}" stroke-width="6" transform="rotate(-60 50 50)"/>'
        f'<circle cx="50" cy="50" r="9" fill="{a}"/>'
    )),
    "doc": (100, 100, lambda c, a: (
        f'<path d="M24,8 H60 L80,28 V92 H24 Z" fill="none" stroke="{c}" stroke-width="7" stroke-linejoin="round"/>'
        f'<path d="M58,8 V30 H80" fill="none" stroke="{c}" stroke-width="7" stroke-linejoin="round"/>'
        f'<path d="M36,50 H68 M36,64 H68 M36,78 H56" stroke="{a}" stroke-width="7" stroke-linecap="round"/>'
    )),
    "code": (100, 100, lambda c, a: (
        f'<path d="M32,24 L8,50 L32,76 M68,24 L92,50 L68,76" fill="none" stroke="{c}" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>'
        f'<path d="M58,16 L42,84" stroke="{a}" stroke-width="8" stroke-linecap="round"/>'
    )),
    "package": (100, 100, lambda c, a: (
        f'<path d="M50,8 L88,28 V72 L50,92 L12,72 V28 Z" fill="none" stroke="{c}" stroke-width="7" stroke-linejoin="round"/>'
        f'<path d="M12,28 L50,48 L88,28 M50,48 V92" fill="none" stroke="{c}" stroke-width="7" stroke-linejoin="round"/>'
        f'<path d="M31,18 L69,38" stroke="{a}" stroke-width="7" stroke-linecap="round"/>'
    )),
    "pi": (100, 100, lambda c, a: (
        f'<path d="M14,30 Q18,20 30,20 H88" fill="none" stroke="{c}" stroke-width="10" stroke-linecap="round"/>'
        f'<path d="M38,22 Q36,62 22,84" fill="none" stroke="{c}" stroke-width="10" stroke-linecap="round"/>'
        f'<path d="M66,22 V72 Q66,84 80,82" fill="none" stroke="{a}" stroke-width="10" stroke-linecap="round"/>'
    )),
    "terminal": (100, 100, lambda c, a: (
        f'<rect x="8" y="16" width="84" height="68" rx="10" fill="none" stroke="{c}" stroke-width="7"/>'
        f'<path d="M24,38 L38,50 L24,62" fill="none" stroke="{c}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>'
        f'<path d="M46,64 H72" stroke="{a}" stroke-width="7" stroke-linecap="round"/>'
    )),
    "person": (100, 100, lambda c, a: (
        f'<circle cx="50" cy="30" r="18" fill="{c}"/>'
        f'<path d="M16,90 Q16,56 50,56 Q84,56 84,90 Z" fill="{c}"/>'
    )),
    "hub": (100, 100, lambda c, a: (
        f'<path d="M50,50 L18,20 M50,50 L86,30 M50,50 L40,88" stroke="{c}" stroke-width="7" stroke-linecap="round"/>'
        f'<circle cx="18" cy="20" r="10" fill="{c}"/><circle cx="86" cy="30" r="10" fill="{c}"/><circle cx="40" cy="88" r="10" fill="{c}"/>'
        f'<circle cx="50" cy="50" r="17" fill="{a}" stroke="{c}" stroke-width="6"/>'
    )),
    "screen": (100, 100, lambda c, a: (
        f'<rect x="8" y="14" width="84" height="56" rx="8" fill="none" stroke="{c}" stroke-width="7"/>'
        f'<path d="M36,88 H64 M50,70 V88" stroke="{c}" stroke-width="7" stroke-linecap="round"/>'
        f'<path d="M22,52 L38,38 L50,46 L72,28" fill="none" stroke="{a}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>'
    )),
    # Wide glyphs for the TIDMAD story tiles.
    "glyph_noisy": (160, 80, lambda c, a: (
        f'<polyline points="{_wave_points(6, 154, 40, 10, 3, 16, 90)}" fill="none" stroke="{c}" stroke-width="3.5" stroke-linejoin="round"/>'
    )),
    "glyph_sine": (160, 80, lambda c, a: (
        f'<polyline points="{_wave_points(6, 154, 40, 26, 3, 0, 90)}" fill="none" stroke="{a}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>'
    )),
    "glyph_score": (160, 80, lambda c, a: (
        f'<rect x="30" y="52" width="24" height="24" rx="3" fill="{c}" opacity="0.35"/>'
        f'<rect x="66" y="36" width="24" height="40" rx="3" fill="{c}" opacity="0.6"/>'
        f'<rect x="102" y="6" width="24" height="70" rx="3" fill="{a}"/>'
    )),
    "glyph_lost": (160, 80, lambda c, a: (
        f'<polyline points="{_wave_points(6, 154, 40, 14, 5, 0, 90)}" fill="none" stroke="{c}" stroke-width="3.5" stroke-dasharray="7 7" opacity="0.55"/>'
        f'<circle cx="80" cy="40" r="26" fill="{a}"/>'
        '<path d="M68,28 L92,52 M92,28 L68,52" stroke="#FFFFFF" stroke-width="7" stroke-linecap="round"/>'
    )),
}


def icon(
    scene: Scene,
    id: str,
    name: str,
    cx: float,
    cy: float,
    width: float,
    *,
    color: str = "navy",
    accent: str = "gold",
    layer: str = "icons",
) -> Box:
    if name not in ICONS:
        raise ValueError(f"{scene.name}: unknown icon '{name}' (known: {', '.join(sorted(ICONS))})")
    vw, vh, draw = ICONS[name]
    s = width / vw
    h = vh * s
    x0, y0 = cx - width / 2, cy - h / 2
    t = scene.theme
    scene.add(
        layer,
        f'<g id="{id}" transform="translate({_f(x0)} {_f(y0)}) scale({s:.4f})">{draw(t.color(color), t.color(accent))}</g>',
        Item(id, "icon", Box(x0, y0, x0 + width, y0 + h)),
    )
    return Box(x0, y0, x0 + width, y0 + h)


def icon_badge(scene: Scene, id: str, name: str, cx: float, cy: float, r: float, *, tint: str, color: str, accent: str) -> Box:
    """An icon on a tinted circle, used in card headers and nodes."""
    circle(scene, f"{id}-disc", cx, cy, r, fill=tint)
    icon(scene, f"{id}-icon", name, cx, cy, r * 1.45, color=color, accent=accent)
    return Box(cx - r, cy - r, cx + r, cy + r)


# --------------------------------------------------------------------------- composite primitives


def chip(
    scene: Scene,
    id: str,
    x: float,
    y: float,
    label: str,
    *,
    w: float | None = None,
    h: float = 42.0,
    anchor: str = "start",
    fill: str = "white",
    stroke: str | None = "line",
    color: str = "navy",
    size: str | float = "chip",
    bold: bool = False,
    pad_x: float = 16.0,
) -> Box:
    """A pill-shaped label. (x, y) is the top-left corner, or the top-center when anchor is 'middle'."""
    px = scene.theme.size(size)
    width = w if w is not None else scene.fonts.width(label, px, bold) + 2 * pad_x
    left = x - width / 2 if anchor == "middle" else x
    rect(scene, f"{id}-pill", left, y, width, h, fill=fill, stroke=stroke, stroke_width=2, radius=h / 2)
    ascent, descent = scene.fonts.vmetrics(px, bold)
    baseline = y + h / 2 + (ascent - descent) / 2
    text(scene, f"{id}-text", left + width / 2, baseline, label, size=px, bold=bold, color=color,
         anchor="middle", container=f"{id}-pill")
    return Box(left, y, left + width, y + h)


def chip_grid(
    scene: Scene,
    id: str,
    x: float,
    y: float,
    items: Sequence[str],
    *,
    columns: int = 2,
    chip_w: float = 200.0,
    chip_h: float = 42.0,
    gap_x: float = 14.0,
    gap_y: float = 14.0,
    fill: str = "white",
    stroke: str | None = "line",
    color: str = "navy",
) -> None:
    for i, label in enumerate(items):
        col, row = i % columns, i // columns
        chip(scene, f"{id}-{i + 1}", x + col * (chip_w + gap_x), y + row * (chip_h + gap_y), label,
             w=chip_w, h=chip_h, fill=fill, stroke=stroke, color=color)


def card(
    scene: Scene,
    id: str,
    x: float,
    y: float,
    w: float,
    h: float,
    title: str,
    *,
    tagline: str | None = None,
    bullets: Sequence[str] = (),
    footer: str | None = None,
    icon_name: str | None = None,
    badge: str | None = None,
    accent: str = "teal",
    tint: str = "teal_tint",
    fill: str = "white",
    stroke: str = "line",
    stroke_width: float = 2.0,
    dashed: bool = False,
    pad: float = 26.0,
    title_size: str | float = "card_title",
    body_size: str | float = "body",
    icon_r: float = 28.0,
) -> None:
    """A rounded card: icon + title header, optional tagline, bullets and a tinted footer strip."""
    rect(scene, id, x, y, w, h, fill=fill, stroke=stroke, stroke_width=stroke_width, dashed=dashed)
    t = scene.theme
    head_cy = y + pad + icon_r
    title_x = x + pad
    if icon_name:
        icon_badge(scene, f"{id}-badge-icon", icon_name, x + pad + icon_r, head_cy, icon_r,
                   tint=tint, color="navy", accent=accent)
        title_x += 2 * icon_r + 16
    title_w = x + w - pad - title_x
    if badge:
        bw = scene.fonts.width(badge, t.size("chip"), True) + 32
        chip(scene, f"{id}-tag", x + w - pad - bw, head_cy - 21, badge, w=bw, fill="gold", stroke=None, bold=True)
        title_w -= bw + 12
    tsize = t.size(title_size)
    ascent, _ = scene.fonts.vmetrics(tsize, True)
    n_title = len(scene.fonts.wrap(title, tsize, True, title_w))
    block = (n_title - 1) * tsize * t.line_height
    first = head_cy - block / 2 + ascent * 0.38
    bottom = text(scene, f"{id}-title", title_x, first, title, size=tsize, bold=True,
                  max_width=title_w, container=id, role="title")
    cursor = max(bottom, head_cy + icon_r) + 18
    inner_w = w - 2 * pad
    bsize = t.size(body_size)
    b_ascent, _ = scene.fonts.vmetrics(bsize, False)
    if tagline:
        cursor = text(scene, f"{id}-tagline", x + pad, cursor + b_ascent, tagline, size=bsize, bold=True,
                      max_width=inner_w, container=id) + 14
    for i, bullet in enumerate(bullets):
        base = cursor + b_ascent
        circle(scene, f"{id}-bullet{i + 1}-dot", x + pad + 6, base - bsize * 0.33, 5, fill=accent,
               layer="icons", kind="icon")
        cursor = text(scene, f"{id}-bullet{i + 1}", x + pad + 22, base, bullet, size=bsize,
                      max_width=inner_w - 22, container=id) + 10
    if footer:
        fh = text_height(scene, footer, bsize, True, inner_w - 24) + b_ascent + 28
        fy = y + h - 14 - fh
        rect(scene, f"{id}-footer", x + 14, fy, w - 28, fh, fill=tint, radius=12)
        text(scene, f"{id}-footer-text", x + pad, fy + 14 + b_ascent, footer, size=bsize, bold=True,
             max_width=inner_w - 24, container=f"{id}-footer")


def tile(
    scene: Scene,
    id: str,
    x: float,
    y: float,
    w: float,
    h: float,
    glyph: str,
    caption: str,
    *,
    glyph_w: float = 150.0,
    color: str = "navy",
    accent: str = "teal",
    fill: str = "white",
    stroke: str = "line",
    stroke_width: float = 2.0,
    size: str | float = "small",
    bold: bool = False,
) -> None:
    """A story panel: a wide glyph on top and a centered caption below."""
    rect(scene, id, x, y, w, h, fill=fill, stroke=stroke, stroke_width=stroke_width)
    g = icon(scene, f"{id}-glyph", glyph, x + w / 2, y + 22 + glyph_w / 4, glyph_w, color=color, accent=accent)
    ascent, _ = scene.fonts.vmetrics(scene.theme.size(size), bold)
    text(scene, f"{id}-caption", x + w / 2, g.y1 + 18 + ascent, caption, size=size, bold=bold,
         anchor="middle", max_width=w - 32, container=id)


def node(
    scene: Scene,
    id: str,
    shape: str,
    cx: float,
    cy: float,
    w: float,
    h: float,
    title: str,
    *,
    sub: str | None = None,
    icon_name: str | None = None,
    accent: str = "teal",
    tint: str = "teal_tint",
    fill: str = "white",
    stroke: str = "line",
    stroke_width: float = 2.0,
    icon_r: float = 30.0,
) -> None:
    """A flow node. 'box' holds its label inside; 'circle' and 'hexagon' carry the label below."""
    t = scene.theme
    tsize, ssize = t.size("card_title"), t.size("small")
    t_ascent, _ = scene.fonts.vmetrics(tsize, True)
    s_ascent, _ = scene.fonts.vmetrics(ssize, False)
    if shape == "box":
        rect(scene, id, cx - w / 2, cy - h / 2, w, h, fill=fill, stroke=stroke, stroke_width=stroke_width)
        icon_cy = cy - h / 2 + 20 + icon_r
        if icon_name:
            icon_badge(scene, f"{id}-icon", icon_name, cx, icon_cy, icon_r, tint=tint, color="navy", accent=accent)
        label_top = icon_cy + icon_r + 14 if icon_name else cy - h / 2 + 20
        container: str | None = id
        max_w = w - 32
    else:
        draw = circle if shape == "circle" else hexagon
        draw(scene, id, cx, cy, w / 2, fill=fill, stroke=stroke, stroke_width=stroke_width)
        if icon_name:
            icon(scene, f"{id}-icon", icon_name, cx, cy, w * 0.55, color="navy", accent=accent)
        label_top = cy + w / 2 + 16
        container = None
        max_w = w + 80
    bottom = text(scene, f"{id}-title", cx, label_top + t_ascent, title, size=tsize, bold=True,
                  anchor="middle", max_width=max_w, container=container, role="title")
    if sub:
        text(scene, f"{id}-sub", cx, bottom + 8 + s_ascent, sub, size=ssize, anchor="middle",
             max_width=max_w, container=container)


def _arrow_marker(scene: Scene, color: str) -> str:
    marker_id = f"arrowhead-{color.lstrip('#')}"
    scene.defs.setdefault(
        marker_id,
        f'<marker id="{marker_id}" viewBox="0 0 10 10" refX="7" refY="5" markerUnits="userSpaceOnUse" '
        f'markerWidth="20" markerHeight="20" orient="auto"><path d="M0,0 L10,5 L0,10 z" '
        f'fill="{scene.theme.color(color)}"/></marker>',
    )
    return marker_id


def arrow(
    scene: Scene,
    id: str,
    start: Sequence[float],
    end: Sequence[float],
    *,
    via: Sequence[Sequence[float]] = (),
    bend: float = 0.0,
    dashed: bool = False,
    color: str = "navy",
    width: float = 3.5,
    label: str | None = None,
    label_at: Sequence[float] | None = None,
    label_anchor: str = "middle",
    label_size: str | float = "small",
    label_bold: bool = True,
    label_color: str = "navy",
    head: bool = True,
) -> None:
    """A straight, polyline (via points) or curved (bend != 0) arrow with an optional label.

    With head = False it is a plain connector line (used for tree edges)."""
    p0, p1 = (float(start[0]), float(start[1])), (float(end[0]), float(end[1]))
    if bend and not via:
        mx, my = (p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2
        dx, dy = p1[0] - p0[0], p1[1] - p0[1]
        ctrl = (mx - dy * bend, my + dx * bend)
        d = f"M{_f(p0[0])},{_f(p0[1])} Q{_f(ctrl[0])},{_f(ctrl[1])} {_f(p1[0])},{_f(p1[1])}"
        path = tuple(
            ((1 - s) ** 2 * p0[0] + 2 * (1 - s) * s * ctrl[0] + s * s * p1[0],
             (1 - s) ** 2 * p0[1] + 2 * (1 - s) * s * ctrl[1] + s * s * p1[1])
            for s in (i / 24 for i in range(25))
        )
    else:
        pts = [p0, *((float(v[0]), float(v[1])) for v in via), p1]
        d = "M" + " L".join(f"{_f(px)},{_f(py)}" for px, py in pts)
        path = tuple(pts)
    marker = f' marker-end="url(#{_arrow_marker(scene, color)})"' if head else ""
    dash = ' stroke-dasharray="11 9"' if dashed else ""
    xs, ys = [p[0] for p in path], [p[1] for p in path]
    scene.add(
        "flow",
        f'<path id="{id}" d="{d}" fill="none" stroke="{scene.theme.color(color)}" stroke-width="{_f(width)}" '
        f'stroke-linecap="round" stroke-linejoin="round"{dash}{marker}/>',
        Item(id, "arrow", Box(min(xs), min(ys), max(xs), max(ys)), path=path),
    )
    if label:
        if label_at is None:
            raise ValueError(f"{scene.name}: arrow '{id}' has a label but no label_at position")
        text(scene, f"{id}-label", label_at[0], label_at[1], label.split("\n"), size=label_size,
             bold=label_bold, anchor=label_anchor, color=label_color)


def label_box(
    scene: Scene,
    id: str,
    x: float,
    y: float,
    w: float,
    h: float,
    title: str,
    *,
    icon_name: str | None = None,
    accent: str = "teal",
    tint: str = "teal_tint",
    fill: str = "white",
    stroke: str = "line",
    stroke_width: float = 2.0,
    dashed: bool = False,
    size: str | float = "card_title",
    icon_r: float = 22.0,
) -> None:
    """A compact rounded box with a small icon and a one-line bold title."""
    rect(scene, id, x, y, w, h, fill=fill, stroke=stroke, stroke_width=stroke_width, dashed=dashed, radius=16)
    cy = y + h / 2
    tx = x + 18
    if icon_name:
        icon_badge(scene, f"{id}-icon", icon_name, x + 14 + icon_r, cy, icon_r, tint=tint, color="navy", accent=accent)
        tx = x + 14 + 2 * icon_r + 14
    px = scene.theme.size(size)
    ascent, descent = scene.fonts.vmetrics(px, True)
    text(scene, f"{id}-title", tx, cy + (ascent - descent) / 2, title, size=px, bold=True,
         container=id, role="title")


def step(scene: Scene, id: str, x: float, y: float, number: int | str, label: str, *, fill: str = "navy",
         r: float = 20.0) -> None:
    """A numbered section heading: a filled disc with the number, then a bold label. (x, y) is the disc center."""
    t = scene.theme
    circle(scene, f"{id}-disc", x, y, r, fill=fill, layer="icons")
    npx = t.size("small")
    ascent, descent = scene.fonts.vmetrics(npx, True)
    text(scene, f"{id}-num", x, y + (ascent - descent) / 2, str(number), size=npx, bold=True,
         color="white", anchor="middle", container=f"{id}-disc", layer="annotations")
    hpx = t.size("heading")
    h_ascent, h_descent = scene.fonts.vmetrics(hpx, True)
    text(scene, f"{id}-label", x + r + 14, y + (h_ascent - h_descent) / 2, label, size=hpx, bold=True,
         role="title", layer="annotations")


def entry(scene: Scene, id: str, x: float, y: float, title: str, *, sub: str | None = None,
          icon_name: str = "doc", fill: str = "navy", icon_color: str = "white", icon_accent: str | None = None,
          container: str | None = None, max_width: float | None = None, tile: float = 56.0,
          title_size: str | float = 22.0) -> Box:
    """An icon tile (filled rounded square, white glyph) followed by a bold title and a muted subline.

    (x, y) is the top-left corner of the tile. Returns the bounding box of tile and text."""
    t = scene.theme
    rect(scene, f"{id}-tile", x, y, tile, tile, fill=fill, radius=12)
    icon(scene, f"{id}-icon", icon_name, x + tile / 2, y + tile / 2, tile * 0.62, color=icon_color,
         accent=icon_accent or "peach")
    tx = x + tile + 16
    tpx, spx = t.size(title_size), t.size("small")
    t_ascent, _ = scene.fonts.vmetrics(tpx, True)
    s_ascent, _ = scene.fonts.vmetrics(spx, False)
    n_sub = len(scene.fonts.wrap(sub, spx, False, max_width)) if sub else 0
    block = t_ascent + (8 + s_ascent + (n_sub - 1) * spx * t.line_height if sub else 0)
    top = y + max(0.0, (tile - block) / 2) if n_sub <= 1 else y - 2
    bottom = text(scene, f"{id}-title", tx, top + t_ascent * 0.92, title, size=tpx, bold=True,
                  container=container, max_width=max_width, role="title")
    if sub:
        bottom = text(scene, f"{id}-sub", tx, bottom + 6 + s_ascent * 0.92, sub, size=spx, color="muted_text",
                      container=container, max_width=max_width)
    return Box(x, y, tx + (max_width or 0), max(y + tile, bottom))


def callout(scene: Scene, id: str, x: float, y: float, w: float, h: float, lines: Sequence[str], *,
            colors: Sequence[str] = ("navy", "coral"), accent: str = "coral", size: str | float = 22.0) -> None:
    """A highlighted statement: white box with an accent border and a solid accent bar on the left."""
    rect(scene, id, x, y, w, h, fill="white", stroke=accent, stroke_width=3, radius=16)
    rect(scene, f"{id}-bar", x, y, 14, h, fill=accent, radius=7)
    px = scene.theme.size(size)
    ascent, descent = scene.fonts.vmetrics(px, True)
    step_y = px * 1.55
    first = y + h / 2 - (len(lines) - 1) * step_y / 2 + (ascent - descent) / 2
    for i, line in enumerate(lines):
        text(scene, f"{id}-line{i + 1}", x + 42, first + i * step_y, line, size=px, bold=True,
             color=colors[i % len(colors)], container=id)


def tree(
    scene: Scene,
    id: str,
    root: dict,
    branches: Sequence[dict],
    *,
    x: float,
    y: float,
    root_w: float = 210.0,
    root_h: float = 150.0,
    spine_x: float = 300.0,
    branch_x: float = 340.0,
    branch_w: float = 320.0,
    branch_h: float = 62.0,
    elbow_x: float = 700.0,
    leaf_x: float = 740.0,
    leaf_w: float = 500.0,
    leaf_step: float = 34.0,
    row_gap: float = 14.0,
    leaf_size: str | float = "body",
) -> float:
    """A left-to-right tree: root box -> spine -> one box per branch -> leaf labels.

    Rows are stacked from y downward; each row is as tall as its leaves need.
    Returns the bottom of the last row. Branch dicts take: id, title, icon,
    accent, tint, leaves, and optionally dashed = true.
    """
    t = scene.theme
    px = t.size(leaf_size)
    ascent, _ = scene.fonts.vmetrics(px, False)
    rows: list[tuple[dict, float]] = []
    cursor = y
    for br in branches:
        height = max(branch_h, len(br.get("leaves", ())) * leaf_step)
        rows.append((br, cursor + height / 2))
        cursor += height + row_gap
    bottom = cursor - row_gap
    root_cy = (rows[0][1] + rows[-1][1]) / 2
    node(scene, f"{id}-root", "box", x + root_w / 2, root_cy, root_w, root_h, root["title"],
         icon_name=root.get("icon"), accent=root.get("accent", "gold"), tint=root.get("tint", "gold_tint"),
         fill=root.get("fill", "navy_tint"), stroke=root.get("stroke", "navy"), stroke_width=3)
    for br, cy in rows:
        bid = f"{id}-{br['id']}"
        accent = br.get("accent", "teal")
        dashed = bool(br.get("dashed", False))
        arrow(scene, f"{bid}-edge", (x + root_w, root_cy), (branch_x, cy),
              via=[(spine_x, root_cy), (spine_x, cy)], color="navy", width=3, head=False, dashed=dashed)
        label_box(scene, bid, branch_x, cy - branch_h / 2, branch_w, branch_h, br["title"],
                  icon_name=br.get("icon"), accent=accent, tint=br.get("tint", "teal_tint"),
                  stroke=br.get("stroke", "line"), dashed=dashed, stroke_width=2.5 if dashed else 2.0)
        leaves = br.get("leaves", ())
        first = cy - (len(leaves) - 1) * leaf_step / 2
        for i, leaf in enumerate(leaves):
            ly = first + i * leaf_step
            lid = f"{bid}-leaf{i + 1}"
            arrow(scene, f"{lid}-edge", (branch_x + branch_w, cy), (leaf_x - 22, ly),
                  via=[(elbow_x, cy), (elbow_x, ly)], color=accent, width=2.5, head=False, dashed=dashed)
            circle(scene, f"{lid}-dot", leaf_x - 14, ly, 5, fill=accent, layer="icons", kind="icon")
            text(scene, lid, leaf_x, ly + ascent * 0.38, leaf, size=px, max_width=leaf_w,
                 bold=bool(br.get("leaf_bold", False)))
    return bottom
