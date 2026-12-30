"""phxpatch.sym_ui_app_notify and sym_member_list_item (runtime/ui/modal.cpp, runtime/ui/member_row.cpp): how the
member list is drawn anew when a plugin changes. On code made up here in the shape of 2.0.102170's. Run with
`python -m pytest patcher/tests` or `python patcher/tests/test_win_notify.py`.
"""
import os, sys
from collections import namedtuple

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import phxpatch as P  # noqa: E402

I = namedtuple("I", "address mnemonic op_str")
CLOSURE, SETTER, NOTIFY, GET, OTHER, ROW, WRAP, ITEM = range(0x10000, 0x90000, 0x10000)


def code():
    return {
        CLOSURE: [f"call {SETTER:#x}", "ret"], SETTER: [f"call {GET:#x}", f"call {NOTIFY:#x}", f"call {OTHER:#x}", "ret"],
        NOTIFY: ["mov rdi, rcx", "mov dword ptr [rbp + 0x60], edx", "mov dword ptr [rbp + 0x64], r8d", "lea rbx, [rcx + 0x5a0]", "call 0x99", "ret"],
        GET: ["mov edi, r8d", "mov esi, edx", "ret"],
        OTHER: ["mov dword ptr [rbp + 0x60], edx", "call 0x99", "mov dword ptr [rbp + 0x64], r8d", "ret"],
        ROW: ["ret"], WRAP: [f"call {ROW:#x}", "ret"],
        ITEM: ["mov r12, rcx", "mov rax, qword ptr [rcx]", "lea rbx, [r9 + 0x28]", "mov edx, dword ptr [rax]", "mov r8d, dword ptr [rax + 4]",
               "mov rcx, rbx", f"call {GET:#x}", "mov rax, qword ptr [r12 + 8]", "mov edx, dword ptr [rax]", "mov r8d, dword ptr [rax + 4]",
               "mov rcx, rbx", f"call {GET:#x}", f"call {WRAP:#x}", "ret"],
    }


class Image:
    def __init__(self, funcs):
        self.funcs = funcs

    def func_of(self, rva):
        if rva & ~0xffff not in self.funcs:
            raise P.PatchError(f"no function covers {rva:#x}")
        return rva & ~0xffff, (rva & ~0xffff) + 0x1000

    def disasm(self, beg, end):
        return [I(beg + k, *line.partition(" ")[::2]) for k, line in enumerate(self.funcs[beg])]


def find(finder, funcs, callers=2000, args=4, guild=True):
    names = {"ui_field_set_value_call": CLOSURE, "ui_entity_map_get": GET}
    fakes = {"_symbol_any": lambda img, n: names[n], "_call_sites": lambda img, f: range(callers), "_stack_args": lambda img, f: args,
             "_member_rows": lambda img: {"b": ROW}, "_puts_guild_id": lambda img, f, row: guild and f == ITEM,
             "_callers": lambda img, t: {f for f in funcs if f"call {t:#x}" in funcs[f]}}
    old = {n: getattr(P, n) for n in fakes}
    vars(P).update(fakes)
    try:
        return finder(Image(funcs))
    except P.PatchError as e:
        return str(e)
    finally:
        vars(P).update(old)


def changed(f, old, new):
    c = code()
    assert old in c[f]
    c[f] = [new if x == old else x for x in c[f]]
    return c


def test_notify():
    assert find(P.sym_ui_app_notify, code()) == NOTIFY
    # canary 2.0.102244: the app through a copy of rcx
    assert find(P.sym_ui_app_notify, changed(NOTIFY, "lea rbx, [rcx + 0x5a0]", "lea rcx, [rdi + 0x588]")) == NOTIFY
    assert "expected 1, found 0" in find(P.sym_ui_app_notify, code(), callers=900)
    # the halves of the id apart, or no map of the app's
    assert "found 0" in find(P.sym_ui_app_notify, changed(NOTIFY, "mov dword ptr [rbp + 0x64], r8d", "mov dword ptr [rbp + 0x68], r8d"))
    assert "found 0" in find(P.sym_ui_app_notify, changed(NOTIFY, "lea rbx, [rcx + 0x5a0]", "lea rbx, [rdx + 0x5a0]"))


def test_member_list_item():
    assert find(P.sym_member_list_item, code()) == ITEM
    assert "found 0" in find(P.sym_member_list_item, code(), args=5)
    assert "found 0" in find(P.sym_member_list_item, code(), guild=False)
    # the second entity is not the one next to the first
    assert "found 0" in find(P.sym_member_list_item, changed(ITEM, "mov rax, qword ptr [r12 + 8]", "mov rax, qword ptr [r12 + 0x10]"))
    assert "found 0" in find(P.sym_member_list_item, changed(ITEM, "mov rax, qword ptr [r12 + 8]", "mov rax, qword ptr [r13 + 8]"))


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
