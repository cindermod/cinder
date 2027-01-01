"""phxpatch.sym_jump_rejection_for_message and _jump_rejection_shape (NoUnblockToJump,
runtime/plugins/noUnblockToJump/native.cpp).

On code made up here in the shape of 2.0.101989's (0xcd73120):
- the check, for_message(out, store, message) -> out: `mov rsi, rcx` early; Blocked and Ignored
  written as `movabs rax, 0x8000000000000001/2; mov qword ptr [rsi], rax`; the spammer flag tested
  (`and r14d, 0x100000`); allowed as `movabs rax, 0x8000000000000000; mov qword ptr [rsi], rax`;
  `mov rax, rsi; ret`;
- pins' Jump (a function with a panic Location in discord-desktop-chat's nav/pins.rs) calling it,
  next to other calls.
That the finder takes it, and what it refuses. The pins.rs Location is the Location helper's work,
stubbed here; the real build is checked in test_build_scans.py (CINDER_TEST_PHOENIX).
Run with `python -m pytest patcher/tests` or `python patcher/tests/test_no_unblock_to_jump.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, struct, sys

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
from capstone import Cs, CS_ARCH_X86, CS_MODE_64  # noqa: E402
import phxpatch as P  # noqa: E402

PINS, CHECK, OTHER, DECOY, PINS2, STUB = (0x1000 * n for n in range(1, 7))
KEEP = "4889ce"                                   # mov rsi, rcx
BLOCKED = "48b80100000000000080" "488906"         # movabs rax, 0x8000000000000001; mov qword ptr [rsi], rax
IGNORED = "48b80200000000000080" "488906"         # .. 0x8000000000000002
ALLOWED = "48b80000000000000080" "488906"         # .. 0x8000000000000000
SPAM = "4181e600001000"                           # and r14d, 0x100000
RET = "4889f0" "5d" "c3"                          # mov rax, rsi; pop rbp; ret


def call(at, pos, target):
    return b"\xe8" + struct.pack("<i", target - (at + pos + 5))


def code(at, parts):
    """parts: bytes, hex strings, or ("call", target)."""
    out = bytearray()
    for p in parts:
        if isinstance(p, tuple):
            out += call(at, len(out), p[1])
        else:
            out += bytes.fromhex(p) if isinstance(p, str) else p
    return bytes(out)


def check_fn(at=CHECK, keep=KEEP, parts=(BLOCKED, IGNORED, SPAM, ALLOWED), ret=RET):
    """push rbp; `keep`; call STUB (is blocked); `parts` in order; `ret`."""
    return lambda: code(at, ["55", keep, ("call", STUB)] + list(parts) + [ret])


def pins(targets=(OTHER, CHECK), at=PINS):
    return lambda: code(at, [("call", t) for t in targets] + ["c3"])


class FakeImage:
    def __init__(self, funcs):
        self.cs = Cs(CS_ARCH_X86, CS_MODE_64)
        self.code = {at: make() for at, make in funcs.items()}
        self.code.setdefault(STUB, b"\xc3")
        self.code.setdefault(OTHER, b"\x31\xc0\xc3")

    def func_of(self, rva):
        for b, c in self.code.items():
            if b <= rva < b + len(c):
                return b, b + len(c)
        raise P.PatchError(f"no function covers {rva:#x}")

    def disasm(self, beg, end):
        return list(self.cs.disasm(self.code[beg][:end - beg], beg))


def run(funcs, located=(PINS,), name="pins.rs"):
    img = FakeImage(funcs)
    saved = P._location_funcs_any
    asked = []

    def located_for(im, path):
        asked.append(path)
        return set(located) if path.endswith("discord-desktop-chat/src\\nav\\" + name) else set()
    P._location_funcs_any = located_for
    try:
        return P.sym_jump_rejection_for_message(img), asked
    finally:
        P._location_funcs_any = saved


def refused(funcs, **kw):
    try:
        run(funcs, **kw)
    except P.PatchError as e:
        return str(e)
    return None


REAL = {PINS: pins(), CHECK: check_fn()}


def test_made_up_code_decodes_as_meant():
    img = FakeImage(REAL)
    ops = [(i.mnemonic, i.op_str) for i in img.disasm(*img.func_of(CHECK))]
    assert ops == [("push", "rbp"), ("mov", "rsi, rcx"), ("call", f"{STUB:#x}"),
                   ("movabs", "rax, 0x8000000000000001"), ("mov", "qword ptr [rsi], rax"),
                   ("movabs", "rax, 0x8000000000000002"), ("mov", "qword ptr [rsi], rax"),
                   ("and", "r14d, 0x100000"),
                   ("movabs", "rax, 0x8000000000000000"), ("mov", "qword ptr [rsi], rax"),
                   ("mov", "rax, rsi"), ("pop", "rbp"), ("ret", "")]


def test_finds_the_check_pins_calls():
    found, asked = run(REAL)
    assert found == CHECK
    assert asked == [P._DESKTOP + "discord-desktop-chat/src\\nav\\" + n for n in ("pins.rs", "pins\\pin_view.rs")]


def test_pins_in_a_file_of_their_own():
    """Canary 2.0.102318 has pins' Jump in nav/pins/pin_view.rs."""
    assert run(REAL, name="pins\\pin_view.rs")[0] == CHECK
    assert "found 0" in str(refused(REAL, name="pins\\other.rs"))


def test_the_order_of_the_answers_does_not_matter():
    assert run({**REAL, CHECK: check_fn(parts=(SPAM, ALLOWED, IGNORED, BLOCKED))})[0] == CHECK


def test_a_shaped_function_pins_does_not_call_is_not_taken():
    assert run({**REAL, DECOY: check_fn(at=DECOY)})[0] == CHECK
    assert "found 0" in refused({PINS: pins(targets=(OTHER,)), DECOY: check_fn(at=DECOY)})


def test_refusals():
    def without(part):
        return check_fn(parts=[p for p in (BLOCKED, IGNORED, SPAM, ALLOWED) if p != part])
    assert "found 0" in refused({**REAL, CHECK: without(BLOCKED)})           # no Blocked answer
    assert "found 0" in refused({**REAL, CHECK: without(IGNORED)})           # no Ignored answer
    assert "found 0" in refused({**REAL, CHECK: without(ALLOWED)})           # no allowed answer: the tag the hook writes
    assert "found 0" in refused({**REAL, CHECK: without(SPAM)})              # no spammer flag test
    assert "found 0" in refused({**REAL, CHECK: check_fn(ret="4889f8" "5d" "c3")})   # returns rdi, not out
    other_reg = "48b80000000000000080" "488907"                               # allowed written to [rdi]
    assert "found 0" in refused({**REAL, CHECK: check_fn(parts=(BLOCKED, IGNORED, SPAM, other_reg))})
    assert "found 0" in refused({**REAL, CHECK: check_fn(keep=KEEP + "4889cf")})   # rcx kept twice: not that ABI
    other_tag = "48b80300000000000080" "488906"                               # a fourth tag: another enum
    assert "found 0" in refused({**REAL, CHECK: check_fn(parts=(BLOCKED, IGNORED, SPAM, ALLOWED, other_tag))})
    assert "found 0" in refused(REAL, located=())                            # no pins.rs function


def test_two_candidates_are_refused():
    two = {PINS: pins(targets=(CHECK, DECOY)), CHECK: check_fn(), DECOY: check_fn(at=DECOY)}
    assert "found 2" in refused(two)
    split = {PINS: pins(targets=(CHECK,)), PINS2: pins(targets=(DECOY,), at=PINS2), CHECK: check_fn(), DECOY: check_fn(at=DECOY)}
    assert "found 2" in refused(split, located=(PINS, PINS2))


def test_declared_and_registered():
    import cinder_symbols
    assert ("jump_rejection_for_message", "w", "") in [x for _, g in cinder_symbols.GROUPS for x in g]
    assert ("jump_rejection_for_message", P.sym_jump_rejection_for_message, "discord.exe") in P.SYMBOLS


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print(f"ok    {name}")
