"""phxpatch._quick_reactions (runtime/plugins/moreQuickReactions/native.cpp): the list of quick reactions, the step that
takes 3 of them and where the hover bar's selector calls the list. On code made up here in the shape of 2.0.102170's.
Run with `python -m pytest patcher/tests` or `python patcher/tests/test_quick_reactions.py`.
"""
import os, struct, sys
from collections import namedtuple

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import cinder_symbols  # noqa: E402
import phxpatch as P  # noqa: E402

I = namedtuple("I", "address mnemonic op_str size")
Section = namedtuple("Section", "VirtualAddress SizeOfRawData PointerToRawData")
BASE = 0x140000000
NAMED, HAND, SHIM, SELECT, LIST, TAKE, DIALOG, LEAF = (k << 16 for k in range(1, 9))
VT, NAME = 0x100, 0x80
TEXT = "discord_desktop_chat_timeline_view::hover_bar::quick::HoverQuickReactions"
CODE = {
    NAMED: ["push rbp", f"call {LEAF:#x}", f"call {HAND:#x}", "ret"],
    HAND: ["sub rsp, 0x28", "lea rdx, [rip + VT]", "ret"],
    SHIM: ["mov rcx, qword ptr [rcx]", f"call {SELECT:#x}", "ret"],
    SELECT: ["push rbp", "call 0x999999", f"call {LIST:#x}", "nop", "ret"],
    LIST: ["push rbp", "mov qword ptr [rdx + 0x20], 3", "mov byte ptr [rbp + 0x87], 0", "mov rcx, rsi", f"call {TAKE:#x}", "ret"],
    TAKE: ["push rbp", "mov r15, qword ptr [rdx + 0x20]", "ret"],
    DIALOG: ["push rbp", f"call {LIST:#x}", "ret"],
}


class Image:
    base = BASE
    secs = {".rdata": Section(0, 0x1000, 0)}

    def __init__(self, change):
        self.code = {**CODE, **change}
        self.data = bytearray(0x1000)
        struct.pack_into("<4Q", self.data, VT, 0, 0x18, 8, BASE + SHIM)

    def strings(self, text):
        return [NAME] if text == TEXT else []

    def refs(self, rva):
        return [NAMED] if rva == NAME else []

    def rva_to_off(self, rva):
        return rva

    def func_of(self, rva):
        if (beg := rva & ~0xffff) not in self.code:
            raise P.PatchError(f"no function covers {rva:#x}")
        return beg, beg + len(self.code[beg])

    def disasm(self, beg, end):
        out = []
        for k, line in enumerate(self.code[beg & ~0xffff]):
            at = beg + k
            name, _, args = line.replace("rip + VT", f"rip - {at + 1 - VT:#x}").partition(" ")
            out.append(I(at, name, args, 1))
        return out[:end - beg]


def find(**change):
    old = P._callers
    P._callers = lambda img, target: {f for f, lines in img.code.items() if f"call {target:#x}" in lines}
    try:
        return P._quick_reactions(Image({globals()[k]: v for k, v in change.items()}))
    except P.PatchError as e:
        return str(e)
    finally:
        P._callers = old


def test_found():
    # The dialog's call of the same list is not the one meant.
    assert find() == {"list": LIST, "take": TAKE, "ret": SELECT + 3}


def test_a_selector_without_a_closure():
    """Canary 2.0.102318: plain calls from the one naming the type down to the selector."""
    plain = ["sub rsp, 0x28", f"call {SHIM:#x}", "ret"]
    assert find(HAND=plain) == {"list": LIST, "take": TAKE, "ret": SELECT + 3}
    assert "expected 1" in find(HAND=plain, SHIM=["ret"])
    assert "expected 1" in find(HAND=plain, NAMED=[*CODE[NAMED], f"call {DIALOG:#x}"])        # the dialog's too
    assert find(HAND=plain, SHIM=["nop"] * 138 + CODE[SHIM]) == {"list": LIST, "take": TAKE, "ret": SELECT + 3}   # 141 on 2.0.102344
    assert "expected 1" in find(HAND=plain, SELECT=["nop"] * 160 + CODE[SELECT])              # not a small one
    deep = {"LEAF": [f"call {HAND:#x}", "ret"], "HAND": [f"call {SHIM:#x}", "ret"], "NAMED": [f"call {LEAF:#x}", "ret"]}
    assert find(**deep) == {"list": LIST, "take": TAKE, "ret": SELECT + 3}
    assert "expected 1" in find(**deep, SHIM=["call 0x90000", "ret"], DIALOG=["ret"])


def swap(fn, old, new):
    assert old in CODE[fn]
    return [new if x == old else x for x in CODE[fn]]


def test_anything_else_is_refused():
    three = "mov qword ptr [rdx + 0x20], 3"
    assert "expected 1" in find(LIST=swap(LIST, three, "mov qword ptr [rdx + 0x20], 4"))
    assert "expected 1" in find(LIST=swap(LIST, three, "mov qword ptr [rdx + 0x28], 3"))
    assert "expected 1" in find(LIST=swap(LIST, "mov rcx, rsi", "mov rdx, rsi"))   # another iterator goes to the call
    assert "expected 1" in find(SELECT=["push rbp", "ret"])
    assert "expected 1" in find(SELECT=CODE[SELECT] + [f"call {LIST:#x}"])   # which of the two?
    assert "expected 1" in find(HAND=CODE[HAND] + ["nop"] * 60)
    assert "other callers" in find(DIALOG=[f"call {TAKE:#x}", "ret"])
    assert "does not read the count" in find(TAKE=["push rbp", "mov r15, qword ptr [rdx + 0x18]", "ret"])


def test_listed():
    names = [x for _, g in cinder_symbols.GROUPS for x in g]
    for name in ("quick_reactions_list", "quick_reactions_take", "quick_reactions_ret"):
        assert (name, "w", "") in names
        assert name in [s[0] for s in P.SYMBOLS]


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
