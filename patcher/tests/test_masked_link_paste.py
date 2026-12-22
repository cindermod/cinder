"""phxpatch._masked_link_paste (NoMaskedUrlPaste, runtime/plugins/noMaskedUrlPaste/native.cpp).

On code made up here: the paste-a-link hook it looks for among the users of the "[{}]({})" format
template (out kept in rsi, the pasted text parsed twice by one function and each result checked for
None, None written as -1 at [rsi], `mov rax, rsi` before the ret, one caller that nothing calls
directly), and what it refuses. On the Discord builds, when they are on this machine
(_ref/phoenix-2.0.<build>, or PHX_EXE_<build>): that it finds the function read
by hand on each (skipped, saying so, without them).
Run with `python -m pytest patcher/tests` or `python patcher/tests/test_masked_link_paste.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, struct, sys, warnings
from types import SimpleNamespace

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
from capstone import Cs, CS_ARCH_X86, CS_MODE_64  # noqa: E402
import phxpatch as P  # noqa: E402

MASKED, OTHER, PARSE, THUNK, EDITOR = 0x1000, 0x2000, 0x3000, 0x4000, 0x5000
RDATA, TEMPLATE_AT = 0x10000, 0x10040
NONE_AT_OUT = bytes.fromhex("48c706ffffffff")    # mov qword ptr [rsi], -1
CHECKS = (bytes.fromhex("48837dd0ff"), bytes.fromhex("48837d10ff"))   # cmp qword ptr [rbp -0x30 / +0x10], -1


def thunk(at=None, extra=b""):
    """The vtable thunk: drops its self (rdx), passes (out, sel ptr, sel len, pasted ptr, pasted len) on; `extra`
    goes before the call (another stack argument, say)."""
    at = THUNK if at is None else at
    code = bytearray(bytes.fromhex("56" "4883ec30" "4c89c8" "4c89c2" "4889ce" "4c8b4c2460" "488b4c2468" "48894c2420"
                                   "4889f1" "4989c0") + extra)
    code += b"\xe8" + struct.pack("<i", MASKED - (at + len(code) + 5))
    return bytes(code + bytes.fromhex("4889f0" "4883c430" "5e" "c3"))


def masked(at, parses=2, none=NONE_AT_OUT, out=bytes.fromhex("4889f0")):
    """push rbp; mov rsi, rcx; `parses` times (call PARSE; cmp [rbp+..], -1); [None at out]; mov rax, rsi; ret."""
    code = bytearray(bytes.fromhex("55" "4889ce"))
    for k in range(parses):
        here = at + len(code)
        code += b"\xe8" + struct.pack("<i", PARSE - (here + 5)) + CHECKS[k % 2]
    return bytes(code + none + out + b"\xc3")


class FakeImage:
    def __init__(self, funcs, users):
        self.code = funcs
        self.cs = Cs(CS_ARCH_X86, CS_MODE_64)
        raw = bytearray(0x100)
        raw[TEMPLATE_AT - RDATA:TEMPLATE_AT - RDATA + len(P._MASKED_LINK_TEMPLATE)] = P._MASKED_LINK_TEMPLATE
        self.data = bytes(raw)
        self.secs = {".rdata": SimpleNamespace(VirtualAddress=RDATA, PointerToRawData=0, SizeOfRawData=len(raw))}
        self.users = users

    def refs(self, rva):
        return [u + 1 for u in self.users] if rva == TEMPLATE_AT else []

    def _base(self, rva):
        hits = [b for b in self.code if b <= rva < b + len(self.code[b])]
        if not hits:
            raise P.PatchError(f"no function at {rva:#x}")
        return hits[0]

    def func_of(self, rva):
        b = self._base(rva)
        return b, b + len(self.code[b])

    def disasm(self, beg, end):
        c = self.code[beg]
        return list(self.cs.disasm(c[:end - beg], beg))


def _find(funcs, users, callers):
    saved = P._callers
    P._callers = lambda img, f: set(callers.get(f, ()))
    try:
        return P._masked_link_paste(FakeImage(funcs, users))
    finally:
        P._callers = saved


def _refused(funcs, users, callers):
    try:
        _find(funcs, users, callers)
    except P.PatchError as e:
        return str(e)
    return None


CALLERS = {MASKED: [THUNK]}   # the thunk is reached through the vtable only


def _funcs(**over):
    funcs = {MASKED: masked(MASKED), OTHER: bytes.fromhex("55" "4889ce" "c3"), PARSE: b"\xc3", THUNK: thunk()}
    funcs.update(over)
    return funcs


def test_found():
    assert _find(_funcs(), [MASKED, OTHER], CALLERS) == MASKED


def test_shape_refusals():
    users = [MASKED, OTHER]
    assert "found 0" in _refused(_funcs() | {MASKED: masked(MASKED, parses=1)}, users, CALLERS)        # one parse
    assert "found 0" in _refused(_funcs() | {MASKED: masked(MASKED, parses=3)}, users, CALLERS)        # a third parse
    assert "found 0" in _refused(_funcs() | {MASKED: masked(MASKED, none=b"")}, users, CALLERS)       # never answers None
    assert "found 0" in _refused(_funcs() | {MASKED: masked(MASKED, out=b"")}, users, CALLERS)        # does not return out
    assert "found 0" in _refused(_funcs(), [OTHER], CALLERS)                                           # not a template user
    assert "found 2" in _refused(_funcs() | {OTHER: masked(OTHER)}, users, CALLERS | {OTHER: [THUNK]})   # which one?


def test_caller_refusals():
    users = [MASKED, OTHER]
    assert "caller" in _refused(_funcs(), users, {})                                    # nothing calls it
    assert "caller" in _refused(_funcs(), users, {MASKED: [THUNK, EDITOR]})             # two callers
    assert "caller" in _refused(_funcs(), users, CALLERS | {THUNK: [EDITOR]})           # a direct call, not a vtable
    assert "five arguments" in _refused(_funcs() | {THUNK: thunk(extra=bytes.fromhex("48894c2428"))}, users, CALLERS)  # a 6th


# Read by hand on each build (its one caller, the vtable thunk: 0x11f54510 on 2.0.101989); the finder must agree.
REF = os.path.join(os.path.dirname(PATCHER), "_ref")
BUILDS = {
    "101321": (os.path.join(REF, "phoenix-2.0.101321", "Discord.exe"), 0xaed23c0),
    "101652": (os.path.join(REF, "phoenix-2.0.101652", "Discord.exe"), 0xe2e4320),
    "101989": (os.path.join(REF, "phoenix-2.0.101989", "Discord.exe"), 0x115e20a0),
}


def test_real_builds():
    for build, (default, fn) in BUILDS.items():
        exe = os.environ.get(f"PHX_EXE_{build}", default)
        if not os.path.isfile(exe):
            print(f"skip  {build}: no {exe} (set PHX_EXE_{build})")
            warnings.warn(f"masked_link_paste on {build} not checked: no {exe} (set PHX_EXE_{build})")
            continue
        assert P._masked_link_paste(P.Image(exe)) == fn, build


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print(f"ok    {name}")
