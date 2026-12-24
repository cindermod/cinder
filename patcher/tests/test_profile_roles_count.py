"""phxpatch.sym_profile_roles_count (AlwaysExpandRoles, runtime/plugins/alwaysExpandRoles/native.cpp): the
role-count helper found from the roles section ("pb-roles-last-") back to the direct call right before
it, where its pattern no longer fits. Only one helper may be named by the section's callers: with two,
or none, it is refused, never guessed.

On code made up here in the shape of 2.0.102155's (one caller with the helper, one passing 2 "no button"
after another call). The real builds are checked by test_build_scans.py. Run with
`python -m pytest patcher/tests/test_profile_roles_count.py` or `python patcher/tests/test_profile_roles_count.py`.
"""
import os
import sys
from collections import namedtuple

import pytest

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import phxpatch as P  # noqa: E402

I = namedtuple("I", "address mnemonic op_str")
STEP = 4                      # each made-up instruction is 4 bytes long
SECTION, CARD, OTHER, COUNT, THUNK, COUNT2 = 0x10000, 0x20000, 0x30000, 0x40000, 0x50000, 0x60000
STRING = 0x90000

# the helper as on 2.0.101321 to 2.0.102161: 3 pushes, sub rsp, 0x80, then its 6th (byte) and 5th (f32) argument
HELPER = ["push rsi", "push rdi", "push rbx", "sub rsp, 0x80", "mov rsi, r8", "mov rdi, rcx",
          "mov al, byte ptr [rsp + 0xc8]", "movss xmm0, dword ptr [rsp + 0xc0]", "lea rcx, [rsp + 0x40]", "ret"]
SECTION_CODE = ["push rbp", "sub rsp, 0x6f8", "lea rbp, [rsp + 0x80]", "lea rax, [rip + 0x7ff00]", "ret"]


def call(to):
    return f"call {to:#x}"


def card(before_section=(), between=()):
    """The profile card: the helper, a few moves, then the section; later the section once more alone."""
    return (["push rbp", "sub rsp, 0x2000"] + list(before_section) + [call(COUNT)] + list(between) +
            ["mov byte ptr [rsp + 0x48], r8b", "mov qword ptr [rsp + 0x20], 4", "mov rdx, r14", call(SECTION),
             "mov rcx, rbx", call(SECTION), "ret"])


def other(first=THUNK):
    """Another caller of the section: another function first, then the section with 2 (no button)."""
    return ["push rbp", "sub rsp, 0x198", call(first), "mov byte ptr [rsp + 0x48], 2", "mov rdx, rbx", call(SECTION), "ret"]


class Image:
    def __init__(self, funcs, refs=(SECTION,)):
        self.funcs = funcs
        self._refs = list(refs)

    def strings(self, text):
        return [STRING] if text.startswith("pb-roles-last-") and self._refs else []

    def refs(self, at):
        return [f + 3 * STEP for f in self._refs] if at == STRING else []

    def func_of(self, rva):
        for f, lines in self.funcs.items():
            if f <= rva < f + STEP * len(lines):
                return f, f + STEP * len(lines)
        raise P.PatchError(f"no function covers {rva:#x}")

    def disasm(self, beg, end):
        f, _ = self.func_of(beg)
        out = []
        for k, line in enumerate(self.funcs[f]):
            at = f + STEP * k
            if beg <= at < end:
                op, _, args = line.partition(" ")
                out.append(I(at, op, args))
        return out


@pytest.fixture
def img(monkeypatch):
    def make(funcs, refs=(SECTION,)):
        image = Image(funcs, refs)

        def sites(_, target):
            return [at for f, lines in image.funcs.items() for k, line in enumerate(lines)
                    for at in [f + STEP * k] if line == call(target)]
        monkeypatch.setattr(P, "_call_sites", sites)
        monkeypatch.setattr(P, "pattern_copies", lambda _, name: (_ for _ in ()).throw(P.PatchError("pattern matched 0 functions")))
        return image
    return make


def base():
    return {SECTION: SECTION_CODE, CARD: card(), OTHER: other(), COUNT: HELPER, THUNK: [f"jmp {0x70000:#x}"]}


def refused(image, why):
    with pytest.raises(P.Refused) as e:
        P.sym_profile_roles_count(image)
    assert why in str(e.value), e.value


def test_found_as_on_102155(img):
    image = img(base())
    assert P.sym_profile_roles_count(image) == COUNT
    # and from it the section, as AlwaysExpandRoles hooks both
    assert P.NATIVE_FALLBACKS["profile_roles_count"] is P.sym_profile_roles_count
    assert P.sym_profile_roles_section(image) == SECTION


def test_the_pattern_still_wins_where_it_fits(img, monkeypatch):
    image = img(base())
    monkeypatch.setattr(P, "pattern_copies", lambda _, name: [0x7770] if name == "profile_roles_count" else [])
    resolve = dict((n, f) for n, f, _ in P.SYMBOLS)["profile_roles_count"]
    assert resolve(image) == 0x7770


def test_callers_naming_two_helpers_are_refused(img):
    image = img(base() | {OTHER: other(first=COUNT2), COUNT2: HELPER})
    refused(image, "name 2 count helpers")


def test_no_helper_of_that_shape_is_refused(img):
    seventh = [x.replace("0xc8", "0xd0") for x in HELPER]         # reads the 7th argument, not the 6th
    refused(img(base() | {COUNT: seventh}), "name 0 count helpers")
    no_float = [x for x in HELPER if not x.startswith("movss")]
    refused(img(base() | {COUNT: no_float}), "name 0 count helpers")


def test_the_frame_is_worked_out_from_the_prologue(img):
    two_pushes = ["push rsi", "push rbx", "sub rsp, 0x70", "movzx eax, byte ptr [rsp + 0xb0]",
                  "movss xmm1, dword ptr [rsp + 0xa8]", "ret"]
    assert P.sym_profile_roles_count(img(base() | {COUNT: two_pushes})) == COUNT
    frame_wrong = [x.replace("0xb0", "0xc8").replace("0xa8", "0xc0") for x in two_pushes]
    refused(img(base() | {COUNT: frame_wrong}), "name 0 count helpers")


def test_a_return_between_names_nothing(img):
    refused(img(base() | {CARD: card(between=["ret"])}), "name 0 count helpers")


def test_a_jump_through_a_register_between_names_nothing(img):
    refused(img(base() | {CARD: card(between=["jmp rax"])}), "name 0 count helpers")


def test_an_indirect_call_between_names_nothing(img):
    # a call through a register may be anything: the helper is then no longer the call right before
    refused(img(base() | {CARD: card(between=["call rax"])}), "name 0 count helpers")


def test_the_6th_argument_is_read_as_a_byte(img):
    dword = [x.replace("mov al, byte ptr", "mov eax, dword ptr") for x in HELPER]
    assert dword != HELPER
    refused(img(base() | {COUNT: dword}), "name 0 count helpers")


def test_the_kinds_of_instruction(img):
    # the byte by mov or movzx (movzx: test_the_frame_is_worked_out_from_the_prologue), the float by movss
    byte_added = [x.replace("mov al, byte ptr", "add al, byte ptr") for x in HELPER]
    assert byte_added != HELPER
    refused(img(base() | {COUNT: byte_added}), "name 0 count helpers")
    float_moved = [x.replace("movss xmm0, dword ptr", "mov eax, dword ptr") for x in HELPER]
    assert float_moved != HELPER
    refused(img(base() | {COUNT: float_moved}), "name 0 count helpers")


def test_both_reads_within_8_instructions_after_the_prologue(img):
    head, reads, rest = HELPER[:4], HELPER[6:8], HELPER[8:]
    assert head[-1] == "sub rsp, 0x80" and reads[0].startswith("mov al") and reads[1].startswith("movss")
    six = head + ["nop"] * 6 + reads + rest          # the reads are the 7th and 8th instruction after it
    assert P.sym_profile_roles_count(img(base() | {COUNT: six})) == COUNT
    seven = head + ["nop"] * 7 + reads + rest        # the float is the 9th
    refused(img(base() | {COUNT: seven}), "name 0 count helpers")
    late_byte = head + ["nop"] * 7 + reads[::-1] + rest   # now the byte is the 9th
    refused(img(base() | {COUNT: late_byte}), "name 0 count helpers")


def test_another_call_right_before_the_section_names_nothing(img):
    # the helper must be the last direct call before the section, not any call before it
    refused(img(base() | {CARD: card(between=[call(THUNK)])}), "name 0 count helpers")


def test_too_far_before_the_section(img):
    far = ["nop"] * (0x200 // STEP)
    refused(img(base() | {CARD: card(between=far)}), "name 0 count helpers")
    near = ["nop"] * (0x1e0 // STEP - 5)
    assert P.sym_profile_roles_count(img(base() | {CARD: card(between=near)})) == COUNT


def test_no_roles_section(img):
    refused(img(base(), refs=()), "no function keys its rows pb-roles-last-")


if __name__ == "__main__":
    sys.exit(pytest.main([__file__, "-q", "-p", "no:cacheprovider"]))
