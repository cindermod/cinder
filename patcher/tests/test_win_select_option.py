"""The Windows finder of SelectOption::new: which of Discord's constructors of a Select option Cinder
may call (phxpatch._select_option_takes_label): the one that moves the label it gets by pointer into
the option as it is. The code is 2.0.101989's, up to where the constructors stop differing. The real
builds are checked by test_build_scans.py.

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_win_select_option.py`.
"""
import os, sys
from collections import namedtuple

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import phxpatch  # noqa: E402

I = namedtuple("I", "mnemonic op_str")


def takes(code):
    return phxpatch._select_option_takes_label([I(*line.strip().partition(" ")[::2]) for line in code.strip().splitlines()])


# 0x8de7399, new(out, value, len, &label): 54 calls
RIGHT = """
    mov qword ptr [rbp - 8], r9
    mov rsi, rcx
    lea rcx, [rbp - 0x20]
    call 0xdce5663
    nop
    mov rcx, qword ptr [rbp - 8]
    mov rax, qword ptr [rcx + 0x10]
    mov qword ptr [rsi + 0x50], rax
    movups xmm0, xmmword ptr [rcx]
    movups xmmword ptr [rsi + 0x40], xmm0
    movups xmm0, xmmword ptr [rbp - 0x20]
    movups xmmword ptr [rsi + 0x28], xmm0
    mov word ptr [rsi + 0x130], 0xffff
    ret
"""
# 0xe08ddf7, new(out, value, len, label, label_len): 58 calls, the most of all
LABEL_AS_STR = """
    mov rdi, r9
    mov rsi, rcx
    mov rbx, qword ptr [rbp + 0x50]
    lea rcx, [rbp - 0x18]
    call 0xdce5663
    lea rcx, [rbp - 0x30]
    mov rdx, rdi
    mov r8, rbx
    call 0xdce5663
    movups xmm0, xmmword ptr [rbp - 0x18]
    movups xmmword ptr [rsi + 0x28], xmm0
    movups xmm0, xmmword ptr [rbp - 0x30]
    movups xmmword ptr [rsi + 0x40], xmm0
    mov rax, qword ptr [rbp - 0x20]
    mov qword ptr [rsi + 0x50], rax
    ret
"""
# 0x8de7482, new(out, value, len, String): the label is an owned String it converts
LABEL_AS_STRING = """
    mov qword ptr [rbp + 0x10], r9
    mov rsi, rcx
    lea rcx, [rbp - 8]
    call 0xdce5663
    mov rax, qword ptr [rbp + 0x10]
    mov r8, qword ptr [rax + 0x10]
    movups xmm0, xmmword ptr [rax]
    movaps xmmword ptr [rbp - 0x20], xmm0
    mov rdx, qword ptr [rbp - 0x18]
    lea rcx, [rbp - 0x58]
    call 0xdce5663
    movaps xmm0, xmmword ptr [rbp - 0x40]
    movups xmmword ptr [rsi + 0x40], xmm0
    mov qword ptr [rsi + 0x50], rax
    ret
"""


def test_only_the_label_moved_over_as_it_is():
    assert takes(RIGHT)
    assert not takes(LABEL_AS_STR)
    # the old check, the exact slot of r9, would have taken this one in this frame
    assert not takes(LABEL_AS_STRING)
    assert not takes(LABEL_AS_STRING.replace("rbp + 0x10", "rbp - 8"))


def test_any_register_or_slot_will_do():
    for where in ("qword ptr [rbp + 0x48]", "qword ptr [rsp + 0x28]", "rdi", "r14"):
        assert takes(RIGHT.replace("qword ptr [rbp - 8]", where)), where
    # kept in a register and read through it directly
    kept = RIGHT.replace("mov qword ptr [rbp - 8], r9", "mov rdi, r9").replace("    mov rcx, qword ptr [rbp - 8]\n", "") \
        .replace("[rcx + 0x10]", "[rdi + 0x10]").replace("xmmword ptr [rcx]", "xmmword ptr [rdi]")
    assert takes(kept)
    # but not in one the call may change
    assert not takes(kept.replace("rdi", "r10"))


def test_what_differs_is_refused():
    def without(line):
        assert line in RIGHT
        return RIGHT.replace(line, "nop")
    for line in ("mov qword ptr [rsi + 0x50], rax", "movups xmmword ptr [rsi + 0x40], xmm0", "mov rsi, rcx",
                 "mov rcx, qword ptr [rbp - 8]", "call 0xdce5663"):
        assert not takes(without(line)), line
    assert not takes(RIGHT.replace("[rsi + 0x40]", "[rsi + 0x58]")), "the label somewhere else"
    assert not takes(RIGHT.replace("[rcx + 0x10]", "[rcx + 8]")), "another part of it"
    assert not takes(RIGHT.replace("    lea rcx, [rbp - 0x20]", "    mov rdx, qword ptr [rdx + 8]\n    lea rcx, [rbp - 0x20]")), "the value by pointer"
    assert not takes(RIGHT.replace("    mov qword ptr [rsi + 0x50], rax", "    xor eax, eax\n    mov qword ptr [rsi + 0x50], rax")), "overwritten on the way"
    assert not takes(RIGHT.replace("    ret", "    call 0x1160\n    ret")), "a second call: it converts or drops something"


if __name__ == "__main__":
    for k, v in list(globals().items()):
        if k.startswith("test_"):
            v()
    print("ok")
