#!/usr/bin/env python3
"""Generate Assembly Point favicon/identity raster assets from the mark geometry.

Uses Pillow (no npm deps). Geometry matches web/public/favicon.svg and
web/src/components/Mark.tsx: an ink field (22% corner radius) with four
inward-pointing cream arrows from the corners around a signal centre dot.

Outputs:
  web/public/favicon-32.png      32x32 RGBA, transparent corners
  web/public/apple-touch-icon.png 180x180 RGB, opaque ink field (iOS masks it)
  web/public/favicon.ico         16/32/48 PNG-compressed ICO frames
"""
from __future__ import annotations

import io
import struct
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
PUBLIC = ROOT / "web" / "public"

INK = (28, 37, 33, 255)       # --ink #1C2521
CREAM = (243, 238, 226, 255)  # --paper #F3EEE2
SIGNAL = (210, 71, 43, 255)   # --signal #D2472B

# Mark segments in a 64-unit square (same coordinates as favicon.svg).
SEGMENTS = [
    [(14.5, 14.5), (24.5, 24.5)],
    [(24.5, 16.5), (24.5, 24.5), (16.5, 24.5)],
    [(49.5, 14.5), (39.5, 24.5)],
    [(39.5, 16.5), (39.5, 24.5), (47.5, 24.5)],
    [(14.5, 49.5), (24.5, 39.5)],
    [(16.5, 39.5), (24.5, 39.5), (24.5, 47.5)],
    [(49.5, 49.5), (39.5, 39.5)],
    [(47.5, 39.5), (39.5, 39.5), (39.5, 47.5)],
]
DOT_CENTER = 32.0
DOT_RADIUS = 6.5
FIELD_INSET = 2.0
FIELD_RADIUS = 14.0  # ~22% of 64


def draw_mark(size: int, *, opaque: bool = False) -> Image.Image:
    """Return an RGBA mark rendered at `size` px via 8x supersampling."""
    ss = 8
    s = size * ss
    scale = s / 64.0
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    # Ink rounded-square field (full bleed for the opaque iOS icon).
    if opaque:
        d.rectangle([0, 0, s, s], fill=INK)
    else:
        inset = FIELD_INSET * scale
        radius = FIELD_RADIUS * scale
        d.rounded_rectangle([inset, inset, s - inset, s - inset], radius=radius, fill=INK)

    # Stroke weights: keep 16 px legible with a slightly heavier stroke.
    stroke_final = max(1.55, 4.4 * size / 64.0)
    stroke = max(1, round(stroke_final * ss))
    radius = stroke / 2.0

    def dot(x: float, y: float, r: float, fill: tuple[int, int, int, int]) -> None:
        d.ellipse([x - r, y - r, x + r, y + r], fill=fill)

    for seg in SEGMENTS:
        pts = [(x * scale, y * scale) for x, y in seg]
        d.line(pts, fill=CREAM, width=stroke, joint="curve")
        # Round caps and joins.
        for x, y in pts:
            dot(x, y, radius, CREAM)

    dot_r = max(2.2, DOT_RADIUS * size / 64.0) * ss
    dot(DOT_CENTER * scale, DOT_CENTER * scale, dot_r, SIGNAL)

    out = img.resize((size, size), Image.Resampling.LANCZOS)
    return out


def save_png(img: Image.Image, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    img.save(path, format="PNG", optimize=True)


def write_ico(images: list[tuple[int, Image.Image]], path: Path) -> None:
    """Write a PNG-compressed ICO containing the given sizes (crisp per-size art)."""
    frames: list[tuple[int, bytes]] = []
    for size, img in images:
        buf = io.BytesIO()
        img.save(buf, format="PNG", optimize=True)
        frames.append((size, buf.getvalue()))
    header = struct.pack("<HHH", 0, 1, len(frames))
    directory = b""
    offset = 6 + 16 * len(frames)
    for size, data in frames:
        w = 0 if size >= 256 else size
        h = 0 if size >= 256 else size
        directory += struct.pack("<BBBBHHII", w, h, 0, 0, 1, 32, len(data), offset)
        offset += len(data)
    with path.open("wb") as f:
        f.write(header + directory)
        for _, data in frames:
            f.write(data)


def main() -> None:
    PUBLIC.mkdir(parents=True, exist_ok=True)
    fav32 = draw_mark(32, opaque=False)
    save_png(fav32, PUBLIC / "favicon-32.png")

    apple = draw_mark(180, opaque=True).convert("RGB")
    apple.save(PUBLIC / "apple-touch-icon.png", format="PNG", optimize=True)

    ico_frames = [(16, draw_mark(16, opaque=False)), (32, fav32), (48, draw_mark(48, opaque=False))]
    write_ico(ico_frames, PUBLIC / "favicon.ico")

    for name in ("favicon-32.png", "apple-touch-icon.png", "favicon.ico"):
        p = PUBLIC / name
        print(f"{name}: {p.stat().st_size} bytes")


if __name__ == "__main__":
    main()
