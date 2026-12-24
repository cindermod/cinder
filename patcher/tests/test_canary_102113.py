"""What moved on the canary 2.0.102113, in made-up code: on Windows the window's scale factor, which paint_svg is
found by. No Discord files. (The Linux cases are in scanner/src/finders: themes.rs, misc.rs.)
python -m pytest patcher/tests/test_canary_102113.py"""
import os
import sys
from types import SimpleNamespace

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import phxpatch  # noqa: E402


def code(lines):
    return [SimpleNamespace(mnemonic=m, op_str=o) for m, o in (x.split(" ", 1) for x in lines.splitlines())]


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
