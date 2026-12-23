"""phxpatch._check_set_click: the emoji menu stays off when Discord's set_click would write more than the 0x38
bytes append_chain (runtime/ui/nav_menus.cpp) copies. Made-up code, no Discord files."""
import collections
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import phxpatch as P  # noqa: E402

Ins = collections.namedtuple("Ins", "mnemonic op_str")
# as on 2.0.101989 and 2.0.102113, shortened
CODE = """push rbp
push rsi
mov rsi, rcx
mov qword ptr [rbp - 0x30], r8
cmp byte ptr [rdx], 0x1a
dec qword ptr [rax]
lea rcx, [rax + 0x100]
call 0xa7226e0
mov qword ptr [rcx + 0x100], rax
mov qword ptr [rcx + 0x108], rax
mov rax, qword ptr [rcx + 0x30]
mov qword ptr [rsi + 0x30], rax
movups xmm2, xmmword ptr [rcx + 0x20]
movups xmmword ptr [rsi + 0x20], xmm2
movups xmmword ptr [rsi + 0x10], xmm1
movups xmmword ptr [rsi], xmm0
mov rax, rsi
pop rsi
ret"""


def check(code):
    class Img:
        func_of = staticmethod(lambda f: (f, f + 0x100))
        disasm = staticmethod(lambda b, e: [Ins(*(x.split(" ", 1) + [""])[:2]) for x in code.splitlines()])
    P._check_set_click(Img, 0x1000)


def test_the_known_code_fits():
    check(CODE)


@pytest.mark.parametrize("old, new", [
    ("mov rax, rsi", "mov qword ptr [rsi + 0x38], rax\nmov rax, rsi"),                       # a larger slot
    ("[rsi + 0x10], xmm1", "[rsi + 0x40], xmm1"),
    ("mov qword ptr [rsi + 0x30], rax\n", ""),                                              # a smaller one
    ("mov rax, rsi", "mov rcx, rsi\ncall 0x5000\nmov rax, rsi"),                             # another function writes
    ("lea rcx, [rax + 0x100]\n", ""),
    ("mov rax, rsi", "lea rdx, [rsi + 0x38]\nmov rax, rsi"),
    ("movups xmmword ptr [rsi], xmm0", "movups xmmword ptr [rdi], xmm0"),                    # not to its result
    ("mov rsi, rcx\n", ""),
])
def test_anything_else_is_refused(old, new):
    assert old in CODE
    with pytest.raises(P.Refused):
        check(CODE.replace(old, new))
