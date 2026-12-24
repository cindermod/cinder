"""phxpatch._idle_timer (CustomIdle, runtime/plugins/customIdle/native.cpp).

On code made up here: the idle timer future it looks for from the presence update's spawn (the 10
minutes stored into the future inline, or by a spawn helper that gets them in rdx; the copy into
the box; the dyn vtable {drop, size, 8, poll}), the field offset it works out, the checks on the
poll (calls threshold(), loads the field through self and compares the elapsed time with it)
and what it refuses. On the Discord builds, when they are
on this machine (_ref/phoenix-2.0.<build>, the installed 101989, or PHX_EXE_<build>): that it finds
the poll and offset read by hand on each (skipped, saying so, without them).
Run with `python -m pytest patcher/tests` or `python patcher/tests/test_idle_timer.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, struct, sys

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
from capstone import Cs, CS_ARCH_X86, CS_MODE_64  # noqa: E402
import phxpatch as P  # noqa: E402

THR, UPDATE, HELPER, POLL, MEMCPY, SPAWN, OTHER = 0x1000, 0x2000, 0x3000, 0x4000, 0x5000, 0x5100, 0x6000
DATA, VT, VT2 = 0x10000, 0x10040, 0x10080
BASE = 0x140000000
THRESHOLD = bytes.fromhex("55" "8b01" "4869c8e8030000" "b8c0270900" "4839c1" "480f42c1" "c3")


def rel(at, target, op=b"\xe8"):
    return op + struct.pack("<i", target - (at + len(op) + 4))


def spawn_tail(at, code, size, vt):
    """copy the stack future (lea rdx, [rbp - Y]; mov r8d, size; mov rcx, rax; call memcpy) and spawn it with lea r9, vt."""
    y = {0x108: b"\xd0", 0x118: b"\xb8"}[size]
    code += bytes.fromhex("488d55") + y + b"\x41\xb8" + struct.pack("<I", size) + bytes.fromhex("4889c1")
    code += rel(at + len(code), MEMCPY)
    code += rel(at + len(code), vt, b"\x4c\x8d\x0d")
    code += rel(at + len(code), SPAWN)
    return code


def inline_update(at=UPDATE, vt=VT):
    """2.0.101321/101652: mov qword ptr [rbp - 0x30], 600000; copy 0x108 from rbp - 0x30; spawn."""
    code = bytearray(bytes.fromhex("55" "48c745d0c0270900"))
    return bytes(spawn_tail(at, code, 0x108, vt) + b"\xc3")


def helper_update(at=UPDATE):
    """2.0.101989: mov ecx, 600000; mov rdx, rcx; call helper."""
    code = bytearray(bytes.fromhex("55" "b9c0270900" "4889ca"))
    return bytes(code + rel(at + len(code), HELPER) + b"\xc3")


def helper(at=HELPER, vt=VT2, pre=b""):
    """(pre); mov qword ptr [rbp - 0x28], rdx; copy 0x118 from rbp - 0x48; spawn: the field at 0x20."""
    code = bytearray(b"\x55" + pre + bytes.fromhex("488955d8"))
    return bytes(spawn_tail(at, code, 0x118, vt) + b"\xc3")


def poll(field=bytes.fromhex("4c8b21"), calls_thr=True, compare=True, entry=b""):
    """push rbp; (entry); mov r12, qword ptr [rcx (+ off)]; call threshold(); mov rdx, rax;
    cmp rdx, r12; adc bl, 1 (state 1 idle, 2 active); ret."""
    code = bytearray(b"\x55" + entry + field)
    if calls_thr:
        code += rel(POLL + len(code), THR)
    code += bytes.fromhex("4889c2")
    if compare:
        code += bytes.fromhex("4c39e2" "80d301")
    return bytes(code + b"\xc3")


class FakeImage:
    def __init__(self, funcs, vtables, refs):
        self.code, self.cs, self.base = funcs, Cs(CS_ARCH_X86, CS_MODE_64), BASE
        raw = bytearray(0x100)
        for at, size in vtables.items():
            struct.pack_into("<4Q", raw, at - DATA, BASE + 0x7000, size, 8, BASE + POLL)
        self.data, self._refs = bytes(raw), refs

    def rva_to_off(self, rva):
        if not DATA <= rva < DATA + len(self.data):
            raise P.PatchError(f"{rva:#x} not in data")
        return rva - DATA

    def refs(self, rva):
        return list(self._refs.get(rva, []))

    def func_of(self, rva):
        hits = [b for b in self.code if b <= rva < b + len(self.code[b])]
        if not hits:
            raise P.PatchError(f"no function at {rva:#x}")
        return hits[0], hits[0] + len(self.code[hits[0]])

    def disasm(self, beg, end):
        c = self.code[beg]
        return list(self.cs.disasm(c[:end - beg], beg))


def _lea_r9(funcs, at):
    """the address of the lea r9 in funcs[at] (what img.refs gives for its vtable)."""
    return next((i.address for i in Cs(CS_ARCH_X86, CS_MODE_64).disasm(funcs[at], at)
                 if i.mnemonic == "lea" and i.op_str.startswith("r9")), at)


def _find(funcs, vtables, refs, presence=(THR, UPDATE)):
    saved = P._location_funcs_any
    P._location_funcs_any = lambda img, path: set(presence) if path.endswith("client/src\\ops\\presence.rs") else set()
    try:
        return P._idle_timer(FakeImage(funcs, vtables, refs))
    finally:
        P._location_funcs_any = saved


def _refused(*a, **k):
    try:
        _find(*a, **k)
    except P.PatchError as e:
        return str(e)
    return None


def _inline(over=None):
    funcs = {THR: THRESHOLD, UPDATE: inline_update(), POLL: poll(), MEMCPY: b"\xc3", SPAWN: b"\xc3"}
    funcs.update(over or {})
    return funcs, {VT: 0x108}, {VT: [_lea_r9(funcs, UPDATE)]}


def _helper(over=None):
    funcs = {THR: THRESHOLD, UPDATE: helper_update(), HELPER: helper(), POLL: poll(bytes.fromhex("4c8b6120")),
             MEMCPY: b"\xc3", SPAWN: b"\xc3"}
    funcs.update(over or {})
    return funcs, {VT2: 0x118}, {VT2: [_lea_r9(funcs, HELPER)]}


def test_found_inline():
    assert _find(*_inline()) == {"poll": POLL, "off": 0}


def test_found_in_helper():
    assert _find(*_helper()) == {"poll": POLL, "off": 0x20}


def test_poll_refusals():
    assert "does not call threshold" in _refused(*_inline({POLL: poll(calls_thr=False)}))
    assert "never reads the field" in _refused(*_helper({POLL: poll(bytes.fromhex("4c8b6128"))}))   # +0x28, not +0x20
    # read through another pointer than self (mov rcx, rdx first)
    assert "through self" in _refused(*_inline({POLL: poll(entry=bytes.fromhex("4889d1"))}))
    # read but never compared with the elapsed time
    assert "never compares" in _refused(*_inline({POLL: poll(compare=False)}))


def test_spawn_refusals():
    funcs, vts, refs = _inline()
    funcs[OTHER] = b"\x90" * 4 + b"\xc3"
    assert "used at" in _refused(funcs, vts, {VT: refs[VT] + [OTHER + 1]})          # the vtable spawned elsewhere too
    funcs, vts, refs = _inline({OTHER: inline_update(OTHER, VT2)})
    vts[VT2] = 0x108
    refs[VT2] = [_lea_r9(funcs, OTHER)]
    assert "one timer future" in _refused(funcs, vts, refs, presence=(THR, UPDATE, OTHER))   # two futures hold 10 min
    funcs, vts, refs = _inline({UPDATE: inline_update()[:1] + b"\xc3"})
    assert "one timer future, found []" in _refused(funcs, vts, refs)                # no spawn
    # a spawn helper that stores rdx after changing it (xor edx, edx): not its argument
    funcs, vts, refs = _helper({HELPER: helper(pre=b"\x31\xd2")})
    assert "one timer future, found []" in _refused(funcs, vts, refs)
    funcs, vts, refs = _helper({HELPER: helper(pre=b"\x31\xc0")})                  # xor eax, eax: rdx kept
    assert _find(funcs, vts, refs) == {"poll": POLL, "off": 0x20}
    funcs, vts, refs = _inline()
    funcs[THR] = THRESHOLD.replace(bytes.fromhex("480f42c1"), bytes.fromhex("480f43c1"))   # cmovae: not threshold()
    assert "threshold" in _refused(funcs, vts, refs)


# Read by hand on each build (the timer's vtable: 0x15471540 / 0x16f73da8 / 0x17f0e338); the finder must agree.
REF = os.path.join(os.path.dirname(PATCHER), "_ref")
BUILDS = {
    "101321": (os.path.join(REF, "phoenix-2.0.101321", "Discord.exe"), 0xb37be20, 0),
    "101652": (os.path.join(REF, "phoenix-2.0.101652", "Discord.exe"), 0xc484720, 0),
    "101989": (os.path.expandvars(r"%LOCALAPPDATA%/Discord/phoenix-2.0.101989/Discord.exe"), 0xc4f03e0, 0x20),
}


def test_real_builds():
    for build, (default, fn, off) in BUILDS.items():
        exe = os.environ.get(f"PHX_EXE_{build}", default)
        if not os.path.isfile(exe):
            print(f"skip  {build}: no {exe}")
            continue
        assert P._idle_timer(P.Image(exe)) == {"poll": fn, "off": off}, build


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print(f"ok    {name}")
