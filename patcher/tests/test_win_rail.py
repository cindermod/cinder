"""phxpatch._rail (runtime/ui/rail_heights.cpp): the server list's render, its list and what measures it again.

On code made up here in the shape of 2.0.102170's: what is found, and what is refused. Run with
`python -m pytest patcher/tests/test_win_rail.py`.
"""
import os, sys
from collections import namedtuple

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import phxpatch as P  # noqa: E402

I = namedtuple("I", "address mnemonic op_str")
RENDER, OTHER, DENSITY, THUNK, JUMP, REMEASURE, DROP = range(0x10000, 0x80000, 0x10000)


# 2.0.102170: (out, RailView, window, cx). The call in front is the stack probe of a large frame
OLD = ["push rbp", "mov eax, 0x1a28", "call 0x1", "sub rsp, rax", "mov r13, r8", "mov rsi, rdx", "mov qword ptr [rbp + 0x1830], rcx",
       "mov rcx, qword ptr [r9]", "call 0x2", "mov qword ptr [rbp + 0x1920], rsi"]
USE = ["mov r15, qword ptr [rbp + 0x1920]", "lea rdi, [r15 + 0x370]", "lea rax, [rbp + 0x370]", "ret"]
# canary 2.0.102307: (RailView, window, cx)
NEW = ["push rbp", "mov eax, 0x1108", "call 0x1", "sub rsp, rax", "mov rsi, r8", "mov r13, rdx", "mov qword ptr [rbp + 0x1920], rcx",
       "mov rcx, qword ptr [r8]", "call 0x2"]


def code():
    return {
        RENDER: OLD + USE,
        OTHER: ["push rbp", "ret"],
        DENSITY: ["push rbp", "lea rcx, [rbp + 0x90]", f"call {DROP:#x}", "lea rcx, [rsi + 0x358]", f"call {THUNK:#x}", "ret"],
        THUNK: ["add rcx, 0x18", f"jmp {JUMP:#x}"],
        JUMP: [f"jmp {REMEASURE:#x}"],
        REMEASURE: ["push rbp", "sub rsp, 0x38", "mov rbx, qword ptr [rcx]", "cmp qword ptr [rbx + 0x10], 0", "jne 0x70080", "ret"],
        DROP: ["push rbp", "add rcx, 8", "ret"],
    }


class Image:
    def __init__(self, funcs):
        self.funcs = funcs

    def func_of(self, rva):
        return rva, rva + 0x1000

    def disasm(self, beg, end):
        return [I(beg + k, *line.partition(" ")[::2]) for k, line in enumerate(self.funcs[beg]) if beg + k < end]


def rail(funcs, args=4, strings=None):
    names = {"rail-list": {RENDER}, "rail-scroll": {RENDER, OTHER}, "rail-measured-density": {DENSITY}, **(strings or {})}
    old = P._string_funcs, P._stack_args
    P._string_funcs, P._stack_args = (lambda img, text: set(names[text])), (lambda img, f: args)
    try:
        return P._rail(Image(funcs))
    finally:
        P._string_funcs, P._stack_args = old


def refused(why, funcs, **kw):
    try:
        got = rail(funcs, **kw)
    except P.PatchError as e:
        assert why in str(e), f"{e} (expected {why})"
    else:
        raise AssertionError(f"not refused: {got}")


def changed(f, old, new):
    c = code()
    assert old in c[f]
    c[f] = [new if x == old else x for x in c[f]]
    return c


def test_found():
    assert rail(code()) == {"render": RENDER, "direct": False, "remeasure": REMEASURE, "list": 0x370}


def render(*lines):
    return code() | {RENDER: list(lines)}


def test_a_render_that_returns_what_it_made():
    assert rail(render(*NEW, *USE)) == {"render": RENDER, "direct": True, "remeasure": REMEASURE, "list": 0x370}


def test_each_shape_has_a_name_of_its_own(monkeypatch):
    for direct, name, other in ((False, P.sym_rail_render, P.sym_rail_render_direct), (True, P.sym_rail_render_direct, P.sym_rail_render)):
        monkeypatch.setattr(P, "_rail", lambda img, direct=direct: {"render": RENDER, "direct": direct})
        assert name(None) == RENDER
        with pytest.raises(P.Absent):
            other(None)


def test_arguments_that_are_not_sure():
    why = "server list's render: its view is argument"
    refused(why, render(*NEW[:-2], "mov rcx, qword ptr [r9]", "call 0x2", *USE))                    # the new view with the old context
    refused(why, render(*OLD[:-3], "mov rcx, qword ptr [r8]", "call 0x2", OLD[-1], *USE))           # and the other way round
    refused(why, render(*OLD, "mov qword ptr [rbp + 0x1920], rax", *USE))                           # the slot holds something else
    refused(why, render(*OLD, *USE[:-1], "lea rdi, [r13 + 0x370]", "ret"))                          # two arguments have such a list
    refused(why, render(*[x for x in OLD if x != "mov rcx, qword ptr [r9]"], *USE))                 # no context


def test_thunk_without_a_second_jump():
    assert rail(changed(THUNK, f"jmp {JUMP:#x}", f"jmp {REMEASURE:#x}"))["remeasure"] == REMEASURE


def test_refused():
    refused("ListState::remeasure", changed(REMEASURE, "cmp qword ptr [rbx + 0x10], 0", "cmp qword ptr [rbx + 0x18], 0"))
    refused("ListState::remeasure", changed(THUNK, "add rcx, 0x18", "add rdx, 0x18"))
    refused("does not use the list at 0x378", changed(THUNK, "add rcx, 0x18", "add rcx, 0x20"))
    # its own stack is not the server list
    refused("does not use the list at 0x370", changed(RENDER, "lea rdi, [r15 + 0x370]", "lea rdi, [r15 + 0x380]"))
    refused("four arguments", code(), args=5)
    refused("server list's render", code(), strings={"rail-list": {RENDER, OTHER}})
    refused("density check", code(), strings={"rail-measured-density": set()})

