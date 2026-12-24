"""The Linux finders of ui_switch_row and ui_field_state_new: told apart from their twins by what they
do, not by how often they are called. Made-up code, no Discord files. The same cases as in
scanner/src/finders/native.rs.  python -m pytest patcher/tests/test_linux_row_and_field.py"""
import os
import sys
from types import SimpleNamespace

import numpy as np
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


# The searches themselves (_linux_native_find and _linux_native_text) on a made-up program: the bytes that
# they look for, and the instructions as text. Every step of phxpatch runs, only the disassembler is replaced.
BASE = 0x1000
(FLEX, COL, DIV, NOT_DIV, STYLE, ITEMS, GAP, SPACING, PUSH, DIV_ANY, STR_ANY, TO_STR, KID_DIV, KID_STR, KID_SHARED, IDENT, PUSH_ANY,
 KID_ANY, SWITCH, LABEL, ABOUT, PAGE, INPUT_ANY, KID_INPUT, INPUT, HINT, HELPER, THUNK, INSERT, INSERT_2, SET_TEXT, CALLERS, A, B, C) = (
    range(BASE, BASE + 35 * 0x400, 0x400))
FORMS, OVERLAY = 0x20000, 0x20008                                        # the Locations of forms.rs and overlay.rs
NAMES = {"/src/forms.rs": 0x30000, "text_input::TextInput": 0x30100, "field_state::FieldState": 0x30200}
MOVE_DIV, MOVE_SWITCH = "mov edx, 0x88", "mov edx, 0x2c8"


class Program:
    """What phxpatch.ElfImage offers these searches: {address: (instructions, bytes at its start, size)}."""
    is_elf, text_rva, _got_by_site = True, BASE, {}

    def __init__(self, functions):
        self.data, self.ins, self.size = bytearray(CALLERS + 0x2000 - BASE), {}, {}
        for at, (lines, raw, size) in functions.items():
            self.data[at - BASE:at - BASE + len(raw)] = raw
            self.size[at] = size
            for i, line in enumerate(lines):
                mnemonic, _, ops = line.partition(" ")
                here = at + 4 * i
                if ops.startswith("rsi, @"):                             # a Location: its distance from here
                    ops = f"rsi, [rip + {int(ops[6:], 16) - here - 4:#x}]"
                self.ins[here] = SimpleNamespace(address=here, size=4, mnemonic=mnemonic, op_str=ops)
        self.text = np.frombuffer(self.data, dtype=np.uint8)
        calls = sorted((int(x.op_str, 16), at) for at, x in self.ins.items() if x.mnemonic == "call")
        self._lx_calls = tuple(np.array(column, dtype=np.int64) for column in zip(*calls))

    def func_of(self, rva):
        at = next((f for f, size in self.size.items() if f <= rva < f + size), None)
        if at is None:
            raise phxpatch.PatchError("no function here")
        return at, at + self.size[at]

    def disasm(self, lo, hi):
        return [x for at, x in sorted(self.ins.items()) if lo <= at < hi]

    def strings(self, text):
        return [at for name, at in NAMES.items() if text.endswith(name)]

    def refs(self, at):
        return {NAMES["text_input::TextInput"]: [INPUT_ANY], NAMES["field_state::FieldState"]: [HELPER]}.get(at, [])

    def got_calls(self):
        return [], [], []

    def rva_to_off(self, rva):
        return rva - BASE


def call(*targets):
    return [f"call {t:#x}" for t in targets]


def program(monkeypatch, functions):
    """The parts that the searches need before they get to the row and the field, and these functions."""
    hexed = bytes.fromhex
    push = lambda at: hexed("488d7b404889e6e8") + (PUSH - at - 12).to_bytes(4, "little", signed=True)  # noqa: E731
    both = call(STYLE) + [MOVE_DIV]
    known = {
        FLEX: ([MOVE_DIV], hexed("488b80b0030000c6807702000001")), COL: ([MOVE_DIV], hexed("488b80b0030000c6807802000001")),
        ITEMS: (both, hexed("c6807902000004")), GAP: (both, hexed("488948b8010000488948c0010000")), SPACING: ([], hexed("50400fb6c7f30f2ac0")),
        DIV_ANY: ([MOVE_DIV], b""), KID_DIV: (call(DIV_ANY, PUSH) + [MOVE_DIV], push(KID_DIV)),
        KID_STR: (call(TO_STR, STR_ANY, PUSH) + [MOVE_DIV], push(KID_STR)),
        KID_SHARED: (call(STR_ANY, PUSH) + [MOVE_DIV], push(KID_SHARED)), IDENT: ([], hexed("4889f80f10060f104e100f114f100f1107c3")),
        KID_ANY: (call(IDENT, PUSH_ANY) + ["mov rdi, rbx", MOVE_DIV], b""),
        SWITCH: (["mov ebp, ecx", "mov byte ptr [rsp + 8], 0x18", "mov qword ptr [rsp + 0x10], rsi", "mov qword ptr [rsp + 0x18], rdx",
                  "mov byte ptr [rbx + 0x2c0], bpl", "mov edx, 0x1a0", "mov qword ptr [rbx + 0x2b0], 0"], hexed("c683c302000002")),
        LABEL: ([], hexed("0fb686980000003cff")), ABOUT: ([], hexed("488d86b000000048c74330ffffffff")),
        PAGE: (call(DIV, FLEX, DIV, FLEX, DIV, FLEX, NOT_DIV, FLEX, LABEL, ABOUT, INPUT, HINT, KID_INPUT), bytes(0x30) + hexed("c8020000")),
        INPUT_ANY: (["mov edx, 0x310"], b""), KID_INPUT: (call(INPUT_ANY) + [MOVE_DIV], b""), INPUT: ([], hexed("534889fb4881c798020000")),
        HINT: (["lea r14, [rsi + 0x1d8]", "mov edx, 0x310"], b""), HELPER: ([], b""), THUNK: ([], hexed("534889d14889f24889fb31f6e8")),
        **{at: ([], b"") for at in (DIV, NOT_DIV, STYLE, PUSH, STR_ANY, TO_STR, PUSH_ANY, INSERT, INSERT_2, SET_TEXT)}}
    monkeypatch.setattr(phxpatch, "_qwords", lambda img: [(FORMS, np.array([NAMES["/src/forms.rs"], 0x30300], dtype=np.uint64))])
    return Program({**{at: (*what, 0x80) for at, what in known.items()}, **functions})


def row(place, *cleanup, after=()):
    """A row around a Switch: a div with this Location, the spacing scale, the Switch moved in."""
    return [f"lea rsi, @{place:x}", *call(DIV, SPACING), *after, MOVE_SWITCH, "ret", *call(*cleanup)], b"", 0x80


def find_row(monkeypatch, functions):
    """(what _linux_native_find had found, the symbols missed alone) when it got to the Button, which isn't there."""
    cache = {}
    with pytest.raises(phxpatch.PatchError, match="ui_button: ") as stop:
        phxpatch._linux_native_find(program(monkeypatch, functions), cache)
    found = next(at.frame.f_locals for at in stop.traceback if at.name == "_linux_native_find")
    return found["S"], cache["_alone"]


def test_the_search_takes_the_row_of_forms_rs(monkeypatch):
    # B is another copy of A with a cleanup of its own; C, called most, has the Location of overlay.rs and mentions forms.rs
    twin = row(OVERLAY, after=[f"lea rsi, @{FORMS:x}"])
    functions = {A: row(FORMS, INSERT), B: row(FORMS, INSERT_2), C: twin, CALLERS: (call(A, B, B, C, C, C), b"", 0x80)}
    found, alone = find_row(monkeypatch, functions)
    assert (found["ui_div"], found["ui_spacing"], found["ui_switch_row"], alone) == (DIV, SPACING, B, {})


@pytest.mark.parametrize("functions, why", [
    ({C: row(OVERLAY)}, "ui_switch_row: not found"),
    ({C: ([x for x in row(FORMS)[0] if x != MOVE_SWITCH], b"", 0x80)}, "ui_switch_row: not found"),
    ({A: row(FORMS), B: row(FORMS, after=call(SET_TEXT))}, "ui_switch_row: 2 different functions fit"),
])
def test_the_search_goes_on_without_the_row(monkeypatch, functions, why):
    found, alone = find_row(monkeypatch, functions)
    assert "ui_switch_row" not in found and found["ui_switch_inner_description"] == ABOUT and alone == {"ui_switch_row": why}


def new_field(insert, lines=FIELD):
    """FIELD (or a twin) with the calls of this program, as long as a real one."""
    for old, new in (("0x880", HELPER), ("0x900", THUNK), ("0x980", insert), ("0xb00", SET_TEXT), ("0xa00", TO_STR)):
        lines = lines.replace(f"call {old}", f"call {new:#x}")
    return [line.split(" ", 1)[1] for line in lines.splitlines() if " " in line], b"", 0x140


def test_the_search_takes_the_plain_field(monkeypatch):
    functions = {A: new_field(INSERT), B: new_field(INSERT_2), C: new_field(INSERT, PLACEHOLDER),
                 CALLERS: (call(A, B, B, C, C, C), b"", 0x80)}
    found = {}
    with pytest.raises(phxpatch.PatchError, match="ui_field_state_text"):    # the next one isn't in this program
        phxpatch._linux_native_text(program(monkeypatch, functions), found, {})
    assert (found["ui_text_input_new"], found["ui_field_state_new"]) == (INPUT, B)


@pytest.mark.parametrize("functions, why", [
    ({C: new_field(INSERT, PLACEHOLDER)}, "ui_field_state_new: not found"),
    ({A: new_field(INSERT), B: new_field(INSERT, FIELD.replace("54 mov", "52 nop\n54 mov"))}, "ui_field_state_new: 2 different functions fit"),
])
def test_the_search_stops_without_one_plain_field(monkeypatch, functions, why):
    with pytest.raises(phxpatch.PatchError, match=why):
        phxpatch._linux_native_text(program(monkeypatch, functions), {}, {})
