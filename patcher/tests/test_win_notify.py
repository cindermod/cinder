"""phxpatch.sym_ui_app_notify, sym_member_list_view and sym_member_list_rows (runtime/ui/modal.cpp, runtime/ui/member_row.cpp): how the
member list is drawn anew when a plugin changes. On code made up here in the shape of 2.0.102170's. Run with
`python -m pytest patcher/tests` or `python patcher/tests/test_win_notify.py`.
"""
import os, sys
from collections import namedtuple

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import phxpatch as P  # noqa: E402

I = namedtuple("I", "address mnemonic op_str")
CLOSURE, SETTER, NOTIFY, GET, OTHER = range(0x10000, 0x60000, 0x10000)


def code():
    return {
        CLOSURE: [f"call {SETTER:#x}", "ret"], SETTER: [f"call {GET:#x}", f"call {NOTIFY:#x}", f"call {OTHER:#x}", "ret"],
        NOTIFY: ["mov rdi, rcx", "mov dword ptr [rbp + 0x60], edx", "mov dword ptr [rbp + 0x64], r8d", "lea rbx, [rcx + 0x5a0]", "call 0x99", "ret"],
        GET: ["mov edi, r8d", "mov esi, edx", "ret"],
        OTHER: ["mov dword ptr [rbp + 0x60], edx", "call 0x99", "mov dword ptr [rbp + 0x64], r8d", "ret"],
    }


class Image:
    text_rva = 0

    def __init__(self, funcs):
        self.funcs = funcs

    def func_of(self, rva):
        if rva & ~0xffff not in self.funcs:
            raise P.PatchError(f"no function covers {rva:#x}")
        return rva & ~0xffff, (rva & ~0xffff) + 0x1000

    def disasm(self, beg, end):
        return [I(beg + k, *line.partition(" ")[::2]) for k, line in enumerate(self.funcs[beg])]


def find(finder, funcs, callers=2000):
    names = {"ui_field_set_value_call": CLOSURE, "ui_entity_map_get": GET}
    fakes = {"_symbol_any": lambda img, n: names[n], "_call_sites": lambda img, f: range(callers),
             "_callers": lambda img, t: {f for f in funcs if f"call {t:#x}" in funcs[f]}}
    old = {n: getattr(P, n) for n in fakes}
    for n, fake in fakes.items():
        setattr(P, n, fake)
    try:
        return finder(Image(funcs))
    except P.PatchError as e:
        return str(e)
    finally:
        for n, real in old.items():
            setattr(P, n, real)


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


# mov rdx, [rax + 0x10]; mov rax, [rax + 0x30]; dec rdx; and rdx, -0x10
DYN = bytes.fromhex("488b5010488b403048ffca4883e2f0")
VIEW = ["mov rsi, rdx", "mov r13, rcx", "mov rcx, qword ptr [rcx + 0x600]", "mov rax, qword ptr [r13 + 0x608]", "mov rdx, qword ptr [rax + 0x10]",
        "mov rax, qword ptr [rax + 0x30]", "mov rdx, qword ptr [rsi]", "call 0x99", "mov rcx, qword ptr [r13 + 0x600]",
        "mov rax, qword ptr [r13 + 0x608]", "mov rax, qword ptr [rax + 0x18]", "call 0x99", "ret"]


def find_view(*views):
    img = Image({0x10000 * (k + 1): v for k, v in enumerate(views)})
    img.text_rva = 0x10000
    text = b"".join(DYN.ljust(0x10000, b"\xcc") for _ in views)
    old, P._text_bytes = P._text_bytes, lambda _: text
    try:
        return P.sym_member_list_view(img)
    except P.PatchError as e:
        return str(e)
    finally:
        P._text_bytes = old


def test_member_list_view():
    def but(old, new):
        assert old in VIEW
        return [new if x == old else x for x in VIEW]
    other = [x for x in VIEW if "0x18]" not in x]   # one call only, as in many other functions
    assert find_view(other, VIEW) == 0x20000
    assert "found 0" in find_view(other)
    assert "found 2" in find_view(VIEW, VIEW)
    assert "found 0" in find_view(but("mov rax, qword ptr [r13 + 0x608]", "mov rax, qword ptr [r13 + 0x610]"))   # not one Rc<dyn>
    assert "found 0" in find_view(but("mov rdx, qword ptr [rsi]", "mov rdx, qword ptr [rdi]"))   # not the Context's App


# The list's maker as the list's view calls it, and canary 2.0.102310's other use of the same text.
TEXT, MAKER, IDS = 0x9000, 0x20000, 0x30000
MAKES = ["lea rdx, [rip + 0x99]", "lea rcx, [rbp + 0x690]", "mov r8d, 0x10", "mov r9, rdi", f"call {MAKER:#x}", "ret"]
COPIES = ["mov rdi, r9", "mov rsi, rcx", "lea rcx, [rbp + 8]", "call 0x99", "mov r8, rax", "ret"]


class RowsImage(Image):
    def strings(self, text):
        return [TEXT] if text == "member-list-rows" else []

    def refs(self, at):
        return [0x10000, 0x40000] if at == TEXT else []


def find_rows(calls=MAKES, maker=COPIES, sites=1, args=5):
    img = RowsImage({0x10000: calls, 0x40000: [*MAKES[:4], f"call {IDS:#x}"], MAKER: maker, IDS: COPIES})
    fakes = {"_call_sites": lambda img, f: range(sites if f == MAKER else 2443), "_stack_args": lambda img, f: args if f == MAKER else 4}
    old = {n: getattr(P, n) for n in fakes}
    for n, fake in fakes.items():
        setattr(P, n, fake)
    try:
        return P.sym_member_list_rows(img)
    except P.PatchError as e:
        return str(e)
    finally:
        for n, real in old.items():
            setattr(P, n, real)


def test_member_list_rows():
    assert find_rows() == MAKER
    assert "found 0" in find_rows(sites=2)   # another list's as well
    assert "found 0" in find_rows(args=6)
    assert "found 0" in find_rows([x.replace("0x10", "0x11") for x in MAKES])   # a longer text that begins like it
    assert "found 0" in find_rows([x.replace("lea rdx", "lea rcx") for x in MAKES])
    assert "found 0" in find_rows(maker=["mov rdx, r9", *COPIES])   # the key goes nowhere


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
