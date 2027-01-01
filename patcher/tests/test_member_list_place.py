"""phxpatch.sym_member_list_child_call and sym_member_list_child (runtime/ui/ui_inject.cpp, the slot memberlist-above): the
call that puts the list of members into its panel, after the panel's heading. And both of ui_inject.cpp's places where
they are made of nodes (canary 2.0.102318): _member_list_child_node, _user_panels_child_node. On code made up here.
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


# --- made of nodes: each function takes the node and gives it back

VIEW, CHAIN, NEW, NAMED, ELEMENT, NODE, OPT = (k << 16 for k in range(1, 8))
CHILD_CODE = ["push rbp", "mov rsi, rdx", "mov qword ptr [rbp - 0x10], rcx", "lea rcx, [rbp - 0x10]", "call 0x999", "nop ",
              "mov qword ptr [rbp - 0x50], rsi", "mov rax, qword ptr [rbp - 0x10]", "pop rbp", "ret "]
PANELS = ["lea rcx, [card]", f"call {OPT:#x}",                                            # the card's own id, earlier
          f"call {NEW:#x}", "lea rcx, [host]", "mov rcx, rax", f"call {CHAIN:#x}", "nop ", "mov rsi, rax", "call 0x999",
          "mov rcx, rsi", f"call {CHAIN:#x}", "mov qword ptr [rbp + 0x40], rax", "jne 0x10010",
          "lea rdx, [card]", "lea rcx, [rbp + 0x100]", "mov r8d, 0x10", f"call {NAMED:#x}",
          "mov rcx, qword ptr [rbp + 0x40]", "lea rdx, [rbp + 0x100]", f"call {ELEMENT:#x}", "mov rcx, rax", f"call {NODE:#x}", "ret "]
MEMBERS = ["lea rcx, [aside]", f"call {NEW:#x}", "nop ", "mov rcx, rax", f"call {CHAIN:#x}", "ret ",
           "lea rcx, [aside]", f"call {NEW:#x}", "mov rcx, rax", f"call {CHAIN:#x}", "mov qword ptr [rbp + 0x40], rax",
           "lea rdx, [heading]", "lea rcx, [rbp + 0x200]", f"call {NAMED:#x}", "mov rax, qword ptr [rbp + 0x40]",
           "lea rdx, [rbp + 0x200]", "mov rcx, rax", f"call {OPT:#x}", "mov qword ptr [rbp + 0x48], rax",
           "lea rdx, [referral]", "lea rcx, [rbp + 0x200]", f"call {NAMED:#x}", "mov rax, qword ptr [rbp + 0x48]",
           "lea rdx, [rbp + 0x200]", "mov rcx, rax", f"call {OPT:#x}", "mov qword ptr [rbp + 0x50], rax",
           f"call {NEW:#x}", "mov rdx, qword ptr [rbp + 0x58]", "mov rcx, rax", f"call {NODE:#x}", "nop ",
           "mov rcx, qword ptr [rbp + 0x50]", "xor edx, edx", "mov rdx, rax", f"call {NODE:#x}", "ret "]
TEXTS = {"user-panels-host": "[host]", "user-panels-card": "[card]", "member-list-aside": "[aside]",
         "member-list-heading": "[heading]", "member-list-referral": "[referral]"}


class Nodes:
    data = b"\xe8" * 0x80000

    def __init__(self, view, child=CHILD_CODE):
        self.code = {VIEW: view, NODE: child, ELEMENT: child}

    def strings(self, text):
        return [list(TEXTS).index(text)]

    def refs(self, rva):
        want = list(TEXTS.values())[rva]
        return [VIEW + 0x10 * k for k, line in enumerate(self.code[VIEW]) if want in line]

    def rva_to_off(self, rva):
        return rva

    def func_of(self, rva):
        beg = rva & ~0xffff
        if beg not in self.code:
            raise P.PatchError("no function there")
        return beg, beg + 0x10 * len(self.code[beg]) if beg == VIEW else beg + 0x80

    def disasm(self, beg, end):
        f = beg & ~0xffff
        return [I(f + 0x10 * k, line.partition(" ")[0], line.partition(" ")[2], 5) for k, line in enumerate(self.code[f]) if beg <= f + 0x10 * k]


def nodes(find, view, child=CHILD_CODE, args=4):
    saved, P._stack_args = P._stack_args, lambda img, f: args
    refs, P.funcs_referencing = P.funcs_referencing, lambda img, text: {(VIEW, VIEW + 0x10 * len(view))} if any(TEXTS[text] in x for x in view) else set()
    try:
        return find(Nodes(view, child))
    except P.PatchError as e:
        return str(e)
    finally:
        P._stack_args, P.funcs_referencing = saved, refs


def but(lines, k, *new):
    return lines[:k] + list(new) + lines[k + 1:]


def last(lines, text):
    return max(k for k, x in enumerate(lines) if x == text)


def test_places_made_of_nodes():
    assert nodes(P._user_panels_child_node, PANELS) == (VIEW + 0x10 * last(PANELS, f"call {ELEMENT:#x}"), ELEMENT)
    assert nodes(P._member_list_child_node, MEMBERS) == (VIEW + 0x10 * last(MEMBERS, f"call {NODE:#x}"), NODE)


def test_another_panel_is_refused():
    def no(view, **kw):
        said = nodes(P._user_panels_child_node, view, **kw)
        assert isinstance(said, str) and said.startswith("user_panels_child_node_call: "), said
        return said
    at = last(PANELS, "mov rcx, qword ptr [rbp + 0x40]")
    assert "card next" in no(but(PANELS, at, "mov rcx, qword ptr [rbp + 0x48]")[:-3])       # another node
    assert "card next" in no(but(PANELS, at + 1, "lea rdx, [rbp + 0x180]"))                 # another element first
    assert "card next" in no(but(PANELS, at, "mov rcx, qword ptr [rbp + 0x40]", f"call {CHAIN:#x}", "mov rcx, rax"))
    assert "host ids" in no(but(PANELS, 3, "nop ") + ["lea rcx, [host]"])                   # the host comes after the card
    assert "host ids" in no(PANELS + ["lea rdx, [card]"])
    assert "0 functions" in no([x for x in PANELS if "[host]" not in x])
    gives = CHILD_CODE.index("mov rax, qword ptr [rbp - 0x10]")
    for child in (but(CHILD_CODE, gives, "mov rax, rsi"), but(CHILD_CODE, 1, "je 0x50060"),
                  but(CHILD_CODE, 1, "mov rcx, rdx")):
        assert "is not child(node, child)" in no(PANELS, child=child)
    assert "is not child(node, child)" in no(PANELS, args=5)


def test_another_member_list_is_refused():
    def no(view, **kw):
        said = nodes(P._member_list_child_node, view, **kw)
        assert isinstance(said, str) and said.startswith("member_list_child_node_call: "), said
        return said
    at = last(MEMBERS, "mov rcx, qword ptr [rbp + 0x50]")
    assert "referral and then the list" in no(but(MEMBERS, at, "mov rcx, qword ptr [rbp + 0x60]"))
    assert "referral and then the list" in no(but(MEMBERS, at + 2, "lea rdx, [rbp + 0x200]"))      # an element, no node
    assert "referral and then the list" in no(but(MEMBERS, last(MEMBERS, "lea rdx, [rbp + 0x200]"), "lea rdx, [rbp + 0x300]"))
    assert "no panel" in no([x for x in MEMBERS if "[referral]" not in x])
    assert "no panel" in no(MEMBERS + ["lea rdx, [heading]"])
    assert "is not child(node, child)" in no(MEMBERS, args=5)


def test_the_node_places_are_listed():
    listed = [x for _, g in cinder_symbols.GROUPS for x in g]
    for name in ("user_panels_child_node", "member_list_child_node"):
        for n in (name, name + "_call"):
            assert (n, "w", "") in listed and n in [s for s, *_ in P.SYMBOLS]


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
