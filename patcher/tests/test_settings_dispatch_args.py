"""phxpatch._check_settings_dispatch: the settings body dispatcher stays out of the map when it does not take
the settings state as its second argument, which the runtime's hook reads the page from. The closure form of
2.0.102180 has a name and a check of its own, settings_page_dispatch_closure. Both also stay out when a page
Cinder borrows has page 1's empty case: Discord then draws it somewhere else.

On code made up here. Run with `python -m pytest patcher/tests` or
`python patcher/tests/test_settings_dispatch_args.py`.
"""
import os, struct, sys
from collections import namedtuple

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import phxpatch as P  # noqa: E402

I = namedtuple("I", "address mnemonic op_str size", defaults=(1,))
F, PAGE = 0x1000, 0x3e8
STAFF, CATEGORIES, PAGES = [22, 23, 24], 0x1800, 0x1a00
TABLE = [f"movzx eax, byte ptr [rbx + {PAGE:#x}]", "lea rcx, [rip + 0x100]", "movsxd rax, dword ptr [rcx + rax*4]", "jmp rax"]


class Image:
    is_elf, base = False, 0x10000

    def __init__(self, body, empty=(1, 2, 3)):
        code = ["push rbp", "push rbx", "sub rsp, 0x100", "lea rbp, [rsp + 0x80]", *body, "ret"]
        self.code = [I(F + k, *line.partition(" ")[::2]) for k, line in enumerate(code)]
        self.data = bytearray(0x2000)
        for x in self.code:                        # every `lea` is a jump table: 31 cases, `empty` share one
            if x.mnemonic == "lea" and "rip" in x.op_str:
                cases = [0x40 if p in empty else 0x100 + 0x10 * p for p in range(31)]
                table = P.rip_target(x)
                assert table is not None
                struct.pack_into("<31i", self.data, table, *cases)
        for k, pages in enumerate(([1, 2], STAFF)):
            struct.pack_into("<QQ", self.data, CATEGORIES + 0x40 * k + 0x30, self.base + PAGES + 0x20 * k, len(pages))
            self.data[PAGES + 0x20 * k:PAGES + 0x20 * k + len(pages)] = bytes(pages)

    def func_of(self, rva):
        return F, F + len(self.code)

    def disasm(self, beg, end):
        return self.code

    def rva_to_off(self, rva):
        return rva


def no_views(img):
    raise P.PatchError("no function says whether a page has a view of its own")


def in_the_map(*body, name="settings_page_dispatch", empty=(1, 2, 3), has_view=no_views):
    put = {"SYMBOLS": [(name, lambda img: F, "discord.exe")], "file_key": lambda img: "discord.exe",
           "_section_page_offset": lambda img: PAGE, "_anchor": lambda img, name: (F, None),
           "_settings": lambda img: {"table": CATEGORIES}, "sym_settings_page_has_view": has_view}
    saved = {k: getattr(P, k) for k in put}
    try:
        for k, v in put.items():
            setattr(P, k, v)
        out, errors = P.symbols(Image(body, empty))
    finally:
        for k, v in saved.items():
            setattr(P, k, v)
    assert name in out or [n for n, _ in errors] == [name]
    return name in out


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


LIST = ["mov rbx, qword ptr [rdi]", "mov r12, qword ptr [rdi + 8]", "mov r13, qword ptr [rdi + 0x10]",
        "mov r14, qword ptr [rdi + 0x18]", "mov r15, qword ptr [rdi + 0x20]"]
CLOSURE = ["mov rdi, r8", "mov esi, edx", "call 0x2000", *LIST, "mov rcx, qword ptr [r15]", "mov r8d, dword ptr [r15 + 8]",
           "mov r9d, dword ptr [r15 + 0xc]", "call 0x3000", *TABLE, "mov rax, qword ptr [r13 + 0x18]", "mov rdx, r12", "call rax"]


def closure(*changes):
    code = list(CLOSURE)
    for old, new in changes:
        assert old in code
        code = [new if line == old else line for line in code]
    return in_the_map(*code, name="settings_page_dispatch_closure")


def test_the_closure():
    assert closure()
    assert not in_the_map(*CLOSURE)                                        # never under the other form's name
    assert not in_the_map("mov rbx, rdx", "call 0x2000", *TABLE, name="settings_page_dispatch_closure")


def test_a_closure_of_another_kind():
    for changes in (
            [("mov rdi, r8", "mov rdi, r9")],                                                  # the list in another argument
            [(LIST[3], "nop")], [(LIST[4], "mov r15, qword ptr [rdi + 0x28]")],                # four values, others
            [(LIST[0], "mov r14, qword ptr [rdi]"), (LIST[3], "mov rbx, qword ptr [rdi + 0x18]")],   # the state isn't the first
            [("mov esi, edx", "mov rdi, qword ptr [r8]")],                                     # the list is behind the third
            [("mov rax, qword ptr [r13 + 0x18]", "mov rax, qword ptr [r12 + 0x18]")],          # vtable and data the other way round
            [("mov rcx, qword ptr [r15]", "mov rcx, qword ptr [r14]")],                        # window and cx the other way round
            [("mov r9d, dword ptr [r15 + 0xc]", "nop")],
            [("call 0x3000", "mov r9, qword ptr [rbp + 0xb8]")]):                              # a fifth argument
        assert not closure(*changes), changes
    assert not in_the_map(*(x for x in CLOSURE if x not in TABLE), name="settings_page_dispatch_closure")


def test_a_borrowed_page_that_is_drawn_somewhere_else():
    for body, name in ((("mov rbx, rdx", *TABLE), "settings_page_dispatch"), (CLOSURE, "settings_page_dispatch_closure")):
        assert in_the_map(*body, name=name, empty=(1, 9, 21, 25))
        for page in STAFF:
            assert not in_the_map(*body, name=name, empty=(1, 2, page)), (name, page)
        assert not in_the_map(*body, name=name, empty=(1, *STAFF))


def test_no_category_with_the_staff_pages():
    keep = STAFF[:]
    try:
        STAFF[:] = [22, 23]
        assert not in_the_map("mov rbx, rdx", *TABLE)
    finally:
        STAFF[:] = keep


def test_a_page_drawn_somewhere_else_that_the_runtime_can_take_back():
    found = lambda img: 0x4000
    assert in_the_map(*CLOSURE, name="settings_page_dispatch_closure", empty=(1, 22), has_view=found)
    assert not in_the_map("mov rbx, rdx", *TABLE, empty=(1, 22), has_view=found)      # only the closure's hook does


if __name__ == "__main__":
    for k, v in list(globals().items()):
        if k.startswith("test_"):
            v()
    print("ok")
