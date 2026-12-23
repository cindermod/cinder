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
        out.append(SimpleNamespace(address=int(address, 16), size=4, mnemonic=mnemonic, op_str=ops[0] if ops else ""))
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


def after(more):
    """FIELD with lines put after the call of FieldState::new."""
    return FIELD.replace(CALL, CALL + more + "\n")


@pytest.mark.parametrize("early", ["0c mov rdx, qword ptr [rdx + 0x18]", "0c lea rdx, [rsi + 8]", "0c mov edx, 1", "0c call 0x880",
                                   "0c mul rcx", "0c xchg rax, rdx"])
def test_the_window_is_saved_as_it_came(early):
    assert not only_makes(f"{early}\n{FIELD}")
    assert only_makes(f"0c mov rax, rdx\n{FIELD}")                                        # read, not written
    assert not only_makes(FIELD.replace("28 lea rdi", "26 mov r12b, 1\n28 lea rdi"))      # a part of the saved one
    assert not only_makes(FIELD.replace("28 lea rdi", "26 je 0x30\n28 lea rdi"))


@pytest.mark.parametrize("more", [
    "39 mov byte ptr [rax + 0x80], 1",                            # rax: what FieldState::new returns
    "39 mov r15, rax",
    "39 lea rcx, [rsp + 0x100]\n3a mov qword ptr [rcx + 0x98], 0",
    "39 mov rcx, rsp\n3a add rcx, 0x180\n3b movups xmmword ptr [rcx + 8], xmm0",     # only its end is in there
    "39 mov byte ptr [rsp + rcx + 8], 1",
    "39 mov dword ptr [rsp + 0x18e], 1",
    "39 jmp 0x5c", "39 jmp rcx",
])
def test_the_new_state_is_not_changed_through_a_register(more):
    assert not only_makes(after(more))
    held = FIELD.replace("20 lea rsi", "1e mov r15, rdi\n20 lea rsi")
    assert only_makes(held) and not only_makes(held.replace(CALL, CALL + "39 mov dword ptr [r15 + 4], 1\n"))
    assert only_makes(after("39 lea rcx, [rsp + 0x100]\n3a mov qword ptr [rcx + 0x88], 0\n3b je 0x40"))      # just below it
    assert only_makes(after("39 mov eax, 5\n3a mov byte ptr [rax + 8], 1"))              # rax is something else by then


def test_code_after_the_return_counts_when_a_jump_leads_there():
    look = lambda lines: phxpatch._lx_code(phxpatch._lx_to_return(code(lines)))  # noqa: E731
    jumps = FIELD.replace("54 mov rax, r14", "52 je 0x5c\n54 mov rax, r14")
    table = jumps.replace("je 0x5c", "jmp rcx")
    short = FIELD.replace("50 call", "4e je 0x54\n50 call")
    for lines, counts in ((jumps, True), (table, True), (short, False)):
        assert (look(lines) != look(lines.replace("call 0xa00", "call 0xa80"))) is counts


def test_indirect_calls_keep_their_operand():
    kind = lambda call: phxpatch._lx_steps(code(FIELD.replace("50 call 0x980", call)), 10)  # noqa: E731
    assert kind("50 call 0x980") == kind("50 call 0x988") != kind("50 call rcx")
    assert kind("50 call qword ptr [rax + 0x18]") != kind("50 call qword ptr [rax + 0x20]")
    assert kind("50 call qword ptr [rip + 0x100]") != kind("50 call qword ptr [rip + 0x108]")   # another slot of the GOT


def test_the_lowest_of_equals_is_taken_in_any_order():
    one = phxpatch._lx_code(code(FIELD))
    assert phxpatch._lx_one_function([(0x110, one, 7), (0x10, one, 7), (0x210, one, 7)], "x") == 0x10


def test_the_rows_location_is_the_divs_own():
    # 0x1000: forms.rs; 0x2000: another file. The second one only mentions forms.rs.
    own = "10 mov rbx, rsi\n14 lea rsi, [rip + 0xfe8]\n18 lea rdi, [rsp + 8]\n1c call 0x900\n20 lea rsi, [rip + 0x1fdc]\n24 call 0x980"
    other = "10 lea rdx, [rip + 0xfec]\n14 lea rsi, [rip + 0x1fe8]\n18 lea rdi, [rsp + 8]\n1c call 0x900\n20 lea rsi, [rip + 0xfdc]\n24 call 0x980"
    where = lambda lines, at: phxpatch._lx_location_arg(code(lines), at)  # noqa: E731
    assert where(own, 3) == 0x1000 and where(other, 3) == 0x2000
    assert where("10 lea rsi, [rip + 0xfec]\n14 mov esi, 1\n18 call 0x900", 2) is None
    assert where("10 lea rsi, [rip + 0xfec]\n14 call 0x880\n18 call 0x900", 2) is None
    assert where("10 call 0x900", 0) is None


def test_a_missing_row_is_missing_alone(monkeypatch):
    found = {"ui_select_new": 1, "_alone": {"ui_switch_row": "ui_switch_row: not found"}}
    monkeypatch.setattr(phxpatch, "_linux_native", lambda img: found)
    assert phxpatch._lxn("ui_select_new")(None) == 1
    with pytest.raises(phxpatch.PatchError, match="ui_switch_row: not found"):
        phxpatch._lxn("ui_switch_row")(None)
