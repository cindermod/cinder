"""phxpatch._channel_row (runtime/ui/channel_list.cpp): what builds a row of the channel list, and where that finds the
list's view. On code made up here in the shape of 2.0.102170's and canary 2.0.102244's. Run with
`python -m pytest patcher/tests` or `python patcher/tests/test_channel_row.py`.
"""
import os, sys
from collections import namedtuple

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import phxpatch as P  # noqa: E402

I = namedtuple("I", "address mnemonic op_str")
ITEM, WRAP, ROW, GET, UP = range(0x10000, 0x60000, 0x10000)
READ = ["cmp dword ptr [rsi], 0", "je 0x99", "lea rcx, [rdi + 0x28]", "mov edx, dword ptr [rbp + 0x3f0]",
        "mov r8d, dword ptr [rbp + 0x3f4]", f"call {GET:#x}", f"call {WRAP:#x}", "ret"]
STABLE = ["push rbx", "mov r12, r9", "mov qword ptr [rbp + 0x4d8], rdx", "mov rdx, rcx", "mov ebx, dword ptr [rbp + 0x5a8]",
          "lea rsi, [rbp + 0x1e0]", "mov rcx, rsi", f"call {UP:#x}"]
CANARY = ["push rbx", "mov r15, rdx", "mov rbx, rcx", "add rdx, 0x38", "mov rax, qword ptr [r15 + 0x78]",
          "lea rsi, [rbp + 0x1e0]", "mov rcx, rsi", f"call {UP:#x}"]


class Image:
    def __init__(self, funcs):
        self.funcs = funcs

    def func_of(self, rva):
        return rva & ~0xffff, (rva & ~0xffff) + 0x1000

    def disasm(self, beg, end):
        return [I(beg + k, *line.partition(" ")[::2]) for k, line in enumerate(self.funcs[beg])]


def find(row):
    funcs = {ITEM: ["ret"], WRAP: [f"call {ITEM:#x}", "ret"], ROW: row, GET: ["ret"], UP: ["ret"]}
    names = {"channel_list_item": ITEM, "ui_entity_map_get": GET}
    fakes = {"_symbol_any": lambda img, n: names[n], "_callers": lambda img, t: {f for f in funcs if f"call {t:#x}" in funcs[f]}}
    old = {n: getattr(P, n) for n in fakes}
    for n, fake in fakes.items():
        setattr(P, n, fake)
    try:
        return P._channel_row(Image(funcs))
    except P.PatchError as e:
        return str(e)
    finally:
        for n, real in old.items():
            setattr(P, n, real)


def test_both_shapes():
    assert find(STABLE + READ) == {"row": ROW, "view": 0}
    assert find(CANARY + READ) == {"row": ROW, "view": 0x38}
    # the offset through a lea, as the closure around it on 2.0.102170 has it
    assert find([x if x != "add rdx, 0x38" else "lea rdx, [r15 + 0x40]" for x in CANARY] + READ) == {"row": ROW, "view": 0x40}


def test_refused():
    def without(code, old, new):
        assert old in code
        return [new if x == old else x for x in code]
    for code in (without(STABLE, "mov rdx, rcx", "mov rdx, qword ptr [rcx + 8]") + READ,   # read from memory: not an argument
                 without(STABLE, "mov rdx, rcx", "mov rdx, r8") + READ,
                 without(CANARY, "add rdx, 0x38", "nop") + READ,                           # the data itself
                 STABLE + without(READ, "cmp dword ptr [rsi], 0", "nop"),
                 STABLE + without(READ, "mov edx, dword ptr [rbp + 0x3f0]", "nop")):
        assert "expected 1, found 0" in find(code), find(code)


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
