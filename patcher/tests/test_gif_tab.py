"""phxpatch._gif_tab (BetterGifPicker on the expression picker's GIF tab, 2.0.101989 on;
runtime/plugins/betterGifPicker/native.cpp).

On code made up here: GifTab::new (an rbp frame, `mov rbx, rcx`, `mov r12, r9` (cx), the view
started at 0xff with `mov word ptr [rbx + V - 1], 0xff01`, `call load_favorites` with a None query
and cx, the tab copied out to rbx and returned), the Favorites tile's message (`mov al, 1;
mov byte ptr [r14 + V], al; ...; the query {0, 1, 0}; mov byte ptr [rdx + 0x18], al; mov rcx, r14;
call load_favorites`)
and an untracked load, and what it refuses. On 2.0.101989 when it is on this machine (_ref,
CINDER_TEST_PHOENIX or PHX_EXE_101989): the functions read by hand; 2.0.101321
and 2.0.101652 have no GifTab (skipped, saying so, without them).
Run with `python -m pytest patcher/tests` or `python patcher/tests/test_gif_tab.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, struct, sys

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
from capstone import Cs, CS_ARCH_X86, CS_MODE_64  # noqa: E402
import phxpatch as P  # noqa: E402

NEW, HANDLER, OTHER, HANDLER2, LOAD, MEMCPY = 0x1000, 0x2000, 0x3000, 0x4000, 0x8000, 0x9000


def call(at, target):
    return b"\xe8" + struct.pack("<i", target - (at + 5))


def new(view=0x480, start=0xff01, loads=True, keep=True, size=0x488, returns=True, arg=None, rewrite=False,
        cx=True, none=True, keep_reg="rbx", probe=None, sixth=None):
    """push rbp; push rbx; sub rsp, 0x100; lea rbp, [rsp + 0x80]; mov rbx, rcx; mov r12, r9;
    mov word ptr [rbx + view - 1], start; [mov rax, [rbp + arg]]; lea rdx, [rbp - 0x20];
    mov qword ptr [rdx], -1; mov r8, r12; call LOAD;
    [mov rbx, rax]; lea rdx, [rbp - 0x40]; mov r8d, size; mov rcx, rbx; call MEMCPY;
    mov rax, rbx; pop rbx; pop rbp; ret. A 7th argument is at rbp + 0xc8.
    sixth: r12 is loaded from [rbp + sixth] instead (argument 6 is at 0xc0).
    probe: a frame of that size, made with `mov eax, probe; call MEMCPY; sub rsp, rax` instead."""
    code = bytearray(bytes.fromhex("55" "53" "4881ec00010000" "488dac2480000000"))
    if probe is not None:
        code = bytearray(bytes.fromhex("55" "53") + b"\xb8" + struct.pack("<i", probe))
        code += call(NEW + len(code), MEMCPY) + bytes.fromhex("4829c4" "488dac2480000000")
    code += bytes.fromhex({"rbx": "4889cb", "rsi": "4889ce"}[keep_reg]) if keep else bytes.fromhex("4889c3")   # mov rbx, rcx / rax
    code += bytes.fromhex("4d89cc") if sixth is None else bytes.fromhex("4c8ba5") + struct.pack("<i", sixth)   # mov r12, r9 / [rbp + sixth]
    code += bytes.fromhex("66c783") + struct.pack("<iH", view - 1, start)
    if arg is not None:
        code += bytes.fromhex("488b85") + struct.pack("<i", arg)
    code += bytes.fromhex("488d55e0") + bytes.fromhex("48c702ffffffff" if none else "48c70200000000")
    code += bytes.fromhex("4d89e0" if cx else "4531c0")   # mov r8, r12 / xor r8d, r8d
    code += call(NEW + len(code), LOAD) if loads else bytes.fromhex("9090909090")
    if rewrite:
        code += bytes.fromhex("4889c3")
    code += bytes.fromhex("488d55c0") + bytes.fromhex("41b8") + struct.pack("<i", size)
    code += bytes.fromhex("4889d9")
    code += call(NEW + len(code), MEMCPY)
    code += bytes.fromhex("4889d8") if returns else bytes.fromhex("31c0")
    return bytes(code + bytes.fromhex("5b5dc3"))


def handler(base, view=0x480, al=1, track=True, query=True, self_reg="r14"):
    """mov al, al; mov byte ptr [r14 + view], al; xor ecx, ecx; lea rdx, [rbp + 0x30];
    mov qword ptr [rdx], rcx; mov qword ptr [rdx + 8], 1; mov qword ptr [rdx + 0x10], rcx;
    mov byte ptr [rdx + 0x18], al; mov rcx, self_reg; call LOAD; ret."""
    code = bytearray(b"\xb0" + bytes([al]))
    code += bytes.fromhex("418886") + struct.pack("<i", view)
    code += bytes.fromhex("31c9" "488d5530" "48890a" "48894a10")
    code += bytes.fromhex("48c7420801000000" if query else "48c7420802000000")
    if track:
        code += bytes.fromhex("884218")
    code += bytes.fromhex({"r14": "4c89f1", "rbx": "4889d9"}[self_reg])
    code += call(base + len(code), LOAD)
    return bytes(code + b"\xc3")


def other():
    code = bytearray(bytes.fromhex("4889f9"))
    code += call(OTHER + len(code), LOAD)
    return bytes(code + b"\xc3")


class FakeImage:
    def __init__(self, code):
        self.code = code
        self.cs = Cs(CS_ARCH_X86, CS_MODE_64)

    def func_of(self, rva):
        for base, c in self.code.items():
            if base <= rva < base + len(c):
                return base, base + len(c)
        raise P.PatchError(f"no function at {rva:#x}")

    def disasm(self, beg, end):
        base, stop = self.func_of(beg)
        c = self.code[base]
        return list(self.cs.disasm(c[beg - base:min(end, stop) - base], beg))

    def calls(self, target):
        out = []
        for base, c in self.code.items():
            for x in self.cs.disasm(c, base):
                if x.mnemonic == "call" and x.op_str == hex(target):
                    out.append(x.address)
        return out


def _find(code):
    code = {LOAD: b"\xc3", MEMCPY: b"\xc3", **code}
    saved = P._gif_tab_methods, P._call_sites
    P._gif_tab_methods = lambda img, task: {LOAD if task == "load_favorites" else NEW}
    P._call_sites = lambda img, target: img.calls(target)
    try:
        return P._gif_tab(FakeImage(code))
    finally:
        P._gif_tab_methods, P._call_sites = saved


def _refused(code):
    try:
        _find(code)
    except P.Refused as e:
        return str(e)
    return None


def good(**kw):
    return {NEW: new(), HANDLER: handler(HANDLER, **kw), OTHER: other()}


def test_found():
    assert _find(good()) == {"new": NEW, "view_store": HANDLER + 2, "view": 0x480, "load": LOAD, "cx": 4}
    assert _find({**good(view=0x4a0), NEW: new(view=0x4a0, size=0x4a8)})["view"] == 0x4a0


def test_the_context_as_argument_6():
    assert _find({**good(), NEW: new(sixth=0xc0)})["cx"] == 6
    assert "cx not kept" in (_refused({**good(), NEW: new(sixth=0xb8)}) or "")      # argument 5
    saved = P._gif_tab
    try:
        for cx, other in ((4, 6), (6, 4)):
            P._gif_tab = lambda img: {"new": NEW, "cx": cx}
            assert P._gif_tab_new(None, cx) == NEW
            try:
                P._gif_tab_new(None, other)
            except P.Absent:
                continue
            raise AssertionError(f"{other} was taken for {cx}")
    finally:
        P._gif_tab = saved


def test_a_frame_over_a_page():
    # 2.0.102180: 0x12f8 bytes; its 7th argument is at rbp + 0x38 + 0x12f8 + 0x10 - 0x80
    assert _find({**good(), NEW: new(probe=0x12f8)})["new"] == NEW
    assert _find({**good(), NEW: new(probe=0x12f8, arg=0x12b8, size=0x481)})["new"] == NEW
    assert "7th argument" in _refused({**good(), NEW: new(probe=0x12f8, arg=0x12c0)})
    assert "stack frame is not readable" in _refused({**good(), NEW: new(probe=0x100)})


def test_refusals():
    assert "does not load" in _refused({**good(), NEW: new(loads=False)})
    assert "0 favourites tile loads" in _refused(good(track=False))
    assert "0 favourites tile loads" in _refused(good(al=2))
    assert "2 favourites tile loads" in _refused({**good(), HANDLER2: handler(HANDLER2)})
    assert "empty query" in _refused(good(query=False))
    assert "not on the tab it sets" in _refused(good(self_reg="rbx"))
    assert "view offset" in _refused({**good(view=0x50), NEW: new(view=0x50)})
    assert "start the view at 0xff" in _refused({**good(), NEW: new(start=0x0001)})
    assert "start the view at 0xff" in _refused({**good(), NEW: new(view=0x4a0)})
    assert "keep its first argument" in _refused({**good(), NEW: new(keep=False)})
    assert "writes rbx again" in _refused({**good(), NEW: new(rewrite=True)})
    assert "copy the tab out" in _refused({**good(), NEW: new(size=0x480)})
    assert "return its first argument" in _refused({**good(), NEW: new(returns=False)})
    assert "7th argument" in _refused({**good(), NEW: new(arg=0xc8)})
    assert "keep its first argument" in _refused({**good(), NEW: new(keep_reg="rsi")})   # rep movs writes rsi/rdi
    assert "not (None, cx)" in _refused({**good(), NEW: new(cx=False)})
    assert "not (None, cx)" in _refused({**good(), NEW: new(none=False)})
    assert _find({**good(), NEW: new(arg=0xc0, size=0x481)})["new"] == NEW   # a 6th is passed on


# Read by hand: new, the tile's store, the view's offset.
REF = os.path.join(os.path.dirname(PATCHER), "_ref")
BUILDS = {
    "101321": (os.path.join(REF, "phoenix-2.0.101321", "Discord.exe"), None),
    "101652": (os.path.join(REF, "phoenix-2.0.101652", "Discord.exe"), None),
    "101989": (os.path.join(REF, "phoenix-2.0.101989", "Discord.exe"),
               {"new": 0x11fe47f1, "view_store": 0x1201811a, "view": 0x480, "load": 0x11fe2fc0, "cx": 4}),
}


def _named():
    """CINDER_TEST_PHOENIX (build=path pairs, as test_build_scans.py reads it)."""
    out = {}
    for item in os.environ.get("CINDER_TEST_PHOENIX", "").split(os.pathsep):
        build, _, path = item.partition("=")
        if path:
            out[build.strip()] = path.strip()
    return out


def test_real_builds():
    named = _named()
    for build, (default, want) in BUILDS.items():
        exe = os.environ.get(f"PHX_EXE_{build}") or named.get(build) or default
        if not os.path.isfile(exe):
            print(f"skip  {build}: no {exe}")
            continue
        img = P.Image(exe)
        if want is None:
            try:
                got = P._gif_tab(img)
            except P.PatchError as e:
                assert "no GifTab" in str(e), (build, e)
                continue
            raise AssertionError(f"{build}: found a GifTab {got}")
        assert P._gif_tab(img) == want, build
        # the runtime reads the view from the store's bytes: 41 88 86 <disp32> (r14, al)
        raw = bytes(img.data[img.rva_to_off(want["view_store"]):img.rva_to_off(want["view_store"]) + 7])
        assert raw[:3] == b"\x41\x88\x86" and struct.unpack("<i", raw[3:7])[0] == want["view"], build


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print(f"ok    {name}")
