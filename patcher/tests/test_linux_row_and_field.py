"""The Linux finders of ui_switch_row and ui_field_state_new: told apart from their twins by what they
do, not by how often they are called. Made-up code, no Discord files. The same cases as in
scanner/src/finders/native.rs.  python -m pytest patcher/tests/test_linux_row_and_field.py"""
import os
import sys
from types import SimpleNamespace

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import phxpatch  # noqa: E402

# App::new::<FieldState>(out, app, window), shortened: 0x900 is FieldState::new, 0x980 puts the state
# (0xe8 bytes) into the entity, and after the return comes the cleanup with a drop of the crate's own.
FIELD = """10 mov r12, rdx
14 mov rbx, rsi
18 mov r14, rdi
1c lea rdi, [rsp + 0x190]
20 lea rsi, [rsp + 8]
24 call 0x880
28 lea rdi, [rsp + 0x190]
2c movups xmm0, xmmword ptr [rdi]
30 lea rdx, [rsp + 0x88]
34 mov rsi, r12
38 call 0x900
3c lea r12, [rsp + 0x170]
40 lea r13, [rsp + 0x88]
44 lea rsi, [rsp + 0x190]
48 mov edx, 0xe8
4c mov rdi, r13
50 call 0x980
54 mov rax, r14
58 ret
5c lea rdi, [rsp + 0x190]
60 call 0xa00"""
CALL = "38 call 0x900\n"
# a placeholder: made in one place, moved to another with a text
PLACEHOLDER = FIELD.replace(CALL, CALL + "39 lea rdi, [rsp + 0x280]\n3a lea rsi, [rsp + 0x190]\n3b call 0xb00\n").replace(
    "44 lea rsi, [rsp + 0x190]", "44 lea rsi, [rsp + 0x280]")
STORED = FIELD.replace(CALL, CALL + "39 mov byte ptr [rsp + 0x210], 1\n")            # a flag set without a call
CAPTURED = FIELD.replace("34 mov rsi, r12", "34 mov rsi, qword ptr [r12 + 0x18]")    # rdx is a pointer to captured values
CHANGED = FIELD.replace("2c movups", "2a mov r12, qword ptr [r12]\n2c movups")


def code(lines):
    out = []
    for line in lines.splitlines():
        address, mnemonic, *ops = line.split(" ", 2)
        out.append(SimpleNamespace(address=int(address, 16), mnemonic=mnemonic, op_str=ops[0] if ops else ""))
    return out


def only_makes(lines):
    ins = phxpatch._lx_to_return(code(lines))
    return phxpatch._lx_only_makes_field(ins, next(i for i, x in enumerate(ins) if x.op_str == "0x900"))


def test_a_plain_field_is_told_from_its_twins():
    assert only_makes(FIELD)
    assert only_makes(FIELD.replace(CALL, CALL + "39 mov byte ptr [rsp + 0x278], 1\n"))   # behind the state
    for twin in (PLACEHOLDER, STORED, CAPTURED, CHANGED):
        assert not only_makes(twin)
    assert not only_makes(FIELD.replace("48 mov edx, 0xe8\n", ""))                        # no size: no move of the state
    assert not only_makes("10 call 0x900\n14 ret")


def test_the_cleanup_after_the_return_does_not_count():
    look = lambda lines: phxpatch._lx_code(phxpatch._lx_to_return(code(lines)))  # noqa: E731
    assert look(FIELD) == look(FIELD.replace("call 0xa00", "call 0xa80"))
    assert look(FIELD) != look(FIELD.replace("call 0x980", "call 0x988"))
    assert phxpatch._lx_to_return(code("10 nop\n14 jmp 0x10"))[-1].mnemonic == "jmp" and phxpatch._lx_to_return([]) == []


@pytest.mark.parametrize("other", [
    FIELD.replace("38 call 0x900", "38 call 0x908"),                 # another function in place of FieldState::new
    FIELD.replace("50 call 0x980\n", ""),                            # a call less
    FIELD.replace("50 call 0x980\n54 mov rax, r14", "50 mov rax, r14\n54 call 0x980"),   # in another order
])
def test_copies_of_a_plain_field_share_field_state_new(other):
    at = next(i for i, x in enumerate(code(FIELD)) if x.op_str == "0x900")
    kind = lambda lines: phxpatch._lx_steps(code(lines), at)  # noqa: E731
    own = FIELD.replace("call 0x980", "call 0x988")                  # the crate's own copy of what puts the state into the entity
    assert phxpatch._lx_one_function([(0x10, kind(FIELD), 1), (0x110, kind(own), 16)], "x") == 0x110
    with pytest.raises(phxpatch.PatchError, match="ui_field_state_new: 2 different functions fit"):
        phxpatch._lx_one_function([(0x10, kind(FIELD), 1), (0x110, kind(other), 16)], "ui_field_state_new")


def test_a_missing_row_is_missing_alone(monkeypatch):
    found = {"ui_select_new": 1, "_alone": {"ui_switch_row": "ui_switch_row: not found"}}
    monkeypatch.setattr(phxpatch, "_linux_native", lambda img: found)
    assert phxpatch._lxn("ui_select_new")(None) == 1
    with pytest.raises(phxpatch.PatchError, match="ui_switch_row: not found"):
        phxpatch._lxn("ui_switch_row")(None)
