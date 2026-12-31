"""phxpatch.sym_rich_text_glyph_runs: canary 2.0.102307 reads the span's text through another register.

On code made up here. Run with `python -m pytest patcher/tests/test_canary_102307.py`.
"""
import os
import sys
from collections import namedtuple

import pytest

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import phxpatch as P  # noqa: E402

I = namedtuple("I", "address mnemonic op_str")
OTHER = ["mov rcx, r15", "lea rcx, [rsp + 0x28]", "mov rax, qword ptr [rax + 0x28]", "call 0x9000"]


class Image:
    """Functions at 0x1000, 0x2000, ... that all call the runs paint."""

    def __init__(self, *functions):
        self.code = {0x1000 * (n + 1): f for n, f in enumerate(functions)}

    def func_of(self, rva):
        beg = rva & ~0xfff
        return beg, beg + len(self.code[beg])

    def disasm(self, beg, end):
        return [I(beg + k, *line.partition(" ")[::2]) for k, line in enumerate(self.code[beg])]


def find(monkeypatch, *functions):
    img = Image(*functions)
    monkeypatch.setattr(P, "sym_shaped_line_paint_runs", lambda img: 0x9000)
    monkeypatch.setattr(P, "_call_sites", lambda img, target: list(img.code))
    return P.sym_rich_text_glyph_runs(img)


@pytest.mark.parametrize("reads", ["add rcx, 0x28", "lea rcx, [r12 + 0x28]"])
def test_the_span_painter_is_found(monkeypatch, reads):
    assert find(monkeypatch, OTHER, [reads, "call 0x9000"], OTHER) == 0x2000


def test_none_or_two_are_refused(monkeypatch):
    span = ["lea rcx, [r12 + 0x28]", "call 0x9000"]
    for functions in ([OTHER], [span, span]):
        with pytest.raises(P.PatchError):
            find(monkeypatch, *functions)
