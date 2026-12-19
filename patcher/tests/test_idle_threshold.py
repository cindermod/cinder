"""phxpatch._idle_threshold (CustomIdle, runtime/plugins/customIdle/native.cpp).

On code made up here: the threshold it looks for among the presence.rs functions (`imul rcx, rax,
1000`, the 10-minute cap, `cmovb rax, rcx` before the ret), the one call from the presence update
(the caller that also holds the cap), and what it refuses. On the Discord builds, when they are on
this machine (_ref/phoenix-2.0.<build>, the installed 101989, or PHX_EXE_<build>): that it finds the
threshold and call site read by hand on each (skipped, saying so, without them).
Run with `python -m pytest patcher/tests` or `python patcher/tests/test_idle_threshold.py`.
"""
import os, struct, sys

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
from capstone import Cs, CS_ARCH_X86, CS_MODE_64  # noqa: E402
import phxpatch as P  # noqa: E402

THR, UPDATE, AFK = 0x1000, 0x2000, 0x3000
IMUL = bytes.fromhex("4869c8e8030000")        # imul rcx, rax, 0x3e8
CAP = bytes.fromhex("b8c0270900")             # mov eax, 0x927c0
MIN = bytes.fromhex("4839c1" "480f42c1")      # cmp rcx, rax; cmovb rax, rcx
CAP_IMM = bytes.fromhex("48c745d0c0270900")   # mov qword ptr [rbp - 0x30], 0x927c0


def threshold(imul=IMUL, cap=CAP, tail=MIN):
    return bytes.fromhex("55" "8b01") + imul + cap + tail + b"\xc3"   # push rbp; mov eax, [rcx]; ...


def caller(at, calls=1, cap=True):
    """[mov [rbp-0x30], 600000]; `calls` times `call THR`; ret. Returns (code, first return address)."""
    code = bytearray(b"\x55" + (CAP_IMM if cap else b""))
    first = None
    for _ in range(calls):
        here = at + len(code)
        code += b"\xe8" + struct.pack("<i", THR - (here + 5))
        first = first or here + 5
    return bytes(code + b"\xc3"), first


class FakeImage:
    def __init__(self, funcs):
        self.code = funcs
        self.cs = Cs(CS_ARCH_X86, CS_MODE_64)

    def _base(self, rva):
        return max(b for b in self.code if b <= rva)

    def func_of(self, rva):
        b = self._base(rva)
        return b, b + len(self.code[b])

    def disasm(self, beg, end):
        b = self._base(beg)
        c = self.code[b]
        return list(self.cs.disasm(c[beg - b:min(end - b, len(c))], beg))


def _find(funcs):
    saved = P._location_funcs_any
    P._location_funcs_any = lambda img, path: set(funcs) if path.endswith("client/src\\ops\\presence.rs") else set()
    try:
        return P._idle_threshold(FakeImage(funcs))
    finally:
        P._location_funcs_any = saved


def _refused(funcs):
    try:
        _find(funcs)
    except P.PatchError as e:
        return str(e)
    return None


def _build(thr=None, update=None, afk=None):
    up, ret = caller(UPDATE)
    funcs = {THR: thr or threshold(), UPDATE: update or up, AFK: afk or caller(AFK, cap=False)[0]}
    return funcs, ret


def test_found():
    funcs, ret = _build()
    assert _find(funcs) == {"fn": THR, "ret": ret}


def test_threshold_refusals():
    assert "threshold" in _refused(_build(thr=threshold(imul=bytes.fromhex("4869c8e9030000")))[0])   # * 1001
    assert "threshold" in _refused(_build(thr=threshold(cap=bytes.fromhex("b860ea0000")))[0])        # 60000 cap
    assert "threshold" in _refused(_build(thr=threshold(tail=bytes.fromhex("4839c1" "480f43c1")))[0])  # cmovae: a max


def test_call_site_refusals():
    funcs, _ = _build(update=caller(UPDATE, calls=2)[0])
    assert "found" in _refused(funcs)                                        # two calls: which one?
    funcs, _ = _build(update=caller(UPDATE, cap=False)[0])
    assert "found []" in _refused(funcs)                                     # no caller with the cap
    funcs, _ = _build(afk=caller(AFK)[0])
    assert "found" in _refused(funcs)                                        # two callers with the cap


# Read by hand on each build (the presence update: 0xb5f06d0, 0xc6ed410, 0xc7b3290); the finder must agree.
REF = os.path.join(os.path.dirname(PATCHER), "_ref")
BUILDS = {
    "101321": (os.path.join(REF, "phoenix-2.0.101321", "Discord.exe"), 0xb5ef990, 0xb5f0719),
    "101652": (os.path.join(REF, "phoenix-2.0.101652", "Discord.exe"), 0xc6ec6d0, 0xc6ed459),
    "101989": (os.path.expandvars(r"%LOCALAPPDATA%/Discord/phoenix-2.0.101989/Discord.exe"), 0xc7b4c50, 0xc7b3459),
}


def test_real_builds():
    for build, (default, fn, ret) in BUILDS.items():
        exe = os.environ.get(f"PHX_EXE_{build}", default)
        if not os.path.isfile(exe):
            print(f"skip  {build}: no {exe}")
            continue
        assert P._idle_threshold(P.Image(exe)) == {"fn": fn, "ret": ret}, build


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print(f"ok    {name}")
