"""phxpatch.sym_message_deleted_remove (runtime/plugins/messageLogger/native.cpp): what drops a message the user deleted.
On code made up here in the shape of 2.0.102170's. Run with `python -m pytest patcher/tests` or
`python patcher/tests/test_message_deleted.py`.
"""
import os, sys
from collections import namedtuple

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import cinder_symbols  # noqa: E402
import phxpatch as P  # noqa: E402

I = namedtuple("I", "address mnemonic op_str")
TAG = bytes.fromhex("48b80e00000000000080")   # movabs rax, 0x800000000000000e
REMOVE = ["mov rdi, r8", "mov rbx, rdx", "mov rsi, rcx", "mov byte ptr [rsp + 0x40], 1", "mov r8d, 1", "call 0x99",
          "mov rcx, rsi", "mov rdx, rbx", "mov r8, rdi", "call 0x98",
          "mov byte ptr [rsp + 0x40], 9", "mov qword ptr [rsp + 0x48], rbx", "lea rdx, [rsp + 0x40]", "mov rcx, rsi", "xor r8d, r8d", "call 0x97",
          "movabs rax, 0x800000000000000e", "mov qword ptr [rsp + 0x40], rax", "mov rcx, rsi", "call 0x96", "ret"]


class Image:
    text_rva = 0x10000

    def __init__(self, funcs, size=0xa7):
        self.funcs, self.size = funcs, size

    def func_of(self, rva):
        beg = rva & ~0xffff
        return beg, beg + self.size

    def disasm(self, beg, end):
        return [I(beg + k, *line.partition(" ")[::2]) for k, line in enumerate(self.funcs[beg // 0x10000 - 1])]


def find(*funcs, size=0xa7):
    text = b"".join(TAG.ljust(0x10000, b"\xcc") for _ in funcs)
    old, P._text_bytes = P._text_bytes, lambda _: text
    try:
        return P.sym_message_deleted_remove(Image(funcs, size))
    except P.PatchError as e:
        return str(e)
    finally:
        P._text_bytes = old


def but(old, new):
    assert old in REMOVE
    return [new if x == old else x for x in REMOVE]


def test_found_among_others():
    other = [x for x in REMOVE if x != "mov r8, rdi"]
    assert find(other, REMOVE) == 0x20000
    assert "found 0" in find(other)
    assert "found 2" in find(REMOVE, REMOVE)


def test_anything_else_is_refused():
    assert "found 0" in find(REMOVE, size=0x400)
    assert "found 0" in find(but("mov byte ptr [rsp + 0x40], 9", "mov byte ptr [rsp + 0x40], 8"))
    assert "found 0" in find(but("mov qword ptr [rsp + 0x48], rbx", "mov qword ptr [rsp + 0x48], rdi"))   # not the channel
    assert "found 0" in find(but("mov rdi, r8", "mov rdi, r9"))
    assert "found 0" in find(REMOVE + ["call 0x95"])


def test_listed():
    assert ("message_deleted_remove", "w", "") in [x for _, g in cinder_symbols.GROUPS for x in g]
    assert ("message_deleted_remove", P.sym_message_deleted_remove, "discord.exe") in P.SYMBOLS


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
