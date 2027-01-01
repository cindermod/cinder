"""phxpatch.sym_channel_list_label: the function that gets both a channel's and a category's name, by how the two
callers fill the element's id and pass the name. Made-up code and addresses, no Discord files."""
import os
import sys
from types import SimpleNamespace

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import phxpatch as P  # noqa: E402

LABEL, OTHER = 0x5000, 0x6000
CHANNEL, CATEGORY, TEXT_ROW = 0x1000, 0x2000, 0x3000


def row(key_len, target, base="rsi", at=0):
    def m(d):
        return f"[{base} + {at + d:#x}]" if at + d else f"[{base}]"
    return ["lea rcx, [rip + 0x100]", f"mov qword ptr {m(0x18)}, rcx", f"mov qword ptr {m(0x20)}, {key_len}",
            f"mov qword ptr {m(8)}, rax", f"mov byte ptr {m(0)}, 5", "mov r8, qword ptr [rbp + 0x268]",
            "lock inc qword ptr [r8]", "jle 0x100", "mov r9, qword ptr [rbp + 0x270]", "mov rdx, r15", f"call {target:#x}", "nop "]


READS = ["push rbp", "mov rbx, r9", "mov rax, qword ptr [rdx + 0x20]", "lea rdx, [r8 + 0x10]", "lea rcx, [rbp + 0x280]",
         "mov r8, r9", "call 0x9000", "mov rdx, rax", "ret "]


def make(monkeypatch, channel, category, others=(), stack_args=4, label=READS):
    code = {CHANNEL: channel, LABEL: label, **({CATEGORY: category} if category else {}), **{TEXT_ROW + 0x100 * i: c for i, c in enumerate(others)}}

    def ins(line):
        lock = line.startswith("lock ")
        m, _, ops = (line[5:] if lock else line).partition(" ")
        return SimpleNamespace(mnemonic=("lock " if lock else "") + m, op_str=ops)

    class Img:
        def strings(self, key):
            return {"ch-name": [1], "cat-name": [2] if category else []}[key]

        def refs(self, at):
            return [f for f in code if f != LABEL and (f == CATEGORY) == (at == 2)]

        def func_of(self, site):
            return site & ~0xFFF, (site & ~0xFFF) + 0x1000

        def disasm(self, beg, end):
            return [ins(x) for x in code[beg]]
    monkeypatch.setattr(P, "_stack_args", lambda img, f: stack_args)
    return Img()


def test_found_by_both_callers(monkeypatch):
    # 2.0.101989 keeps the channel's id behind a register and the category's in the frame; text rows use the key elsewhere
    img = make(monkeypatch, row(7, LABEL), row(8, LABEL, "rbp", 0x158), [row(7, OTHER), ["lea rcx, [rip + 0x100]", "ret "]])
    assert P.sym_channel_list_label(img) == LABEL


@pytest.mark.parametrize("change", [
    lambda c: [x.replace(", 5", ", 4") for x in c],                         # another kind of element id
    lambda c: [x.replace("[rsi + 0x18]", "[rsi + 0x28]") for x in c],       # the key elsewhere
    lambda c: [x for x in c if "[rsi + 0x8]" not in x],                      # no channel id
    lambda c: [x for x in c if not x.startswith("lock")],                    # the name's reference is not taken
    lambda c: [x for x in c if not x.startswith("mov r9")],                  # no length
    lambda c: c[:-2] + ["mov r8, rax"] + c[-2:],                             # r8 is something else by then
    lambda c: c[:-2] + ["call rax"],
])
def test_another_call_refused(monkeypatch, change):
    with pytest.raises(P.Refused, match="0 functions"):
        P.sym_channel_list_label(make(monkeypatch, change(row(7, LABEL)), row(8, LABEL)))


def test_different_functions_refused(monkeypatch):
    with pytest.raises(P.Refused, match="0 functions"):
        P.sym_channel_list_label(make(monkeypatch, row(7, LABEL), row(8, OTHER)))


@pytest.mark.parametrize("n", [5, None])   # None: a prologue _stack_args doesn't know
def test_other_arguments_refused(monkeypatch, n):
    with pytest.raises(P.Refused, match="does not take 4"):
        P.sym_channel_list_label(make(monkeypatch, row(7, LABEL), row(8, LABEL), stack_args=n))


def test_without_a_category_name(monkeypatch):
    # canary 2.0.102318: nothing has the key "cat-name"
    img = make(monkeypatch, row(7, LABEL), None)
    assert P.sym_channel_list_label(img) == LABEL
    with pytest.raises(P.Refused, match="2 functions"):
        P.sym_channel_list_label(make(monkeypatch, row(7, LABEL), None, [row(7, OTHER)]))
    with pytest.raises(P.Refused, match="0 functions"):
        P.sym_channel_list_label(make(monkeypatch, ["ret "], None))


@pytest.mark.parametrize("old, new", [
    ("lea rdx, [r8 + 0x10]", "lea rdx, [r8 + 0x18]"),
    ("lea rdx, [r8 + 0x10]", "mov rdx, r8"),
    ("mov r8, r9", "mov r8, rbx"),
    ("mov rbx, r9", "mov r9, rbx"),
    ("lea rcx, [rbp + 0x280]", "mov r8, rax"),
])
def test_a_name_read_another_way_is_refused(monkeypatch, old, new):
    with pytest.raises(P.Refused, match="as known"):
        P.sym_channel_list_label(make(monkeypatch, row(7, LABEL), None, label=[new if x == old else x for x in READS]))
