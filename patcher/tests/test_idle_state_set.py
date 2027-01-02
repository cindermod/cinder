"""phxpatch.sym_idle_state_set and sym_presence_send (CustomIdle's "remain in idle", runtime/plugins/customIdle/native.cpp).

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_idle_state_set.py`.
"""
import os
import struct
import sys

from capstone import CS_ARCH_X86, CS_MODE_64, Cs

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import phxpatch as P  # noqa: E402

POLL, SET, OTHER = 0x1000, 0x2000, 0x3000
COMPARE = bytes.fromhex("4839f1" "4180d501")       # cmp rcx, rsi; adc r13b, 1
ARGS = bytes.fromhex("4589e8" "4531c9")            # mov r8d, r13d; xor r9d, r9d
BODY = bytes.fromhex("4589c6" "4180fe02" "c3")     # mov r14d, r8d; cmp r14b, 2; ret


class FakeImage:
    def __init__(self, funcs):
        self.funcs = funcs

    def func_of(self, a):
        for beg, code in self.funcs.items():
            if beg <= a < beg + len(code):
                return beg, beg + len(code)
        raise P.PatchError(f"no function at {a:#x}")

    def disasm(self, beg, end):
        base = self.func_of(beg)[0]
        return Cs(CS_ARCH_X86, CS_MODE_64).disasm(self.funcs[base][beg - base:end - base], beg)


def _poll(*parts):
    code = b""
    for x in parts:
        code += x if isinstance(x, bytes) else b"\xe8" + struct.pack("<i", x - (POLL + len(code) + 5))
    return code + b"\xc3"


def _find(poll, body=BODY):
    saved = P._idle_timer
    P._idle_timer = lambda img: {"poll": POLL, "off": 0x20}
    try:
        return P.sym_idle_state_set(FakeImage({POLL: poll, SET: body, OTHER: BODY}))
    finally:
        P._idle_timer = saved


def _refused(*a):
    try:
        _find(*a)
    except P.PatchError as e:
        return str(e)
    return ""


def test_found():
    assert _find(_poll(COMPARE, ARGS, SET, OTHER)) == SET


def test_refusals():
    assert _refused(_poll(COMPARE, SET))                                  # called without the state
    assert _refused(_poll(ARGS, SET))                                     # no comparison before it
    assert _refused(_poll(COMPARE, OTHER, ARGS, SET))                     # another call comes first
    assert _refused(_poll(COMPARE, ARGS, SET, COMPARE, ARGS, OTHER))      # two of them
    assert "state 2" in _refused(_poll(COMPARE, ARGS, SET), bytes.fromhex("4589c6" "c3"))
    assert "inside" in _refused(_poll(COMPARE, ARGS, SET + 3))


# presence_send: set_idle -> the update of every account -> the update of one -> send, which the handler of RESUMED calls too.
ALL, ONE, SEND, RESUMED, LOG = 0x4000, 0x5000, 0x6000, 0x7000, 0x8000
CHANGED = bytes.fromhex("4531c0" "4531c9")                            # xor r8d, r8d; xor r9d, r9d
ALWAYS = bytes.fromhex("41b001" "4531c9")                             # mov r8b, 1; xor r9d, r9d
NAME = bytes.fromhex("b852455355" "3307" "b9554d4544" "334f03")       # "RESU" and "UMED", compared with the event's name
FLAGS = bytes.fromhex("4488442440" "44884c2441" "c3")                 # mov [rsp+0x40], r8b; mov [rsp+0x41], r9b; ret


def _code(beg, *parts):
    code = b""
    for x in parts:
        code += x if isinstance(x, bytes) else b"\xe8" + struct.pack("<i", x - (beg + len(code) + 5))
    return code + b"\xc3"


def _find_send(one=(CHANGED, SEND), resumed=(NAME, ALWAYS, SEND), send=FLAGS):
    funcs = {SET: _code(SET, ALL), ALL: _code(ALL, LOG, ONE), ONE: _code(ONE, *one), SEND: send,
             RESUMED: _code(RESUMED, *resumed), LOG: b"\xc3", OTHER: FLAGS}
    saved = P.sym_idle_state_set, P._callers
    P.sym_idle_state_set = lambda img: SET
    P._callers = lambda img, t: {f for f, c in funcs.items() for i in img.disasm(f, f + len(c)) if i.mnemonic == "call" and int(i.op_str, 16) == t}
    try:
        return P.sym_presence_send(FakeImage(funcs))
    finally:
        P.sym_idle_state_set, P._callers = saved


def _send_refused(**parts):
    try:
        _find_send(**parts)
    except P.PatchError as e:
        return str(e)
    return ""


def test_send_found():
    assert _find_send() == SEND


def test_send_refusals():
    assert "expected 1, found 0" in _send_refused(one=(ALWAYS, SEND))                          # the update doesn't send that way
    assert "expected 1, found 2" in _send_refused(one=(CHANGED, SEND, CHANGED, OTHER))         # two of them
    assert "two flags" in _send_refused(send=b"\xc3")
    assert "RESUMED" in _send_refused(resumed=(ALWAYS, SEND))                                   # the handler of something else
    assert "RESUMED" in _send_refused(resumed=(NAME, CHANGED, SEND))                            # only sent when it changed
    assert "RESUMED" in _send_refused(resumed=(NAME, ALWAYS, OTHER))


# Read by hand: input calls idle_state_set with state 0, reason 1, and only when you were idle.
def test_real_build():
    exe = os.environ.get("PHX_EXE_102170", os.path.expandvars(r"%LOCALAPPDATA%/Discord/phoenix-2.0.102170/Discord.exe"))
    if not os.path.isfile(exe):
        print(f"skip  102170: no {exe}")
        return
    img = P.open_image(exe)
    assert P.sym_idle_state_set(img) == 0xc7b6ee0
    assert P.sym_presence_send(img) == 0xc7b7850


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok   ", name)
