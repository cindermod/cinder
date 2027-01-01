"""tile_paint and tile_paint_5 (what draws one sprite of a server list's tile), on code made up here. No Discord files."""
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from test_canary_102219 import Img, P  # noqa: E402

PAINT, OTHER, MAKER, ICON, PLAIN, CALLER = 0x1000, 0x2000, 0x3000, 0x4000, 0x5000, 0x6000


def arg(n):
    """Stack argument n of a function that starts as START does."""
    return f"[rbp + {8 * n + 0x28:#x}]"


START = [("push", "rbp"), ("push", "r14"), ("push", "rdi"), ("sub", "rsp, 0x80"), ("lea", "rbp, [rsp + 0x70]")]
DRAW = [("movss", "xmm7, dword ptr [rbx + 8]"), ("movss", "xmm6, dword ptr [rbx + 0xc]"), ("movss", "xmm8, dword ptr [rdi + 0x43b8]"),
        ("cmp", "byte ptr [r14 + 0x2d0], 3"), ("lea", "rdx, [r14 + 0x280]"), ("call", hex(MAKER)), ("ret", "")]
EIGHT = [*START, ("mov", "rbx, r9"), ("mov", "r14, rcx"), ("mov", f"rdi, qword ptr {arg(7)}"), ("mov", f"r13, qword ptr {arg(8)}"), *DRAW]
FIVE = [*START, ("mov", "rdi, r9"), ("mov", "rbx, r8"), ("mov", "r14, rcx"), ("mov", f"r13, qword ptr {arg(5)}"), *DRAW]
# the SVG (an Arc at +0x18, its length at +0x20) and the scale
READS = [("cvtsi2ss", "xmm6, dword ptr [r15 + 0x28]"), ("mov", "r8, qword ptr [r15 + 0x18]"), ("mov", "r9, qword ptr [r15 + 0x20]"), ("add", "r8, 0x10")]
KIND = [("movzx", "eax, byte ptr [rdx + 0x50]"), ("sub", "al, 3"), ("movzx", "eax, al"), ("cmp", "eax, 1")]
APART = {MAKER: [*KIND, ("call", hex(ICON)), ("ret", "")], ICON: [*READS, ("ret", "")]}       # 2.0.102170
IN_ONE = {MAKER: [*KIND, *READS, ("ret", "")]}                                                # canary 2.0.102344


def found(monkeypatch, paint=EIGHT, makers=APART, named=(PAINT, OTHER), **more):
    img = Img({PAINT: paint, OTHER: [*START, ("ret", "")], PLAIN: [("ret", "")], CALLER: [("call", hex(PAINT)), ("ret", "")], **makers,
               **{int(k[1:], 16): v for k, v in more.items()}})
    monkeypatch.setattr(P, "_call_sites", lambda img, f: img.sites(f))
    monkeypatch.setattr(P, "_location_funcs_any", lambda img, path: {
        "sprite.rs": set(named), "raster.rs": {PLAIN, *([ICON] if ICON in makers else [MAKER])}}[path.rpartition("\\")[2]])
    return P._tile_paint(img)


def swap(ops, old, new):
    """ops with the operands `old` replaced."""
    assert any(o == old for _, o in ops), old
    return [(m, new if o == old else o) for m, o in ops]


@pytest.mark.parametrize("makers", [APART, IN_ONE])
def test_the_two_forms(monkeypatch, makers):
    assert found(monkeypatch, EIGHT, makers) == (PAINT, 8)
    assert found(monkeypatch, FIVE, makers) == (PAINT, 5)


@pytest.mark.parametrize("paint, name, other", [(EIGHT, "tile_paint", "tile_paint_5"), (FIVE, "tile_paint_5", "tile_paint")])
def test_a_map_has_one_of_the_two(monkeypatch, paint, name, other):
    result = found(monkeypatch, paint)
    finders = {n: f for n, f, _ in P.SYMBOLS if n.startswith("tile_paint")}
    monkeypatch.setattr(P, "_tile_paint", lambda img: result)
    assert finders[name](None) == PAINT
    with pytest.raises(P.Absent, match=f"^{other}: "):
        finders[other](None)


@pytest.mark.parametrize("paint", [
    swap(EIGHT, "rbx, r9", "rbx, r8"),                                            # the bounds are another argument
    swap(EIGHT, f"rdi, qword ptr {arg(7)}", f"rdi, qword ptr {arg(6)}"),          # the window too
    swap(EIGHT, f"r13, qword ptr {arg(8)}", f"r13, qword ptr {arg(9)}"),          # one argument more than the hook passes on
    swap(FIVE, f"r13, qword ptr {arg(5)}", f"r13, qword ptr {arg(6)}"),
    swap(FIVE, "xmm6, dword ptr [rbx + 0xc]", "xmm6, dword ptr [rbx + 0x10]"),
])
def test_other_arguments_are_a_miss(monkeypatch, paint):
    with pytest.raises(P.PatchError, match="names sprite.rs and draws"):
        found(monkeypatch, paint)


@pytest.mark.parametrize("paint, makers", [
    (swap(EIGHT, "rdx, [r14 + 0x280]", "rdx, [r14 + 0x288]"), APART),             # the mask is elsewhere
    (swap(EIGHT, "byte ptr [r14 + 0x2d0], 3", "byte ptr [r14 + 0x2d8], 3"), APART),
    (EIGHT, {**APART, MAKER: swap(APART[MAKER], "eax, byte ptr [rdx + 0x50]", "eax, byte ptr [rdx + 0x58]")}),
    (EIGHT, {**APART, MAKER: swap(APART[MAKER], "eax, 1", "eax, 2")}),
    (EIGHT, {**APART, ICON: swap(APART[ICON], "r8, qword ptr [r15 + 0x18]", "r8, qword ptr [r15 + 0x10]")}),
    (EIGHT, {**APART, ICON: swap(APART[ICON], "r9, qword ptr [r15 + 0x20]", "r9, qword ptr [rdi + 0x20]")}),
    (EIGHT, {**APART, ICON: swap(APART[ICON], "r8, 0x10", "r8, 8")}),
    (EIGHT, {**APART, ICON: swap(APART[ICON], "xmm6, dword ptr [r15 + 0x28]", "xmm6, dword ptr [r15 + 0x2c]")}),
])
def test_an_icon_elsewhere_in_the_sprite_is_a_miss(monkeypatch, paint, makers):
    """The runtime reads the icon at fixed places."""
    with pytest.raises(P.PatchError, match="tile_paint: "):
        found(monkeypatch, paint, makers)


def test_both_signs_have_to_give_the_same_function(monkeypatch):
    with pytest.raises(P.PatchError, match="by its name, but by what it draws"):
        found(monkeypatch, x7000=EIGHT)                                           # another function gives its mask away, too
    with pytest.raises(P.PatchError, match="names sprite.rs and draws"):
        found(monkeypatch, named=(OTHER,))
    with pytest.raises(P.PatchError, match="by its name, but by what it draws"):
        found(monkeypatch, swap(EIGHT, hex(MAKER), hex(PLAIN)), x7000=EIGHT)
