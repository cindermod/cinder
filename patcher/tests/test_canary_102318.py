"""Finders for forms that canary 2.0.102318 has: the server list's item without a Location in rail.rs, the send button that is only
registered, and the emoji autocomplete's rows by their callers. On code made up here in the shape of that build's."""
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


# ---- the server list's item

ITEM = [("push", "rbp"), ("mov", "rsi, rcx"), ("cmp", "r8, qword ptr [rdx + 0x388]"), ("jae", "0x1100"),
        ("mov", "r14, rdx"), ("mov", "rax, qword ptr [rdx + 0x380]"), ("mov", "rcx, r8"), ("shl", "rcx, 4"),
        ("mov", "edi, dword ptr [rax + rcx]"), ("call", "0x9000"), ("ret", "")]


@pytest.mark.parametrize("old, new, fine", [
    (None, None, True),
    (ITEM[2], ("cmp", "r9, qword ptr [rdx + 0x388]"), False),            # another argument is the index
    (ITEM[3], ("ja", "0x1100"), False),
    (ITEM[5], ("mov", "rax, qword ptr [rdx + 0x378]"), False),           # not the list whose length it compared
    (ITEM[7], ("shl", "rcx, 5"), False),                                 # items of another size
    (ITEM[8], ("mov", "edi, dword ptr [rax + rdx]"), False),
    (ITEM[1], ("call", "0x9000"), False),                                # only after a call: the registers are others
])
def test_the_lookup_of_the_server_lists_item(old, new, fine):
    assert P._takes_rail_item(Img({0x1000: changed(ITEM, old, new)}), 0x1000) is fine


@pytest.mark.parametrize("takes, args, pending, fine", [
    ({1}, 8, {9}, True), (set(), 8, {9}, False), ({1, 2}, 8, {9}, False), ({1}, 7, {9}, False), ({1}, 8, set(), False),
])
def test_the_server_lists_item_without_rail_rs(monkeypatch, takes, args, pending, fine):
    found = {"rail-home": {1, 2, 5}, "rail.rs": {3}, "rail/items.rs": {1, 2, 4}}
    monkeypatch.setattr(P, "_string_funcs", lambda img, text: set(found[text]))
    monkeypatch.setattr(P, "_crate_location_funcs", lambda img, crate, path: set(found.get(path) or pending))
    monkeypatch.setattr(P, "_stack_args", lambda img, f: args)
    monkeypatch.setattr(P, "_takes_rail_item", lambda img, f: f in takes)
    if fine:
        assert P.sym_ui_site_rail_item(None) == 1
    else:
        with pytest.raises(P.PatchError, match="ui_site_rail_item"):
            P.sym_ui_site_rail_item(None)


# ---- the send button

SEND, LIB, ELSEWHERE, OTHER = 0x1000, 0x2000, 0x3000, 0x4000
BUTTON = [("push", "rbp"), ("mov", "rsi, rcx"), ("cmp", "byte ptr [r8 + 0x2f], 0"), ("je", "0x1020"), ("call", "0x9000"),
          ("ret", ""), ("nop", ""), ("nop", ""), ("mov", "qword ptr [rsi], 0"), ("ret", "")]
LIB_RS = "L:" + P._DESKTOP_SRC + "discord-desktop-chat/src/lib.rs"


def send_button(monkeypatch, funcs, refs, args=5, texts=(SEND,)):
    def pattern(img):
        raise P.PatchError("ui_site_chatbar_send: nothing")
    monkeypatch.setattr(P, "_ui_site", lambda name: pattern)
    monkeypatch.setattr(P, "_string_funcs", lambda img, text: set(texts) if text == "SEND_MESSAGE" else set())
    monkeypatch.setattr(P, "_stack_args", lambda img, f: args)
    monkeypatch.setattr(P, "func_refs", lambda img, f: {LIB_RS} if f == LIB else set())
    return P.sym_ui_site_chatbar_send(Img({LIB: [("lea", "rax, [rip]"), ("ret", "")], ELSEWHERE: [("ret", "")], **funcs}, refs))


def test_the_send_button(monkeypatch):
    assert send_button(monkeypatch, {SEND: BUTTON}, {SEND: [0xffff00, ELSEWHERE, LIB]}) == SEND


@pytest.mark.parametrize("funcs, more", [
    ({SEND: changed(BUTTON, BUTTON[2], ("cmp", "byte ptr [r8 + 0x30], 0"))}, {}),                 # reads another flag
    ({SEND: changed(BUTTON, BUTTON[8], ("mov", "qword ptr [rsi], 1"))}, {}),                      # never "nothing"
    ({SEND: changed(BUTTON, BUTTON[1], ("mov", "rsi, rdx"))}, {}),                                # out is not kept
    ({SEND: BUTTON}, {"args": 6}),
    ({SEND: BUTTON}, {"refs": {SEND: [ELSEWHERE]}}),                                              # registered by another file
    ({SEND: BUTTON, OTHER: [("call", hex(SEND)), ("ret", "")]}, {}),                              # called, not only registered
    ({SEND: BUTTON, OTHER: BUTTON}, {"texts": (SEND, OTHER)}),                                    # two of them
])
def test_not_the_send_button(monkeypatch, funcs, more):
    with pytest.raises(P.PatchError, match="ui_site_chatbar_send: nothing"):
        send_button(monkeypatch, funcs, **{"refs": {SEND: [LIB]}, **more})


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
