"""phxpatch._gif_paste (GifPaste, runtime/plugins/gifPaste/native.cpp).

On code made up here: the chat pane's handler for a picked GIF (an rbp frame that loads its 5th
argument, `insert`, tests it, and on 0 jumps to the call of chat_send_gif_link; otherwise it runs
the composer closure whose call_mut inserts " " and then the link with one function), and what it
refuses. On the Discord builds, when they are on this machine (_ref/phoenix-2.0.<build>,
CINDER_TEST_PHOENIX as test_build_scans.py reads it, or PHX_EXE_<build>): that
it finds the handler read by hand on each (skipped, saying so, without them).
Run with `python -m pytest patcher/tests` or `python patcher/tests/test_gif_paste.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, struct, sys

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
from capstone import Cs, CS_ARCH_X86, CS_MODE_64  # noqa: E402
import phxpatch as P  # noqa: E402

HANDLER, CLOSURE, CLOSURE2, SEND, INSERT, FOCUS = 0x1000, 0x2000, 0x2800, 0x3000, 0x4000, 0x5000
VTABLE, SPACE, BASE = 0x6000, 0x6100, 0x140000000


def call(at, target):
    return b"\xe8" + struct.pack("<i", target - (at + 5))


def handler(arg=0xb8, tested=True, sends_on="zero", reads=None, closure=True, forward=1, jcc="je",
            leaves=False, reuse=None):
    """push rbp; push rbx; sub rsp, 0x100; lea rbp, [rsp + 0x80] (the 5th argument at
    rbp + 0xb8, an 8th at 0xd0); mov bl, [rbp + arg]; `forward` times the picker callback
    (mov r9d, ebx; call [rip + 0]), or "other" (mov ecx, ebx); `reuse`, code that ends in a jump to the last ret (or is taken
    as it is when it has "stay"); test bl, bl; je SEND_BLOCK;
    lea rax, [rip + VTABLE]; ret; SEND_BLOCK: (ret if `leaves`) call SEND; ret."""
    code = bytearray(bytes.fromhex("55" "53" "4881ec00010000" "488dac2480000000"))
    if reads is not None:
        code += bytes.fromhex("488b85") + struct.pack("<i", reads)
    code += bytes.fromhex("8a9d") + struct.pack("<i", arg)
    if forward == "other":
        code += bytes.fromhex("89d9")
    else:
        code += bytes.fromhex("4189d9" "ff1500000000") * forward
    left = None
    if reuse is not None:
        code += bytes.fromhex(reuse.removesuffix("stay"))
        if not reuse.endswith("stay"):
            left = len(code)
            code += b"\xe9\0\0\0\0"
    code += bytes.fromhex("84db") if tested else bytes.fromhex("9090")
    je = len(code)
    code += bytes.fromhex({"je": "0f84", "jne": "0f85"}[jcc]) + b"\0\0\0\0"
    insert_block = bytearray()
    lea = HANDLER + len(code)
    insert_block += bytes.fromhex("488d05") + struct.pack("<i", (VTABLE if closure else SPACE) - (lea + 7))
    if sends_on == "both":
        insert_block += call(lea + 7, SEND)
    insert_block += b"\xc3"
    code += insert_block
    target = len(code)
    code[je + 2:je + 6] = struct.pack("<i", target - (je + 6))
    if leaves:
        code += b"\xc3"
    code += call(HANDLER + len(code), SEND)
    if left is not None:
        code[left + 1:left + 5] = struct.pack("<i", len(code) - (left + 5))
    return bytes(code + b"\xc3")


def closure(base, space=b" ", length=1, twice=True, push=False):
    """lea rdx, [rip + SPACE]; mov r8d, length (or push length; pop r8); call INSERT;
    (mov rdx, [r12 + 8]; call INSERT); call FOCUS; ret."""
    code = bytearray()
    code += bytes.fromhex("488d15") + struct.pack("<i", SPACE - (base + 7))
    if push:
        code += bytes([0x6a, length]) + bytes.fromhex({"r8": "4158", "r9": "4159"}[push])
    else:
        code += bytes.fromhex("41b8") + struct.pack("<i", length)
    code += call(base + len(code), INSERT)
    if twice:
        code += bytes.fromhex("498b542408")
        code += call(base + len(code), INSERT)
    code += call(base + len(code), FOCUS)
    return bytes(code + b"\xc3"), space


class FakeImage:
    def __init__(self, code, space=b" ", closure_fn=CLOSURE):
        self.code = code   # {base: bytes}
        self.cs = Cs(CS_ARCH_X86, CS_MODE_64)
        self.base = BASE
        self.data = bytearray(0x8000)
        for b, c in code.items():
            self.data[b:b + len(c)] = c
        self.data[VTABLE + 0x20:VTABLE + 0x28] = struct.pack("<Q", BASE + closure_fn)
        self.data[SPACE:SPACE + len(space)] = space

    def rva_to_off(self, rva):
        if 0 <= rva < len(self.data):
            return rva
        raise P.PatchError(f"rva {rva:#x} not in the image")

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


def _find(code, **kw):
    code = {SEND: b"\xc3", INSERT: b"\xc3", FOCUS: b"\xc3", **code}
    saved = P._task_callers, P._call_sites
    P._task_callers = lambda img, name, what: [(0, SEND)]
    P._call_sites = lambda img, target: img.calls(target)
    try:
        return P._gif_paste(FakeImage(code, **kw))
    finally:
        P._task_callers, P._call_sites = saved


def _refused(code, **kw):
    try:
        _find(code, **kw)
    except P.PatchError as e:   # Refused, or no single handler
        return str(e)
    return None


def good(**kw):
    return {HANDLER: handler(**kw), CLOSURE: closure(CLOSURE)[0]}


def test_found():
    assert _find(good()) == HANDLER


def test_the_flags_register_used_anew():
    """Canary 2.0.102318: after the callback has the flag, its register holds something else on a path that never gets to the test."""
    lea, use, half, own, jump = "488d5d20", "4889d9", "bb01000000", "488d5b20", "7400"
    assert _find(good(reuse=lea + use)) == HANDLER                       # lea rbx, [rbp + 0x20]; mov rcx, rbx; jmp
    for code in (use,                                                    # the flag itself, once more
                 half + use,                                             # mov ebx, 1
                 own,                                                    # lea rbx, [rbx + 0x20]: made of the flag
                 lea + jump,                                             # a je before the jmp: it may get to the test
                 lea + "stay"):                                          # goes on to the test
        assert "before its test" in str(_refused(good(reuse=code))), code
    assert "before its test" in str(_refused(good(reuse=lea, forward="other")))
    assert "before its test" in str(_refused(good(reuse=lea, forward=2)))


def test_refusals():
    assert "8th argument" in _refused(good(reads=0xd0))
    assert _find(good(reads=0xc8)) == HANDLER   # the 7th is fine
    assert "0 loads of the insert flag" in _refused(good(arg=0xc0))
    assert "not tested once" in _refused(good(tested=False))
    assert "2 calls of chat_send_gif_link" in _refused(good(sends_on="both"))
    assert "0 link inserts" in _refused(good(closure=False))
    assert "0 link inserts" in _refused({HANDLER: handler(), CLOSURE: closure(CLOSURE, twice=False)[0]})
    assert "0 link inserts" in _refused({HANDLER: handler(), CLOSURE: closure(CLOSURE, length=2)[0]})
    assert "0 link inserts" in _refused(good(), space=b"x")
    # the picker callback: the one forward of the flag is accepted, nothing else before the test
    assert _find(good(forward=0)) == HANDLER
    assert "used before its test" in _refused(good(forward=2))
    assert "used before its test" in _refused(good(forward="other"))
    # the send on the flag's 0 branch only, reached without leaving
    assert "not tested once" in _refused(good(jcc="jne"))
    assert "the send branch leaves" in _refused(good(leaves=True))
    # `push 1; pop r8` sets the length too, `push 1; pop r9` does not
    assert _find({HANDLER: handler(), CLOSURE: closure(CLOSURE, push="r8")[0]}) == HANDLER
    assert "0 link inserts" in _refused({HANDLER: handler(), CLOSURE: closure(CLOSURE, push="r9")[0]})


# Read by hand on each build (the handler).
REF = os.path.join(os.path.dirname(PATCHER), "_ref")
BUILDS = {
    "101321": (os.path.join(REF, "phoenix-2.0.101321", "Discord.exe"), 0x6e14c0e),
    "101652": (os.path.join(REF, "phoenix-2.0.101652", "Discord.exe"), 0x724cb40),
    "101989": (os.path.join(REF, "phoenix-2.0.101989", "Discord.exe"), 0x615c592),
}


def _named():
    """CINDER_TEST_PHOENIX (build=path pairs, as test_build_scans.py reads it)."""
    out = {}
    for item in os.environ.get("CINDER_TEST_PHOENIX", "").split(os.pathsep):
        build, _, path = item.partition("=")
        if path:
            out[build.strip()] = path.strip()
    return out


def _skip(missing):
    """Builds not on this machine: a visible pytest skip (CI runs `pytest -rs`), a line otherwise."""
    if not missing:
        return
    if "pytest" not in sys.modules:   # run as a script
        for m in missing:
            print("skip ", m)
        return
    import pytest
    pytest.skip("; ".join(missing))


def test_real_builds():
    missing = []
    named = _named()
    for build, (default, fn) in BUILDS.items():
        exe = os.environ.get(f"PHX_EXE_{build}") or named.get(build) or default
        if not os.path.isfile(exe):
            missing.append(f"{build}: no {exe}")
            continue
        assert P._gif_paste(P.Image(exe)) == fn, build
    _skip(missing)


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("ok   ", name)
