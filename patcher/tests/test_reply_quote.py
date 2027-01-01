"""phxpatch.sym_reply_quote and sym_reply_quote_b (plugins/replyTimestamp/native.cpp): what builds a reply preview, one
function or two copies of it. On code made up here; the real builds are checked by test_build_scans.py. Run with
`python -m pytest patcher/tests`.
"""
import os, sys
from collections import namedtuple

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import phxpatch as P  # noqa: E402

I = namedtuple("I", "mnemonic op_str")
TEXTS = ["Original message was deleted", "Blocked message", "Ignored message", "Message could not be loaded"]
FIRST, SECOND, OTHER = 0x1000, 0x5000, 0x9000


def code(ref=0x18, reg="rsi"):
    return [I("mov", "rbx, rcx"), I("mov", "qword ptr [rbp + 0x720], r8"), I("mov", f"qword ptr [{reg}], r14"),
            I("mov", f"qword ptr [{reg} + {ref:#x}], r11"), *(I("movups", f"xmmword ptr [{reg} + {0x40 + 16 * k:#x}], xmm1") for k in range(14))]


class Image:
    def __init__(self, named, codes=None):
        self.named, self.codes = named, codes or {}

    def strings(self, text):
        return [TEXTS.index(text)]

    def refs(self, at):
        return [f + 0x10 for f, texts in self.named.items() if at in texts]

    def func_of(self, rva):
        return rva & ~0xfff, (rva & ~0xfff) + 0x800

    def disasm(self, b, e):
        return self.codes[b]


ALL = range(4)


def test_one():
    img = Image({FIRST: ALL, OTHER: [0, 1, 2]})      # the other has only some of the texts
    assert P.sym_reply_quote(img) == FIRST
    with pytest.raises(P.Absent):
        P.sym_reply_quote_b(img)


def test_two_copies():
    img = Image({SECOND: ALL, FIRST: ALL}, {FIRST: code(), SECOND: code(reg="rdi")})     # which register it is doesn't matter
    assert (P.sym_reply_quote(img), P.sym_reply_quote_b(img)) == (FIRST, SECOND)


def test_two_that_differ_are_refused():
    for codes in ({FIRST: code(), SECOND: code(ref=0x20)}, {FIRST: code()[:9], SECOND: code()[:9]}):
        for find in (P.sym_reply_quote, P.sym_reply_quote_b):
            with pytest.raises(P.PatchError, match="do not write the same") as e:
                find(Image({FIRST: ALL, SECOND: ALL}, codes))
            assert not isinstance(e.value, P.Absent)


def test_none_or_three():
    for named in ({OTHER: [0, 1]}, {FIRST: ALL, SECOND: ALL, OTHER: ALL}):
        with pytest.raises(P.PatchError, match="expected one or two"):
            P.sym_reply_quote(Image(named))
