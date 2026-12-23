"""phxpatch.sym_loading_tip_text (LoadingQuotes' hook target, runtime/core/loading_quotes.cpp).

On code made up here: the checks it makes before core writes the tip itself (one caller, the
bounds check on idx in rdx, `out = {0, SmolStr}` stores through the register holding rcx, each
copying a whole 24-byte SmolStr a call returned). On the
Discord builds, when they are on this machine (_ref/phoenix-2.0.<build>, or
PHX_EXE_<build>): that it finds the function read by hand on each (skipped, saying so, without them).
Run with `python -m pytest patcher/tests` or `python patcher/tests/test_loading_tip.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, sys

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
from capstone import Cs, CS_ARCH_X86, CS_MODE_64  # noqa: E402
import phxpatch as P  # noqa: E402

TIP, RENDER = 0x1000, 0x2000
HEAD = bytes.fromhex("55" "4889ce" "4883fa39" "7710")      # push rbp; mov rsi, rcx; cmp rdx, 0x39; ja
# call f; mov rax, [rbp+0x50]; mov [rsi+0x18], rax; movups xmm0, [rbp+0x40]: a SmolStr from a call
COPY = bytes.fromhex("e800000000" "488b4550" "48894618" "0f104540")
BARE_MOV = bytes.fromhex("0f114608" "48c70600000000")      # movups [rsi+8], xmm0; mov qword [rsi], 0
STORE_MOV = COPY + BARE_MOV
STORE_AND = COPY + bytes.fromhex("0f114608" "48832600")    # movups [rsi+8], xmm0; and qword [rsi], 0
STORE_ONE = COPY + bytes.fromhex("0f114608" "48c70601000000")   # tag 1
RET = bytes.fromhex("c3")


class FakeImage:
    def __init__(self, code):
        self.code = code
        self.cs = Cs(CS_ARCH_X86, CS_MODE_64)

    def func_of(self, rva):
        return (TIP, TIP + len(self.code)) if TIP <= rva < TIP + len(self.code) else (RENDER, RENDER + 0x100)

    def disasm(self, beg, end):
        lo, hi = beg - TIP, min(end - TIP, len(self.code))
        return list(self.cs.disasm(self.code[lo:hi], beg))


def _find(code, callers=frozenset({RENDER})):
    saved = P._string_funcs, P._callers
    P._string_funcs = lambda img, text: {TIP} if text == "LOADING_LINE_1" else {RENDER}
    P._callers = lambda img, target: set(callers)
    try:
        return P.sym_loading_tip_text(FakeImage(code))
    finally:
        P._string_funcs, P._callers = saved


def _refused(code, **kw):
    try:
        _find(code, **kw)
    except P.PatchError as e:
        return str(e)
    return None


def test_found_with_either_tag_zero_store():
    assert _find(HEAD + STORE_MOV + STORE_AND + RET) == TIP
    assert _find(HEAD + STORE_AND + STORE_AND + RET) == TIP


def test_another_caller_is_refused():
    assert "connecting screen" in _refused(HEAD + STORE_MOV + STORE_MOV + RET, callers={RENDER, 0x3000})


def test_no_bounds_check_is_refused():
    no_cmp = bytes.fromhex("55" "4889ce" "90909090" "9090")
    assert "cmp rdx" in _refused(no_cmp + STORE_MOV + STORE_MOV + RET)


def test_stores_through_another_register_or_other_tags_are_refused():
    assert "stores" in _refused(HEAD + STORE_ONE + STORE_ONE + RET)
    via_rdi = bytes.fromhex("0f114708" "48c70700000000")   # [rdi], not the register holding out
    assert "stores" in _refused(HEAD + via_rdi + via_rdi + RET)


def test_stores_not_copying_a_whole_smolstr_from_a_call_are_refused():
    assert "stores" in _refused(HEAD + BARE_MOV + BARE_MOV + RET)
    no_call = COPY[5:] + BARE_MOV                              # the 24-byte copy, but no call before it
    assert "stores" in _refused(HEAD + no_call + no_call + RET)
    no_hi = COPY[:9] + COPY[13:] + BARE_MOV                    # only 16 of the 24 bytes
    assert "stores" in _refused(HEAD + no_hi + no_hi + RET)


# Read by hand (docs: the strings research) on each build; the finder must land on the same.
REF = os.path.join(os.path.dirname(PATCHER), "_ref")
BUILDS = {
    "101321": (os.path.join(REF, "phoenix-2.0.101321", "Discord.exe"), 0x77dd57b),
    "101652": (os.path.join(REF, "phoenix-2.0.101652", "Discord.exe"), 0x852283f),
    "101989": (os.path.join(REF, "phoenix-2.0.101989", "Discord.exe"), 0x8802e34),
}


def test_real_builds():
    for build, (default, rva) in BUILDS.items():
        exe = os.environ.get(f"PHX_EXE_{build}", default)
        if not os.path.isfile(exe):
            print(f"skip  {build}: no {exe}")
            continue
        assert P.sym_loading_tip_text(P.Image(exe)) == rva, build


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print(f"ok    {name}")
