"""phxpatch._tray_icon_load (NoSystemBadge, runtime/plugins/noSystemBadge/native.cpp).

On code made up here: the tray icon loader it looks for among the users of the tray file names
(the six names back to back in .rdata, a table of them with the plain and unread lengths stored,
`movzx eax, dl; shl eax, 4` picking an entry, and the state register read by nothing else before it
is overwritten), and what it refuses. On the Discord builds, when they are on this machine
(_ref/phoenix-2.0.<build>, or PHX_EXE_<build>): that it finds the function read
by hand on each (skipped, saying so, without them).
Run with `python -m pytest patcher/tests` or `python patcher/tests/test_tray_icon_load.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, struct, sys, warnings
from types import SimpleNamespace

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
from capstone import Cs, CS_ARCH_X86, CS_MODE_64  # noqa: E402
import phxpatch as P  # noqa: E402

LOAD, OTHER = 0x1000, 0x3000
RDATA, NAMES_AT = 0x10000, 0x10040
BLOB = b"".join(P._TRAY_NAMES)


def name_at(k):
    return NAMES_AT + sum(len(n) for n in P._TRAY_NAMES[:k])


def loader(at, pre=b"", post=bytes.fromhex("4c89f2"), lengths=True, pick=True, order=None):
    """push rbp; `pre`; per name: lea rax, [rip + name]; mov [rbp + 0x40 + 16k], rax; mov qword ptr
    [rbp + 0x48 + 16k], len (in table slot order[k]); then the pick (movzx eax, dl; shl eax, 4; mov
    r15, [rbp + rax + 0x40]), `post` (by default mov rdx, r14: the state is overwritten), a call and ret."""
    order = order or list(range(len(P._TRAY_NAMES)))
    code = bytearray(b"\x55" + pre)
    for k, n in enumerate(P._TRAY_NAMES):
        slot = order[k]
        here = at + len(code)
        code += b"\x48\x8d\x05" + struct.pack("<i", name_at(k) - (here + 7))
        code += b"\x48\x89\x45" + bytes([0x40 + 16 * slot])
        if lengths:
            code += b"\x48\xc7\x45" + bytes([0x48 + 16 * slot]) + struct.pack("<i", len(n))
    if pick:
        code += bytes.fromhex("0fb6c2" "c1e004" "4c8b7c0540")
    code += post
    here = at + len(code)
    code += b"\xe8" + struct.pack("<i", OTHER - (here + 5))
    return bytes(code + b"\x5d\xc3")


class FakeImage:
    def __init__(self, funcs, users, twice=False):
        self.code = funcs
        self.cs = Cs(CS_ARCH_X86, CS_MODE_64)
        raw = bytearray(0x200)
        raw[NAMES_AT - RDATA:NAMES_AT - RDATA + len(BLOB)] = BLOB
        if twice:
            raw[0x140:0x140 + len(BLOB)] = BLOB
        self.data = bytes(raw)
        self.secs = {".rdata": SimpleNamespace(VirtualAddress=RDATA, PointerToRawData=0, SizeOfRawData=len(raw))}
        self.users = users

    def refs(self, rva):
        return [u + 1 for u in self.users] if rva == NAMES_AT else []

    def func_of(self, rva):
        hits = [b for b in self.code if b <= rva < b + len(self.code[b])]
        if not hits:
            raise P.PatchError(f"no function at {rva:#x}")
        return hits[0], hits[0] + len(self.code[hits[0]])

    def disasm(self, beg, end):
        c = self.code[beg]
        return list(self.cs.disasm(c[:end - beg], beg))


def _find(funcs, users, **kw):
    return P._tray_icon_load(FakeImage(funcs, users, **kw))


def _refused(funcs, users, **kw):
    try:
        _find(funcs, users, **kw)
    except P.PatchError as e:
        return str(e)
    return None


def _funcs(**over):
    funcs = {LOAD: loader(LOAD), OTHER: b"\xc3"}
    funcs.update(over)
    return funcs


def test_found():
    assert _find(_funcs(), [LOAD]) == LOAD
    # The state register is free to be overwritten in other ways too.
    assert _find({LOAD: loader(LOAD, post=bytes.fromhex("31d2")), OTHER: b"\xc3"}, [LOAD]) == LOAD   # xor edx, edx


def test_refusals():
    assert "found 0" in _refused(_funcs(), [])                                         # nothing uses the names
    assert "found 2" in _refused(_funcs() | {0x2000: loader(0x2000)}, [LOAD, 0x2000])     # which one?
    assert "once" in _refused(_funcs(), [LOAD], twice=True)                              # the names twice in .rdata
    assert "length" in _refused({LOAD: loader(LOAD, lengths=False), OTHER: b"\xc3"}, [LOAD])   # no lengths stored
    assert "pick" in _refused({LOAD: loader(LOAD, pick=False), OTHER: b"\xc3"}, [LOAD])        # no dl pick
    swapped = [1, 0, 2, 3, 4, 5]
    assert "table entry 0" in _refused({LOAD: loader(LOAD, order=swapped), OTHER: b"\xc3"}, [LOAD])   # unread first
    # The state used for something else: read before the pick, or left in rdx for the call.
    assert "uses the state" in _refused({LOAD: loader(LOAD, pre=bytes.fromhex("4889d3")), OTHER: b"\xc3"}, [LOAD])   # mov rbx, rdx
    assert "still in rdx" in _refused({LOAD: loader(LOAD, post=b""), OTHER: b"\xc3"}, [LOAD])                         # call with it
    assert "uses the state" in _refused({LOAD: loader(LOAD, post=bytes.fromhex("80fa01")), OTHER: b"\xc3"}, [LOAD])  # cmp dl, 1
    # Instructions that use rdx without naming it, before the pick.
    for code, what in (("f7f1", "div ecx"), ("48f7f9", "idiv rcx"), ("c4e2f3f6c0", "mulx rax, rcx, rax"),
                       ("4899", "cqo"), ("48f7e1", "mul rcx"), ("0fa2", "cpuid")):
        assert "implicitly" in _refused({LOAD: loader(LOAD, pre=bytes.fromhex(code)), OTHER: b"\xc3"}, [LOAD]), what
    assert "reach its pick" in _refused({LOAD: loader(LOAD, pre=bytes.fromhex("5a")), OTHER: b"\xc3"}, [LOAD])   # pop rdx first
    # Every path is walked: a branch over the kill, a branch to a use, an indirect jump, a branch out.
    assert "still in rdx" in _refused({LOAD: loader(LOAD, post=bytes.fromhex("7403" "4c89f2")), OTHER: b"\xc3"}, [LOAD])
    assert "uses the state" in _refused({LOAD: loader(LOAD, post=bytes.fromhex("7503" "4c89f2" "80fa01")), OTHER: b"\xc3"}, [LOAD])
    assert "reaches jmp" in _refused({LOAD: loader(LOAD, post=bytes.fromhex("ffe0")), OTHER: b"\xc3"}, [LOAD])       # jmp rax
    assert "branches out" in _refused({LOAD: loader(LOAD, post=bytes.fromhex("747f" "4c89f2")), OTHER: b"\xc3"}, [LOAD])


# Read by hand on each build; the finder must agree.
REF = os.path.join(os.path.dirname(PATCHER), "_ref")
BUILDS = {
    "101321": (os.path.join(REF, "phoenix-2.0.101321", "Discord.exe"), 0x806e4f8),
    "101652": (os.path.join(REF, "phoenix-2.0.101652", "Discord.exe"), 0x8c2f408),
    "101989": (os.path.join(REF, "phoenix-2.0.101989", "Discord.exe"), 0x9b5e0c4),
}


def test_real_builds():
    for build, (default, fn) in BUILDS.items():
        exe = os.environ.get(f"PHX_EXE_{build}", default)
        if not os.path.isfile(exe):
            print(f"skip  {build}: no {exe} (set PHX_EXE_{build})")
            warnings.warn(f"tray_icon_load on {build} not checked: no {exe} (set PHX_EXE_{build})")
            continue
        assert P._tray_icon_load(P.Image(exe)) == fn, build


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print(f"ok    {name}")
