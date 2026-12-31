"""phxpatch on what canary 2.0.102307 changed: the formatted text painter reads the span's text through another
register, and the settings dispatcher no longer names its source file.

On code made up here. Run with `python -m pytest patcher/tests/test_canary_102307.py`.
"""
import os
import struct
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

    def strings(self, text):
        return []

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


# ---- the settings page's offset and the body dispatcher, without host/section.rs

CHANGED = ["mov rbx, rcx", "mov cl, byte ptr [rbx + 0x428]", "cmp cl, byte ptr [rbx + 0x240]", "je 0x1010",
           "mov byte ptr [rbx + 0x240], cl"]


def page_offset(monkeypatch, *functions):
    img = Image(*functions)
    monkeypatch.setattr(P, "funcs_referencing", lambda img, text: [img.func_of(f) for f in img.code])
    return P._section_page_offset(img)


def test_the_page_offset_comes_from_the_comparison(monkeypatch):
    assert page_offset(monkeypatch, ["mov cl, byte ptr [rbx + 0x10]", "ret"], CHANGED) == 0x428


@pytest.mark.parametrize("wrong", [
    [x for x in CHANGED if not x.endswith("], cl")],                       # the previous page is not kept
    [x.replace("cmp cl, byte ptr [rbx", "cmp cl, byte ptr [rsi") for x in CHANGED],      # of another object
])
def test_other_comparisons_are_no_page(monkeypatch, wrong):
    with pytest.raises(P.PatchError):
        page_offset(monkeypatch, wrong)


class Tables:
    """Functions of 0x100 bytes from 0x1000 on, each with a jump table on the page byte."""
    text_rva, is_elf = 0x1000, False

    def __init__(self, *functions):
        self.n, self.data = len(functions), bytearray(0x1000 + 0x100 * len(functions) + 0x100 * len(functions))
        for k, cases in enumerate(functions):
            f, table = 0x1000 + 0x100 * k, 0x1000 + 0x100 * (len(functions) + k)
            code = bytes.fromhex("0fb68628040000") + b"\x48\x8d\x0d" + struct.pack("<i", table - f - 14) + bytes.fromhex("48630481")
            self.data[f:f + len(code)] = code
            struct.pack_into("<31i", self.data, table, *(f + c - table for c in cases))
        self.text = self.data[0x1000:0x1000 + 0x100 * self.n]

    def func_of(self, rva):
        beg = rva & ~0xff
        return beg, beg + 0x100

    def rva_to_off(self, rva):
        return rva

    def disasm(self, beg, end):
        import capstone
        md = capstone.Cs(capstone.CS_ARCH_X86, capstone.CS_MODE_64)
        return list(md.disasm(bytes(self.data[beg:end]), beg))


SHARED = [0x20 if p in range(1, 20) else 0x30 + p for p in range(31)]
OWN = [0x30 + p for p in range(31)]


def test_the_dispatcher_is_the_table_with_the_shared_empty_case():
    assert P._dispatch_by_table(Tables(OWN, SHARED, OWN), 0x428) == 0x1100


@pytest.mark.parametrize("functions", [[OWN], [SHARED, SHARED], [[*SHARED[:30], 0x400]]])
def test_no_or_two_dispatchers_are_refused(functions):
    with pytest.raises(P.PatchError):
        P._dispatch_by_table(Tables(*functions), 0x428)
