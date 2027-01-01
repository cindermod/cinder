"""phxpatch._dm_key_args (PinDMs): the call that makes a DM's sort key, by how its arguments are set.

The real builds are checked by test_build_scans.py. Run with `python -m pytest patcher/tests`
or `python patcher/tests/test_dm_order.py`.
"""
import os, sys
from collections import namedtuple

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import phxpatch as P  # noqa: E402

I = namedtuple("I", "mnemonic op_str")


def args(*lines):
    return P._dm_key_args([I(*line.split(" ", 1)) for line in lines])


def test_both_orders():
    assert args("lea rcx, [rbp - 0x48]", "mov rdx, rax", "mov r8, rax") == "rcx, [rbp - 0x48]"
    assert args("mov rdx, qword ptr [rbp + 0x38]", "add r8, qword ptr [rdx + 0x2648]", "lea rcx, [rbp - 0x40]") == "rcx, [rbp - 0x40]"   # 2.0.102307


def test_other_calls():
    assert args("lea rcx, [rbp - 0x48]", "mov rdx, rax", "mov r9, rax") is None             # no channel
    assert args("lea rcx, [rbp - 0x48]", "mov rdx, rax", "mov r8, rbx") is None             # not what was looked up
    assert args("lea rcx, [rbp - 0x48]", "lea rdx, [rbp - 0x20]", "mov r8, rax") is None    # not the state
    assert args("lea rcx, [rsi + 0x48]", "mov rdx, rax", "mov r8, rax") is None             # the key is not in the frame
    assert args("mov rcx, rbx", "mov rdx, rax", "mov r8, rax") is None
    assert args("mov rdx, rcx", "mov rdx, rax", "mov r8, rax") is None


if __name__ == "__main__":
    for k, v in list(globals().items()):
        if k.startswith("test_"):
            v()
    print("ok")
