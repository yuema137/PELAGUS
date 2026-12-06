"""Layout checks run on every generated figure.

Rules:
- every element stays at least `margin` px from the canvas border;
- text with a declared container sits inside it with `text_pad` px of padding;
- text does not touch other text, icons or arrows, and touches a shape only if
  that shape fully contains it with padding;
- shapes either nest or stay apart (no partial overlap);
- arrows do not pass through shapes other than the ones they start or end at;
- font sizes respect the theme minimums, including the displayed size on GitHub.
"""

from __future__ import annotations

from typing import Iterable, Sequence

from components import Box, Item, Point, Scene


def _segment_hits_box(a: Point, b: Point, box: Box) -> bool:
    """Liang-Barsky clipping: does segment a-b pass through the box interior?"""
    t0, t1 = 0.0, 1.0
    dx, dy = b[0] - a[0], b[1] - a[1]
    for p, q in ((-dx, a[0] - box.x0), (dx, box.x1 - a[0]), (-dy, a[1] - box.y0), (dy, box.y1 - a[1])):
        if p == 0:
            if q <= 0:
                return False
            continue
        r = q / p
        if p < 0:
            t0 = max(t0, r)
        else:
            t1 = min(t1, r)
        if t0 > t1:
            return False
    return True


def _trim(path: Sequence[Point], cut: float) -> list[Point]:
    """Drop `cut` px from both ends of a polyline so arrow tips may touch their targets."""

    def trim_start(pts: list[Point]) -> list[Point]:
        remaining = cut
        while len(pts) > 1:
            (x0, y0), (x1, y1) = pts[0], pts[1]
            seg = ((x1 - x0) ** 2 + (y1 - y0) ** 2) ** 0.5
            if seg > remaining:
                f = remaining / seg
                return [(x0 + (x1 - x0) * f, y0 + (y1 - y0) * f), *pts[1:]]
            remaining -= seg
            pts = pts[1:]
        return pts

    return trim_start(trim_start(list(path))[::-1])[::-1]


def _path_hits(path: Sequence[Point], box: Box) -> bool:
    return any(_segment_hits_box(path[i], path[i + 1], box) for i in range(len(path) - 1))


def check_border(scene: Scene, margin: float) -> Iterable[str]:
    inner = Box(margin, margin, scene.width - margin, scene.height - margin)
    for item in scene.items:
        if item.kind != "canvas" and not inner.contains(item.box):
            b = item.box
            yield (f"'{item.id}' is closer than {margin:g}px to the border "
                   f"(box {b.x0:.0f},{b.y0:.0f} to {b.x1:.0f},{b.y1:.0f}; canvas {scene.width}x{scene.height})")


def check_containers(scene: Scene, pad: float) -> Iterable[str]:
    by_id = {item.id: item for item in scene.items}
    for item in scene.items:
        if item.kind == "text" and item.container:
            holder = by_id.get(item.container)
            if holder is None:
                yield f"'{item.id}' names a missing container '{item.container}'"
            elif not holder.box.contains(item.box, pad):
                yield f"'{item.id}' overflows its container '{item.container}' (needs {pad:g}px padding)"


def check_text_collisions(scene: Scene, pad: float) -> Iterable[str]:
    texts = [i for i in scene.items if i.kind == "text"]
    others = [i for i in scene.items if i.kind in ("shape", "icon", "arrow")]
    for k, a in enumerate(texts):
        for b in texts[k + 1:]:
            if a.box.inflate(2).intersects(b.box):
                yield f"text '{a.id}' overlaps text '{b.id}'"
        for o in others:
            if o.kind == "arrow":
                if _path_hits(o.path, a.box.inflate(4)):
                    yield f"text '{a.id}' touches arrow '{o.id}'"
            elif a.box.inflate(2).intersects(o.box):
                if o.kind == "icon" or not o.box.contains(a.box, pad):
                    yield f"text '{a.id}' overlaps {o.kind} '{o.id}' without being contained in it"


def check_shapes(scene: Scene) -> Iterable[str]:
    shapes = [i for i in scene.items if i.kind == "shape"]
    for k, a in enumerate(shapes):
        for b in shapes[k + 1:]:
            if a.box.intersects(b.box) and not (a.box.contains(b.box) or b.box.contains(a.box)):
                yield f"shape '{a.id}' partially overlaps shape '{b.id}'"


def check_arrows(scene: Scene) -> Iterable[str]:
    shapes = [i for i in scene.items if i.kind in ("shape", "icon")]
    for arrow in (i for i in scene.items if i.kind == "arrow"):
        core = _trim(arrow.path, 10.0)
        ends = (arrow.path[0], arrow.path[-1])
        for s in shapes:
            holds_whole = s.box.contains(arrow.box)
            if not holds_whole and _path_hits(core, s.box.inflate(-2)):
                touches_end = any(s.box.inflate(12).contains(Box(p[0], p[1], p[0], p[1])) for p in ends)
                if not touches_end or _path_hits(_trim(arrow.path, 26.0), s.box.inflate(-2)):
                    yield f"arrow '{arrow.id}' passes through {s.kind} '{s.id}'"


def check_fonts(scene: Scene, layout: dict[str, float]) -> Iterable[str]:
    for item in (i for i in scene.items if i.kind == "text"):
        floor = layout["min_title"] if item.role == "title" else layout["min_body"]
        if item.size < floor:
            yield f"text '{item.id}' is {item.size:g}px; the minimum for role '{item.role}' is {floor:g}px"
    effective = smallest_effective_font(scene, layout["display_width"])
    if effective < layout["min_effective"]:
        yield f"smallest text displays at {effective:.2f}px at {layout['display_width']:g}px wide (< {layout['min_effective']:g})"


def smallest_font(scene: Scene) -> float:
    return min(i.size for i in scene.items if i.kind == "text")


def smallest_effective_font(scene: Scene, display_width: float) -> float:
    return smallest_font(scene) * min(1.0, display_width / scene.width)


def check_layout(scene: Scene) -> list[str]:
    layout = scene.theme.layout
    return [
        *check_border(scene, layout["margin"]),
        *check_containers(scene, layout["text_pad"]),
        *check_text_collisions(scene, layout["text_pad"]),
        *check_shapes(scene),
        *check_arrows(scene),
        *check_fonts(scene, layout),
    ]


__all__ = ["check_layout", "smallest_font", "smallest_effective_font", "Item"]
