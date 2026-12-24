"""The alternates phxpatch's finders take on 2.0.102033 (canary), on code made up here in the
shape of that build's (the real builds are checked in test_build_scans.py, CINDER_TEST_PHOENIX).
Windows (the trusted-link check is in test_always_trust.py):
- _settings: the sidebar reads a category's (pages, count) with the table in any register,
  `mov rax, [rsi + r14 + 0x30]; mov rcx, [rsi + r14 + 0x38]` (2.0.101989: `[rsi + rcx + ..]`);
- _win_switch: two Switch::new(&str, bool) copies with different code (one gets its default style
  from a helper) are taken, the most called, when they write the same layout and call the same
  inner part builder.
Linux:
- _lx_moved_string: the settings footer moves the copied text's String into the slot it passes in
  rcx (`lea rcx, [rsp + A]; mov [rcx + 0x10], rax; movaps [rcx], xmm0`), where 2.0.101989 passes
  the slot it was built in;
- _lx_inline_icons: the settings sidebar reads the page icon table itself right after the page
  title call, where 2.0.101989 calls icon(page);
- _lxn: when the optional text field finders fail (2.0.102086: ui_app_notify), the names they
  would have set raise PatchError with their error, not KeyError, so the other lookups go on;
- _lx_stores_id_pair: App::notify (ui_app_notify) stores its entity id's high half from edx
  itself (2.0.102086), where 2.0.102033 copies it to ecx first.
Run with `python -m pytest patcher/tests` or `python patcher/tests/test_canary_drift.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, struct, sys

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
from capstone import Cs, CS_ARCH_X86, CS_MODE_64  # noqa: E402
import phxpatch as P  # noqa: E402

CS = Cs(CS_ARCH_X86, CS_MODE_64)
BASE, TITLE, SIDEBAR = 0x1000, 0x8000, 0x2000


def dis(hexes, at=BASE):
    return list(CS.disasm(bytes.fromhex("".join(hexes)), at))


# 2.0.102033's footer, from the load of the String's last qword to the version element's builder call
LOAD_HI = "488b842448020000"       # mov rax, qword ptr [rsp + 0x248]
LEA_RCX = "488d8c24600a0000"       # lea rcx, [rsp + 0xa60]
STORE_HI = "48894110"              # mov qword ptr [rcx + 0x10], rax
LOAD_LO = "0f10842438020000"       # movups xmm0, xmmword ptr [rsp + 0x238]
STORE_LO = "0f2901"                # movaps xmmword ptr [rcx], xmm0
MISC = "41b501"                    # mov r13b, 1
KV = "488d3500100000"              # lea rsi, [rip + 0x1000] ("settings-footer-version")
ARGS = ["488dbc24e0020000", "ba17000000"]   # lea rdi, [rsp + 0x2e0]; mov edx, 0x17
CALL = "e800000000"


def footer(before=(LOAD_HI, LEA_RCX, STORE_HI, LOAD_LO, STORE_LO, MISC), args=ARGS):
    ins = dis(["90", *before, KV, *args, CALL])
    kv = next(k for k, x in enumerate(ins) if x.op_str.startswith("rsi, [rip"))
    kb = next(k for k, x in enumerate(ins) if x.mnemonic == "call")
    return ins, kv, kb


def test_footer_code_decodes_as_meant():
    ins, kv, kb = footer()
    assert [(x.mnemonic, x.op_str) for x in ins[1:kv]] == [
        ("mov", "rax, qword ptr [rsp + 0x248]"), ("lea", "rcx, [rsp + 0xa60]"), ("mov", "qword ptr [rcx + 0x10], rax"),
        ("movups", "xmm0, xmmword ptr [rsp + 0x238]"), ("movaps", "xmmword ptr [rcx], xmm0"), ("mov", "r13b, 1")]
    assert kb == kv + 3


def test_moved_string():
    assert P._lx_moved_string(*footer()) == "0x238"
    # the halves moved in the other order
    assert P._lx_moved_string(*footer((LEA_RCX, LOAD_LO, STORE_LO, LOAD_HI, STORE_HI, MISC))) == "0x238"


def test_moved_string_refusals():
    # the last qword from another String
    assert P._lx_moved_string(*footer(("488b842450020000", LEA_RCX, STORE_HI, LOAD_LO, STORE_LO, MISC))) is None
    # only the first 16 bytes moved
    assert P._lx_moved_string(*footer((LEA_RCX, LOAD_LO, STORE_LO, MISC))) is None
    # rcx set again before the call
    assert P._lx_moved_string(*footer(args=ARGS + ["4889d9"])) is None
    # rcx not a stack slot
    assert P._lx_moved_string(*footer((LOAD_HI, "488d0b", STORE_HI, LOAD_LO, STORE_LO, MISC))) is None
    # no lea rcx at all (2.0.101989 passes it after kv; the caller looks there first)
    assert P._lx_moved_string(*footer((LOAD_HI, LOAD_LO, MISC))) is None


def call(at, pos, target):
    return (b"\xe8" + struct.pack("<i", target - (at + pos + 5))).hex()


PAGE = "0fb6742407"                # movzx esi, byte ptr [rsp + 7]
OUT = "488dbc2420060000"           # lea rdi, [rsp + 0x620]
REREAD = "0fb6442407"              # movzx eax, byte ptr [rsp + 7]
LEA_ICONS = "488d0d00400000"       # lea rcx, [rip + 0x4000]
LOOKUP = "0fb72c41"                # movzx ebp, word ptr [rcx + rax*2]


def sidebar(page=PAGE, reread=REREAD, lea=LEA_ICONS, lookup=LOOKUP, target=TITLE):
    head = page + OUT
    body = head + call(SIDEBAR, len(head) // 2, target) + reread + lea + lookup + "c3"
    return bytes.fromhex(body)


class FakeImage:
    def __init__(self, code):
        self.code = code

    def func_of(self, rva):
        return SIDEBAR, SIDEBAR + len(self.code)

    def disasm(self, beg, end):
        return list(CS.disasm(self.code[:end - beg], beg))


def icons_at(code):
    ins = list(CS.disasm(code, SIDEBAR))
    lea = next(x for x in ins if x.mnemonic == "lea" and x.op_str.startswith("rcx, [rip"))
    return P.rip_target(lea)


def test_inline_icons():
    code = sidebar()
    ops = [(x.mnemonic, x.op_str) for x in CS.disasm(code, SIDEBAR)]
    assert ops[2] == ("call", f"{TITLE:#x}") and ops[5] == ("movzx", "ebp, word ptr [rcx + rax*2]")
    assert P._lx_inline_icons(FakeImage(code), SIDEBAR, TITLE) == {icons_at(code)}
    # the lookup into another register
    code = sidebar(lookup="440fb72c41")          # movzx r13d, word ptr [rcx + rax*2]
    assert P._lx_inline_icons(FakeImage(code), SIDEBAR, TITLE) == {icons_at(code)}


def test_inline_icons_refusals():
    find = lambda code: P._lx_inline_icons(FakeImage(code), SIDEBAR, TITLE)
    assert find(sidebar(reread="0fb6442408")) == set()         # another byte than the page title got
    assert find(sidebar(page="0fb6742408")) == set()           # (and the other way round)
    assert find(sidebar(page="4088fe")) == set()               # page not read from the stack (mov sil, dil)
    assert find(sidebar(lookup="0fb60c41")) == set()           # a byte table, not u16 icons
    assert find(sidebar(lea="488d0c2500400000")) == set()   # lea rcx, [0x4000]: not rip
    assert find(sidebar(target=TITLE + 0x100)) == set()        # after another call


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



class LxImage:
    """The bare object _linux_native caches its finds on."""


def test_lxn_missing_text_name():
    img = LxImage()
    img._linux_native = {"ui_flex": 0x1234, "_text_error": "ui_app_notify: expected 1, found 0", "fields": {}}
    assert P._lxn("ui_flex")(img) == 0x1234
    try:
        P._lxn("ui_app_notify")(img)
        assert False, "a name the text finders did not set"
    except P.PatchError as e:
        assert "ui_app_notify: expected 1" in str(e)
    del img._linux_native["_text_error"]
    try:
        P._lxn("ui_app_notify")(img)
        assert False, "a name nothing set"
    except P.PatchError as e:
        assert "not found" in str(e)


# App::notify's head on 2.0.102086 (0x16b700d0): six pushes, sub rsp, 0xc8; mov ebp, edx;
# mov r15d, esi; mov r13, rdi; mov [rsp], esi; mov [rsp + 4], edx
NOTIFY_102086 = "554157415641554154534881ecc800000089d54189f74989fd89342489542404"
NOTIFY_102033 = "89d1" "893424" "894c2404"    # mov ecx, edx; mov [rsp], esi; mov [rsp + 4], ecx
NOT_NOTIFY = ["5541565348837f4800757589d589f34989fe48c74748ffffffff",   # ids kept in ebx, ebp
              "4156534883ec284c89cb4d89c14989c889d189f24889fe4c8d7424104c89"]   # mov ecx, edx, no stores


def test_notify_id_pair():
    assert P._lx_stores_id_pair(dis([NOTIFY_102086])[:16])
    assert P._lx_stores_id_pair(dis([NOTIFY_102033])[:16])
    for code in NOT_NOTIFY:
        assert not P._lx_stores_id_pair(dis([code])[:16])
    # the high half from a register that is not edx
    assert not P._lx_stores_id_pair(dis(["893424", "895c2404"]))   # mov [rsp], esi; mov [rsp + 4], ebx

if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
