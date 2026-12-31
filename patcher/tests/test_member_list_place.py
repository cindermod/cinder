"""phxpatch.sym_member_list_child_call and sym_member_list_child (runtime/ui/ui_inject.cpp, the slot memberlist-above): the
call that puts the list of members into its panel, after the panel's heading. On code made up here.
Run with `python -m pytest patcher/tests` or `python patcher/tests/test_member_list_place.py`.
"""
import os, sys
from collections import namedtuple

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import cinder_symbols  # noqa: E402
import phxpatch as P  # noqa: E402

I = namedtuple("I", "address mnemonic op_str size")
PANEL, OPTIONAL, CHILD, LEAF = 0x10000, 0x20000, 0x30000, 0x40000
IDS = {"member-list-heading": 0x80, "member-list-aside": 0xa0}
HEADING = PANEL + 0x100


class Image:
    def __init__(self, calls=((0x40, OPTIONAL), (0x80, CHILD), (0x90, LEAF)), child="r8", branch=False, headings=(HEADING,)):
        self.headings = headings
        code = [I(PANEL, "push", "rbp", 1), I(HEADING - 0x20, "call", hex(CHILD), 5), I(HEADING, "lea", "rdx, [rip - 1]", 7)]
        code += [I(HEADING + at, "call", hex(to), 5) for at, to in calls] + [I(PANEL + 0x900, "ret", "", 1)]
        jump = [I(CHILD + 1, "je", hex(CHILD + 9), 2)] if branch else []
        self.code = {
            PANEL: code,
            # An optional child is copied out of its third argument, not made an element of.
            OPTIONAL: [I(OPTIONAL, "movups", "xmm0, xmmword ptr [r8]", 4), I(OPTIONAL + 4, "lea", "rdx, [rbp - 0x30]", 4),
                       I(OPTIONAL + 8, "call", "0x99", 5)],
            CHILD: [I(CHILD, "push", "rbp", 1), *jump, I(CHILD + 3, "mov", "rdx, " + child, 3), I(CHILD + 6, "call", "0x98", 5)],
        }

    def strings(self, text):
        return [IDS[text]] if text in IDS else []

    def refs(self, rva):
        return list(self.headings) if rva == IDS["member-list-heading"] else [PANEL + 0x10]

    def func_of(self, rva):
        beg = rva & ~0xffff
        if beg not in self.code:
            raise P.PatchError("no function there")
        return beg, beg + 0x1000

    def disasm(self, beg, end):
        return self.code[beg]


def find(**kw):
    img = Image(**kw)
    try:
        return P.sym_member_list_child_call(img), P.sym_member_list_child(img)
    except P.PatchError as e:
        return str(e)


def refused(**kw):
    said = find(**kw)
    assert isinstance(said, str), said
    return said


def test_found():
    assert find() == (HEADING + 0x80, CHILD)


def test_anything_else_is_refused():
    none = "member_list_child_call: 0 calls that add a child"
    assert refused(calls=((0x40, OPTIONAL),)).startswith(none)
    assert refused(calls=((0x200, CHILD),)).startswith(none)      # another box's
    assert refused(child="rcx").startswith(none)
    assert refused(branch=True).startswith(none)
    assert refused(calls=((0x40, CHILD), (0x80, CHILD))).startswith("member_list_child_call: 2 calls")
    assert refused(headings=(HEADING, HEADING + 8)).startswith("member_list_child_call: 2 uses")
    assert refused(headings=()).startswith("member_list_child_call: 0 functions")


def test_listed():
    listed = [x for _, g in cinder_symbols.GROUPS for x in g]
    for name in ("member_list_child_call", "member_list_child"):
        assert (name, "w", "") in listed
        assert name in [n for n, *_ in P.SYMBOLS]


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
