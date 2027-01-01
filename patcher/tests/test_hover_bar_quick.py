"""phxpatch.sym_hover_bar_quick and hover_bar_quick_id (runtime/ui/message_popover.cpp): the step of the message hover bar
that adds the quick reactions. On code made up here in the shape of 2.0.102170's. Run with
`python -m pytest patcher/tests` or `python patcher/tests/test_hover_bar_quick.py`.
"""
import os, sys
from collections import namedtuple

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import cinder_symbols  # noqa: E402
import phxpatch as P  # noqa: E402

I = namedtuple("I", "address mnemonic op_str")
BAR, STEP, OTHER, KEY = 0x10000, 0x20000, 0x30000, 0x100
QUICK = ["push rbp", "mov r14, qword ptr [rdx + 0x20]", "mov r15, qword ptr [rdx + 0x28]", "mov rdi, rcx", "mov rdx, r15",
         "call 0x99", "mov qword ptr [rbp - 0x60], r14", "mov qword ptr [rbp - 0x58], rax", "lea r8, [rbp - 0x60]", "lea rdx, [rip + 0x10]",
         "call 0x98", "mov rax, rdi", "ret"]


class Image:
    def __init__(self, funcs, key=b"\x04bar-\xc0\x07-quick-\xc0", refs=(STEP,)):
        self.funcs, self.ref = funcs, refs
        self.data = b"\0" * KEY + key + b"\0" * 16
        self.at = self.data.find(b"-quick-")

    def strings(self, text):
        return [self.at] if text == "-quick-" and self.at >= 0 else []

    def rva_to_off(self, rva):
        return rva

    def refs(self, rva):
        return list(self.ref) if rva == KEY else []

    def func_of(self, rva):
        beg = rva & ~0xffff
        return beg, beg + 0x1000

    def disasm(self, beg, end):
        return [I(beg + k, *line.partition(" ")[::2]) for k, line in enumerate(self.funcs[beg])]


def find(step=QUICK, bar=("call 0x20000", "ret"), **kw):
    old, P.sym_hover_bar_render = P.sym_hover_bar_render, lambda _: BAR
    try:
        img = Image({BAR: list(bar), STEP: step, OTHER: QUICK}, **kw)
        return P.sym_hover_bar_quick(img), P.DERIVED_FIELDS["hover_bar_quick_id"](img)
    except P.PatchError as e:
        return str(e)
    finally:
        P.sym_hover_bar_render = old


def but(old, new):
    assert old in QUICK
    return [new if x == old else x for x in QUICK]


def test_found():
    assert find() == (STEP, 0x20)
    assert find(refs=(STEP, OTHER)) == (STEP, 0x20)   # the bar does not call the other
    assert find(but("mov r14, qword ptr [rdx + 0x20]", "mov r14, qword ptr [rdx]")) == (STEP, 0)


# canary 2.0.102318: env kept in rsi over calls, the id moved on, the key taken before
COPIED = ["push rbp", "mov rsi, rdx", "call 0x99", "xor edx, edx", "call 0x97", "mov rax, qword ptr [rsi + 0x20]",
          "mov rcx, qword ptr [rsi + 0x28]", "mov qword ptr [rbp + 0x150], rcx", "mov rsi, rax", "lea rbx, [rip + 0x10]",
          "mov qword ptr [rbp - 0x20], rsi", "mov qword ptr [rbp - 0x18], rax", "mov rdx, rbx", "lea r8, [rbp - 0x20]",
          "call 0x98", "ret"]


def test_a_kept_env():
    def put(old, *new):
        k = COPIED.index(old)
        return COPIED[:k] + list(new) + COPIED[k + 1:]
    assert find(COPIED) == (STEP, 0x20)
    assert "expected 1" in find(put("mov rsi, rdx", "mov rsi, rcx"))
    assert "expected 1" in find(put("xor edx, edx", "xor esi, esi"))                       # no longer env
    assert "expected 1" in find(put("mov rsi, rax", "call 0x96", "mov rsi, rax"))         # a call's answer
    assert "expected 1" in find(put("lea rbx, [rip + 0x10]", "mov esi, 1"))


def test_anything_else_is_refused():
    assert "expected 1" in find(bar=("ret",))
    assert "expected 1" in find(refs=())
    assert "expected 1" in find(key=b"\x04row-\xc0\x07-quick-\xc0")
    assert "expected 1" in find(bar=("call 0x20000", "call 0x30000"), refs=(STEP, OTHER))
    assert "expected 1" in find(but("mov qword ptr [rbp - 0x60], r14", "mov qword ptr [rbp - 0x60], rsi"))   # not from env
    assert "expected 1" in find(but("mov r14, qword ptr [rdx + 0x20]", "mov r14, qword ptr [rcx + 0x20]"))


def test_listed():
    assert ("hover_bar_quick", "w", "") in [x for _, g in cinder_symbols.GROUPS for x in g]
    assert ("hover_bar_quick", P.sym_hover_bar_quick, "discord.exe") in P.SYMBOLS


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
