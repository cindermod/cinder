"""The alternates phxpatch's finders take on 2.0.102033 (canary), on code made up here in the
shape of that build's (the real builds are checked in test_build_scans.py, CINDER_TEST_PHOENIX).
These are the Windows ones (the trusted-link check is in test_always_trust.py); the Linux ones are
cinder-scan's, tested in scanner/src/finders:
- _settings: the sidebar reads a category's (pages, count) with the table in any register,
  `mov rax, [rsi + r14 + 0x30]; mov rcx, [rsi + r14 + 0x38]` (2.0.101989: `[rsi + rcx + ..]`);
- _win_switch: two Switch::new(&str, bool) copies with different code (one gets its default style
  from a helper) are taken, the most called, when they write the same layout and call the same
  inner part builder.
Run with `python -m pytest patcher/tests` or `python patcher/tests/test_canary_drift.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, struct, sys

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
from capstone import Cs, CS_ARCH_X86, CS_MODE_64  # noqa: E402
import phxpatch as P  # noqa: E402

CS = Cs(CS_ARCH_X86, CS_MODE_64)


def call(at, pos, target):
    return (b"\xe8" + struct.pack("<i", target - (at + pos + 5))).hex()


# --- Windows: the settings sidebar ---------------------------------------------------------------
import numpy as np  # noqa: E402

WTITLE, WSIDE, WVEC, WTABLE, WKEY, WBASE = 0x9000, 0x3000, 0xa000, 0x40000, 0x50000, 0x140000000


def wsidebar(pair=("4a8b443630", "4a8b4c3638")):
    """lea r14, [rip + table]; mov rax, [rsi + r14 + 0x30]; mov rcx, [rsi + r14 + 0x38]; call vec;
    call title; lea rcx, [rip + icons]; mov si, word ptr [rcx + rax*2]; ret"""
    out = bytearray()
    def put(h):
        out.extend(bytes.fromhex(h))
    def to(t):
        out.extend(bytes.fromhex(call(WSIDE, len(out), t)))
    put("4c8d35" + struct.pack("<i", WTABLE - (WSIDE + 7)).hex())
    put(pair[0]); put(pair[1]); to(WVEC); to(WTITLE)
    put("488d0d00100000"); put("668b3441"); put("c3")
    return bytes(out)


class WinImage:
    base = WBASE

    def __init__(self, code, path):
        self.code, self.path = code, path

    def strings(self, text):
        return [WKEY] if text == "USER_SETTINGS_USER_SECTION" else []

    def refs(self, rva):
        return [WSIDE + 1] if rva == WTABLE else []

    def func_of(self, rva):
        if WSIDE <= rva < WSIDE + len(self.code):
            return WSIDE, WSIDE + len(self.code)
        raise P.PatchError(f"no function at {rva:#x}")

    def disasm(self, beg, end):
        return list(CS.disasm(self.code[:end - beg], beg))


def settings(code, path):
    key = "USER_SETTINGS_USER_SECTION"
    q = np.zeros(16, dtype=np.uint64)
    q[1], q[2], q[4], q[7] = WBASE + WKEY, len(key), 7, 3        # the first entry, at table = sec + 0
    saved = P._settings_title_fn, P._qwords
    P._settings_title_fn = lambda img: WTITLE
    P._qwords = lambda img: [(WTABLE, q)]
    try:
        return P._settings(WinImage(code, path))
    finally:
        P._settings_title_fn, P._qwords = saved


def test_settings_sidebar_table_in_any_register():
    code = wsidebar()
    ops = [(x.mnemonic, x.op_str) for x in CS.disasm(code, WSIDE)]
    assert ops[1:3] == [("mov", "rax, qword ptr [rsi + r14 + 0x30]"), ("mov", "rcx, qword ptr [rsi + r14 + 0x38]")]
    got = settings(code, "canary-r14")
    assert got["sidebar"] == WSIDE and got["table"] == WTABLE and got["vec"] == WVEC
    # 2.0.101989's, the table indexed by rcx
    got = settings(wsidebar(("488b440e30", "488b4c0e38")), "stable-rcx")
    assert got["vec"] == WVEC


def test_settings_sidebar_refusals():
    try:
        settings(wsidebar(("4a8b443630", "488b4c0e38")), "mixed")   # (pages, count) from two different bases
        assert False, "a page list read from two places"
    except P.PatchError as e:
        assert "page-vec builder" in str(e)


# --- Windows: Switch::new copies -----------------------------------------------------------------
SW_A, SW_B, STYLE_A, STYLE_B, INNER, INNER2, MEMCPY = 0x11000, 0x12000, 0x13000, 0x14000, 0x15000, 0x16000, 0x17000
TEXT_RVA = 0x10000


def switch(at, style, inner):
    """2.0.102033's Switch::new head: tag 0x18 and the id from rdx/r8 on the stack, `mov bl, r9b`;
    call style; call inner; checked at +0x258, +0x25b = 2, the on_change slot +0x248 cleared,
    `mov r8d, 0x1f0`; call memcpy; ret"""
    out = bytearray()
    def put(h):
        out.extend(bytes.fromhex(h))
    def to(t):
        out.extend(bytes.fromhex(call(at, len(out), t)))
    put("c6858803000018"); put("48899590030000"); put("4c898598030000"); put("4488cb")
    to(style); to(inner)
    put("889e58020000"); put("c6865b02000002"); put("48c78648020000" + "00000000"); put("41b8f0010000")
    to(MEMCPY); put("c3")
    return bytes(out)


class TextImage:
    text_rva = TEXT_RVA

    def __init__(self, funcs):
        self.funcs = funcs
        size = max(a + len(c) for a, c in funcs.items()) - TEXT_RVA
        self._text_bytes = bytearray(size)
        for a, c in funcs.items():
            self._text_bytes[a - TEXT_RVA:a - TEXT_RVA + len(c)] = c
        self._text_bytes = bytes(self._text_bytes)

    def func_of(self, rva):
        for a, c in self.funcs.items():
            if a <= rva < a + len(c):
                return a, a + len(c)
        raise P.PatchError(f"no function at {rva:#x}")

    def disasm(self, beg, end):
        return list(CS.disasm(self.funcs[beg][:end - beg], beg))


def win_switch(funcs, calls):
    saved = P._call_sites, P.same_code
    P._call_sites = lambda img, f: [0] * calls.get(f, 0)
    P.same_code = lambda img, rvas: False
    try:
        return P._win_switch(TextImage(funcs))
    finally:
        P._call_sites, P.same_code = saved


def test_switch_copies_with_one_inner_builder():
    a, b = switch(SW_A, STYLE_A, INNER), switch(SW_B, STYLE_B, INNER)
    ops = [(x.mnemonic, x.op_str) for x in CS.disasm(a, SW_A)]
    assert ops[:4] == [("mov", "byte ptr [rbp + 0x388], 0x18"), ("mov", "qword ptr [rbp + 0x390], rdx"),
                       ("mov", "qword ptr [rbp + 0x398], r8"), ("mov", "bl, r9b")]
    got = win_switch({SW_A: a, SW_B: b}, {SW_A: 86, SW_B: 6})
    assert got == {"fn": SW_A, "checked": 0x258, "inner": 0x1f0, "size": 0x260, "slot": 0x248}
    assert win_switch({SW_A: a, SW_B: b}, {SW_A: 6, SW_B: 86})["fn"] == SW_B


def test_switch_copies_refusals():
    a = switch(SW_A, STYLE_A, INNER)
    try:
        win_switch({SW_A: a, SW_B: switch(SW_B, STYLE_B, INNER2)}, {SW_A: 86, SW_B: 6})   # another inner builder
        assert False, "two Switch::new with different inner parts"
    except P.PatchError as e:
        assert "found 2" in str(e)


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
