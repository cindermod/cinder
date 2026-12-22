"""What moved on the Linux canary 2.0.102113, in made-up code: a theme's size and the place of its id, and
the scroll handle's register. No Discord files. The theme cases are the same as in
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


def test_the_place_of_a_themes_id():
    a = code("mov eax, dword ptr [rax + 0xc54]\nmovzx edx, byte ptr [rax + 0xc54]\nmovzx edx, byte ptr [rax + 0x20]")
    assert phxpatch._lx_def_id([a, code("movzx eax, byte ptr [r15 + 0xc54]")], 0xC58) == 0xC54
    for other, size in ((code("movzx eax, byte ptr [r15 + 0xc55]"), 0xC58),       # they don't agree
                        (code("movzx eax, bl"), 0xC58), (a, 0xC28)):              # not read; not in the theme
        with pytest.raises(phxpatch.PatchError, match="theme_def_id"):
            phxpatch._lx_def_id([a, other], size)


def test_the_scroll_handles_register_may_be_r12(monkeypatch):
    seen = {}
    monkeypatch.setattr(phxpatch, "_lx_scan", lambda img, pattern, max_into: seen.update(p=pattern) or [])
    with pytest.raises(phxpatch.PatchError):
        phxpatch._lx_scroll_handle(None)
    for text, fits in (("41c644246a00", True), ("41c6466a00", True), ("c6436a00", True), ("41c644246b00", False), ("c6446a0000", False)):
        assert bool(re.search(seen["p"], bytes.fromhex(text), re.S)) == fits, text
