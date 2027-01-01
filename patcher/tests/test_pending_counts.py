"""NoPendingCount's finder (phxpatch._pending_counts): the shape it takes for a sum of the two
friend request counts (phxpatch._pending_sum_parts). The real build is checked by
test_build_scans.py; these are the cases a build could bring.

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_pending_counts.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, sys
from collections import namedtuple

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import phxpatch  # noqa: E402

I = namedtuple("I", "mnemonic op_str address")


def ins(*ops):
    return [I(m, o, 0x1000 + 4 * k) for k, (m, o) in enumerate(ops)]


# 0xcb8f8b0 on 2.0.101989 (the Friends row's count), prologue and epilogue left out.
ROW = [("lea", "rcx, [rsp + 0x20]"), ("mov", "rdx, rsi"), ("call", "0xcd867d0"),
       ("lea", "rcx, [rsp + 0x60]"), ("mov", "rdx, rsi"), ("call", "0xcd8b0c0"),
       ("mov", "rax, qword ptr [rsp + 0x28]"), ("add", "rax, qword ptr [rsp + 0x68]"),
       ("mov", "ecx, 0xffffffff"), ("cmp", "rax, rcx"), ("cmovae", "rax, rcx"), ("ret", "")]


def test_the_sum_gives_its_calls_in_order():
    assert phxpatch._pending_sum_parts(ins(*ROW)) == [0xcd867d0, 0xcd8b0c0]
    total = ROW[:-1] + [("mov", "rcx, rsi"), ("call", "0xcbc2280"), ("add", "eax, edi"),
                        ("mov", "ecx, 0xffffffff"), ("cmovb", "eax, ecx"), ("ret", "")]
    assert phxpatch._pending_sum_parts(ins(*total)) == [0xcd867d0, 0xcd8b0c0, 0xcbc2280]


def test_no_sum_of_stack_qwords_or_no_saturation_is_no_answer():
    assert phxpatch._pending_sum_parts(ins(*[o for o in ROW if o[0] != "add"])) is None
    assert phxpatch._pending_sum_parts(ins(*[o for o in ROW if o[0] != "cmovae"])) is None
    assert phxpatch._pending_sum_parts(ins(*[o for o in ROW if o != ("mov", "ecx, 0xffffffff")])) is None
    # an add off another register than rsp is not the two counts on the stack
    other = [("add", "rax, qword ptr [rbx + 0x68]") if o[0] == "add" else o for o in ROW]
    assert phxpatch._pending_sum_parts(ins(*other)) is None


def test_indirect_calls_are_not_counted():
    calls = ROW[:2] + [("call", "qword ptr [rip + 0x100]")] + ROW[2:]
    assert phxpatch._pending_sum_parts(ins(*calls)) == [0xcd867d0, 0xcd8b0c0]


def test_the_badge_call_keeps_rax_alone():
    # 0x15be3ab, 0x15bdeca and 0x8a28bef on 2.0.102170: the badge, whether the row shows, the page
    badge = [("mov", "qword ptr [rbp + 0xa20], rax"), ("lea", "rcx, [rbp + 0x4e0]"), ("call", "0x40ff")]
    shows = [("nop", ""), ("mov", "r14, rax"), ("mov", "r15, rdx"), ("lea", "rcx, [rbp - 0x20]"), ("call", "0x40ff")]
    page = [("nop", ""), ("mov", "r15, rax"), ("mov", "r12, rdx"), ("call", "0x40ff")]
    assert [phxpatch._keeps_only_rax(ins(*o)) for o in (badge, shows, page)] == [True, False, False]
    assert not phxpatch._keeps_only_rax(ins(("nop", ""), ("call", "0x40ff")))   # nothing kept


if __name__ == "__main__":
    for k, v in list(globals().items()):
        if k.startswith("test_"):
            v()
    print("ok")
