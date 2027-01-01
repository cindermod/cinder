#!/usr/bin/env python3
"""Makes an example theme with icons and sounds ("Embers"): a folder, and the same as a .ctheme. Everything in it is made here.

    python runtime/tools/example-theme.py OUT-FOLDER
"""
import json
import math
import struct
import sys
import zipfile
import zlib
from pathlib import Path

SIDE = 256


def png(pixel):
    """A picture of SIDE x SIDE from pixel(x, y) -> (r, g, b, a), x and y from -1 to 1."""
    rows = bytearray()
    for y in range(SIDE):
        rows.append(0)
        for x in range(SIDE):
            rows += bytes(pixel((x + 0.5) * 2 / SIDE - 1, (y + 0.5) * 2 / SIDE - 1))

    def part(kind, body):
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))

    return (b"\x89PNG\r\n\x1a\n" + part(b"IHDR", struct.pack(">IIBBBBB", SIDE, SIDE, 8, 6, 0, 0, 0))
            + part(b"IDAT", zlib.compress(bytes(rows), 9)) + part(b"IEND", b""))


def flame(x, y):
    """How far inside a flame a point is: above 0 inside."""
    t = (0.85 - y) / 1.7   # 0 at the bottom, 1 at the tip
    if not 0 <= t <= 1:
        return -1
    wide = 0.62 * math.sin(math.pi * t ** 0.55) ** 0.8
    return wide - abs(x - 0.16 * math.sin(t * 4.5))


def ember(top, bottom, mark=None):
    """A flame from one colour at the tip to another at the foot, with a dot of the colour `mark` at the lower right."""
    def pixel(x, y):
        if mark and (d := math.hypot(x - 0.55, y - 0.55)) < 0.42:
            return (*mark, 255) if d < 0.34 else (0, 0, 0, 0)
        inside = flame(x, y)
        if inside <= 0:
            return (0, 0, 0, 0)
        k = (y + 1) / 2
        light = 0.25 if flame(x * 1.9, y * 1.7 - 0.45) > 0 else 0
        color = (round(min(255, (a + (b - a) * k) * (1 - light) + 255 * light)) for a, b in zip(top, bottom))
        return (*color, min(255, round(inside * 128 * 12)))
    return png(pixel)


def tile(high, low, top, bottom):
    """A flame in the middle of a full square."""
    def pixel(x, y):
        k = (y + 1) / 2
        inside = min(1, max(0, flame(x * 1.5, y * 1.5) * 128 * 8 / 255))
        under, over = ([a + (b - a) * k for a, b in zip(*pair)] for pair in ((high, low), (top, bottom)))
        return (*(round(a + (b - a) * inside) for a, b in zip(under, over)), 255)
    return png(pixel)


def dot(color):
    return png(lambda x, y: (*color, max(0, min(255, round((0.95 - math.hypot(x, y)) * 128 * 4)))))


RATE = 48000


def wav(seconds, notes):
    """A sound from notes (start in seconds, pitch in Hz, length in seconds, strength): bells that fade out."""
    samples = [0.0] * int(RATE * seconds)
    for start, pitch, length, strength in notes:
        first = int(start * RATE)
        for i in range(min(int(length * RATE), len(samples) - first)):
            t = i / RATE
            fade = min(1, t / 0.004) * math.exp(-5 * t / length) * min(1, (length - t) / 0.01)
            samples[first + i] += strength * fade * (math.sin(2 * math.pi * pitch * t) + 0.3 * math.sin(4 * math.pi * pitch * t))
    data = b"".join(struct.pack("<h", round(max(-1, min(1, x)) * 32767)) for x in samples)
    return struct.pack("<4sI4s4sIHHIIHH4sI", b"RIFF", 36 + len(data), b"WAVE", b"fmt ", 16, 1, 1, RATE, RATE * 2, 2, 16, b"data", len(data)) + data


def sounds():
    low, mid, high = 392.0, 523.25, 784.0
    return {
        "message": wav(0.5, [(0, mid, 0.4, 0.3), (0.08, high, 0.4, 0.3)]),
        "ring": wav(2, [(k * 0.25, p, 0.5, 0.3) for k, p in enumerate((low, mid, high, mid, low, mid, high))]),
        "join": wav(0.6, [(0, low, 0.3, 0.3), (0.12, high, 0.45, 0.3)]), "leave": wav(0.6, [(0, high, 0.3, 0.3), (0.12, low, 0.45, 0.3)]),
        "mute": wav(0.3, [(0, low, 0.28, 0.35)]), "unmute": wav(0.3, [(0, mid, 0.28, 0.35)]),
        "deafen": wav(0.4, [(0, mid, 0.2, 0.3), (0.1, low / 2, 0.28, 0.4)]), "undeafen": wav(0.4, [(0, low / 2, 0.2, 0.4), (0.1, mid, 0.28, 0.3)]),
        "ptt": wav(0.08, [(0, high, 0.07, 0.3)]), "ptt-release": wav(0.08, [(0, low, 0.07, 0.3)]),
    }


def files():
    warm, gold = (255, 196, 64), (226, 62, 24)
    made = sounds()
    icons = {
        "home": tile((92, 40, 30), (34, 16, 24), warm, gold),
        "taskbar": ember(warm, gold), "badge": dot((255, 138, 30)),
        "tray": ember(warm, gold), "tray-unread": ember(warm, gold, (255, 255, 255)),
        "tray-call": ember((180, 255, 150), (20, 150, 70)), "tray-speaking": ember((235, 255, 170), (110, 220, 60)),
        "tray-muted": ember((205, 205, 210), (105, 105, 115)), "tray-deafened": ember((255, 130, 130), (150, 20, 40)),
    }
    theme = {"format": 1, "name": "Embers", "author": "Cinder", "description": "An example: icons for the Home button, the taskbar and the tray, and sounds.",
             "icons": {name: f"icons/{name}.png" for name in icons}, "sounds": {name: f"sounds/{name}.wav" for name in made}}
    return {"theme.json": json.dumps(theme, indent=2).encode() + b"\n", **{f"icons/{n}.png": data for n, data in icons.items()},
            **{f"sounds/{n}.wav": data for n, data in made.items()}}


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    out = Path(sys.argv[1])
    made = files()
    for name, data in made.items():
        path = out / "Embers" / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    with zipfile.ZipFile(out / "Embers.ctheme", "w", zipfile.ZIP_DEFLATED) as z:
        for name, data in made.items():
            z.writestr(name, data)
    print(f"{out / 'Embers'} and {out / 'Embers.ctheme'}: {len(made) - 1} pictures and sounds, {sum(map(len, made.values()))} bytes")


if __name__ == "__main__":
    main()
