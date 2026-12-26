"""phxpatch._check_profile_request: opening profiles stays off when Discord's request for a user's profile isn't
what ProfileRequest (runtime/ui/nav_menus.cpp) is. Made-up code, no Discord files."""
import collections
import os
import struct
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import phxpatch as P  # noqa: E402

Ins = collections.namedtuple("Ins", "address size mnemonic op_str")
OPEN, COPY, READ, COPY_2 = 0x1000, 0x2000, 0x3000, 0x4000
TABLES = {COPY: 0x8000, READ: 0x8100, COPY_2: 0x8200}
# as on 2.0.101989, shortened; one instruction every 4 bytes
CODE = {OPEN: """mov qword ptr [rbp + 0x10], rdx
mov ecx, 0xd
mov rsi, qword ptr [rbp + 0x10]
rep movsq qword ptr [rdi], qword ptr [rsi]
ret""", COPY: """mov r14, rcx
mov r15, qword ptr [rcx]
mov rax, r15
sub rax, 2
mov ecx, 0xa
cmovae rcx, rax
lea rax, [rip + TABLE]
movsxd rcx, dword ptr [rax + rcx*4]
add rcx, rax
jmp rcx
mov rax, qword ptr [r14 + 0x38]
mov rcx, qword ptr [r14 + 8]
mov rdx, qword ptr [r14 + 0x10]
mov r8, qword ptr [r14 + 0x18]
mov r9, qword ptr [r14 + 0x20]
movups xmm0, xmmword ptr [r14 + 0x28]
mov r10b, byte ptr [r14 + 0x40]
mov qword ptr [rbp + 0x38], rax
mov qword ptr [rbp], 2
jmp 0x5000""", READ: """mov rax, qword ptr [rbp + 0xf8]
mov rcx, rax
sub rcx, 2
mov edx, 0xa
cmovae rdx, rcx
lea rcx, [rip + TABLE]
movsxd rdx, dword ptr [rcx + rdx*4]
add rdx, rcx
jmp rdx
mov r8, qword ptr [rbp + 0x130]
mov rax, qword ptr [rbp + 0x100]
mov r9, qword ptr [rbp + 0x108]
mov rcx, qword ptr [rbp + 0x110]
mov rdx, qword ptr [rbp + 0x118]
mov r10, qword ptr [rbp + 0x120]
mov r11, qword ptr [rbp + 0x128]
cmp byte ptr [rbp + 0x138], 0
je 0x6000
mov qword ptr [rsp + 0x38], r11
mov qword ptr [rsp + 0x30], r10
mov qword ptr [rsp + 0x28], rdx
mov qword ptr [rsp + 0x20], rcx
mov rcx, rdi
mov rdx, r8
mov r8, rax
call 0x7000"""}


def check(monkeypatch, code):
    ins, data = {}, bytearray(0x9000)
    for f, text in code.items():
        ins[f] = []
        for i, line in enumerate(text.splitlines()):
            a, (m, _, o) = f + 4 * i, line.partition(" ")
            if m == "rep":
                m, o = " ".join(line.split(" ")[:2]), line.split(" ", 2)[2]
            ins[f].append(Ins(a, 4, m, o.replace("TABLE", hex(TABLES.get(f, 0) - a - 4))))
            if line in ("jmp rcx", "jmp rdx"):
                struct.pack_into("<i", data, TABLES[f], a + 4 - TABLES[f])
    text = bytearray(0x4000)
    for f in (COPY, READ):
        if f in code:
            text[f + 8:f + 20] = b"\x48\x83\xe9\x02\xba\x0a\x00\x00\x00\x48\x0f\x43"

    class Img:
        text_rva = 0
        func_of = staticmethod(lambda a: (a & ~0xFFF, (a & ~0xFFF) + 0x1000))
        disasm = staticmethod(lambda b, e: ins.get(b, []))
        rva_to_off = staticmethod(lambda a: a)
    Img.data = bytes(data)
    monkeypatch.setattr(P, "_call_sites", lambda img, f: [c + 0x50 for c in (COPY, COPY_2) if c in code])
    monkeypatch.setattr(P, "_text_bytes", lambda img: bytes(text))
    P._check_profile_request(Img, OPEN)


def test_the_known_code_fits(monkeypatch):
    check(monkeypatch, CODE)
    check(monkeypatch, {**CODE, OPEN: "push 0x68\npop rcx\nrep movsb byte ptr [rdi], byte ptr [rsi]"})   # 2.0.101321


@pytest.mark.parametrize("f, old, new", [
    (OPEN, "0xd", "0xe"),                                                    # a larger request
    (OPEN, "rep movsq", "rep movsd"),
    (COPY, "[r14 + 0x38]", "[r14 + 0x48]"),                                  # a field elsewhere
    (COPY, "mov r9, qword ptr [r14 + 0x20]\n", ""),                          # one less
    (COPY, "mov r10b,", "mov r11, qword ptr [r14 + 0x48]\nmov r10b,"),       # one more
    (COPY, "[rbp], 2", "[rbp], 3"),                                          # another kind
    (READ, "mov r8, qword ptr [rbp + 0x130]", "mov r8, qword ptr [rbp + 0x140]"),
    (READ, "mov rcx, qword ptr [rbp + 0x110]\nmov rdx, qword ptr [rbp + 0x118]",
     "mov rcx, qword ptr [rbp + 0x118]\nmov rdx, qword ptr [rbp + 0x110]"),  # in another order
    (READ, "mov r8, rax", "mov r8, r9"),
    (READ, "[rbp + 0x138], 0", "[rbp + 0x140], 0"),                          # the flag elsewhere
])
def test_anything_else_is_refused(monkeypatch, f, old, new):
    assert old in CODE[f]
    with pytest.raises(P.Refused):
        check(monkeypatch, {**CODE, f: CODE[f].replace(old, new)})


def test_two_that_copy_have_to_copy_the_same(monkeypatch):                    # canary 2.0.102219
    check(monkeypatch, {**CODE, COPY_2: CODE[COPY]})
    with pytest.raises(P.Refused):
        check(monkeypatch, {**CODE, COPY_2: CODE[COPY].replace("[r14 + 0x38]", "[r14 + 0x48]")})


@pytest.mark.parametrize("gone", [COPY, READ])
def test_a_missing_function_is_refused(monkeypatch, gone):
    with pytest.raises(P.Refused):
        check(monkeypatch, {f: c for f, c in CODE.items() if f != gone})
