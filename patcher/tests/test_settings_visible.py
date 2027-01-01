"""phxpatch.sym_settings_page_visible: which pages Discord's settings list shows, on Windows. Without it Cinder has no pages
there. On code made up here, in the two forms seen: the page stays in ecx, or is moved to another register."""
import os
import sys
from collections import namedtuple

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import phxpatch as P  # noqa: E402

I = namedtuple("I", "address mnemonic op_str")
SIDEBAR, F, OTHER = 0x1000, 0x2000, 0x3000
IN_ECX = ["movabs r8, 0x100000000000000", "mov rax, rdx", "shr rax, 0x28", "movzx ecx, cl", "lea r9d, [rcx - 9]", "cmp r9d, 0xb",
          "shr rdx, 0x38", "cmp ecx, 0x19", "ret"]
MOVED = ["movabs r8, 0x100000000000000", "mov rax, rdx", "shr rax, 0x28", "movzx r9d, cl", "lea ecx, [r9 - 9]", "cmp ecx, 0xb",
         "shr rdx, 0x38", "cmp r9d, 0x19", "ret"]


class Image:
    def __init__(self, leaf, other=("ret",)):
        self.code = {at: [I(at + 4 * k, *line.partition(" ")[::2]) for k, line in enumerate(lines)] for at, lines in
                     {SIDEBAR: [f"call {OTHER:#x}", f"call {F:#x}", "ret"], F: leaf, OTHER: other}.items()}

    def func_of(self, rva):
        return next((f, f + 4 * len(ins)) for f, ins in self.code.items() if f <= rva < f + 4 * len(ins))

    def disasm(self, beg, end):
        return [x for ins in self.code.values() for x in ins if beg <= x.address < end]


@pytest.fixture(autouse=True)
def sidebar(monkeypatch):
    monkeypatch.setattr(P, "_settings", lambda img: {"sidebar": SIDEBAR})


@pytest.mark.parametrize("leaf", [IN_ECX, MOVED, [x for x in IN_ECX if not x.startswith("movzx")],
                                  [x.replace("0x38", "0x30") for x in MOVED]])
def test_it_is_found(leaf):
    assert P.sym_settings_page_visible(Image(leaf)) == F


@pytest.mark.parametrize("leaf,other,found", [
    ([x.replace("movzx r9d, cl", "movzx r9d, dl") for x in MOVED], ["ret"], 0),     # 0x19 is compared with something else
    ([x.replace("0x19", "0x18") for x in MOVED], ["ret"], 0),
    ([x for x in MOVED if x != "shr rdx, 0x38"], ["ret"], 0),                      # doesn't look at the gates
    (MOVED[1:], ["ret"], 0),
    (MOVED, IN_ECX, 2),                                                            # two of them: neither is taken
])
def test_it_is_not_guessed(leaf, other, found):
    with pytest.raises(P.PatchError, match=f"expected 1, found {found}"):
        P.sym_settings_page_visible(Image(leaf, other))
