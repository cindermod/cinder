"""NotificationVolume's finder (phxpatch._sound_play): the stack argument slots a function reads,
from its prologue (phxpatch._stack_arg_slots). The hook forwards exactly eight arguments, so the
finder refuses a player that reads any other slot. The real build is checked by
test_build_scans.py; these are the cases a build could bring.

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_sound_play.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, sys
from collections import namedtuple

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import phxpatch  # noqa: E402

I = namedtuple("I", "mnemonic op_str address", defaults=(0,))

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
    assert not phxpatch._sound_play_caller_ok(without(CALL_FULL, 0x30) + [I("push", "qword ptr [rsp + 0x30]")])


def test_a_wide_write_past_slot_8_is_a_ninth_argument():
    for op in ("xmmword ptr [rsp + 0x40], xmm0", "xmmword ptr [rsp + 0x38], xmm0", "ymmword ptr [rsp + 0x28], ymm0"):
        assert not phxpatch._sound_play_caller_ok(CALL_FULL + [I("movups", op)]), op
    # any write there, not only a mov
    assert not phxpatch._sound_play_caller_ok(CALL_FULL + [I("and", "qword ptr [rsp + 0x40], 0")])


def test_a_wide_write_can_pass_slots_6_and_7():
    head = without(without(CALL_FULL, 0x28), 0x30)
    assert phxpatch._sound_play_caller_ok(head + [I("movups", "xmmword ptr [rsp + 0x28], xmm0")])
    # but half a slot is not the argument
    assert not phxpatch._sound_play_caller_ok(without(CALL_FULL, 0x30) + [I("mov", "dword ptr [rsp + 0x30], edx")])
    assert not phxpatch._sound_play_caller_ok(without(CALL_NONE, 0x28) + [I("mov", "dword ptr [rsp + 0x28], 0")])


def test_setup_before_another_call_does_not_count():
    call = I("call", "0x9edb443")
    for head in (CALL_FULL, CALL_NONE):
        assert phxpatch._sound_play_caller_ok([call] + head)
        assert not phxpatch._sound_play_caller_ok(head + [call])
        # the slots set again, the volume not: the call may have changed xmm3
        assert not phxpatch._sound_play_caller_ok(head + [call] + head[:-1])


def test_setup_on_only_one_branch_does_not_count():
    # slot 6 a value, or 0 when the je is not taken; slot 7 unset both ways
    one = without(CALL_NONE, 0x28)
    branch = [I("mov", "qword ptr [rsp + 0x28], rsi", 1), I("je", "0x9", 2), I("mov", "qword ptr [rsp + 0x28], 0", 3)]
    assert not phxpatch._sound_play_caller_ok(one + branch + [I("nop", "", 9)], {9})
    # everything set before the join, by the way that falls into it
    head = [x._replace(address=k) for k, x in enumerate(CALL_FULL)]
    assert phxpatch._sound_play_caller_ok(head, {0})
    for k in range(1, len(head)):
        assert not phxpatch._sound_play_caller_ok(head, {k}), k


def test_setup_before_a_jump_does_not_count():
    for jump in ("je", "jmp"):
        assert not phxpatch._sound_play_caller_ok(CALL_FULL + [I(jump, "0x9b7dd4c")])


def test_slot_6_written_again_is_not_0_any_more():
    # a 0 in one byte of a value does not make it 0
    assert not phxpatch._sound_play_caller_ok(without(CALL_NONE, 0x28) + [
        I("mov", "qword ptr [rsp + 0x28], rsi"), I("mov", "byte ptr [rsp + 0x28], 0")])
    assert not phxpatch._sound_play_caller_ok(CALL_NONE + [I("mov", "qword ptr [rsp + 0x28], rsi")])


# The ring's command on 2.0.101989 (0x9b7cfaa) and three voice engine calls (0x9a5a642's one-shot,
# 0x9a5a502's and 0x9a5be56's loops), each from the last jump target or call before it.
RING = [I("lea", "rcx, [rbp - 0x58]"), I("mov", "qword ptr [rcx + 8], rbx"), I("mov", "qword ptr [rcx + 0x10], r14"),
        I("movss", "dword ptr [rcx + 0x18], xmm6"), I("movabs", "rax, 0x8000000000000000"), I("mov", "qword ptr [rcx], rax")]
SHOT = [I("mov", "qword ptr [rsp + 0x48], rcx"), I("movss", "dword ptr [rsp + 0x40], xmm8"),
        I("mov", "qword ptr [rsp + 0x38], rbx"), I("movups", "xmmword ptr [rsp + 0x28], xmm0"),
        I("mov", "qword ptr [rsp + 0x20], rax"), I("mov", "dword ptr [rsp + 0x58], 0xffffffff")]
LOOP = [I("mov", "qword ptr [rsp + 0x28], rax"), I("movss", "dword ptr [rsp + 0x20], xmm8")]
SILENT = [I("mov", "qword ptr [rsp + 0x28], rax"), I("mov", "dword ptr [rsp + 0x20], 0")]


def swap(run, k, x):
    return run[:k] + [x] + run[k + 1:]


def test_the_rings_command():
    ok = phxpatch._ring_command
    assert ok(RING)
    for k in (0, 1, 2):   # its other fields are not what the hook needs
        assert ok(RING[:k] + RING[k + 1:])
    for k in (3, 4, 5):
        assert not ok(RING[:k] + RING[k + 1:]), k
    assert not ok(swap(RING, 4, I("movabs", "rax, 0x8000000000000001")))        # another command
    assert not ok(swap(RING, 3, I("movss", "dword ptr [rcx + 0x1c], xmm6")))    # the volume moved
    assert not ok(swap(RING, 3, I("mov", "dword ptr [rcx + 0x18], eax")))       # not a float
    assert not ok(RING + [I("lea", "rcx, [rbp + 0x20]")])                       # rcx is something else by the call
    assert not ok(swap(RING, 5, I("mov", "qword ptr [rcx + 8], rax")))          # the tag elsewhere
    assert not ok(RING[:5] + [I("xor", "eax, eax")] + RING[5:])                 # rax is not the tag any more


def test_the_rings_command_on_102180():
    ok = phxpatch._ring_command
    new = RING[:4] + [I("mov", "qword ptr [rcx], 2")]
    assert ok(RING) == 0x8000000000000000 and ok(new) == 2
    for tag in ("3", "0", "0x20"):
        assert ok(RING[:4] + [I("mov", f"qword ptr [rcx], {tag}")]) is None
    assert ok(swap(new, 4, I("mov", "dword ptr [rcx], 2"))) is None      # half of it may be anything


def test_a_voice_sounds_volume():
    ok = phxpatch._stack_float_ok
    assert ok(SHOT, 0x40, 0x60) and ok(LOOP, 0x20, 0x30) and ok(SILENT, 0x20, 0x30)
    assert not ok(SHOT[:1] + SHOT[2:], 0x40, 0x60) and not ok(LOOP[:1], 0x20, 0x30)   # no volume
    assert not ok(SHOT, 0x48, 0x60)                                                   # a pointer there
    assert not ok(swap(LOOP, 1, I("mov", "dword ptr [rsp + 0x20], 1")), 0x20, 0x30)
    assert not ok(swap(LOOP, 1, I("mov", "dword ptr [rsp + 0x20], eax")), 0x20, 0x30)
    assert not ok(swap(LOOP, 1, I("movsd", "qword ptr [rsp + 0x20], xmm8")), 0x20, 0x30)
    assert not ok(LOOP + [I("mov", "byte ptr [rsp + 0x21], 1")], 0x20, 0x30)          # changed after
    assert not ok(swap(LOOP, 1, I("cmp", "dword ptr [rsp + 0x20], 0")), 0x20, 0x30)   # not a write


def test_an_argument_past_the_last_is_refused():
    ok = phxpatch._stack_float_ok
    assert not ok(SHOT + [I("mov", "qword ptr [rsp + 0x60], rax")], 0x40, 0x60)
    assert not ok(LOOP + [I("mov", "byte ptr [rsp + 0x30], 1")], 0x20, 0x30)
    assert not ok(LOOP + [I("movups", "xmmword ptr [rsp + 0x28], xmm0")], 0x20, 0x30)


def test_only_the_last_straight_run_is_read():
    head = [x._replace(address=k) for k, x in enumerate(LOOP)]
    run = lambda ins, targets=(): phxpatch._straight_run(ins, set(targets), 99)
    assert run(head) == head and run(head, {0}) == head
    assert run(head, {1}) == head[1:]
    assert run(head, {99}) == []                                 # the call itself is jumped to
    for m in ("call", "je", "jmp"):
        assert run(head + [I(m, "0x10", 5)]) == [] and run([I(m, "0x10", 0)] + head) == head


def test_the_volume_slot_is_read_as_a_float():
    read = lambda *x: phxpatch._reads_float_slot(PROLOGUE + [I("nop", "")] * 9 + list(x), 5)
    assert read(I("movss", "xmm0, dword ptr [rbp + 0xc0]"))
    assert not read(I("mov", "eax, dword ptr [rbp + 0xc0]"))
    assert not read(I("movss", "xmm0, dword ptr [rbp + 0xc8]"))  # another slot
    assert not read(I("movss", "xmm0, dword ptr [rbp + 0xc0]"), I("mov", "rcx, qword ptr [rbp + 0xc0]"))


if __name__ == "__main__":
    for k, v in list(globals().items()):
        if k.startswith("test_"):
            v()
    print("ok")
