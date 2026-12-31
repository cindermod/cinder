"""phxpatch on what canary 2.0.102307 changed: the formatted text painter reads the span's text through another
register, the settings dispatcher no longer names its source file, and buttons have look-alikes.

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


# ---- whether a page has a view of its own

LOOKUP = ["push rbx", "cmp qword ptr [rcx + 0x18], 0", "je 0x2004", "mov al, 1", "xor eax, eax", "ret"]
ASKS = ["mov al, byte ptr [rbp + 0x189]", "lea rdx, [rbp + 0x2f0]", "mov byte ptr [rdx], al", "lea rcx, [rbx + 0xe8]", "call 0x2000",
        "nop", "test al, al", "je 0x1020", "mov rax, qword ptr [rax + 0x38]", "call qword ptr [rip + 0x100]", "test al, al", "je 0x1030"]


def has_view(monkeypatch, body, lookup, calls=1, elsewhere=(22,)):
    img = Image(body, lookup)
    for name, fake in {"sym_settings_page_dispatch": lambda img: 0x1000, "_settings_page_reads": lambda img, f: ([], []),
                       "_drawn_elsewhere": lambda img, ins, reads: list(elsewhere), "_call_sites": lambda img, f: [0x1000] * calls,
                       "funcs_referencing": lambda img, text: [img.func_of(0x1000)]}.items():
        monkeypatch.setattr(P, name, fake)
    return P.sym_settings_page_has_view(img)


def test_the_lookup_of_the_views_is_found(monkeypatch):
    assert has_view(monkeypatch, ASKS, LOOKUP) == 0x2000


def test_a_dispatcher_that_draws_the_pages_has_none(monkeypatch):
    with pytest.raises(P.Absent):
        has_view(monkeypatch, ASKS, LOOKUP, elsewhere=())


@pytest.mark.parametrize("body, lookup, calls", [
    (ASKS, LOOKUP, 2),                                                          # somebody else asks it too
    (ASKS, [x.replace("0x18", "0x20") for x in LOOKUP], 1),                     # not a map's
    ([x for x in ASKS if x != "mov byte ptr [rdx], al"], LOOKUP, 1),            # not about a page
    ([x.replace("0x38", "0x40") for x in ASKS], LOOKUP, 1),                     # the settings are not asked
])
def test_other_questions_are_refused(monkeypatch, body, lookup, calls):
    with pytest.raises(P.PatchError):
        has_view(monkeypatch, body, lookup, calls)


# ---- an argument after a stretch of code that is jumped over

def holds(*code):
    return P._holds_argument([I(0x10 + k, *line.partition(" ")[::2]) for k, line in enumerate(code)], len(code) - 1, "r14", "r8")


def test_code_that_is_jumped_over_changes_nothing():
    assert holds("mov r14, r8", "je 0x14", "mov r14, rdx", "jmp 0x20", "movzx eax, byte ptr [r14]")


@pytest.mark.parametrize("code", [
    ("mov r14, r8", "je 0x13", "mov r14, rdx", "movzx eax, byte ptr [r14]"),                           # runs on into it
    ("mov r14, r8", "je 0x15", "mov r14, rdx", "je 0x15", "jmp 0x20", "movzx eax, byte ptr [r14]"),    # one of two jumps comes after
])
def test_code_that_may_have_run_counts(code):
    assert not holds(*code)


def test_a_jump_back_from_further_down_counts():
    ins = [I(0x10 + k, *line.partition(" ")[::2]) for k, line in enumerate(
        ["mov r14, r8", "je 0x14", "mov r14, rdx", "jmp 0x20", "movzx eax, byte ptr [r14]", "je 0x14"])]
    assert not P._holds_argument(ins, 4, "r14", "r8")


# ---- buttons, and the footer behind two jumps

def named(monkeypatch, *functions):
    img = Image(*functions)
    monkeypatch.setattr(P, "funcs_referencing", lambda img, name: [(f, f + 0x80) for f in img.code])
    monkeypatch.setattr(P, "_calls_in", lambda img, beg, end: [x for x in img.disasm(beg, end) if x.mnemonic == "call"])
    return P._win_type_into_any(img, "Button", "ui_button")


FILLS = ["mov r8d, 0x378", "call 0x9000", "ret"]
HANDS_ON = ["mov r8d, 0x378", "call 0x9000", "call 0x9100", "ret"]


def test_the_half_that_only_fills_in_an_element_is_not_into_any(monkeypatch):
    assert named(monkeypatch, FILLS, HANDS_ON) == (0x2000, 0x378)
    assert named(monkeypatch, FILLS) == (0x1000, 0x378)              # alone it is what older builds have


@pytest.mark.parametrize("functions", [
    [HANDS_ON, HANDS_ON], [FILLS, FILLS],
    [FILLS, [x.replace("0x378", "0x360") for x in HANDS_ON]],        # of two types
])
def test_other_pairs_are_refused(monkeypatch, functions):
    with pytest.raises(P.PatchError):
        named(monkeypatch, *functions)


class Constructors:
    """Constructors that move a label in from r9 first, 0x100 bytes apart, each writing up to its last offset."""
    text_rva = 0x1000

    def __init__(self, *lasts):
        self.data = bytearray()
        for last in lasts:
            code = (bytes.fromhex("4889c8" "498b4910" "488988") + struct.pack("<I", 0xc0) + bytes.fromhex("410f1001" "0f1180")
                    + struct.pack("<I", 0xb0) + b"\xc6\x80" + struct.pack("<I", last) + b"\x01\xc3")
            self.data += code + b"\xcc" * (0x100 - len(code))

    def disasm(self, beg, end):
        import capstone
        md = capstone.Cs(capstone.CS_ARCH_X86, capstone.CS_MODE_64)
        return list(md.disasm(bytes(self.data[beg - 0x1000:end - 0x1000]), beg))


def button(monkeypatch, *lasts):
    img = Constructors(*lasts)
    monkeypatch.setattr(P, "_win_type_into_any", lambda img, name, what: (0x7000, 0x378))
    monkeypatch.setattr(P, "_text_bytes", lambda img: bytes(img.data))
    monkeypatch.setattr(P, "_call_sites", lambda img, f: [])
    monkeypatch.setattr(P, "_win_rc_slot", lambda img, size, what: 0x2e8)
    monkeypatch.setattr(P, "same_code", lambda img, rvas: False)
    return P._win_button_find(img)["new"]


def test_the_constructor_that_fills_a_whole_button(monkeypatch):
    assert button(monkeypatch, 0x112, 0x371, 0xf3) == 0x1100
    assert button(monkeypatch, 0x112) == 0x1000                      # alone it is taken as before


@pytest.mark.parametrize("lasts", [(0x371, 0x371), (0x112, 0xf3), (0x112, 0x400)])
def test_none_or_two_whole_buttons_are_refused(monkeypatch, lasts):
    with pytest.raises(P.PatchError):
        button(monkeypatch, *lasts)


@pytest.mark.parametrize("jumps, found", [({}, True), ({0x9000: 0x9100}, True), ({0x9000: 0x9100, 0x9100: 0x9200}, True),
                                          ({0x9000: 0x9100, 0x9100: 0x9200, 0x9200: 0x9300}, False)])
def test_the_footer_behind_jumps(monkeypatch, jumps, found):
    img = Image(["mov rbx, rcx", "mov rcx, rbx", "mov rdx, rax", "call 0x9000", "mov rax, rbx", "ret"])
    last = max([0x9000, *jumps.values()])
    monkeypatch.setattr(P, "_thunk_target", lambda img, f: jumps.get(f, f))
    monkeypatch.setattr(P, "_makes_any", lambda img, f: f == last)
    assert P._hands_out_any(img, 0x1000) is found
