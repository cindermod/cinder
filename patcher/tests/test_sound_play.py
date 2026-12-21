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


# The instructions before two of the four calls on 2.0.101989 (0x9b7c0d0 and 0x9b7a9a9): every slot
# from registers, or slot 6 as 0 (no value) with slot 7 left unset.
CALL_FULL = [I("mov", "byte ptr [rsp + 0x38], cl"), I("mov", "qword ptr [rsp + 0x30], rdx"),
             I("mov", "qword ptr [rsp + 0x28], rsi"), I("sete", "byte ptr [rsp + 0x20]"),
             I("lea", "r8, [rbp - 0x10]"), I("movaps", "xmm3, xmm6")]
CALL_NONE = [I("sete", "byte ptr [rsp + 0x20]"), I("mov", "byte ptr [rsp + 0x38], 0"),
             I("mov", "qword ptr [rsp + 0x28], 0"), I("lea", "r8, [rbp + 0x10]"), I("movaps", "xmm3, xmm6")]


def without(head, slot):
    return [x for x in head if f"[rsp + {slot:#x}]" not in x.op_str]


def test_the_real_callers_pass():
    assert phxpatch._sound_play_caller_ok(CALL_FULL)
    assert phxpatch._sound_play_caller_ok(CALL_NONE)
    # 0x9fc20c4: the volume loaded with movss
    assert phxpatch._sound_play_caller_ok(CALL_NONE[:-1] + [I("movss", "xmm3, dword ptr [r10 + 0x118]")])


def test_each_missing_slot_is_refused():
    for slot in (0x20, 0x28, 0x30, 0x38):
        assert not phxpatch._sound_play_caller_ok(without(CALL_FULL, slot)), hex(slot)
    for slot in (0x20, 0x28, 0x38):
        assert not phxpatch._sound_play_caller_ok(without(CALL_NONE, slot)), hex(slot)


def test_slot_7_may_be_unset_only_when_slot_6_is_0():
    # slot 6 from a register says there is a value: slot 7 must be passed
    assert not phxpatch._sound_play_caller_ok([I("mov", "qword ptr [rsp + 0x28], rsi") if "0x28" in x.op_str else x for x in CALL_NONE])
    assert not phxpatch._sound_play_caller_ok([I("mov", "qword ptr [rsp + 0x28], 1") if "0x28" in x.op_str else x for x in CALL_NONE])


def test_only_the_volume_and_the_last_slot_is_refused():
    assert not phxpatch._sound_play_caller_ok([I("mov", "byte ptr [rsp + 0x38], cl"), I("movaps", "xmm3, xmm6")])


def test_no_volume_or_a_ninth_argument_is_refused():
    assert not phxpatch._sound_play_caller_ok(CALL_FULL[:-1])
    assert not phxpatch._sound_play_caller_ok(CALL_FULL + [I("mov", "qword ptr [rsp + 0x40], rax")])


def test_reads_and_compares_are_not_writes():
    # a read from slot 5 or a cmp on it does not pass the argument
    head = without(CALL_FULL, 0x20)
    assert not phxpatch._sound_play_caller_ok(head + [I("cmp", "byte ptr [rsp + 0x20], 0")])
    assert not phxpatch._sound_play_caller_ok(head + [I("movzx", "eax, byte ptr [rsp + 0x20]")])


if __name__ == "__main__":
    for k, v in list(globals().items()):
        if k.startswith("test_"):
            v()
    print("ok")
