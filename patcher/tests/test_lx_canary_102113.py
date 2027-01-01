"""What moved on the canary 2.0.102113, in made-up code: a theme's size and the place of its id, the scroll
handle's register, and on Windows the window's scale factor. No Discord files. The theme cases are the same as in
scanner/src/finders/themes.rs.  python -m pytest patcher/tests/test_lx_canary_102113.py"""
import os
import re
import sys
from types import SimpleNamespace

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import phxpatch  # noqa: E402


def code(lines):
    return [SimpleNamespace(mnemonic=m, op_str=o) for m, o in (x.split(" ", 1) for x in lines.splitlines())]


def test_the_size_of_a_theme():
    size = phxpatch._lx_theme_def_size
    assert size(code("movzx eax, bl\nimul rcx, rax, 0xc28\nadd rax, rcx")) == 0xC28
    assert size(code("movzx eax, bl\nimul rcx, rax, 0xc58\nadd rax, rcx")) == 0xC58
    assert size(code("imul rcx, rax, 0xc58\nadd rax, 0x60")) is None       # the colour table's
    assert size(code("imul rcx, rax, 0x18")) is None and size([]) is None


SETTER = """xor edi, edi
call 0x900
mov r15, rax
add r15, 0x60
movzx ecx, byte ptr [rax + 0xc54]
movzx edx, byte ptr [rdi + 0xc50]
call 0x700"""


def test_the_place_of_a_themes_id():
    def place(*setters, size=0xC58):
        return phxpatch._lx_def_id([code(x) for x in setters], lambda x: x.op_str == "0x900", size)
    assert place(SETTER, SETTER.replace("r15", "r12").replace("ecx", "edx")) == 0xC54
    for other in (SETTER.replace("0xc54", "0xc55"),            # they don't agree
                  SETTER.replace("0x900", "0x800"),            # not from the built-in themes
                  SETTER.replace("r15, 0x60", "r15, 0x68"),    # the colours are somewhere else
                  SETTER.replace("[rax +", "[r8 +")):          # read from something else
        with pytest.raises(phxpatch.PatchError, match="theme_def_id"):
            place(SETTER, other)
    with pytest.raises(phxpatch.PatchError, match="theme_def_id"):
        place(SETTER, size=0xC28)                              # not in the theme


def test_the_scroll_handles_register_may_be_r12(monkeypatch):
    seen = {}
    monkeypatch.setattr(phxpatch, "_lx_scan", lambda img, pattern, max_into: seen.update(p=pattern) or [])
    with pytest.raises(phxpatch.PatchError):
        phxpatch._lx_scroll_handle(None)
    for text, fits in (("41c644246a00", True), ("41c6466a00", True), ("c6436a00", True), ("41c644246b00", False), ("c6446a0000", False)):
        assert bool(re.search(seen["p"], bytes.fromhex(text), re.S)) == fits, text


@pytest.mark.parametrize("scale, found", [("0x43b4", True), ("0x57b4", True), ("0x87b4", False)])
def test_paint_svg_on_windows(monkeypatch, scale, found):
    svg_rs, inner, wrapper = 0x1000, 0x2000, 0x3000
    funcs = {svg_rs: "call 0x2000\ncall 0x4000", inner: f"movss xmm1, dword ptr [rcx + {scale}]\ncmp dword ptr [r9 + 8], -1",
             wrapper: "mov dword ptr [rsp + 0x50], 0xffffffff\ncall 0x2000", 0x4000: "mov eax, dword ptr [rcx + 0x40]"}
    img = SimpleNamespace(func_of=lambda f: (f & ~0xfff, (f & ~0xfff) + 0x40), disasm=lambda b, e: code(funcs[b]))
    monkeypatch.setattr(phxpatch, "_location_funcs_any", lambda img, path: {svg_rs})
    monkeypatch.setattr(phxpatch, "_call_sites", lambda img, f: [wrapper + 8, svg_rs + 8] if f == inner else [])
    if found:
        assert phxpatch.sym_paint_svg(img) == wrapper
    else:
        with pytest.raises(phxpatch.PatchError, match="paint_svg: expected 1, found 0"):
            phxpatch.sym_paint_svg(img)


def made_up_paint(monkeypatch, wrapped, args):
    svg_rs, inner, wrapper = 0x1000, 0x2000, 0x3000
    option = "\ncmp dword ptr [r9 + 8], -1" if wrapped else ""
    funcs = {svg_rs: "call 0x2000", inner: "movss xmm1, dword ptr [rcx + 0x43b4]" + option,
             wrapper: "mov dword ptr [rsp + 0x50], 0xffffffff\ncall 0x2000"}
    img = SimpleNamespace(func_of=lambda f: (f & ~0xfff, (f & ~0xfff) + 0x40), disasm=lambda b, e: code(funcs[b]))
    monkeypatch.setattr(phxpatch, "_location_funcs_any", lambda img, path: {svg_rs})
    monkeypatch.setattr(phxpatch, "_call_sites", lambda img, f: [wrapper + 8, svg_rs + 8] if f == inner else [])
    monkeypatch.setattr(phxpatch, "_stack_args", lambda img, f: args if f == inner else 8)
    return img, inner, wrapper


def test_what_discords_own_icons_call_on_windows(monkeypatch):
    """A hook on the wrapper never sees them (ui/theme_home.cpp)."""
    img, inner, wrapper = made_up_paint(monkeypatch, True, 9)
    assert phxpatch.sym_paint_svg_inner(img) == inner and phxpatch.sym_paint_svg(img) == wrapper
    for args in (8, 10, None):             # the hook passes on 9
        with pytest.raises(phxpatch.PatchError, match="paint_svg_inner: 0x2000 takes"):
            phxpatch.sym_paint_svg_inner(made_up_paint(monkeypatch, True, args)[0])


def test_without_a_wrapper_there_is_only_paint_svg(monkeypatch):
    img, inner, _ = made_up_paint(monkeypatch, False, 8)
    assert phxpatch.sym_paint_svg(img) == inner
    with pytest.raises(phxpatch.Absent, match="paint_svg_inner"):
        phxpatch.sym_paint_svg_inner(img)
