"""phxpatch.sym_ui_site_rail_item and sym_ui_site_chatbar_send in the shapes of canary 2.0.102307, where Discord's code names fewer
of its source files. On code made up here. Run with `python -m pytest patcher/tests/test_ui_sites.py`.
"""
import os
import sys
from collections import namedtuple
from typing import Any

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import phxpatch as P  # noqa: E402

I = namedtuple("I", "address mnemonic op_str")
ITEM, SEND, THUNK, BOX, OTHER = 0x1000, 0x2000, 0x3000, 0x4000, 0x5000

RAIL = ["push rbp", "mov rdi, rcx", "mov qword ptr [rbp + 0x908], r8", "cmp r8, qword ptr [rdx + 0x388]", "jae 0x1800", "mov r13, r8", "mov r14, rdx",
        "mov rax, qword ptr [rdx + 0x380]", "mov rcx, r8", "shl rcx, 4", "mov esi, dword ptr [rax + rcx]", "cmp esi, -1", "call 0x9000", "ret"]
BUTTON = ["push rbp", "mov rsi, rcx", "cmp byte ptr [r8 + 0x2f], 0", "je 0x2100", "call 0x9000", "mov qword ptr [rsi], 0", "jmp 0x2200",
          "call 0x9100", "nop", "mov rcx, rsi", "mov rdx, rax", f"call {THUNK:#x}", "mov rax, rsi", "ret"]
BOXES = ["mov rsi, rcx", "call 0x9000", "mov qword ptr [rsi], rax", "mov qword ptr [rsi + 8], rcx", "lea rax, [rip + 0x8800]",
         "mov qword ptr [rsi + 0x10], rax", "mov qword ptr [rsi + 0x18], 0", "mov rax, rsi", "ret"]


class Image:
    def __init__(self, funcs):
        self.funcs = funcs

    def func_of(self, rva):
        if rva not in self.funcs:
            raise P.PatchError("no function")
        return rva, rva + 0x1000

    def disasm(self, beg, end):
        return [I(beg + 4 * k, *line.partition(" ")[::2]) for k, line in enumerate(self.funcs.get(beg, [])) if beg + 4 * k < end]


@pytest.fixture
def find(monkeypatch):
    def run(finder, funcs, files, texts, args, called=()):
        img: Any = Image(funcs)
        monkeypatch.setattr(P, "_crate_location_funcs", lambda i, crate, path: set(files.get(path, ())))
        monkeypatch.setattr(P, "_string_funcs", lambda i, text: set(texts))
        monkeypatch.setattr(P, "_stack_args", lambda i, f: args)
        monkeypatch.setattr(P, "_call_sites", lambda i, f: list(called))
        return finder(img)
    return run


def but(code, old, *new):
    assert code.count(old) == 1, old
    return [y for x in code for y in (new if x == old else [x])]


def rail(find, code=None, files=None, texts=(ITEM,), args=8):
    return find(P.sym_ui_site_rail_item, {ITEM: code or RAIL, OTHER: RAIL}, {"rail/items.rs": [ITEM, OTHER]} if files is None else files, texts, args)


def test_the_server_list_item(find):
    assert rail(find) == ITEM
    assert rail(find, files={"rail/items.rs": [ITEM], "rail.rs": [ITEM], "rail/pending.rs": [OTHER]}, code=["ret"]) == ITEM   # 2.0.102219


@pytest.mark.parametrize("kw", [
    {"args": 7}, {"texts": ()}, {"texts": (ITEM, OTHER)}, {"files": {}},
    {"code": but(RAIL, "cmp r8, qword ptr [rdx + 0x388]", "cmp r9, qword ptr [rdx + 0x388]")},                     # the index is another argument
    {"code": but(RAIL, "mov rax, qword ptr [rdx + 0x380]", "mov rax, qword ptr [rdx + 0x370]")},                   # not one slice
    {"code": but(RAIL, "shl rcx, 4", "shl rcx, 5")},                                                               # larger items
    {"code": but(RAIL, "mov rdi, rcx")},                                                                           # no out
    {"code": but(but(RAIL, "call 0x9000"), "push rbp", "push rbp", "call 0x9000")},                                # looked up later
])
def test_another_server_list_item(find, kw):
    with pytest.raises(P.PatchError, match="ui_site_rail_item"):
        rail(find, **kw)


def send(find, code=None, box=None, texts=(SEND, OTHER), args=5, called=()):
    return find(P.sym_ui_site_chatbar_send, {SEND: code or BUTTON, THUNK: [f"jmp {BOX:#x}"], BOX: box or BOXES, OTHER: ["mov rsi, rcx", "ret"]},
                {}, texts, args, called)


def test_the_send_button(find):
    assert send(find) == SEND


@pytest.mark.parametrize("kw", [
    {"args": 4}, {"texts": (OTHER,)}, {"called": (0x8000,)},
    {"code": but(BUTTON, "mov qword ptr [rsi], 0", "mov qword ptr [rsi], -1")},          # another way to say that it is hidden
    {"code": but(BUTTON, "mov rcx, rsi", "mov rcx, rdi")},
    {"code": but(BUTTON, "mov rcx, rsi", "mov rcx, rsi", "call 0x4000", "mov rcx, rsi")},   # its out goes to two calls
    {"box": but(BOXES, "mov qword ptr [rsi + 0x18], 0", "mov qword ptr [rsi + 0x18], 1")},   # what is written is no AnyElement
])
def test_another_send_button(find, kw):
    with pytest.raises(P.PatchError, match="ui_site_chatbar_send"):
        send(find, **kw)


def test_two_send_buttons(find):
    with pytest.raises(P.PatchError, match="0x2000', '0x5000"):
        find(P.sym_ui_site_chatbar_send, {SEND: BUTTON, OTHER: BUTTON, THUNK: [f"jmp {BOX:#x}"], BOX: BOXES}, {}, (SEND, OTHER), 5)
