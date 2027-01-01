"""phxpatch.sym_dm_row_render_view and the refusal of dm_row_render (runtime/ui/dm_row.cpp): the DM row's render with the row and
the DM in one struct, canary 2.0.102307 on. On listings made up here, and what they refuse.
Run with `python -m pytest patcher/tests` or `python patcher/tests/test_dm_row.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, sys
from types import SimpleNamespace
from typing import Any

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import phxpatch as P  # noqa: E402

ROW = 0x1000
VIEW = """push rbp; mov r13, r9; mov rbx, r8; mov r15, rdx; mov qword ptr [rbp + 0x1218], rcx
mov rax, qword ptr [r15 + 0x90]; mov qword ptr [rbp + 0x1498], rax
mov rdi, qword ptr [r15 + 0x80]; lock inc qword ptr [rdi]; jle 0x2000; mov rsi, qword ptr [r15 + 0x88]
mov qword ptr [rbp + 0x2a0], rdi; lea rdx, [rdi + 0x10]; mov r8, rsi; call 0x3000
mov rax, qword ptr [r15 + 0x38]; mov qword ptr [rbp + 0x1340], rax; mov rax, qword ptr [r15 + 0x40]; mov qword ptr [rbp + 0x13d0], rax
cmp qword ptr [rbp + 0x1340], 0; je 0x2000
mov rcx, qword ptr [rbp + 0x1498]; mov qword ptr [rdx + 0x18], rcx
mov rcx, qword ptr [rbp + 0x1340]; mov qword ptr [rdx], rcx
mov rcx, qword ptr [rbp + 0x13d0]; mov qword ptr [rdx + 8], rcx; ret"""


def run(fn, listing=VIEW, args=4):
    code = [SimpleNamespace(mnemonic=m, op_str=o) for m, _, o in
            (x.strip().partition(" ") for x in listing.replace("\n", "; ").split("; "))]
    img: Any = SimpleNamespace(func_of=lambda f: (f, f + 0x100), disasm=lambda b, e: code)
    saved = P.sym_dm_row_render, P._stack_args
    P.sym_dm_row_render, P._stack_args = lambda img: ROW, lambda img, f: args
    try:
        return fn(img)
    except P.PatchError as e:
        return e
    finally:
        P.sym_dm_row_render, P._stack_args = saved


def test_the_one_struct():
    assert run(P.sym_dm_row_render_view) == ROW
    assert isinstance(run(P.sym_dm_row_render_view, args=5), P.Absent)      # the older form


def test_a_field_elsewhere():
    for old, new in (("[r15 + 0x90]", "[r15 + 0x98]"), ("[r15 + 0x80]", "[r15 + 0x78]"), ("[r15 + 0x88]", "[r15 + 0x90]"),
                     ("[r15 + 0x38]", "[r15 + 0x30]"), ("[r15 + 0x40]", "[r15 + 0x48]"), ("mov r15, rdx", "mov r15, rcx"),
                     ("lock inc qword ptr [rdi]", "inc qword ptr [rdi]"), ("cmp qword ptr [rbp + 0x1340], 0", "cmp qword ptr [rbp + 0x1348], 0"),
                     ("mov rcx, qword ptr [rbp + 0x1498]", "mov rcx, qword ptr [rbp + 0x13d0]")):
        assert VIEW.count(old) == 1, old
        got = run(P.sym_dm_row_render_view, VIEW.replace(old, new))
        assert isinstance(got, P.PatchError) and not isinstance(got, P.Absent), (old, got)


def test_the_older_name_refuses_it():
    check = P.LAYOUT_CHECKS["dm_row_render"]
    assert run(lambda img: check(img, ROW), args=5) is None
    assert "fewer than 5" in str(run(lambda img: check(img, ROW), args=4))


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print(f"ok    {name}")
