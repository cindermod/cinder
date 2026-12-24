"""phxpatch._check_settings_dispatch: the settings body dispatcher stays out of the map when it does not take
the settings state as its second argument, which the runtime's hook reads the page from.

On code made up here. Run with `python -m pytest patcher/tests` or
`python patcher/tests/test_settings_dispatch_args.py`.
"""
import os, sys
from collections import namedtuple

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import phxpatch as P  # noqa: E402

I = namedtuple("I", "address mnemonic op_str")
F, PAGE = 0x1000, 0x3e8
TABLE = [f"movzx eax, byte ptr [rbx + {PAGE:#x}]", "lea rcx, [rip + 0x100]", "movsxd rax, dword ptr [rcx + rax*4]", "jmp rax"]


class Image:
    is_elf, data = False, bytes(0x2000)

    def __init__(self, body):
        code = ["push rbp", "push rbx", "sub rsp, 0x100", "lea rbp, [rsp + 0x80]", *body, "ret"]
        self.code = [I(F + k, *line.partition(" ")[::2]) for k, line in enumerate(code)]

    def func_of(self, rva):
        return F, F + len(self.code)

    def disasm(self, beg, end):
        return self.code

    def rva_to_off(self, rva):
        return rva


def in_the_map(*body):
    put = {"SYMBOLS": [("settings_page_dispatch", lambda img: F, "discord.exe")], "file_key": lambda img: "discord.exe",
           "_section_page_offset": lambda img: PAGE, "_anchor": lambda img, name: (F, None)}
    saved = {k: getattr(P, k) for k in put}
    try:
        for k, v in put.items():
            setattr(P, k, v)
        out, errors = P.symbols(Image(body))
    finally:
        for k, v in saved.items():
            setattr(P, k, v)
    assert "settings_page_dispatch" in out or [n for n, _ in errors] == ["settings_page_dispatch"]
    return "settings_page_dispatch" in out


def test_the_state_is_the_second_argument():
    assert in_the_map("mov rbx, rdx", "call 0x2000", *TABLE)


def test_the_state_kept_in_the_frame():
    keep, load = "mov qword ptr [rbp + 0x40], rdx", "mov rbx, qword ptr [rbp + 0x40]"
    assert in_the_map(keep, "call 0x2000", load, *TABLE)
    assert not in_the_map(keep, "mov qword ptr [rbp + 0x40], rax", load, *TABLE)
    assert not in_the_map(keep, "mov dword ptr [rbp + 0x40], 0", load, *TABLE)
    assert not in_the_map(keep, "mov rbx, qword ptr [rbp + 0x48]", *TABLE)


def test_the_state_in_a_list_behind_the_third():
    assert not in_the_map("mov rdi, r8", "mov esi, edx", "call 0x2000", "mov rbx, qword ptr [rdi]", *TABLE)


def test_another_argument():
    for reg in ("rcx", "r8", "r9"):
        assert not in_the_map(f"mov rbx, {reg}", "call 0x2000", *TABLE)


def test_only_half_of_the_register():
    assert not in_the_map("mov ebx, edx", "call 0x2000", *TABLE)


def test_the_register_is_used_for_something_else_in_between():
    assert not in_the_map("mov rbx, rdx", "call 0x2000", "mov rbx, qword ptr [rbx]", *TABLE)
    assert not in_the_map("mov rbx, rdx", "xor ebx, ebx", *TABLE)
    assert not in_the_map("call 0x2000", "mov rbx, rdx", *TABLE)


def test_an_early_way_out_changes_nothing():
    assert in_the_map("mov rbx, rdx", "test al, al", "je 0x1010", "pop rbx", "pop rbp", "ret", *TABLE)


def test_every_table_counts():
    assert not in_the_map("mov rbx, rdx", *TABLE, "mov rbx, qword ptr [r8]", *TABLE)


def test_no_table():
    assert not in_the_map("mov rbx, rdx")


if __name__ == "__main__":
    for k, v in list(globals().items()):
        if k.startswith("test_"):
            v()
    print("ok")
