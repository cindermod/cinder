"""The finder of the emoji autocomplete's rows by their callers, a form that canary 2.0.102318 has. On code made up here in the
shape of that build's."""
import os
import sys
from collections import namedtuple

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import phxpatch as P  # noqa: E402

I = namedtuple("I", "mnemonic op_str address")


class Img:
    """funcs: {rva: [(mnemonic, operands), ...]}, one instruction every 4 bytes."""

    def __init__(self, funcs, refs=None):
        self.funcs = {f: [I(m, o, f + 4 * k) for k, (m, o) in enumerate(ops)] for f, ops in funcs.items()}
        self.addresses = refs or {}

    def func_of(self, rva):
        for f, ins in self.funcs.items():
            if f <= rva < f + 4 * len(ins):
                return f, f + 4 * len(ins)
        raise P.PatchError("no function")

    def disasm(self, beg, end):
        return [x for ins in self.funcs.values() for x in ins if beg <= x.address < end]

    def refs(self, at):
        return self.addresses.get(at, [])


@pytest.fixture(autouse=True)
def fakes(monkeypatch):
    monkeypatch.setattr(P, "_call_sites", lambda img, f: [x.address for ins in img.funcs.values() for x in ins
                                                          if x.mnemonic == "call" and x.op_str == hex(f)])


def changed(code, old, new):
    """code with the line `old` replaced, which has to be in it."""
    assert old is None or old in code
    return [new if x == old else x for x in code if not (x == old and new is None)]


# ---- the emoji autocomplete's rows

QUERY, SEARCH, A, B, C, D = 0x1000, 0x2000, 0x3000, 0x4000, 0x5000, 0x6000
ROWS = [("mov", "rsi, rcx"), ("mov", "rcx, r9"), ("call", "0x9000"), ("mov", "rcx, rsi"), ("mov", "rdx, rbx"), ("call", hex(SEARCH)), ("ret", "")]
USER = [("call", hex(QUERY)), ("add", "rdi, 0x130"), ("ret", "")]
EMOJI = {QUERY: ROWS, SEARCH: [("ret", "")], A: USER, B: USER, C: USER, D: [("call", hex(SEARCH)), ("ret", "")]}


def emoji(monkeypatch, funcs, args=8, texts=(A, SEARCH)):
    monkeypatch.setattr(P, "_location_funcs_any", lambda img, path: {SEARCH} if path.endswith("crates/expressions/src\\autocomplete.rs") else set())
    monkeypatch.setattr(P, "_string_funcs", lambda img, text: set(texts))
    monkeypatch.setattr(P, "_stack_args", lambda img, f: args)
    return P.sym_emoji_query(Img(funcs))


def test_the_emoji_rows(monkeypatch):
    assert emoji(monkeypatch, EMOJI) == QUERY


@pytest.mark.parametrize("funcs, more", [
    ({QUERY: changed(ROWS, ROWS[3], ("lea", "rcx, [rbp + 0x20]"))}, {}),        # the search fills another list
    ({QUERY: ROWS[:-1] + ROWS[3:]}, {}),                                        # two searches
    ({C: changed(USER, USER[1], ("add", "rdi, 0x138"))}, {}),                   # rows of another size
    ({C: [("ret", "")]}, {}),                                                   # two callers
    ({0x7000: USER}, {}),                                                       # four
    ({}, {"args": 9}),
    ({}, {"texts": ()}), ({}, {"texts": (A, B)}),
])
def test_not_the_emoji_rows(monkeypatch, funcs, more):
    with pytest.raises(P.PatchError, match="emoji_query"):
        emoji(monkeypatch, {**EMOJI, **funcs}, **more)
