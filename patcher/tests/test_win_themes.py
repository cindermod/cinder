"""phxpatch._win_themes (runtime/ui/themes.cpp): the theme functions of a Windows build, from what
ManaTheme's setters do.

On code made up here in the shape of 2.0.101989's: that they are found, and what is refused. The real
builds are checked by test_build_scans.py. Run with `python -m pytest patcher/tests` or
`python patcher/tests/test_win_themes.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import copy, os, sys
from collections import namedtuple

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import phxpatch as P  # noqa: E402

I = namedtuple("I", "address mnemonic op_str")
CURRENT, RESOLVE, REBUILD, REFRESH, BUILTIN, SET_GLOBAL, WINDOWS, REDRAW, PALETTE, OTHER = range(0x1000, 0xb000, 0x1000)
SETTERS = [0x20000, 0x30000, 0x40000, 0x50000]


def setter(ident=0xc24, table=0x60):
    return ["mov rsi, rcx", f"call {RESOLVE:#x}", "xor ecx, ecx", f"call {BUILTIN:#x}", "nop", "mov rdx, rax", f"add rax, {table:#x}",
            f"movzx ecx, byte ptr [rdx + {ident:#x}]", f"call {OTHER:#x}", "mov rcx, rsi", f"call {SET_GLOBAL:#x}", "mov rcx, rsi",
            f"call {REBUILD:#x}", "mov rcx, rsi", f"call {WINDOWS:#x}", "mov rcx, rsi", f"call {REDRAW:#x}", "ret"]


def build():
    """{function: (size, code)}, as one would find it."""
    return {
        CURRENT: (0x16f, ["push rsi", "mov rsi, rcx", f"call {OTHER:#x}", "ret"]),
        RESOLVE: (0x39b, ["mov rdi, rdx", "mov rsi, rcx", "mov rcx, qword ptr [rdx + 0x20]", f"call {PALETTE:#x}", "ret"]),
        REBUILD: (0x371, ["push rsi", "mov rsi, rcx", f"call {CURRENT:#x}", "mov r9, qword ptr [rax + 0x10]", "mov r10, qword ptr [rax + 0x18]", "ret"]),
        REFRESH: (0x9d, ["push rsi", "mov rsi, rcx", "mov rcx, qword ptr [rcx + 0x120]", f"call {OTHER:#x}", "ret"]),
        BUILTIN: (0x39, ["push rbx", "mov ebx, ecx", "movzx eax, bl", "imul rcx, rax, 0xc28", "lea rax, [rip + 0x1000]", "add rax, rcx", "ret"]),
        REDRAW: (0x19b, ["mov rsi, rcx", f"call {OTHER:#x}", "mov rcx, rsi", f"call {REFRESH:#x}", "ret"]),
        **{f: (0x100, ["ret"]) for f in (SET_GLOBAL, WINDOWS, PALETTE, OTHER)},
        **{f: (0x8e7, setter()) for f in SETTERS},
    }


class Image:
    def __init__(self, funcs):
        self.funcs = funcs

    def func_of(self, rva):
        for f, (size, _) in self.funcs.items():
            if f <= rva < f + size:
                return f, f + size
        raise P.PatchError(f"no function covers {rva:#x}")

    def disasm(self, beg, end):
        return [I(beg + k, *line.partition(" ")[::2]) for k, line in enumerate(self.funcs[beg][1])]


def themes(funcs, colours=752, redraws=(REDRAW,)):
    img = Image(funcs)
    sites = {}
    for f in funcs:
        for x in img.disasm(f, 0):
            if x.mnemonic == "call":
                sites.setdefault(int(x.op_str, 16), []).append(x.address)
    fakes = {"_location_funcs_any": lambda img, path: {PALETTE} if "palette" in path else {CURRENT, *SETTERS} & set(funcs),
             "funcs_referencing": lambda img, text: {(f, f + 1) for f in redraws},
             "_call_sites": lambda img, f: sites.get(f, []),
             "_theme_colour_count": lambda img: colours}
    saved = {n: getattr(P, n) for n in fakes}
    try:
        for n, f in fakes.items():
            setattr(P, n, f)
        return P._win_themes(img)
    finally:
        for n, f in saved.items():
            setattr(P, n, f)


def refused(why, funcs, **kw):
    try:
        got = themes(funcs, **kw)
    except P.PatchError as e:
        assert why in str(e), e
        return
    raise AssertionError(f"not refused: {got}")


def changed(f, old, new, every=False):
    funcs = copy.deepcopy(build())
    for t in (SETTERS if every else [f]):
        code = "\n".join(funcs[t][1])
        assert old in code, old
        funcs[t] = funcs[t][0], code.replace(old, new).split("\n")
    return funcs


def test_found():
    assert themes(build()) == {"theme_current": CURRENT, "theme_resolve": RESOLVE, "theme_rebuild_derived": REBUILD,
                               "app_refresh_windows": REFRESH, "theme_builtin": BUILTIN, "id": 0xc24}


def test_a_rebuild_that_copies_the_theme_elsewhere():
    # canary 2.0.102220: the theme goes to a function that copies it, and that one reads the handle
    reads = ["mov r11, qword ptr [rdx + 0x10]", "mov r10, qword ptr [rdx + 0x18]", "ret"]

    def funcs(given="mov rdx, rax", copy=reads):
        out = build()
        out[REBUILD] = 0x24c, ["push rsi", "mov rsi, rcx", f"call {CURRENT:#x}", "lea rcx, [rbp - 0x60]", given, f"call {OTHER:#x}", "ret"]
        out[OTHER] = 0x100, copy
        return out
    assert themes(funcs())["theme_rebuild_derived"] == REBUILD
    refused("live colour table's handle", funcs(given="mov rdx, rsi"))
    refused("live colour table's handle", funcs(copy=reads[1:]))


def test_a_themedef_with_more_colours():
    # 2.0.102086: 12 colours more, and everything behind the table 0x30 bytes on
    funcs = changed(BUILTIN, "0xc28", "0xc58")
    for f in SETTERS:
        funcs[f] = 0x91e, setter(ident=0xc54)
    assert themes(funcs, colours=764)["id"] == 0xc54
    refused("the id at 0xc24", changed(BUILTIN, "0xc28", "0xc58"), colours=764)      # the id inside the table


def test_smaller_setters():
    # canary 2.0.102220: 0x7e0 bytes. One of any size that isn't like the others still counts
    funcs = build()
    for f in SETTERS:
        funcs[f] = 0x7e0, setter()
    assert themes(funcs)["theme_current"] == CURRENT
    funcs[SETTERS[0]] = 0x400, ["ret"]
    refused("themes:", funcs)


def test_the_setters_have_to_agree():
    refused("do not end alike", changed(SETTERS[1], f"call {WINDOWS:#x}", "nop"))
    refused("theme_builtin: expected one default theme", changed(SETTERS[2], "0xc24", "0xc20"))
    refused("theme_builtin: expected one default theme", changed(SETTERS[2], "xor ecx, ecx", "mov ecx, 1"))
    funcs = build()
    del funcs[SETTERS[3]]
    refused("at least 4 theme setters", funcs)


def test_each_function_as_it_is_called():
    refused("does not begin with theme_current(app)", changed(REBUILD, "mov rsi, rcx", "mov rcx, rdx"))
    refused("does not begin with theme_current(app)", changed(REBUILD, f"call {CURRENT:#x}", f"call {OTHER:#x}"))
    refused("live colour table's handle", changed(REBUILD, "[rax + 0x18]", "[rax + 0x20]"))
    refused("does not take (out, theme)", changed(RESOLVE, "mov rsi, rcx", "mov rsi, r8"))
    refused("app_refresh_windows: 0x4000 does not take (app)", changed(REFRESH, "push rsi", "mov rdi, rdx"))
    refused("does not take a u8 id", changed(BUILTIN, "movzx eax, bl", "mov eax, ebx"))
    refused("theme_current: 0x1000 does not take (app)", changed(CURRENT, "push rsi", "mov rdi, rdx"))


def test_the_table_where_the_runtime_writes():
    refused("colours at 0x68", changed(None, "add rax, 0x60", "add rax, 0x68", every=True))
    refused("the id at 0xc24", build(), colours=760)
    refused("the app-wide redraw", build(), redraws=())


def test_a_pattern_cannot_point_elsewhere():
    img = Image(build())
    img._win_themes = {"theme_resolve": RESOLVE}
    P.LAYOUT_CHECKS["theme_resolve"](img, RESOLVE)
    try:
        P.LAYOUT_CHECKS["theme_resolve"](img, OTHER)
    except P.PatchError as e:
        assert "not the one the theme setters use" in str(e)
    else:
        raise AssertionError("another function was taken")


def test_arguments_read():
    reads = lambda *code: P._reads_args([I(0, *c.partition(" ")[::2]) for c in code])
    assert reads("mov rsi, rcx", "mov edx, 5", "mov rax, rdx", "call 0x10") == {"rcx"}
    assert reads("movups xmm0, xmmword ptr [r8 + 0x10]", "mov bl, r9b", "ret") == {"r8", "r9"}
    assert reads("xor ecx, ecx", "mov qword ptr [rsp + 0x20], rdx", "jne 0x20", "mov rax, r8") == {"rdx"}


if __name__ == "__main__":
    for k, v in list(globals().items()):
        if k.startswith("test_"):
            v()
    print("ok")
