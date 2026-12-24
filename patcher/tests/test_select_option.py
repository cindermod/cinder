"""The Linux finder of SelectOption::new (ui_select_option_new_str): the function Cinder calls with the
label as text, not its twin that takes a pointer to a string object. Made-up code, no Discord files.
The same cases as in scanner/src/finders/native.rs.  python -m pytest patcher/tests/test_select_option.py"""
import os
import sys
from types import SimpleNamespace

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import phxpatch  # noqa: E402

STRS = """10 push rbx
14 mov r14, r8
18 mov r15, rcx
1c mov rbx, rdi
20 call 0x900
24 mov rsi, r15
28 mov rdx, r14
2c call 0x900
30 lea rax, [rip + 0x500]
34 je 0x3c
38 mov rax, rbx
3c ret"""
TWIN = """50 push rbx
54 mov r14, rcx
58 mov rbx, rdi
5c call 0x900
60 mov rax, qword ptr [r14 + 0x10]
64 ret"""


def code(lines):
    out = []
    for line in lines.splitlines():
        address, mnemonic, *ops = line.split(" ", 2)
        out.append(SimpleNamespace(address=int(address, 16), mnemonic=mnemonic, op_str=ops[0] if ops else ""))
    return out


def test_it_takes_the_label_as_text():
    assert phxpatch._lx_takes_two_strs(code(STRS))
    assert not phxpatch._lx_takes_two_strs(code(TWIN))
    assert not phxpatch._lx_takes_two_strs(code("10 mov r14, r8\n14 mov qword ptr [rbx], r14\n18 ret"))   # kept, but no &str's length
    assert not phxpatch._lx_takes_two_strs([])


def test_copies_of_one_function_are_one_and_two_kinds_are_none():
    one = phxpatch._lx_code(code(STRS))
    copy = phxpatch._lx_code(code(STRS.replace("10 push", "110 push").replace("je 0x3c", "je 0x13c").replace("0x500", "0x400")))
    other = phxpatch._lx_code(code(STRS.replace("28 mov rdx, r14\n2c call 0x900", "28 mov rdx, r14\n2c call 0x908")))
    assert one == copy != other
    pick = phxpatch._lx_one_function
    assert pick([(0x10, one, 18), (0x110, copy, 43)], "x") == 0x110 and pick([(0x10, one, 1)], "x") == 0x10
    assert pick([(0x110, copy, 7), (0x10, one, 7)], "x") == 0x10                  # the lowest on a tie, as in cinder-scan
    with pytest.raises(phxpatch.PatchError, match="2 different functions fit"):    # the most called one is no answer
        pick([(0x10, one, 1), (0x110, copy, 2), (0x210, other, 500)], "x")
    with pytest.raises(phxpatch.PatchError, match="not found"):
        pick([], "x")


def test_a_miss_is_only_this_symbols(monkeypatch):
    found = {"ui_select_new": 1, "ui_app_notify": 2, "_alone": {"ui_select_option_new_str": "ui_select_option_new_str: 2 different functions fit"}}
    monkeypatch.setattr(phxpatch, "_linux_native", lambda img: found)
    assert phxpatch._lxn("ui_select_new")(None) == 1 and phxpatch._lxn("ui_app_notify")(None) == 2
    with pytest.raises(phxpatch.PatchError, match="2 different functions fit"):
        phxpatch._lxn("ui_select_option_new_str")(None)
