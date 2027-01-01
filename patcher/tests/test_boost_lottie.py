"""The starts of the boost animations (phxpatch._lottie_new, for ui/theme_boost.cpp), on code made up here. No Discord files."""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, struct, sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from capstone import Cs, CS_ARCH_X86, CS_MODE_64  # noqa: E402
import phxpatch as P  # noqa: E402

USER, NEW, OTHER, COPY, TEXT = 0x1000, 0x2000, 0x3000, 0x4000, 0x9000
PATH = "lottie/made_up.json"
SIZE_KNOWN = bytes.fromhex("c744242000004443")      # mov dword ptr [rsp + 0x20], 0x43440000 (196.0)
SIZE_GIVEN = bytes.fromhex("f30f114c2420")          # movss dword ptr [rsp + 0x20], xmm1


def call(at, target):
    return b"\xe8" + struct.pack("<i", target - (at + 5))


def user(size=SIZE_KNOWN, targets=(NEW,)):
    """lea r8, [rip + TEXT]; mov r9d, 0x13; then for each target: the size, call target."""
    code = bytes.fromhex("4c8d05") + struct.pack("<i", TEXT - (USER + 7)) + bytes.fromhex("41b913000000")
    for t in targets:
        code += size
        code += call(USER + len(code), t)
    return code + b"\xc3"


def new(at=NEW, path="4c89c2" "4d89c8", read="f30f104540", more=""):
    """push rbp; push rsi; push rdi; sub rsp, 0x70; lea rbp, [rsp + 0x70]; mov rsi, rcx; mov rdx, r8; mov r8, r9;
    call COPY; movss xmm0, [rbp + 0x40] (stack slot 5); movss [rsi + 0x78], xmm0; mov rax, rsi; ret."""
    code = bytes.fromhex("55" "56" "57" "4883ec70" "488d6c2470" "4889ce" + path)
    code += call(at + len(code), COPY)
    return code + bytes.fromhex(read + "f30f114678" + more + "4889f0" "c3")


class FakeImage:
    def __init__(self, funcs, users=(USER,)):
        self.funcs, self.users, self.cs = funcs, users, Cs(CS_ARCH_X86, CS_MODE_64)

    def func_of(self, rva):
        base = max((b for b in self.funcs if b <= rva), default=None)
        if base is None or rva >= base + len(self.funcs[base]):
            raise P.PatchError(f"no function covers {rva:#x}")
        return base, base + len(self.funcs[base])

    def disasm(self, beg, end):
        base = max(b for b in self.funcs if b <= beg)
        return list(self.cs.disasm(self.funcs[base][beg - base:end - base], beg))

    def strings(self, text):
        return [TEXT] if text == PATH else []

    def refs(self, rva):
        return list(self.users) if rva == TEXT else []


def find(monkeypatch, funcs, **kw):
    img = FakeImage({COPY: b"\xc3", **funcs}, **kw)
    monkeypatch.setattr(P, "_call_sites", lambda img, f: [
        x.address for b, c in img.funcs.items() for x in img.disasm(b, b + len(c)) if x.mnemonic == "call" and x.op_str == hex(f)])
    return P._lottie_new(img, PATH, "it")


@pytest.mark.parametrize("size", [SIZE_KNOWN, SIZE_GIVEN])
def test_found(monkeypatch, size):
    assert find(monkeypatch, {USER: user(size), NEW: new()}) == NEW


def test_another_call_of_the_user_is_not_it(monkeypatch):
    other = new(OTHER, path="4c89ca" "4d89c8")      # mov rdx, r9: it gets something else
    assert find(monkeypatch, {USER: user(targets=(OTHER, NEW, COPY)), NEW: new(), OTHER: other}) == NEW


@pytest.mark.parametrize("funcs, says", [
    ({USER: user(), NEW: new(path="4d89c8" "4c89c2")}, "found 0"),                       # r8 is gone before it is used
    ({USER: user(), NEW: new(read="8b454090")}, "found 0"),                              # slot 5 is no float
    ({USER: user(), NEW: new(more="488b4548")}, "found 0"),                              # a slot 6 as well
    ({USER: user(), NEW: new(more="90" * 0x200)}, "found 0"),                            # far too long
    ({USER: user(b""), NEW: new()}, "found 0"),                                          # no size passed
    ({USER: user(bytes.fromhex("c744242001000000")), NEW: new()}, "found 0"),            # a whole number, no size
    ({USER: user(SIZE_KNOWN + bytes.fromhex("c744242801000000")), NEW: new()}, "found 0"),   # a sixth argument
    ({USER: user(targets=(NEW, OTHER)), NEW: new(), OTHER: new(OTHER)}, "found 2"),      # unclear which
])
def test_not_found(monkeypatch, funcs, says):
    with pytest.raises(P.PatchError, match=says):
        find(monkeypatch, funcs)


@pytest.mark.parametrize("users, says", [((), "found 0"), ((USER, OTHER), "found 2")])
def test_one_function_uses_the_path(monkeypatch, users, says):
    with pytest.raises(P.PatchError, match="the function using.*" + says):
        find(monkeypatch, {USER: user(), NEW: new(), OTHER: new(OTHER)}, users=users)


def test_both_are_looked_for():
    finders = {n: f for n, f, *_ in P.SYMBOLS}
    assert finders["boost_peek_lottie"] is P.sym_boost_peek_lottie and finders["boost_row_lottie"] is P.sym_boost_row_lottie
