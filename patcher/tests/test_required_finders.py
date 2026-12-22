"""phxpatch._gateway_ws (gateway_ws_next and the field ws_message_tag) and sym_rest_future_drop, on
code and a vtable made up here in the shape of 2.0.101989's. What leads to them (gateway_poll, the
functions a string is referenced by) is stubbed; the real builds are checked in test_build_scans.py.
Run with `python -m pytest patcher/tests` or `python patcher/tests/test_required_finders.py`.
"""
import os
import struct
import sys

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import numpy as np  # noqa: E402
from capstone import CS_ARCH_X86, CS_MODE_64, Cs  # noqa: E402
import phxpatch as P  # noqa: E402

BASE = 0x140000000
POLL, NEXT, DECODE_TEXT, TEXT_END = 0x1000, 0x2000, 0x3000, 0x4000


class FakeImage:
    is_elf = False
    base = BASE
    text_rva = 0x1000

    def __init__(self, funcs=None):
        self.cs = Cs(CS_ARCH_X86, CS_MODE_64)
        self.funcs = funcs or {}
        self.data = bytearray(TEXT_END)
        for at, code in self.funcs.items():
            self.data[at:at + len(code)] = code
        self.text = self.data[self.text_rva:]

    def rva_to_off(self, rva):
        if not 0 <= rva < len(self.data):
            raise P.PatchError(f"rva {rva:#x} not in any section")
        return rva

    def func_of(self, rva):
        for b, c in self.funcs.items():
            if b <= rva < b + len(c):
                return b, b + len(c)
        raise P.PatchError(f"no function covers {rva:#x}")

    def disasm(self, beg, end):
        return list(self.cs.disasm(bytes(self.data[beg:end]), beg))


def stubbed(find, img, **stubs):
    saved = {n: getattr(P, n) for n in stubs}
    for n, f in stubs.items():
        setattr(P, n, f)
    try:
        return find(img)
    finally:
        for n, f in saved.items():
            setattr(P, n, f)


def poll(kinds, message=(3,), first=0x18):
    """gateway_poll: call NEXT; cmp rsi, -2; mov rax, rsi; sub rax, first; mov ecx, kinds; lea rdx, [table];
    ret; the cases (those in `message`: call DECODE_TEXT; ret, the others: ret); the jump table."""
    code = bytearray()
    code += b"\xe8" + struct.pack("<i", NEXT - (POLL + 5))
    code += bytes.fromhex("4883fefe 4889f0 4883e8") + bytes([first]) + b"\xb9" + struct.pack("<I", kinds)
    lea = len(code)
    code += bytes(7) + b"\xc3"
    cases = []
    for k in range(kinds):
        cases.append(len(code))
        if k in message:
            code += b"\xe8" + struct.pack("<i", DECODE_TEXT - (POLL + len(code) + 5))
        code += b"\xc3"
    table = len(code)
    for c in cases:
        code += struct.pack("<i", c - table)
    code[lea:lea + 7] = bytes.fromhex("488d15") + struct.pack("<i", table - (lea + 7))
    return bytes(code)


def ws(code):
    return stubbed(P._gateway_ws, FakeImage({POLL: code}), sym_gateway_poll=lambda img: POLL,
                   sym_gateway_decode_text=lambda img: DECODE_TEXT)


def test_gateway_ws_reads_every_number_of_kinds():
    """5 to 12 kinds of stream item are allowed; capstone prints the counts from 10 on as 0xa, 0xb, 0xc."""
    for kinds in range(5, 13):
        assert ws(poll(kinds)) == {"next": NEXT, "message_tag": 0x18 + 3}, kinds
        assert ws(poll(kinds, message=(kinds - 1,))) == {"next": NEXT, "message_tag": 0x18 + kinds - 1}, kinds


def test_gateway_ws_refusals():
    for code, why in ((poll(4), "found 0"), (poll(13), "found 0"), (poll(10, first=0x41), "found 0"),
                      (poll(10, message=()), "found []"), (poll(10, message=(3, 9)), "found [3, 9]")):
        try:
            got = ws(code)
        except P.PatchError as e:
            assert why in str(e), (why, str(e))
        else:
            raise AssertionError(f"{why}: got {got}")


REST_POLL = 0x1800
VTABLE = 0x8000


def rest_drop(entry):
    """sym_rest_future_drop where the request future's vtable is {entry, 0x1f10, 8, REST_POLL}."""
    q = np.array([0, entry, 0x1F10, 8, BASE + REST_POLL, 0], dtype=np.uint64)
    return stubbed(P.sym_rest_future_drop, FakeImage(), _qwords=lambda img: [(VTABLE - 8, q)],
                   funcs_referencing=lambda img, text: {(0x1100, 0x1200)}, _callers_upto=lambda img, f, goal, depth: {REST_POLL})


def test_rest_future_drop():
    assert rest_drop(BASE + 0x1400) == 0x1400


def test_rest_future_without_a_drop_function():
    for entry in (0, BASE, BASE + TEXT_END):    # none (what Rust writes for nothing to drop), and outside .text
        try:
            got = rest_drop(entry)
        except P.PatchError as e:
            assert "no drop function" in str(e)
        else:
            raise AssertionError(f"entry {entry:#x} gave {got:#x}")


def test_a_vtable_without_drop_does_not_stop_the_scan():
    """symbols() lists it as this symbol's error and goes on with the next."""
    img = FakeImage()
    img.path = "discord.exe"
    q = np.array([0, 0, 0x1F10, 8, BASE + REST_POLL, 0], dtype=np.uint64)
    todo = [s for s in P.SYMBOLS if s[0] in ("rest_future_drop", "rest_future_poll")]
    order = sorted(todo, key=lambda s: s[0])    # drop before poll
    out, errors = stubbed(P.symbols, img, SYMBOLS=order, FAST_PATTERNS=set(), ANCHORS={}, _qwords=lambda i: [(VTABLE - 8, q)],
                          funcs_referencing=lambda i, t: {(0x1100, 0x1200)}, _callers_upto=lambda i, f, g, d: {REST_POLL})
    assert out == {"rest_future_poll": {"rva": REST_POLL, "head": "00" * 16}}
    assert [n for n, _ in errors] == ["rest_future_drop"]


if __name__ == "__main__":
    for n, f in list(globals().items()):
        if n.startswith("test_"):
            f()
            print("ok", n)
