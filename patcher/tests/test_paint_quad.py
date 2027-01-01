"""gpui's Window::paint_quad (phxpatch.sym_paint_quad, for pictures behind a page), on code made up here. No Discord files."""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, struct, sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from capstone import Cs, CS_ARCH_X86, CS_MODE_64  # noqa: E402
import cinder_symbols as C  # noqa: E402
import phxpatch as P  # noqa: E402

PICTURE, HELPER, QUAD, OTHER, CALLERS = 0x1000, 0x2000, 0x3000, 0x5000, 0x10000
LOAD = "f30f104{}{:02x}"                                       # movss xmm0, dword ptr [reg + offset]
OFFSETS = (0x4c, 0x54, 0x6c, 0x70, 0x74, 0x78)


def call(at, target):
    return b"\xe8" + struct.pack("<i", target - (at + 5))


def quad(at=QUAD, offsets=OFFSETS, keep="4889d7", reg="7", more="", size=0x900, helper: "int | None" = HELPER):
    """push rdi; push rsi; sub rsp, 0x398; mov rdi, rdx; the reads from rdi; call HELPER; nops; ret"""
    code = bytes.fromhex("57" "56" "4881ec98030000" + keep + "".join(LOAD.format(reg, o) for o in offsets) + more)
    if helper:
        code += call(at + len(code), helper)
    return code + b"\x90" * (size - len(code) - 1) + b"\xc3"


def caller(at, target=QUAD, wrote=(0, 0x4c, 0x5c, 0x6c), give="488d542420"):
    """Builds a quad at rsp + 0x20 (mov dword ptr [rsp + 0x20 + offset], 0) and passes it on: lea rdx, [rsp + 0x20]; call"""
    code = b"".join(bytes.fromhex("c78424") + struct.pack("<ii", 0x20 + o, 0) for o in wrote) + bytes.fromhex(give)
    return code + call(at + len(code), target) + b"\xc3"


def callers(n=5, target=QUAD, first=CALLERS, **kw):
    return {first + 0x100 * k: caller(first + 0x100 * k, target, **kw) for k in range(n)}


class FakeImage:
    def __init__(self, funcs):
        self.funcs, self.cs = funcs, Cs(CS_ARCH_X86, CS_MODE_64)

    def func_of(self, rva):
        base = max((b for b in self.funcs if b <= rva), default=None)
        if base is None or rva >= base + len(self.funcs[base]):
            raise P.PatchError(f"no function covers {rva:#x}")
        return base, base + len(self.funcs[base])

    def disasm(self, beg, end):
        base = max(b for b in self.funcs if b <= beg)
        return list(self.cs.disasm(self.funcs[base][beg - base:end - base], beg))


def find(monkeypatch, funcs, users=8):
    """users: how many calls the helper has, with those of the picture's painter and of the quads."""
    funcs = {PICTURE: call(PICTURE, HELPER) + b"\xc3", HELPER: b"\xc3", **funcs}
    have = sum(x.mnemonic == "call" and x.op_str == hex(HELPER) for b, c in funcs.items() for x in FakeImage(funcs).disasm(b, b + len(c)))
    for k in range(users - have):
        funcs[0x20000 + 0x10 * k] = call(0x20000 + 0x10 * k, HELPER) + b"\xc3"
    img = FakeImage(funcs)
    monkeypatch.setattr(P, "funcs_referencing", lambda img, text: {img.func_of(PICTURE)} if text == "the atlas built no tile" else set())
    monkeypatch.setattr(P, "_call_sites", lambda img, f: [
        x.address for b, c in img.funcs.items() for x in img.disasm(b, b + len(c)) if x.mnemonic == "call" and x.op_str == hex(f)])
    return P.sym_paint_quad(img)


def test_found(monkeypatch):
    assert find(monkeypatch, {QUAD: quad(), **callers()}) == QUAD


def test_read_from_rdx_itself(monkeypatch):
    assert find(monkeypatch, {QUAD: quad(keep="", reg="2"), **callers()}) == QUAD


@pytest.mark.parametrize("funcs", [
    {QUAD: quad(offsets=(0x4c, 0x54)), **callers()},                                # bounds without borders: a shadow, say
    {QUAD: quad(offsets=tuple(o + 8 for o in OFFSETS)), **callers()},               # another layout
    {QUAD: quad(keep="4889cf"), **callers()},                                       # read from the window (mov rdi, rcx)
    {QUAD: quad(more="488b8424d0030000"), **callers()},                             # a fifth argument: mov rax, [rsp + 0x3d0]
    {QUAD: quad(size=0x200), **callers()},                                          # far too small
    {QUAD: quad(helper=None), **callers()},                                         # not one of the painters
    {QUAD: quad(), **callers(4)},                                                   # too few build a quad
    {QUAD: quad(), **callers(wrote=(0, 0x4c, 0x6c))},                               # what they build has no corners
    {QUAD: quad(), **callers(give="488d542428")},                                   # something 8 bytes further on
    {QUAD: quad(), **callers(give="4889c2")},                                       # a pointer from elsewhere (mov rdx, rax)
])
def test_not_found(monkeypatch, funcs):
    with pytest.raises(P.PatchError, match="paint_quad: expected 1, found 0"):
        find(monkeypatch, funcs)


@pytest.mark.parametrize("users", [7, 61])
def test_the_helper_is_used_a_few_times(monkeypatch, users):
    with pytest.raises(P.PatchError, match="found 0"):
        find(monkeypatch, {QUAD: quad(), **callers()}, users=users)


def test_two_are_none(monkeypatch):
    with pytest.raises(P.PatchError, match="found 2"):
        find(monkeypatch, {QUAD: quad(), OTHER: quad(OTHER), **callers(), **callers(target=OTHER, first=CALLERS + 0x1000)})


def test_looked_for_on_windows_only_and_not_needed():
    assert "paint_quad" in {n for n, *_ in P.SYMBOLS} and "paint_quad" in C.declared("w") and "paint_quad" not in C.declared("l")
    assert "paint_quad" in P.OPTIONAL_SYMBOLS
