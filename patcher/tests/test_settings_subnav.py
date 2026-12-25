"""phxpatch.sym_settings_page_subnav: the entries under a settings page, on Windows. Cinder asks that function for page 0 in
place of its own pages, so it only goes into a map when page 0 is seen to have none. On code made up here."""
import os
import sys
from collections import namedtuple

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import phxpatch as P  # noqa: E402

I = namedtuple("I", "address mnemonic op_str")
SIDEBAR, F, NONE, OTHER = 0x1000, 0x2000, 0x3000, 0x4000
HEAD = ["push rbp", "sub rsp, 0x200", "mov rbx, rcx", "movzx eax, r8b", "mov r12, 0xffffffffffffffff", "mov r14d, 0x20", "dec eax",
        "cmp eax, 0x1d", f"ja {NONE:#x}", "mov rdi, r9", "jmp rax"]
EMPTY = ["mov qword ptr [rbx + r14], r12", "mov rax, rbx", "add rsp, 0x200", "pop rbp", "ret"]


class Image:
    def __init__(self, head=HEAD, none=EMPTY, asks=F, named=(F,)):
        self.named = named
        self.code = {at: [I(at + 4 * k, *line.partition(" ")[::2]) for k, line in enumerate(lines)] for at, lines in
                     {SIDEBAR: ["push rbx", f"call {asks:#x}", "ret"], F: head, NONE: [*none, "int3"], OTHER: head}.items()}

    def strings(self, text):
        return [0x9000] if self.named else []

    def func_of(self, rva):
        return next((f, f + 4 * len(ins)) for f, ins in self.code.items() if f <= rva < f + 4 * len(ins))

    def disasm(self, beg, end):
        return [x for ins in self.code.values() for x in ins if beg <= x.address < end]


@pytest.fixture(autouse=True)
def fakes(monkeypatch):
    monkeypatch.setattr(P, "funcs_referencing", lambda img, text: {img.func_of(f) for f in img.named})
    monkeypatch.setattr(P, "_settings", lambda img: {"sidebar": SIDEBAR})


def swap(lines, old, *new):
    k = lines.index(old)
    return [*lines[:k], *new, *lines[k + 1:]]


@pytest.mark.parametrize("img", [
    Image(),
    Image(swap(HEAD, "cmp eax, 0x1d", "cmp eax, 0x17")),                                                        # fewer pages
    Image(swap(HEAD, "mov rbx, rcx", "mov rsi, rcx"), ["mov qword ptr [rsi + 0x20], r12", "mov rax, rsi", "ret"]),   # other registers
])
def test_the_entries_under_a_page(img):
    assert P.sym_settings_page_subnav(img) == F


@pytest.mark.parametrize("img,why", [
    (Image(named=()), "this build has none"),
    (Image(named=(F, OTHER)), "expected 1, found 2"),
    (Image(asks=OTHER), "the sidebar does not ask"),
    # the page is another argument, or isn't checked as page - 1 against the last page
    (Image(swap(HEAD, "movzx eax, r8b", "movzx eax, dl")), "bound check"),
    (Image(swap(HEAD, "dec eax")), "bound check"),
    (Image(swap(HEAD, "cmp eax, 0x1d", "cmp eax, 0x16")), "bound check"),      # Developer Options isn't among them
    (Image(swap(HEAD, "cmp eax, 0x1d", "cmp eax, ebx")), "bound check"),
    (Image(swap(HEAD, f"ja {NONE:#x}", f"jg {NONE:#x}")), "bound check"),      # page 0 would go on
    (Image(swap(HEAD, "dec eax", "call 0x5000", "dec eax")), "bound check"),   # does something first
    # what page 0 gets isn't an empty answer
    (Image(swap(HEAD, "mov r12, 0xffffffffffffffff", "mov r12, 0")), "page 0"),
    (Image(none=swap(EMPTY, EMPTY[0], "mov qword ptr [rdi + r14], r12")), "page 0"),
    (Image(none=swap(EMPTY, EMPTY[0], "mov qword ptr [rbx + r14], rdi")), "page 0"),
    (Image(none=swap(EMPTY, "mov rax, rbx", "xor eax, eax")), "page 0"),
    (Image(none=swap(EMPTY, "pop rbp", "call 0x5000", "pop rbp")), "page 0"),
    (Image(none=swap(EMPTY, "ret", "jmp 0x5000")), "page 0"),
])
def test_entries_that_are_not_clear(img, why):
    with pytest.raises(P.PatchError, match=why):
        P.sym_settings_page_subnav(img)
