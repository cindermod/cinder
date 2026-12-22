"""phxpatch._gif_picker (BetterGifPicker, runtime/plugins/betterGifPicker/native.cpp).

On code made up here: GifPicker::new (an rbp frame reading its 5th argument, then
`xor r8d, r8d; call load_favorites`), the Favorites tile's handler (`mov byte ptr [rdi + V], 4;
mov al, 1; mov byte ptr [rdi + V + 1], al; mov r8b, 1; call load_favorites`) and another
caller, and what it refuses. On the Discord builds, when they are on this machine
(_ref/phoenix-2.0.<build>, CINDER_TEST_PHOENIX as test_build_scans.py
reads it, or PHX_EXE_<build>): that it finds the functions
and view store read by hand on each (skipped, saying so, without them).
Run with `python -m pytest patcher/tests` or `python patcher/tests/test_gif_picker.py`.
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


def new(loads=True, arg=0xb8, keep=True, size=0x4e0, returns=True):
    """push rbp; push rbx; sub rsp, 0x100; lea rbp, [rsp + 0x80]; mov [rbp + 0x10], rcx;
    mov rax, [rbp + arg]; xor r8d, r8d; call LOAD; then the picker copied out to the first
    argument: lea rdx, [rbp - 0x40]; mov r8d, size; mov rsi, [rbp + 0x10]; mov rcx, rsi;
    call MEMCPY; mov rax, rsi; ret. The 5th argument is at rbp + 0xb8, a 6th at 0xc0."""
    code = bytearray(bytes.fromhex("55" "53" "4881ec00010000" "488dac2480000000"))
    code += bytes.fromhex("48894d10") if keep else bytes.fromhex("48894510")   # [rbp+0x10] = rcx / rax
    code += bytes.fromhex("488b85") + struct.pack("<i", arg)
    code += bytes.fromhex("4531c0")
    code += call(NEW + len(code), LOAD) if loads else bytes.fromhex("9090909090")
    code += bytes.fromhex("488d55c0") + bytes.fromhex("41b8") + struct.pack("<i", size)
    code += bytes.fromhex("488b7510" "4889f1")
    code += call(NEW + len(code), MEMCPY)
    code += bytes.fromhex("4889f0") if returns else bytes.fromhex("31c0")   # mov rax, rsi / xor eax, eax
    return bytes(code + b"\xc3")


def handler(base, view=0x4d7, store=True, sub=1, track=True, self_reg="rdi"):
    """mov byte ptr [rdi + view], 4; mov al, sub; mov byte ptr [rdi + view + 1], al;
    mov r8b, track; mov rcx, self_reg; call LOAD; ret."""
    code = bytearray()
    if store:
        code += bytes.fromhex("c687") + struct.pack("<i", view) + b"\x04"
    code += b"\xb0" + bytes([sub])
    code += bytes.fromhex("8887") + struct.pack("<i", view + 1)
    code += bytes.fromhex("41b0") + bytes([1 if track else 0])
    code += bytes.fromhex({"rdi": "4889f9", "rbx": "4889d9"}[self_reg])
    code += call(base + len(code), LOAD)
    return bytes(code + b"\xc3")


def other():
    code = bytearray(bytes.fromhex("4531c0"))
    code += call(OTHER + len(code), LOAD)
    return bytes(code + b"\xc3")


class FakeImage:
    def __init__(self, code):
        self.code = code   # {base: bytes}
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
    saved = P._gif_task_callers, P._call_sites
    P._gif_task_callers = lambda img, task: [(0, LOAD if task == "load_favorites" else NEW)]
    P._call_sites = lambda img, target: img.calls(target)
    try:
        return P._gif_picker(FakeImage(code))
    finally:
        P._gif_task_callers, P._call_sites = saved


def _refused(code):
    try:
        _find(code)
    except P.Refused as e:
        return str(e)
    return None


def good(**kw):
    return {NEW: new(), HANDLER: handler(HANDLER, **kw), OTHER: other()}


def test_found():
    assert _find(good()) == {"new": NEW, "view_store": HANDLER, "view": 0x4d7}
    assert _find(good(view=0x48e))["view"] == 0x48e


def test_refusals():
    assert "does not load" in _refused({**good(), NEW: new(loads=False)})
    assert "6th argument" in _refused({**good(), NEW: new(arg=0xc0)})
    assert "sets no view" in _refused(good(store=False))
    assert "not followed by 1" in _refused(good(sub=2))
    assert "0 favourites" in _refused(good(track=False))
    assert "2 favourites" in _refused({**good(), HANDLER2: handler(HANDLER2)})
    assert "view offset" in _refused(good(view=0x50))
    assert "not on the picker it sets" in _refused(good(self_reg="rbx"))
    assert "does not keep its first argument" in _refused({**good(), NEW: new(keep=False)})
    assert "does not return its first argument" in _refused({**good(), NEW: new(returns=False)})
    assert "less than the view" in _refused({**good(), NEW: new(size=0x4d8)})
    assert _find({**good(), NEW: new(size=0x4d9)})["new"] == NEW


# Read by hand on each build (new, the Favorites tile's view store, the view's offset).
REF = os.path.join(os.path.dirname(PATCHER), "_ref")
BUILDS = {
    "101321": (os.path.join(REF, "phoenix-2.0.101321", "Discord.exe"), 0x365d0ab, 0x365fd37, 0x48e),
    "101652": (os.path.join(REF, "phoenix-2.0.101652", "Discord.exe"), 0x3867213, 0x386a787, 0x48e),
    "101989": (os.path.join(REF, "phoenix-2.0.101989", "Discord.exe"), 0x2f2e4f7, 0x2f31a1b, 0x4d7),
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
    for build, (default, new_fn, store, view) in BUILDS.items():
        exe = os.environ.get(f"PHX_EXE_{build}") or named.get(build) or default
        if not os.path.isfile(exe):
            print(f"skip  {build}: no {exe}")
            continue
        img = P.Image(exe)
        assert P._gif_picker(img) == {"new": new_fn, "view_store": store, "view": view}, build
        # the runtime reads the view from the store's bytes: C6 87 <disp32> 04
        raw = bytes(img.data[img.rva_to_off(store):img.rva_to_off(store) + 7])
        assert raw[:2] == b"\xc6\x87" and raw[6] == 4 and struct.unpack("<i", raw[2:6])[0] == view, build


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print(f"ok    {name}")
