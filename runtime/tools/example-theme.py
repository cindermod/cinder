#!/usr/bin/env python3
"""Makes an example theme with all that a theme can have ("Embers"): page backgrounds, colours, icons, sounds and a boost
character. A folder, and the same as a .ctheme. Everything in it is made here. Its parts come in the order of docs/themes.md.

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


def png_file(wide, high, kind, rows):
    """A PNG from its rows of bytes, each with a 0 in front. kind: 2 for RGB, 6 for RGBA."""
    def part(name, body):
        return struct.pack(">I", len(body)) + name + body + struct.pack(">I", zlib.crc32(name + body))

    return (b"\x89PNG\r\n\x1a\n" + part(b"IHDR", struct.pack(">IIBBBBB", wide, high, 8, kind, 0, 0, 0))
            + part(b"IDAT", zlib.compress(bytes(rows), 9)) + part(b"IEND", b""))


def png(pixel):
    """A picture of SIDE x SIDE from pixel(x, y) -> (r, g, b, a), x and y from -1 to 1."""
    rows = bytearray()
    for y in range(SIDE):
        rows.append(0)
        for x in range(SIDE):
            rows += bytes(pixel((x + 0.5) * 2 / SIDE - 1, (y + 0.5) * 2 / SIDE - 1))
    return png_file(SIDE, SIDE, 6, rows)


def hills():
    """An evening with a low sun behind three rows of hills, and sparks above them: 1280 x 720, for behind a page."""
    wide, high = 1280, 720
    sun_x, sun_y = 900, 430

    def mix(a, b, k):
        return tuple(round(p + (q - p) * k) for p, q in zip(a, b))

    rows = []
    for y in range(high):
        k = min(1, y / 520)
        row = bytearray(bytes(mix((38, 18, 34), (214, 92, 44), k * k)) * wide)
        for size, color in ((110, (236, 128, 58)), (84, (255, 196, 96))):
            if abs(y - sun_y) < size:
                half = round(math.sqrt(size ** 2 - (y - sun_y) ** 2))
                row[(sun_x - half) * 3:(sun_x + half) * 3] = bytes(color) * (2 * half)
        rows.append(row)
    for top, tall, step, color in ((440, 46, 210, (122, 44, 42)), (520, 60, 290, (74, 28, 36)), (610, 50, 380, (36, 16, 26))):
        for x in range(wide):
            edge = round(top + tall * math.sin(x / step * 2 + top) + tall / 3 * math.sin(x / step * 5))
            for y in range(edge, high):
                rows[y][x * 3:x * 3 + 3] = bytes(color)
    for n in range(70):   # the same places every time
        x, y, size = (n * 397 + 61) % 1260 + 8, (n * 251 + 37) % 400 + 8, 1 + n % 3
        for dy in range(-size, size + 1):
            half = size - abs(dy)
            rows[y + dy][(x - half) * 3:(x + half + 1) * 3] = bytes((255, 214, 140)) * (2 * half + 1)
    return png_file(wide, high, 2, b"".join(b"\0" + bytes(row) for row in rows))


def flame(x, y):
    """How far inside a flame a point is: above 0 inside."""
    t = (0.85 - y) / 1.7   # 0 at the bottom, 1 at the tip
    if not 0 <= t <= 1:
        return -1
    wide = 0.62 * math.sin(math.pi * t ** 0.55) ** 0.8
    return wide - abs(x - 0.16 * math.sin(t * 4.5))


def ember(top, bottom, mark=None):
    """A flame from one colour at the tip to another at the foot, with a dot of the colour `mark` at the lower right. The
    dot has a dark edge, 1/16 of the picture wide: a white one alone looks like a hole in the flame on a light taskbar."""
    def pixel(x, y):
        if mark and (d := math.hypot(x - 0.55, y - 0.55)) < 0.44:
            return (*mark, 255) if d < 0.315 else (0, 0, 0, 178)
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


def still(value):
    return {"a": 0, "k": value}


def moving(times, values):
    """A value that goes smoothly from one to the next: times in frames."""
    smooth = {"o": {"x": [0.4], "y": [0]}, "i": {"x": [0.6], "y": [1]}}
    return {"a": 1, "k": [{"t": t, "s": v, **(smooth if t != times[-1] else {})} for t, v in zip(times, values)]}


def rgb(color):
    return still([round(c / 255, 3) for c in color] + [1])


def group(shapes, color):
    return {"ty": "gr", "it": [*shapes, {"ty": "fl", "c": rgb(color), "o": still(100), "r": 1}, {"ty": "tr", "p": still([0, 0])}]}


def oval(x, y, w, h):
    return {"ty": "el", "p": still([x, y]), "s": still([w, h])}


def layer(number, shapes, frames, **where):
    return {"ty": 4, "ind": number, "ip": 0, "op": frames, "st": 0, "ks": where, "shapes": shapes}


def lottie(side, frames, layers, high=None):
    return json.dumps({"v": "5.7.4", "fr": 60, "ip": 0, "op": frames, "w": side, "h": high or side, "assets": [], "layers": layers},
                      separators=(",", ":")).encode()


def flame_path(lean):
    """A flame of 200 x 200 with its foot in the middle of the lower edge; lean moves its tip."""
    points = [((100 + lean, 12), (-6, 30), (12, 26)), ((160, 120), (-4, -34), (4, 42)), ((100, 192), (40, 0), (-40, 0)), ((40, 120), (-4, 42), (4, -34))]
    return {"c": True, "v": [list(p) for p, _, _ in points], "i": [list(i) for _, i, _ in points], "o": [list(o) for _, _, o in points]}


def boost():
    """A small flame with a face, sparks around it, and sparks that drift along the boost row."""
    frames, warm, gold, dark = 120, (255, 196, 64), (226, 62, 24), (70, 20, 20)
    flicker = {"ty": "sh", "ks": moving([0, 30, 60, 90, 120], [[flame_path(x)] for x in (0, 14, 0, -12, 0)])}
    blink = moving([0, 54, 58, 62, 120], [[100, 100, 100], [100, 100, 100], [100, 8, 100], [100, 100, 100], [100, 100, 100]])
    character = lottie(200, frames, [
        layer(1, [group([oval(-22, 0, 14, 20), oval(22, 0, 14, 20)], dark)], frames, p=still([100, 124, 0]), s=blink),
        layer(2, [group([oval(0, 0, 18, 10)], dark)], frames, p=still([100, 150, 0])),
        layer(3, [group([flicker], warm)], frames, p=still([100, 192, 0]), a=still([100, 192, 0]), s=still([66, 66, 100])),
        layer(4, [group([flicker], gold)], frames)])
    spark = lottie(32, 30, [layer(1, [group([oval(0, 0, 20, 20)], warm)], 30, p=still([16, 16, 0]),
                                  s=moving([0, 15, 30], [[60, 60, 100], [110, 110, 100], [60, 60, 100]]))])
    row = lottie(224, 300, [layer(k + 1, [group([oval(0, 0, size, size)], color)], 300, o=still(60),
                                  p=moving([0, 150, 300], [[x, y, 0], [x + 40, 32 - y, 0], [x, y, 0]]))
                            for k, (x, y, size, color) in enumerate([(20, 8, 7, warm), (64, 24, 5, gold), (104, 10, 6, warm), (146, 22, 8, gold), (176, 8, 5, warm)])], 32)
    return {"character": character, "particles": spark, "row": row}


# One page for each kind of background. Left free for an animated GIF: "channel".
PAGES = {
    "login": {"background": "linear-gradient(160deg, #3a1a22, #c8401a)"},
    "settings": {"background": "#24161b"},
    "friends": {"background": "#24161b", "image": "assets/hills.png", "fit": "cover", "focus": "70% 60%", "dim": 0.45},
}
# For Discord's dark themes. Of the five large backgrounds only two are here: Cinder fills in the others.
COLORS = {
    "background-base-lowest": "#1a1012", "background-base-lower": "#21161a", "brand": "#c8401a",
    "text-default": "#f3e6dc", "text-muted": "#b9a39a", "text-link": "#ffb347",
}


def files():
    warm, gold = (255, 196, 64), (226, 62, 24)
    made, animations = sounds(), boost()
    icons = {
        "home": tile((92, 40, 30), (34, 16, 24), warm, gold),
        "taskbar": ember(warm, gold), "badge": dot((255, 138, 30)),
        "tray": ember(warm, gold), "tray-unread": ember(warm, gold, (255, 255, 255)),
        "tray-call": ember((180, 255, 150), (20, 150, 70)), "tray-speaking": ember((235, 255, 170), (110, 220, 60)),
        "tray-muted": ember((205, 205, 210), (105, 105, 115)), "tray-deafened": ember((255, 130, 130), (150, 20, 40)),
    }
    theme = {"format": 1, "name": "Embers", "author": "Cinder", "description": "An example of all that a theme can have, for Discord's dark themes: backgrounds of pages, colours, icons, sounds, and a flame on boost messages.",
             "pages": PAGES, "base": "dark", "colors": COLORS,
             "icons": {name: f"icons/{name}.png" for name in icons}, "sounds": {name: f"sounds/{name}.wav" for name in made},
             "boost": {name: f"art/{name}.json" for name in animations}}
    return {"theme.json": json.dumps(theme, indent=2).encode() + b"\n", "assets/hills.png": hills(), **{f"icons/{n}.png": data for n, data in icons.items()},
            **{f"sounds/{n}.wav": data for n, data in made.items()}, **{f"art/{n}.json": data for n, data in animations.items()}}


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
    print(f"{out / 'Embers'} and {out / 'Embers.ctheme'}: {len(made) - 1} pictures, sounds and animations, {sum(map(len, made.values()))} bytes")


if __name__ == "__main__":
    main()
