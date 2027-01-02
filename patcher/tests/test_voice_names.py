"""phxpatch._voice_names (RoleColorEverywhere, runtime/ui/role_colors.cpp): what colours a voice user's
name, found by the theme colour it uses.

On code made up here in the shape of 2.0.101989's: that it is found, and what is refused. The real
builds are checked by test_build_scans.py. Run with `python -m pytest patcher/tests` or
`python patcher/tests/test_voice_names.py`.
"""
import os, struct, sys
from collections import namedtuple

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import phxpatch as P  # noqa: E402

I = namedtuple("I", "address mnemonic op_str")
ROW, LEAF, TEXT_COLOR, BG, OTHER = range(0x10000, 0x60000, 0x10000)
COLOURS = ["background-base-low", "channels-default", "text-default"]      # channels-default: +4
LOAD = "mov r8d, dword ptr [rax + 4]"


def leaf(to=TEXT_COLOR, load=LOAD):
    return ["push rdi", "mov rdi, r8", "mov rsi, rcx", "mov rax, qword ptr [r8]", "cmp byte ptr [rax], 0", "je 0x30030",
            "mov r8d, dword ptr [rax]", f"call {to:#x}", "jmp 0x30060", load, f"call {to:#x}", f"call {OTHER:#x}", "ret"]


def build():
    """{function: (size, code)}"""
    builder = ["mov edi, r8d", "mov rsi, rcx", "mov r8d, 0x88", f"call {OTHER:#x}", "ret"]
    return {
        ROW: (0x3000, ["push rbp", "sub rsp, 0x100", "lea rbp, [rsp + 0x80]", "mov qword ptr [rbp + 0x20], r8", "mov qword ptr [rbp + 0x28], r9",
                       "mov rax, qword ptr [rbp + 0xb0]", "mov rbx, qword ptr [rax + 0x48]", f"call {LEAF:#x}", "cmp dword ptr [rbp + 0x20], 1",
                       "jne 0x1000a", "mov rdi, qword ptr [rbp + 0x28]", "ret"]),
        LEAF: (0x9a, leaf()), TEXT_COLOR: (0x7e, builder), BG: (0x62, builder), OTHER: (0x20, ["ret"]),
    }


class Image:
    text_rva = 0

    def __init__(self, funcs, colours):
        self.funcs, self._theme_colours = funcs, colours
        # the bytes the search looks for: `mov r8d, dword ptr [rax + disp32]` where a function has one
        text = bytearray(0x60000)
        for f, (_, code) in funcs.items():
            for k, line in enumerate(code):
                for start, op in (("mov r8d, dword ptr [rax + ", b"\x44\x8b\x80"), ("mov edx, dword ptr [rax + ", b"\x8b\x90")):
                    if line.startswith(start):
                        text[f + 0x40 + 8 * k:f + 0x44 + len(op) + 8 * k] = op + struct.pack("<I", int(line.split("+ ")[1][:-1], 0))
        self._text_bytes = bytes(text)

    def func_of(self, rva):
        for f, (size, _) in self.funcs.items():
            if f <= rva < f + size:
                return f, f + size
        raise P.PatchError(f"no function covers {rva:#x}")

    def disasm(self, beg, end):
        return [I(beg + k, *line.partition(" ")[::2]) for k, line in enumerate(self.funcs[beg][1]) if beg + k < end]


def names(funcs, colours=COLOURS, args=9):
    img = Image(funcs, colours)
    sites = {}
    for f, (size, _) in funcs.items():
        for x in img.disasm(f, f + size):
            if x.mnemonic == "call":
                sites.setdefault(int(x.op_str, 16), []).append(x.address)
    saved = P._call_sites, P._stack_args
    P._call_sites = lambda img, f: sites.get(f, [])
    P._stack_args = lambda img, f: args if f == ROW else 4
    try:
        return P._voice_names(img)
    finally:
        P._call_sites, P._stack_args = saved


def refused(why, funcs, **kw):
    try:
        got = names(funcs, **kw)
    except P.PatchError as e:
        assert why in str(e), e
        return
    raise AssertionError(f"not refused: {got}")


def changed(f, old, new):
    funcs = build()
    code = "\n".join(funcs[f][1])
    assert old in code, old
    funcs[f] = funcs[f][0], code.replace(old, new).split("\n")
    return funcs


def test_found():
    assert names(build()) == {"row": ROW, "leaf": LEAF, "text_color": TEXT_COLOR, "in_place": False}


def test_the_colour_decides():
    # the same function with a background colour is not it, and neither is one that draws both in turn
    refused("expected 1, found 0", changed(LEAF, "[rax + 4]", "[rax + 0]"))
    # more colours in front of it move the entry, and the search with it
    more = ["a", "b"] + COLOURS
    assert names(changed(LEAF, "[rax + 4]", "[rax + 0xc]"), colours=more)["leaf"] == LEAF


def test_the_shape_role_colors_cpp_relies_on():
    refused("expected 1, found 0", changed(LEAF, "cmp byte ptr [rax], 0", "test rax, rax"))
    refused("expected 1, found 0", changed(LEAF, "mov rax, qword ptr [r8]", "mov rax, qword ptr [rdx]"))
    funcs = build()
    code = leaf()
    code[7] = f"call {BG:#x}"            # speaking and not speaking through two builders
    funcs[LEAF] = 0x9a, code
    refused("expected 1, found 0", funcs)
    refused("does not take (Div, Div, colour)", changed(TEXT_COLOR, "mov edi, r8d", "mov edi, edx"))
    refused("does not read a user's id", changed(ROW, "[rax + 0x48]", "[rax + 0x50]"))
    refused("does not read a user's id", changed(ROW, "[rbp + 0xb0]", "[rbp + 0xa8]"))


def test_the_rows_server():
    no = "does not take a server's id where role_colors.cpp does"
    refused(no, changed(ROW, "], r8", "], r10"))                                                  # the 3rd argument isn't kept
    refused(no, changed(ROW, "[rbp + 0x28], r9", "[rbp + 0x30], r9"))                             # the two aren't one value
    refused(no, changed(ROW, "cmp dword ptr [rbp + 0x20], 1", "test rax, rax"))                   # nobody asks whether there is one
    refused(no, changed(ROW, "mov rdi, qword ptr [rbp + 0x28]", "xor edi, edi"))


def test_other_calls_before_the_colour():
    # canary 2.0.102220: it copies the Div and asks for the theme first
    more = f"call {OTHER:#x}\nmov rcx, r14\ncall {BG:#x}\n{LOAD}\nmov rdx, rbx"
    funcs = changed(LEAF, LOAD, more)
    funcs[LEAF] = 0xc5, funcs[LEAF][1]
    assert names(funcs) == {"row": ROW, "leaf": LEAF, "text_color": TEXT_COLOR, "in_place": False}
    refused("expected 1, found 0", changed(LEAF, LOAD, f"{LOAD}\ncall {OTHER:#x}"))      # a call between the colour and its use
    refused("expected 1, found 0", changed(LEAF, LOAD, f"{LOAD}\nmov r8d, ecx"))         # another colour in the end
    refused("expected 1, found 0", changed(LEAF, "je 0x30030", f"je 0x30030\ncall {OTHER:#x}"))


def test_a_theme_without_the_colour():
    refused("no channels-default", build(), colours=["a", "b"])


def test_the_rows_arguments_fit_the_hook():
    assert names(build(), args=12)["row"] == ROW
    refused("takes 13 arguments, not up to 12", build(), args=13)
    refused("takes an unknown number of arguments", build(), args=None)


def test_one_row():
    refused("voice_user_row: the caller of voice_name_leaf: expected 1, found 2", changed(OTHER, "ret", f"call {LEAF:#x}"))


def test_the_pattern_is_not_asked():
    assert P.SCAN_ONLY <= set(P.NATIVE_FALLBACKS) and P.SCAN_ONLY <= set(P.PATTERNS)
    find = dict((n, fn) for n, fn, _ in P._native_symbols())["role_text_color"]
    img = Image(build(), COLOURS)
    img._voice_names = {"text_color": TEXT_COLOR, "in_place": False}
    assert find(img) == TEXT_COLOR


def in_place():
    """The code since canary 2.0.102307: leaf(Div*, env) and text_color(Div*, rgba)."""
    funcs = build()
    funcs[LEAF] = 0xaa, ["push rdi", "mov rsi, rdx", "mov rdi, rcx", "mov rax, qword ptr [rdx]", "cmp byte ptr [rax], 0", "je 0x30030",
                         "mov rax, qword ptr [rsi + 8]", "mov edx, dword ptr [rax]", "mov rcx, rdi", f"call {TEXT_COLOR:#x}", "jmp 0x30060",
                         "mov rcx, r14", f"call {OTHER:#x}", "mov edx, dword ptr [rax + 4]", "mov byte ptr [rbp - 0xa], 0", "mov rcx, rdi",
                         f"call {TEXT_COLOR:#x}", "ret"]
    funcs[TEXT_COLOR] = 0x40, ["push rsi", "mov rsi, rcx", "lea rcx, [rbp - 0x20]", f"call {OTHER:#x}", "nop ", "lea rdx, [rbp - 0x20]",
                               "mov rcx, rsi", f"call {BG:#x}", "nop ", "add rsp, 0x48", "ret"]
    return funcs


def in_place_but(f, old, new):
    funcs = in_place()
    code = "\n".join(funcs[f][1])
    assert old in code, old
    funcs[f] = funcs[f][0], code.replace(old, new).split("\n")
    return funcs


def test_changed_in_its_place():
    assert names(in_place()) == {"row": ROW, "leaf": LEAF, "text_color": TEXT_COLOR, "in_place": True}
    none = "expected 1, found 0"
    refused(none, in_place_but(LEAF, "[rax + 4]", "[rax + 0]"))                                    # another colour
    refused(none, in_place_but(LEAF, "cmp byte ptr [rax], 0", "test rax, rax"))
    refused(none, in_place_but(LEAF, "mov rax, qword ptr [rdx]", "mov rax, qword ptr [r8]"))       # the env is another argument
    refused(none, in_place_but(LEAF, "mov byte ptr [rbp - 0xa], 0", "mov edx, ecx"))               # another colour in the end
    refused(none, in_place_but(LEAF, "mov byte ptr [rbp - 0xa], 0", f"call {OTHER:#x}"))
    refused(none, in_place_but(LEAF, "mov rcx, rdi", "mov rcx, rbx"))                              # not the element it was given
    no = "does not take (Div, colour)"
    refused(no, in_place_but(TEXT_COLOR, "lea rcx, [rbp - 0x20]", "lea rcx, [rbp - 0x20]\nmov edx, r8d"))
    refused(no, in_place_but(TEXT_COLOR, "mov rcx, rsi", "mov rcx, rbx"))
    refused(no, in_place_but(TEXT_COLOR, "add rsp, 0x48", "xor eax, eax"))                         # it hands back something else
    refused("does not read a user's id", in_place_but(ROW, "[rax + 0x48]", "[rax + 0x50]"))


def in_the_map(args, funcs=build, names=P.SCAN_ONLY):
    """What symbols() puts in the map for the names, with anchor rules that would find the row."""
    img = Image(funcs(), COLOURS)
    img.is_elf, img.data, img.rva_to_off = False, bytes(0x60000), lambda rva: rva
    calls = {LEAF: [ROW + 5], TEXT_COLOR: [LEAF + 7, LEAF + 10]}
    put = {"SYMBOLS": [s for s in [*P._native_symbols(), *P.SYMBOLS] if s[0] in names], "LAYOUT_CHECKS": {},
           "file_key": lambda img: "discord.exe", "_anchor": lambda img, name: (ROW, None),
           "_call_sites": lambda img, f: calls.get(f, []), "_stack_args": lambda img, f: args if f == ROW else 4}
    saved = {k: getattr(P, k) for k in put}
    try:
        for k, v in put.items():
            setattr(P, k, v)
        out, errors = P.symbols(img)
    finally:
        for k, v in saved.items():
            setattr(P, k, v)
    return {n: s["rva"] for n, s in out.items()}, {n for n, _ in errors}


def test_the_anchor_rules_do_not_stand_in():
    assert in_the_map(12) == ({"voice_user_row": ROW, "voice_name_leaf": LEAF, "role_text_color": TEXT_COLOR}, set())
    assert in_the_map(13) == ({}, P.SCAN_ONLY)


def test_each_form_has_its_own_names():
    # an older Cinder has only the names of the form before: it then leaves these colours alone
    new = {"voice_name_leaf_in_place", "role_text_color_in_place"}
    assert in_the_map(12, names=P.SCAN_ONLY | new) == ({"voice_user_row": ROW, "voice_name_leaf": LEAF, "role_text_color": TEXT_COLOR}, set())
    assert in_the_map(12, in_place, P.SCAN_ONLY | new) == (
        {"voice_user_row": ROW, "voice_name_leaf_in_place": LEAF, "role_text_color_in_place": TEXT_COLOR}, set())


# --- the row without a leaf (_voice_row), in the shape of 2.0.102154's: one instruction is 1 byte here
LIST_ROW, KEY = 0x10000, 0x500000
THEME = ["background-base-low", "channels-default", "interactive-text-active"]     # +4 and +8
TEXTS = {"vu-row": KEY, "vu-name": KEY + 0x20, "voice-user-name": KEY + 0x27}


def list_row():
    code = ["push rbp", "sub rsp, 0x588", "lea rbp, [rsp + 0x80]", "movaps xmm6, xmm2", "mov rbx, rcx", "mov rcx, qword ptr [rcx + 0xe0]",
            "mov qword ptr [rbp + 0x480], rcx", "mov r14, qword ptr [rbx + 0xd8]", "mov qword ptr [rbp + 0x438], r14",
            "mov r8b, byte ptr [rbx + 0x10f]", "mov byte ptr [rbp + 0x4af], r8b", "lea rax, vu-row", "mov qword ptr [rbp + 0x460], rcx",
            f"call {OTHER:#x}", "mov rdx, qword ptr [rbp + 0x480]", "mov r8, qword ptr [rbp + 0x438]", f"call {OTHER:#x}",
            # the name on a nameplate
            "mov r9, qword ptr [rbp + 0x480]", "lea rdx, vu-name", f"call {OTHER:#x}", "cmp byte ptr [rbp + 0x4af], 0", "je <plain>",
            "mov rcx, r13", "test rsi, rsi", "je <add active>", "lea rcx, [r13 + 0x10]", "<add active>", "add rcx, 0x8", "jmp <load>",
            "<plain>", "lea rcx, [r13 + 0x70]", "add rcx, 0x4", "<load>", "mov edx, dword ptr [rcx]", "mov rcx, rax",
            f"call {TEXT_COLOR:#x}", "nop", "lea rdx, voice-user-name", f"call {OTHER:#x}",
            # the name without one
            "lea rdx, vu-name", "mov rcx, rax", "mov r9, qword ptr [rbp + 0x460]", f"call {OTHER:#x}", "mov edx, dword ptr [rbp + 0x3cc]",
            f"call {TEXT_COLOR:#x}", "nop", "lea rdx, voice-user-name", f"call {OTHER:#x}", "ret"]
    return code


class RowImage(Image):
    def __init__(self, code, text_color=None, theme=THEME):
        places, ins = {}, []
        for line in code:
            if line.startswith("<"):
                places[line] = LIST_ROW + len(ins)
            else:
                ins.append(line)
        self.sites = {at: [LIST_ROW + k for k, x in enumerate(ins) if x.endswith(", " + key)] for key, at in TEXTS.items()}
        for place, at in places.items():
            ins = [x.replace(place, f"{at:#x}") for x in ins]
        builder = text_color or in_place()[TEXT_COLOR][1]
        self.funcs = {LIST_ROW: (len(ins), ins), TEXT_COLOR: (0x40, builder), OTHER: (0x20, ["ret"])}
        self.ins, self._theme_colours = ins, theme

    def strings(self, text):
        return [TEXTS[text]] if self.sites[TEXTS[text]] else []

    def refs(self, at):
        return self.sites[at]


def found(code, args=5, **kw):
    img = RowImage(code, **kw)
    saved, P._stack_args = P._stack_args, lambda img, f: args
    try:
        return dict(P._voice_row(img)), img
    finally:
        P._stack_args = saved


def not_found(why, old="", new="", count=-1, kind=P.PatchError, **kw):
    text = "\n".join(list_row())
    assert old in text, old
    try:
        got, _ = found(text.replace(old, new, count).split("\n") if old else list_row(), **kw)
    except kind as e:
        assert why in str(e), e
        return
    raise AssertionError(f"not refused: {got}")


def test_the_list_row():
    got, img = found(list_row())
    calls = [k + 1 for k, x in enumerate(img.ins) if x == f"call {TEXT_COLOR:#x}"]
    assert got == {"row": LIST_ROW, "text_color": TEXT_COLOR, "user": 0xe0, "channel": 0xd8, "speaking": 0x10f, "name_1": calls[0], "name_2": calls[1]}
    # the fields where another build has them
    moved = "\n".join(list_row()).replace("0xe0]", "0xf0]").replace("0xd8]", "0xe8]").replace("0x10f]", "0x11f]").split("\n")
    got, _ = found(moved)
    assert (got["user"], got["channel"], got["speaking"]) == (0xf0, 0xe8, 0x11f)


def test_a_build_without_the_list_row():
    code = [x.replace("vu-row", "other") for x in list_row()]
    try:
        found(code)
    except P.Absent:
        return
    raise AssertionError("not absent")


def test_the_list_rows_shape():
    """Each thing role_colors.cpp relies on, changed: refused, so the map has no voice_row and its hooks stay off."""
    not_found("takes 6 arguments, not 5", args=6)
    not_found("takes an unknown number of arguments", args=None)
    not_found("scale as the 3rd argument", "movaps xmm6, xmm2", "nop")
    not_found("no id of the props", "[rcx + 0xe0]", "[rdx + 0xe0]")
    not_found("the id in the names' keys: expected 1, found 2", "mov r9, qword ptr [rbp + 0x460]", "mov r9, qword ptr [rbp + 0x438]")
    not_found("the id that goes with the user's: expected 1, found 0", "mov r8, qword ptr [rbp + 0x438]", "mov r8, rax")
    not_found("who speaks is not in the props", "byte ptr [rbx + 0x10f]", "byte ptr [r12 + 0x10f]")
    not_found("does not ask who speaks", "cmp byte ptr [rbp + 0x4af], 0", "test rax, rax")
    not_found("does not choose between the name's two colours", "add rcx, 0x4", "add rcx, 0xc")
    not_found("does not choose between the name's two colours", "add rcx, 0x8", "add rcx, 0xc")
    not_found("does not choose the colour", "je <plain>", "je <load>")
    not_found("does not choose the colour", "je <plain>", "je <add active>")
    not_found("does not hand on the colour it chose", "mov edx, dword ptr [rcx]", "mov edx, dword ptr [rax]")
    not_found("does not hand on the colour it chose", "mov rcx, rax\ncall 0x30000", "mov rdx, rax\ncall 0x30000")
    not_found("does not hand on the colour it chose", "jmp <load>", "jmp <plain>")
    not_found("colours a name [1, 0] times", "[rbp + 0x3cc]\ncall 0x30000", "[rbp + 0x3cc]\ncall 0x40000")
    not_found("does not draw the name in two places", "lea rdx, vu-name", "nop", 1)
    not_found("no rbp frame", "lea rbp, [rsp + 0x80]", "nop")
    not_found("the theme lacks the name's colours", theme=["a", "b"])


def test_the_list_rows_text_color():
    good = in_place()[TEXT_COLOR][1]
    no = "does not take (Div, colour)"
    for old, new in (("mov rcx, rsi", "mov rcx, rbx"), ("lea rcx, [rbp - 0x20]", "mov edx, r8d"), ("add rsp, 0x48", "xor eax, eax")):
        assert old in good
        not_found(no, text_color=[x.replace(old, new) for x in good])


if __name__ == "__main__":
    for k, v in list(globals().items()):
        if k.startswith("test_"):
            v()
    print("ok")
