"""phxpatch._typing_dots (NoTypingAnimation, runtime/plugins/noTypingAnimation/native.cpp).

On code made up here: the gate it looks for in the typing dots' render (props kept from rdx,
`sete al; and al, [props]; cmp al, 1; jne`, then the call whose `test al, al; je` decides) and what
it refuses. On the Discord builds, when they are on this machine (_ref/phoenix-2.0.<build>, the
installed 101989, or PHX_EXE_<build>): that it finds the check and call site read by hand on each
(skipped, saying so, without them).
Run with `python -m pytest patcher/tests` or `python patcher/tests/test_typing_dots.py`.
"""
import os, struct, sys

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
from capstone import Cs, CS_ARCH_X86, CS_MODE_64  # noqa: E402
import phxpatch as P  # noqa: E402

RENDER = 0x1000
HEAD = bytes.fromhex("55" "4889d7")                         # push rbp; mov rdi, rdx (the props)


def gate(at, props=b"\x07", tail=bytes.fromhex("84c0" "7410")):
    """The render's gate starting at `at`; returns (bytes, focused, return address)."""
    pre = bytes.fromhex("85c0" "0f94c0" "22") + props + bytes.fromhex(
        "f30f103500000000" "3c01" "7520" "f30f107f04" "4c89f1" "4889da")
    call_at = at + len(pre)
    ret = call_at + 5
    focused = ret + 0x5000
    code = pre + b"\xe8" + struct.pack("<i", focused - ret) + bytes.fromhex("90" "0f28c6") + tail
    return code, focused, ret


class FakeImage:
    def __init__(self, code):
        self.code = code
        self.cs = Cs(CS_ARCH_X86, CS_MODE_64)

    def func_of(self, rva):
        return RENDER, RENDER + len(self.code)

    def disasm(self, beg, end):
        lo, hi = beg - RENDER, min(end - RENDER, len(self.code))
        return list(self.cs.disasm(self.code[lo:hi], beg))


def _find(code, sites=3, renders=frozenset({RENDER})):
    saved = P._location_funcs_any, P._string_funcs, P._call_sites
    P._location_funcs_any = lambda img, path: {RENDER, 0x9000}
    P._string_funcs = lambda img, text: set(renders) if text == "pulse" else set()
    P._call_sites = lambda img, target: list(range(sites))
    try:
        return P._typing_dots(FakeImage(code))
    finally:
        P._location_funcs_any, P._string_funcs, P._call_sites = saved


def _refused(code, **kw):
    try:
        _find(code, **kw)
    except P.PatchError as e:
        return str(e)
    return None


def test_found():
    g, focused, ret = gate(RENDER + len(HEAD))
    assert _find(HEAD + g + b"\xc3") == {"focused": focused, "focused_ret": ret}


def test_props_not_from_rdx_is_refused():
    g, _, _ = gate(RENDER + 4)
    assert "rdx" in _refused(bytes.fromhex("55" "4889cf") + g + b"\xc3")   # mov rdi, rcx


def test_gate_on_another_register_or_without_the_check_is_refused():
    g, _, _ = gate(RENDER + len(HEAD), props=b"\x06")                    # and al, [rsi]
    assert "gate" in _refused(HEAD + g + b"\xc3")
    g, _, _ = gate(RENDER + len(HEAD), tail=bytes.fromhex("85c0" "7410"))  # test eax, eax: not a bool
    assert "gate" in _refused(HEAD + g + b"\xc3")


def test_two_gates_or_a_busy_check_are_refused():
    g1, _, _ = gate(RENDER + len(HEAD))
    g2, _, _ = gate(RENDER + len(HEAD) + len(g1))
    assert "found 2" in _refused(HEAD + g1 + g2 + b"\xc3")
    g, _, _ = gate(RENDER + len(HEAD))
    assert "call sites" in _refused(HEAD + g + b"\xc3", sites=400)


def test_render_must_be_unique():
    g, _, _ = gate(RENDER + len(HEAD))
    assert "render" in _refused(HEAD + g + b"\xc3", renders={RENDER, 0x9000})


# Read by hand on each build (the render: 0x9335ef0, 0x9e84d50, 0xaac2430); the finder must agree.
REF = os.path.join(os.path.dirname(PATCHER), "_ref")
BUILDS = {
    "101321": (os.path.join(REF, "phoenix-2.0.101321", "Discord.exe"), 0x95e2b40, 0x933606e),
    "101652": (os.path.join(REF, "phoenix-2.0.101652", "Discord.exe"), 0xa1558e0, 0x9e84ece),
    "101989": (os.path.expandvars(r"%LOCALAPPDATA%/Discord/phoenix-2.0.101989/Discord.exe"), 0xb3d87e0, 0xaac25ae),
}


def test_real_builds():
    for build, (default, focused, ret) in BUILDS.items():
        exe = os.environ.get(f"PHX_EXE_{build}", default)
        if not os.path.isfile(exe):
            print(f"skip  {build}: no {exe}")
            continue
        assert P._typing_dots(P.Image(exe)) == {"focused": focused, "focused_ret": ret}, build


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print(f"ok    {name}")
