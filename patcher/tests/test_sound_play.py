"""NotificationVolume's finder (phxpatch._sound_play): the stack argument slots a function reads,
from its prologue (phxpatch._stack_arg_slots). The hook forwards exactly eight arguments, so the
finder refuses a player that reads any other slot. The real build is checked by
test_build_scans.py; these are the cases a build could bring.

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_sound_play.py`.
"""
import os, sys
from collections import namedtuple

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import phxpatch  # noqa: E402

I = namedtuple("I", "mnemonic op_str")

# 0x9b7c214's prologue on 2.0.101989: 4 pushes, sub rsp 0xf8, rbp = rsp + 0x80.
PROLOGUE = [I("push", "rbp"), I("push", "rsi"), I("push", "rdi"), I("push", "rbx"),
            I("sub", "rsp, 0xf8"), I("lea", "rbp, [rsp + 0x80]"),
            I("movaps", "xmmword ptr [rbp + 0x60], xmm6")]
READS = [I("mov", "bl, byte ptr [rbp + 0xd8]"), I("mov", "rsi, qword ptr [rbp + 0xd0]"),
         I("mov", "rdi, qword ptr [rbp + 0xc8]"), I("mov", "al, byte ptr [rbp + 0xc0]")]


def test_the_players_four_stack_arguments():
    assert phxpatch._stack_arg_slots(PROLOGUE + READS) == {5, 6, 7, 8}


def test_a_ninth_argument_or_a_missing_one_shows():
    assert phxpatch._stack_arg_slots(PROLOGUE + READS + [I("mov", "rax, qword ptr [rbp + 0xe0]")]) == {5, 6, 7, 8, 9}
    assert phxpatch._stack_arg_slots(PROLOGUE + READS[1:]) == {5, 6, 7}


def test_locals_and_spills_are_not_arguments():
    # [rbp + 0x60] (xmm6's save) and [rbp - 0x60] are the function's own frame
    assert phxpatch._stack_arg_slots(PROLOGUE + [I("mov", "qword ptr [rbp + 0x38], rcx")]) == set()


def test_another_frame_shifts_the_slots():
    other = [I("push", "rbp"), I("push", "rbx"), I("sub", "rsp, 0x40"), I("lea", "rbp, [rsp + 0x40]"),
             I("mov", "rax, qword ptr [rbp + 0x38]"),    # rbp = entry rsp - 0x10, entry rsp = the caller's - 8:
             I("mov", "rcx, qword ptr [rbp + 0x30]")]    # + 0x38 is its rsp + 0x20 (slot 5), + 0x30 r9's home
    assert phxpatch._stack_arg_slots(other) == {5}


def test_no_frame_pointer_is_no_answer():
    assert phxpatch._stack_arg_slots([I("push", "rbx"), I("sub", "rsp, 0x20"), I("ret", "")]) is None


if __name__ == "__main__":
    for k, v in list(globals().items()):
        if k.startswith("test_"):
            v()
    print("ok")
