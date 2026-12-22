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
