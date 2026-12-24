"""patcher/winarm64_symbols.py: the tokio TEB locator on a made-up ARM64 PE, the others on a fake
mac_ui_symbols context (no Discord bytes): python -m pytest patcher/tests/test_winarm64_symbols.py"""
import os
import struct
import sys
from types import SimpleNamespace
from typing import Optional

import pytest

pytest.importorskip("numpy")
pytest.importorskip("capstone")
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import macho as M  # noqa: E402
import pe_arm64 as P  # noqa: E402
import winarm64_patch as WP  # noqa: E402
import winarm64_symbols as W  # noqa: E402
from test_winarm64_patch import make_pe  # noqa: E402

NOP, RET = 0xD503201F, 0xD65F03C0
ENTER_DEPTH = b"reached max `enter` depth"


def bl(pc, t):
    return 0x94000000 | (((t - pc) >> 2) & 0x3FFFFFF)


def teb(t):                     # ldr xT, [x18, #0x58]
    return 0xF9402E40 | t


def ldr_lsl3(t, n, m):          # ldr xT, [xN, xM, lsl #3]
    return 0xF8607800 | (m << 16) | (n << 5) | t


def add(d, n, imm, hi=False):
    return (0x91400000 if hi else 0x91000000) | (imm << 10) | (n << 5) | d


def mov_x8(d):                  # mov xD, x8
    return 0xAA0803E0 | d


def tls(dst, off):
    """The CONTEXT access: TEB slot array, _tls_index (adrp/ldr w9 left out), block + off."""
    return [teb(10), ldr_lsl3(9, 10, 9), add(9, 9, off >> 12, hi=True), add(dst, 9, off & 0xFFF)]


def err_write(out):             # mov w11, #2; str x11, [xOut]; strb wzr, [xOut, #8]
    return [0x5280004B, 0xF9000000 | (out << 5) | 11, 0x39000000 | (8 << 10) | (out << 5) | 31]


def pad(words, n):
    return words + [NOP] * (n - len(words))


def tokio_pe(reader_off=0x3940, decoy_off=0x100):
    """sc 0x1000 (refs the depth string), try_set_current 0x1010, enter 0x1040, try_current 0x1060,
    a decoy reader of another thread-local 0x1090."""
    sc = pad([WP.adrp(0, 0x1000, 0x2000), WP.add_lo12(0, 0, 0x2000), RET], 4)
    tsc = pad([mov_x8(19)] + tls(21, 0x3940) + [bl(0x1024, 0x1000), RET], 12)
    enter = pad([mov_x8(19), 0x910023E8, bl(0x1048, 0x1010), RET], 8)            # add x8, sp, #8
    cur = pad([mov_x8(20)] + tls(9, reader_off) + err_write(20) + [RET], 12)
    decoy = pad([mov_x8(20)] + tls(9, decoy_off) + err_write(20) + [RET], 12)
    words = sc + tsc + enter + cur + decoy
    rd = bytearray(0x400)
    rd[0:len(ENTER_DEPTH)] = ENTER_DEPTH
    pe = bytearray(make_pe(words=words, rd=bytes(rd), cert=b""))
    pdata = struct.pack("<10I", 0x1000, 1 | (4 << 2), 0x1010, 1 | (12 << 2), 0x1040, 1 | (8 << 2),
                        0x1060, 1 | (12 << 2), 0x1090, 1 | (12 << 2))
    struct.pack_into("<II", pe, 0x58 + 112 + 8 * P.DIR_EXCEPTION, 0x3000, len(pdata))
    # the .pdata section header (third) and its bytes
    struct.pack_into("<II", pe, 0x58 + 240 + 2 * 40 + 8, len(pdata), 0x3000)
    struct.pack_into("<I", pe, 0x58 + 240 + 2 * 40 + 16, len(pdata))
    pe[0x3000:0x3000 + len(pdata)] = pdata
    return bytes(pe)


def ctx(img):
    return SimpleNamespace(img=img, memo={})


def test_teb_tls_decodes_the_offset():
    img = P.PeArm64Image("Discord.exe", tokio_pe())
    ins = img.disasm(0x1010, 0x1040)
    assert [x.op_str for x in ins[1:5]] == ["x10, [x18, #0x58]", "x9, [x10, x9, lsl #3]", "x9, x9, #3, lsl #12", "x21, x9, #0x940"]
    assert W.teb_tls(ins, 1) == (0x3940, 4) and W.teb_tls(ins, 0) is None


def test_tokio():
    img = P.PeArm64Image("Discord.exe", tokio_pe())
    t = W.tokio(ctx(img))
    assert (t["set_current"], t["try_set_current"], t["enter"], t["try_current"], t["tls"]) == (0x1000, 0x1010, 0x1040, 0x1060, 0x3940)


def test_tokio_refuses_two_readers():
    img = P.PeArm64Image("Discord.exe", tokio_pe(decoy_off=0x3940))
    with pytest.raises(M.MachOError, match="try_current"):
        W.tokio(ctx(img))


# --- a fake mac_ui_symbols context: {function: (size, [(mnemonic, op_str)])}

class Fake:
    img: SimpleNamespace   # set by the tests that read a table from the image

    def __init__(self, funcs, locations=(), refs=None):
        self.funcs, self.locs, self.refs, self.memo = funcs, set(locations), refs or {}, {}

    def ops(self, f):
        return self.funcs[f][1]

    def ins(self, f):
        return [SimpleNamespace(mnemonic=m, op_str=o, address=f + 4 * k) for k, (m, o) in enumerate(self.ops(f))]

    def size(self, f):
        return self.funcs[f][0]

    def calls(self, f):
        return [int(o[1:], 16) for m, o in self.ops(f) if m == "bl"]

    def caller_funcs(self, t):
        return {f for f in self.funcs if t in self.calls(f)}

    def ncallers(self, t):
        return sum(self.calls(f).count(t) for f in self.funcs)

    def resolve(self, t):
        return t

    def location_funcs(self, path, line=None):
        return set(self.locs)

    def funcs_ref(self, text):
        return set(self.refs.get(text, ()))


def text_funcs(extra_cap=None):
    pl = 0x500
    f = {
        0x100: (0x300, [("mov", "w9, #0x38"), ("mov", "w10, #0x5c"), ("bl", f"#{pl:#x}"), ("bl", "#0x900")]),
        0x180: (0x200, [("mov", "w9, #0x38"), ("bl", f"#{pl:#x}")]),                   # text.rs, no 0x5c
        0x200: (0x100, [("cmp", "x10, #1"), ("bl", f"#{pl:#x}")]),                       # WrappedLine
        0x300: (0xe8, [("cmp", "x9, #0x20"), ("bl", f"#{pl:#x}")]),                      # ShapedLine
        0x400: (0x78, [("stp", "x3, x4, [sp, #0x10]"), ("bl", f"#{pl:#x}")]),           # runs
        0x480: (0x80, [("add", "x0, x19, #0x28"), ("bl", "#0x400")]),                    # span painter
        0x490: (0x80, [("add", "x0, x19, #0x30"), ("bl", "#0x400")]),
        pl: (0x400, [("ret", "")]),
        0x900: (0x40, [("ret", "")]),
        0x980: (0x40, [("cmp", "x9, #3"), ("bl", "#0x900")]),
    }
    if extra_cap:
        f[0x600] = (0x100, [("cmp", f"x9, {extra_cap}"), ("bl", f"#{pl:#x}")])
    return f


def test_text_painters():
    c = Fake(text_funcs(), locations=(0x100, 0x180))
    assert W.text_paint(c) == 0x100 and W.paint_line(c) == 0x500
    assert (W.wrapped_line_paint(c), W.shaped_line_paint(c), W.shaped_line_paint_runs(c)) == (0x200, 0x300, 0x400)
    assert W.rich_text_glyph_runs(c) == 0x480


def test_text_painters_refuse_ambiguity():
    with pytest.raises(M.MachOError, match="shaped_line_paint"):
        W.shaped_line_paint(Fake(text_funcs("#0x21"), locations=(0x100,)))
    with pytest.raises(M.MachOError, match="text_paint"):
        W.text_paint(Fake(text_funcs(), locations=(0x180,)))


def gateway(ws_n=8, hello_n=3, extra_caller=False):
    poll, on, ws, hello = 0x1000, 0x2000, 0x3000, 0x3100
    body = lambda n, b: [("ldr", "x23, [x19, #0x2a0]"), ("cmn", "x23, #2"), ("b.eq", "#0x1200"),
                         ("sub", f"x8, x23, #{b:#x}"), ("cmp", f"x23, #{b - 1:#x}"), ("mov", f"w9, #{n}"),
                         ("csel", "x8, x8, x9, gt")]
    f = {poll: (0x4000, [("bl", f"#{hello:#x}")] + body(hello_n, 0x18) + [("bl", f"#{ws:#x}")] + body(ws_n, 0x18)
                + [("bl", f"#{on:#x}")]),
         on: (0x100, [("ret", "")]), ws: (0x200, [("ret", "")]), hello: (0x200, [("ret", "")])}
    if extra_caller:
        f[0x5000] = (0x40, [("bl", f"#{ws:#x}")])
    return f


def test_gateway_ws_next(monkeypatch):
    monkeypatch.setattr(W.U, "_gateway_on_message", lambda c: 0x2000)
    assert W.gateway_ws_next(Fake(gateway())) == 0x3000
    with pytest.raises(M.MachOError, match="expected 1"):
        W.gateway_ws_next(Fake(gateway(ws_n=3)))                  # only HELLO-sized selects
    with pytest.raises(M.MachOError, match="callers besides"):
        W.gateway_ws_next(Fake(gateway(extra_caller=True)))


def test_ws_buffer_frames():
    head = lambda r: [("stp", "x19, x20, [sp, #-0x40]!"), ("mov", "x20, x0"), ("ldrb", f"{r}, [x0, #0xf8]")]
    funcs = {0x10: (0x40, [("ret", "")]), 0x20: (0x40, [("ret", "")]),
             0x100: (0x108, head("w9") + [("bl", "#0x10")]), 0x200: (0x108, head("w8") + [("bl", "#0x20")])}
    c = Fake(funcs, refs={"Bug: can't write to vector": (0x10, 0x20)})
    assert (W.ws_buffer_frame_a(c), W.ws_buffer_frame_b(c)) == (0x100, 0x200)
    funcs[0x200] = (0x108, [("ldrb", "w9, [x0, #0xf0]"), ("bl", "#0x20")])
    with pytest.raises(M.MachOError, match="self\\+0xf8"):
        W.ws_buffer_frame_a(Fake(funcs, refs={"Bug: can't write to vector": (0x10, 0x20)}))


def test_find_adds_and_reorders_problems(monkeypatch):
    monkeypatch.setattr(W, "context", lambda img: Fake(text_funcs(), locations=(0x100,)))
    syms, problems = {"gateway_ws_next": 7}, ["text_paint: mac: line 857", "tokio_enter: mac: no TLV"]
    monkeypatch.setattr(W, "LOCATORS", {"text_paint": W.text_paint, "gateway_ws_next": None,
                                        "tokio_enter": lambda c: (_ for _ in ()).throw(M.MachOError("no TEB"))})
    W.find(None, syms, problems)
    assert syms == {"gateway_ws_next": 7, "text_paint": 0x100}
    assert problems == ["tokio_enter: win arm64: no TEB", "tokio_enter: mac: no TLV"]


# --- fields: rest_opts_size from rest_encode_body's reads of its opts argument

def encode_body(late):
    """rest_encode_body as on 2.0.101989 and Canary 2.0.102155 (late: +0x270, 0x2b8 and 0x2e0 bytes) or before (+0x258)."""
    return [("stp", "x19, x20, [sp, #-0x50]!"), ("mov", "x21, x1"), ("mov", "x20, x8"),
            ("ldr", "x9, [x1, #0x1b0]"), ("cmn", "x9, #1"), ("ldp", "x0, x1, [x21, #0x1b8]"),
            ("bl", "#0x900"), ("ldr", "x8, [x21, #0x178]"), ("ldp", "x0, x1, [x21, #0x180]"),
            ("ldr", f"x22, [x21, #{0x270 if late else 0x258:#x}]"), ("ldp", "x8, x1, [x21, #0x190]"), ("ret", "")]


def test_rest_opts_size():
    with pytest.raises(M.MachOError, match="0x2b8.*0x2e0"):      # one of two sizes: the smaller one would be too short
        W.rest_opts_size(Fake({0x100: (0x30, encode_body(True))}), 0x100)
    assert W.rest_opts_size(Fake({0x100: (0x30, encode_body(False))}), 0x100) == 0x2a0
    both = encode_body(True)[:-1] + [("ldr", "x9, [x21, #0x258]"), ("ret", "")]
    with pytest.raises(M.MachOError, match="layouts matching"):
        W.rest_opts_size(Fake({0x100: (0x30, both)}), 0x100)
    neither = [x for x in encode_body(True) if "#0x270" not in x[1]]
    with pytest.raises(M.MachOError, match="layouts matching"):
        W.rest_opts_size(Fake({0x100: (0x30, neither)}), 0x100)
    other = [(m, o.replace("x21, #0x1", "x22, #0x1")) for m, o in encode_body(True)]   # not the opts register
    with pytest.raises(M.MachOError, match="does not read"):
        W.rest_opts_size(Fake({0x100: (0x30, other)}), 0x100)
    # x1 is the opts argument only until the first call or its first write
    late_x1 = [("bl", "#0x900"), ("ldr", "x9, [x1, #0x1b0]"), ("ldr", "x8, [x1, #0x178]"), ("ldr", "x22, [x1, #0x270]"), ("ret", "")]
    with pytest.raises(M.MachOError, match="does not read"):
        W.rest_opts_size(Fake({0x100: (0x20, late_x1)}), 0x100)
    clobbered = [("ldp", "x0, x1, [x2, #0x10]"), ("ldr", "x9, [x1, #0x1b0]"), ("ldr", "x8, [x1, #0x178]"), ("ldr", "x22, [x1, #0x270]"), ("ret", "")]
    with pytest.raises(M.MachOError, match="does not read"):
        W.rest_opts_size(Fake({0x100: (0x20, clobbered)}), 0x100)


def test_fields(monkeypatch):
    monkeypatch.setattr(W, "context", lambda img: Fake({0x100: (0x30, encode_body(False))}))
    problems = []
    assert W.fields(None, {"rest_encode_body": 0x100}, problems) == {"rest_opts_size": 0x2a0} and problems == []
    assert W.fields(None, {}, problems) == {}
    monkeypatch.setattr(W, "context", lambda img: Fake({0x100: (0x30, encode_body(True)[:3] + [("ret", "")])}))
    assert W.fields(None, {"rest_encode_body": 0x100}, problems) == {}
    assert problems and problems[0].startswith("fields: win arm64: rest_opts_size")
    monkeypatch.setattr(W, "context", lambda img: Fake({0x100: (0x30, encode_body(True))}))
    assert W.fields(None, {"rest_encode_body": 0x100}, problems) == {} and len(problems) == 2     # no size in the map: no requests


# --- rest_opts_size from the routes' copies of their options before rest_request (as on x64)

REQ, COPY = 0x800, 0x900


def route(size, base="sp", off=0x40, between=()):
    """A route poll: memcpy(base+off, src, size), then rest_request(..., x5 = base+off)."""
    dst = f"x0, {base}, #{off:#x}" if off else f"x0, {base}"
    x5 = f"x5, {base}, #{off:#x}" if off else f"x5, {base}"
    return [("add" if off else "mov", dst), ("mov", "x1, x20"), ("mov", f"w2, #{size:#x}"), ("bl", f"#{COPY:#x}"),
            *between, ("mov", "x0, x21"), ("add" if off else "mov", x5), ("bl", f"#{REQ:#x}"), ("ret", "")]


def opts_funcs(*routes, late=True):
    f = {0x100: (0x30, encode_body(late))}
    for k, r in enumerate(routes):
        f[0x1000 + 0x100 * k] = (4 * len(r), r)
    return Fake(f)


def test_rest_opts_size_from_the_routes():
    assert W.rest_opts_size(opts_funcs(route(0x2b8), route(0x2b8, "x19", 0)), 0x100, REQ) == 0x2b8
    assert W.rest_opts_size(opts_funcs(route(0x2e0), route(0x2e0, "x22", 0x10)), 0x100, REQ) == 0x2e0
    assert W.rest_opts_size(opts_funcs(route(0x2a0), late=False), 0x100, REQ) == 0x2a0
    with pytest.raises(M.MachOError, match=r"sizes \['0x2b8', '0x2e0'\]"):           # routes that disagree
        W.rest_opts_size(opts_funcs(route(0x2b8), route(0x2e0)), 0x100, REQ)
    with pytest.raises(M.MachOError, match="reads allow"):                           # a size the reads rule out
        W.rest_opts_size(opts_funcs(route(0x2a0)), 0x100, REQ)
    with pytest.raises(M.MachOError, match=r"sizes \[\]"):                           # a copy elsewhere is no copy of the opts
        W.rest_opts_size(opts_funcs(route(0x2b8)[:4] + [("add", "x5, sp, #0x80"), ("bl", f"#{REQ:#x}")]), 0x100, REQ)
    # a caller-saved base dies at a call, a callee-saved one doesn't
    assert W.rest_opts_size(opts_funcs(route(0x2b8, "x19", 8, between=[("bl", "#0xa00")])), 0x100, REQ) == 0x2b8
    with pytest.raises(M.MachOError, match=r"sizes \[\]"):
        W.rest_opts_size(opts_funcs(route(0x2b8, "x9", 8, between=[("bl", "#0xa00")])), 0x100, REQ)
    with pytest.raises(M.MachOError, match=r"sizes \[\]"):                           # the base written in between
        W.rest_opts_size(opts_funcs(route(0x2b8, "x19", 8, between=[("ldr", "x19, [sp, #8]")])), 0x100, REQ)
    with pytest.raises(M.MachOError, match=r"sizes \[\]"):                           # x5 set before a call: not the argument
        W.rest_opts_size(opts_funcs([("add", "x0, sp, #0x40"), ("mov", "w2, #0x2b8"), ("bl", f"#{COPY:#x}"),
                                     ("add", "x5, sp, #0x40"), ("bl", "#0xa00"), ("bl", f"#{REQ:#x}")]), 0x100, REQ)


def test_fields_takes_rest_request(monkeypatch):
    monkeypatch.setattr(W, "context", lambda img: opts_funcs(route(0x2e0)))
    problems = []
    assert W.fields(None, {"rest_encode_body": 0x100, "rest_request": REQ}, problems) == {"rest_opts_size": 0x2e0} and problems == []
    assert W.fields(None, {"rest_encode_body": 0x100}, problems) == {}                # without it the reads alone can't tell
    assert "0x2b8" in problems[0] and "0x2e0" in problems[0]


def inline_route(flags, x5_before=None):
    """A route that fills its options in place as on win arm64 2.0.102170: defaults through x5 and a
    register made from it, then the future's own fields after the options, then rest_request."""
    body = [("mov", "w8, #-1"), ("str", "w8, [x5, #0x230]"), ("str", "w8, [x5, #0x250]"), ("stp", "q0, q0, [x5, #0x258]")]
    for off, m in flags:
        if off == 0x2b5:
            body += [("add", "x9, x5, #0x2b5"), ("mov", "w8, #1"), (m, "w8, [x9]")]
        else:
            body.append((m, f"wzr, [x5, #{off:#x}]"))
    canary = any(off > 0x2b8 for off, _ in flags)
    if canary:      # the options' +0x2b8 starts as 0; the future's own fields from +0x2e0
        body += [("str", "xzr, [x5, #0x2b8]"), ("str", "x22, [x5, #0x2e0]"), ("str", "x2, [x5, #0x2e8]")]
    else:
        body += [("str", "x22, [x5, #0x2b8]"), ("str", "x2, [x5, #0x2c0]"), ("str", "x5, [x5, #0x2d0]")]
    body += [("strb", "wzr, [x5, #0x2f0]"), ("mov", "x0, x22"), ("mov", "x4, xzr")]
    head = [("add", f"x5, x19, #{x5_before:#x}")] if x5_before is not None else []
    return head + body + [("bl", f"#{REQ:#x}"), ("ret", "")]


def test_rest_opts_size_from_inline_defaults():
    ptb = [(0x2b5, "strh"), (0x2b7, "strb")]
    canary = [(0x2c8, "strb"), (0x2d5, "strb"), (0x2d6, "strb")]
    assert W.rest_opts_size(opts_funcs(inline_route(ptb), inline_route(ptb)), 0x100, REQ) == 0x2b8
    assert W.rest_opts_size(opts_funcs(inline_route(canary)), 0x100, REQ) == 0x2e0
    # with one route that passes a finished struct on (x5 made right before the call): the others decide
    passed = [("add", "x5, x8, #0xd8"), ("mov", "w3, #0xc"), ("bl", f"#{REQ:#x}"), ("ret", "")]
    assert W.rest_opts_size(opts_funcs(inline_route(ptb), passed), 0x100, REQ) == 0x2b8
    # the store before x5 is made belongs to something else
    assert W.rest_opts_size(opts_funcs([("strb", "wzr, [x5, #0x2d6]")] + inline_route(ptb, x5_before=0x40)), 0x100, REQ) == 0x2b8
    with pytest.raises(M.MachOError, match=r"sizes \['0x2b8', '0x2e0'\]"):           # routes that disagree
        W.rest_opts_size(opts_funcs(inline_route(ptb), inline_route(canary)), 0x100, REQ)
    with pytest.raises(M.MachOError, match=r"sizes \['0x2b8', '0x2e0'\]"):           # a copy and a fill that disagree
        W.rest_opts_size(opts_funcs(route(0x2e0), inline_route(ptb)), 0x100, REQ)
    with pytest.raises(M.MachOError, match=r"sizes \[\]"):                           # nothing to go by
        W.rest_opts_size(opts_funcs(passed), 0x100, REQ)
    with pytest.raises(M.MachOError, match="reads allow"):                           # a fill the old reads rule out
        W.rest_opts_size(opts_funcs(inline_route(ptb), late=False), 0x100, REQ)
    # a 0x2e0 build whose late flags are zeroed in whole words: its byte fields end at +0x2b8, and
    # rounding up would say 0x2b8, too short; +0x2b8 is then an options field (zero), not the future's
    wide = [("str", "xzr, [x5, #0x2b8]") if o == "x22, [x5, #0x2b8]" else (m, o) for m, o in inline_route(ptb)]
    with pytest.raises(M.MachOError, match=r"stores a zero at \+0x2b8"):
        W.rest_opts_size(opts_funcs(wide), 0x100, REQ)
    vec = inline_route(ptb)[:-2] + [("add", "x8, x5, #0x2c0"), ("stp", "q0, q0, [x8]"), ("bl", f"#{REQ:#x}"), ("ret", "")]
    with pytest.raises(M.MachOError, match=r"stores a zero at \+0x2c0"):           # through a register made from x5
        W.rest_opts_size(opts_funcs(vec), 0x100, REQ)
    # a 16-byte zero that starts before the end and runs past it: +0x2b8 is then inside the options too
    across = inline_route(ptb)[:-2] + [("str", "q0, [x5, #0x2b0]"), ("bl", f"#{REQ:#x}"), ("ret", "")]
    with pytest.raises(M.MachOError, match=r"stores a zero at \+0x2b0"):
        W.rest_opts_size(opts_funcs(across), 0x100, REQ)
    below = inline_route(ptb)[:-2] + [("str", "q0, [x5, #0x2a8]"), ("bl", f"#{REQ:#x}"), ("ret", "")]
    assert W.rest_opts_size(opts_funcs(below), 0x100, REQ) == 0x2b8   # ends right at +0x2b8: fine
    # one filler that stores the future's first field elsewhere: the others show where the options end
    quiet = [(m, o) for m, o in inline_route(ptb) if o not in ("x22, [x5, #0x2b8]",)]
    assert W.rest_opts_size(opts_funcs(quiet, inline_route(ptb)), 0x100, REQ) == 0x2b8
    with pytest.raises(M.MachOError, match="no route stores a field"):
        W.rest_opts_size(opts_funcs(quiet), 0x100, REQ)


# --- settings

SIDE, HDR, PC, SP, CONV, NAV = 0x2000, 0x2100, 0x2200, 0x2300, 0x2400, 0x2500


def header(keep="x19", tag_reg="x9", tags=(3, 2), same_call=True):
    """A category header as on win arm64 2.0.102170 (0x2b0ef8)."""
    second = 0xa00 if same_call else 0xa04
    return [("str", "x19, [sp, #-0x20]!"), ("ldr", f"{tag_reg}, [x0], #8"), ("mov", f"{keep}, x8"),
            ("cbz", "x9, #0x38"), ("mov", "x0, sp"), ("add", f"x8, {keep}, #8"), ("bl", "#0xa00"),
            ("mov", f"w8, #{tags[0]}"), ("b", "#0x58"), ("mov", "x0, sp"), ("add", f"x8, {keep}, #8"),
            ("bl", f"#{second:#x}"), ("mov", f"w8, #{tags[1]}"), ("str", f"w8, [{keep}]"), ("ret", "")]


def settings_funcs(hdr=None, sp=None, conv=None):
    pc = [("stp", "x19, x20, [sp, #-0x40]!")] + [("nop", "")] * 30 + \
         [("ldrb", "w8, [x21, #0x3e8]"), ("ldrb", "w9, [x21, #0x1e0]"), ("cmp", "w8, w9"), ("ret", "")]
    sp = sp or [("stp", "x19, x20, [sp, #-0x20]!"), ("mov", "x19, x2"), ("mov", "x20, x0"), ("bl", f"#{CONV:#x}"),
                ("mov", "w8, #1"), ("mov", "x0, x20"), ("mov", "x1, x19"), ("strb", "wzr, [x20, #0x662]"),
                ("bl", f"#{PC:#x}"), ("ret", "")]
    conv = conv or [("mov", "x28, x0"), ("mov", "x20, x2"), ("mov", "w19, w1"), ("bl", "#0xb00"),
                    ("mov", "w0, w19"), ("str", "xzr, [x28, #0x3f0]"), ("bl", f"#{NAV:#x}"),
                    ("ldr", "x9, [x28, #0x208]"), ("str", "x0, [x28, #0x3e0]"), ("strb", "w1, [x28, #0x3e8]"), ("ret", "")]
    f = Fake({SIDE: (0x4000, [("bl", f"#{HDR:#x}"), ("bl", "#0xc00"), ("ret", "")]),
              HDR: (0x78, hdr or header()), PC: (0x400, pc), SP: (4 * len(sp), sp), CONV: (0x1a0, conv),
              0xc00: (0x40, [("mov", "x19, x8"), ("ldr", "x9, [x0], #8"), ("bl", "#0xa00"), ("ret", "")])},
             refs={"account_paneldata_and_privacy_panel": {PC}})
    f.memo["fn:settings_sidebar"] = SIDE
    return f


def test_settings_category_header():
    assert W.settings_category_header(settings_funcs()) == HDR
    assert W.settings_category_header(settings_funcs(header(keep="x20", tag_reg="x8"))) == HDR
    for bad in (header(tags=(3, 4)), header(same_call=False), header(keep="x9")):
        with pytest.raises(M.MachOError, match="settings_category_header: expected 1, found 0"):
            W.settings_category_header(settings_funcs(bad))


def test_settings_set_page_stores_through_a_conversion(monkeypatch):
    def mac(c):
        raise M.MachOError("settings_page_changed: expected 1 (page_changed, set_page) pair, found 0")
    monkeypatch.setattr(W.U, "_page_change", mac)
    assert W._page_change(settings_funcs()) == (PC, SP, 0x3e8, 0x1e0)
    c = settings_funcs()
    assert W.SETTINGS_LOCATORS["settings_set_page"](c) == SP and c.memo["fn:_page_change"][2] == 0x3e8
    sp = settings_funcs().ops(SP)
    conv = settings_funcs().ops(CONV)
    bad = [
        dict(sp=[sp[0], ("mov", "x1, xzr")] + sp[1:]),                           # the page argument changed first
        dict(sp=[(m, "x1, x20" if o == "x1, x19" else o) for m, o in sp]),       # page_changed not given cx
        dict(conv=[(m, "w1, [x28, #0x3f0]" if o == "w1, [x28, #0x3e8]" else o) for m, o in conv]),   # another byte
        dict(conv=[(m, o) for m, o in conv if o != "w19, w1"]),                  # the page argument not kept
    ]
    for kw in bad:
        with pytest.raises(M.MachOError, match="settings_set_page: expected 1"):
            W._page_change(settings_funcs(**kw))


def test_page_switch():
    head = [("stp", "x29, x30, [sp, #-0x10]!"), ("and", "x9, x0, #0xff"), ("adrp", "x10, #0x5000"),
            ("add", "x10, x10, #0x29a"), ("adr", "x11, #0x1170"), ("ldrh", "w12, [x10, x9, lsl #1]"),
            ("add", "x11, x11, x12, lsl #2"), ("br", "x11")]
    ins = lambda ops: [SimpleNamespace(mnemonic=m, op_str=o, address=4 * k) for k, (m, o) in enumerate(ops)]
    assert W._page_switch(ins(head)) == (0x529a, 0x1170)
    assert W._page_switch(ins([(m, "x9, x1, #0xff" if m == "and" else o) for m, o in head])) is None   # not w0
    assert W._page_switch(ins([(m, "w12, [x10, x8, lsl #1]" if m == "ldrh" else o) for m, o in head])) is None


def test_settings_dispatch_width(monkeypatch):
    """The table's entries as the dispatcher loads them: u16 (stable 2.0.102170) or u8 (canary 2.0.102180)."""
    def disp(load, entries, width, tbl=0x9000):
        f = Fake({0x5000: (0x400, [("ldrb", "w8, [x22, #0x3e8]"), ("adrp", "x9, #0x9000"), ("add", "x9, x9, #0"),
                                   ("adr", "x10, #0x5020"), (load[0], load[1]), ("add", "x10, x10, x11, lsl #2"),
                                   ("br", "x10")])})
        raw = b"".join(e.to_bytes(width, "little") for e in entries)
        f.img = SimpleNamespace(rva_to_off=lambda r: r - tbl, data=raw, func_of=lambda a: (0x5000, 0x5400))
        f.memo["fn:_page_change"] = (0, 0, 0x3e8, 0x1e0)
        f.memo["fn:_dispatch"] = (0x5000, tbl, 0x5020)
        return f
    pages = [9, 0, 0, 0, 0, 0, 7, 8] + [0] * 23
    assert W._dispatch(disp(("ldrh", "w11, [x9, x8, lsl #1]"), pages, 2))[3] == 2
    assert W._dispatch(disp(("ldrb", "w11, [x9, x8]"), pages, 1))[3] == 1
    with pytest.raises(M.MachOError, match="no u8 or u16 table load"):
        W._dispatch(disp(("ldrh", "w11, [x9, x7, lsl #1]"), pages, 2))
    # canary's u8 table read as u16 (what the mac finder alone allows): entry 3 is 0x5274
    with pytest.raises(M.MachOError, match=r"pages \[3\] lie outside"):
        W._dispatch(disp(("ldrh", "w11, [x9, x8, lsl #1]"), [171, 0, 0, 0, 0, 0, 0x74, 0x52] + [0] * 54, 1))
    with pytest.raises(M.MachOError, match="page 1's case"):
        W._dispatch(disp(("ldrb", "w11, [x9, x8]"), [0, 9] + [0] * 29, 1))


# --- ws_message_tag: gateway_poll's jump on gateway_ws_next's result

WS, POLL, DEC, OTHER, TBL, LABEL = 0x3000, 0x1000, 0x4000, 0x5000, 0x9000, 0x1080


def ws_select(msg=(3,), load=("ldrh", "w11, [x9, x8, lsl #1]"), width=2, cmp="x23, #0x17", tail_first=(),
              outside=None, jump=None):
    """gateway_poll at 0x1000: the bl of ws_next, its Pending test, the select mapping (base 0x18, 8
    branches), the u16 (or u8) table at 0x9000 and the 8 branches at 0x1080 + 8 * k, two
    instructions each: a bl (gateway_decode_text for the cases in msg) and a b."""
    head = [("bl", f"#{WS:#x}"), ("ldr", "x23, [x19, #0x2a0]"), ("cmn", "x23, #2"), ("b.eq", "#0x1200"),
            ("sub", "x8, x23, #0x18"), ("cmp", cmp), ("mov", "w9, #8"), ("csel", "x8, x8, x9, gt"),
            ("adrp", f"x9, #{TBL:#x}"), ("add", "x9, x9, #0"), ("adr", f"x10, #{LABEL:#x}"), load,
            ("add", "x10, x10, x11, lsl #2"), ("br", "x10")]
    if jump is not None:   # another shape of the jump: the 10 instructions after the csel
        head = head[:8] + jump
    assert len(head) <= (LABEL - POLL) // 4
    head += [("nop", "")] * ((LABEL - POLL) // 4 - len(head))   # the branches start at LABEL
    cases = []
    for k in range(8):
        call = ("bl", f"#{DEC if k in msg else OTHER:#x}")
        cases += [("b", "#0x1000"), call] if k in tail_first else [call, ("b", "#0x1000")]
    f = Fake({POLL: (0x1000, head + cases), WS: (0x100, [("ret", "")]), DEC: (0x40, [("ret", "")]),
              OTHER: (0x40, [("ret", "")])})
    entries = [2 * k for k in range(8)]
    if outside is not None:
        entries[outside] = 0x800
    raw = b"".join(e.to_bytes(width, "little") for e in entries)
    f.img = SimpleNamespace(rva_to_off=lambda r: r - TBL, data=raw, func_of=lambda a: (POLL, POLL + 0x100))
    return f


def test_ws_message_tag(monkeypatch):
    monkeypatch.setattr(W.U, "gateway_decode_text", lambda c: DEC)
    assert W.ws_message_tag(ws_select(), WS) == 27                                   # stable 2.0.102170
    assert W.ws_message_tag(ws_select(msg=(0,)), WS) == 0x18
    assert W.ws_message_tag(ws_select(load=("ldrb", "w11, [x9, x8]"), width=1), WS) == 27


def test_ws_message_tag_refuses(monkeypatch):
    """Exactly one answer or none: every doubt is a MachOError, so the map gets no field."""
    monkeypatch.setattr(W.U, "gateway_decode_text", lambda c: DEC)
    bad = {
        "expected 1 branch": [dict(msg=()), dict(msg=(3, 5)), dict(tail_first=(3,))],   # none, two, only in a shared tail
        "select mapping": [dict(cmp="x23, #0x16")],                                      # cmp not B - 1
        "doesn't read": [dict(load=("ldrsh", "w11, [x9, x8, lsl #1]"))],                  # a signed table
        "not read as expected": [dict(load=("ldrh", "w11, [x9, x7, lsl #1]"))],           # not the branch index
        "outside gateway_poll": [dict(outside=5)],
    }
    for why, kws in bad.items():
        for kw in kws:
            with pytest.raises(M.MachOError, match=why):
                W.ws_message_tag(ws_select(**kw), WS)


def test_ws_message_tag_field(monkeypatch):
    """fields(): the tag only when the map's gateway_ws_next is the select poll; else a problem and no field."""
    monkeypatch.setattr(W.U, "gateway_decode_text", lambda c: DEC)
    monkeypatch.setattr(W, "gateway_ws_next", lambda c: WS)
    c = ws_select()
    img = SimpleNamespace(_ui_ctx=c)
    problems = []
    assert W.fields(img, {"gateway_ws_next": WS}, problems) == {"ws_message_tag": 27} and problems == []
    assert W.fields(img, {"gateway_ws_next": WS + 4}, problems) == {}
    assert problems and "is not the select poll" in problems[0]


def test_ws_message_tag_registers(monkeypatch):
    """The table and the label are the ones in the registers the load, the add and the br use."""
    monkeypatch.setattr(W.U, "gateway_decode_text", lambda c: DEC)
    ldr, add, br = ("ldrh", "w11, [x9, x8, lsl #1]"), ("add", "x10, x10, x11, lsl #2"), ("br", "x10")
    tbl, lab = [("adrp", f"x9, #{TBL:#x}"), ("add", "x9, x9, #0")], [("adr", f"x10, #{LABEL:#x}")]
    decoy_t = [("adrp", "x12, #0x7000"), ("add", "x12, x12, #0x10")]        # a table address in another register
    decoy_l = [("adr", "x13, #0x1200")]                                     # a label in another register
    assert W.ws_message_tag(ws_select(jump=decoy_t + tbl + decoy_l + lab + [ldr, add, br]), WS) == 27
    assert W.ws_message_tag(ws_select(jump=tbl + decoy_t + lab + decoy_l + [ldr, add, br]), WS) == 27
    bad = [
        decoy_t + lab + [ldr, add, br],                                        # no table in x9
        tbl + decoy_l + [ldr, add, br],                                        # no label in x10
        tbl + lab + [ldr, ("add", "x10, x10, x12, lsl #2"), br],               # the add takes another entry
        tbl + lab + [ldr, add, ("br", "x13")],                                 # the br jumps through another register
        tbl + lab + [ldr, ldr, add, br],                                       # two table loads
    ]
    for jump in bad:
        with pytest.raises(M.MachOError, match="not read as expected"):
            W.ws_message_tag(ws_select(jump=jump), WS)


# --- native pages (ui_*)

class UiFake(Fake):
    """Fake plus what the ui locators use: scan (every function up to maxsize: the ops decide),
    call sites, panic Locations by adr pair, and a disasm of the instructions after a site."""
    def __init__(self, funcs, refs=None, paths=None):
        super().__init__(funcs, refs=refs)
        self.paths = paths or {}
        self.img = SimpleNamespace(disasm=self._disasm)

    def scan(self, mask, value, maxsize=None, maxpos=None):
        return {f for f, (size, _) in self.funcs.items() if maxsize is None or size <= maxsize}

    def sites(self, t):
        return [f + 4 * k for f, (_, ops) in self.funcs.items() for k, (m, o) in enumerate(ops)
                if m == "bl" and int(o[1:], 16) == t]

    def adr_pairs(self, f, reg=None):
        return [(f, a) for a in self.paths.get(f, ())]

    def location_path(self, a):
        return a

    def memcpy_sizes(self, f):
        ops = self.ops(f)
        return {int(o.split("#")[1], 0) for k, (m, o) in enumerate(ops[:-1])
                if m == "mov" and o.startswith("w2, #") and ops[k + 1][0] == "bl"}

    def _disasm(self, beg, end):
        for f, (_, ops) in self.funcs.items():
            if f <= beg < f + 4 * len(ops):
                k = (beg - f) // 4
                return [SimpleNamespace(mnemonic=m, op_str=o) for m, o in ops[k:k + (end - beg) // 4]]
        return []


def callers(target, n, base):
    """n small functions that each call target once."""
    return {base + 0x100 * k: (0x10, [("bl", f"#{target:#x}"), ("ret", "")]) for k in range(n)}


SWITCH = "leyline::hosted::Switch"


def into_any(size, extra=()):
    return (0x84, [("mov", "x1, x0"), ("mov", f"w2, #{size:#x}"), ("add", "x0, x20, #0x330"), *extra,
                   ("bl", "#0x900000"), ("ret", "")])


def test_ui_type_into_any():
    c = UiFake({0x1000: into_any(0x260), 0x2000: (0x1cc, [("mov", "w2, #0x260"), ("bl", "#0x900000")])},
               refs={SWITCH: [0x1000, 0x2000]})
    assert W._type_into_any(c, "switch") == (0x1000, 0x260)
    c = UiFake({0x1000: into_any(0x260), 0x3000: into_any(0x270)}, refs={SWITCH: [0x1000, 0x3000]})
    with pytest.raises(M.MachOError, match="expected 1 short into_any"):
        W._type_into_any(c, "switch")
    c = UiFake({0x1000: into_any(0x261)}, refs={SWITCH: [0x1000]})
    with pytest.raises(M.MachOError, match="not a size"):
        W._type_into_any(c, "switch")


def test_ui_moves():
    assert W._moves([("mov", "w2, #0x1f0"), ("str", "x8, [x20, #0x210]"), ("strb", "w8, [x20, #0x25b]"),
                     ("bl", "#0x900000")]) == {0x1f0}
    assert W._moves([("mov", "w2, #0x478"), ("str", "x8, [x1, #0x248]"), ("b", "#0x900000")]) == {0x478}
    assert W._moves([("mov", "w2, #0x1f0"), ("mov", "x2, #-2"), ("bl", "#0x900000")]) == set()
    assert W._moves([("mov", "w2, #0x1f0"), ("ret", ""), ("bl", "#0x900000")]) == set()


def style_accessor(box):
    return (0x44, [("stp", "x29, x30, [sp, #-0x10]!"), ("mov", "x29, sp"), ("ldr", "x8, [x0]"),
                   ("cbz", "x8, #0x18"), ("ldr", "x8, [x0, #8]"), ("ldr", f"x0, [x8, #{box:#x}]"),
                   ("ldp", "x29, x30, [sp], #0x10"), ("ret", "")])


def test_ui_style_mut():
    funcs = {0x1000: style_accessor(0x448), 0x2000: style_accessor(0x300),
             **callers(0x1000, 120, 0x100000), **callers(0x2000, 30, 0x200000)}
    c = UiFake(funcs)
    assert W.ui_style_mut(c) == 0x1000 and c.memo["win:style_box"] == 0x448
    c = UiFake({**funcs, **callers(0x2000, 50, 0x300000)})   # 120 against 80: not 2x
    with pytest.raises(M.MachOError, match="ui_style_mut"):
        W.ui_style_mut(c)


def div_new(size):
    return (0x13c, [("mov", f"w0, #{size:#x}"), ("mov", "w1, #8"), ("bl", "#0x5000"), ("mov", f"w2, #{size:#x}"),
                    ("mov", "x0, x21"), ("bl", "#0x900000"), ("ret", "")])


def test_ui_interactivity(monkeypatch):
    funcs = {0x1000: div_new(0x4f8), 0x2000: div_new(0x400), **callers(0x1000, 5200, 0x1000000),
             **callers(0x2000, 100, 0x2000000)}
    c = UiFake(funcs)
    monkeypatch.setattr(W, "_movz_w0_funcs", lambda c, lo, hi: {(0x1000, 0x4f8), (0x2000, 0x400)})
    assert W._interactivity(c) == (0x1000, 0x4f8)
    funcs[0x1000] = (0x13c, [("mov", "w0, #0x4f8"), ("mov", "w1, #8"), ("bl", "#0x5000"), ("mov", "w2, #0x4f0"),
                             ("bl", "#0x900000")])   # moves another size than it allocates
    with pytest.raises(M.MachOError, match="Div::new"):
        W._interactivity(UiFake(funcs))


FORMS = "external/x/discord-desktop-kit/src\\forms.rs"
DIV, SPACING = 0x5000, 0x6000


def sizes_memo(c, **extra):
    c.memo["win:ui_sizes"] = {"div": DIV, "interactivity": 0x4f8, "style_box": 0x448, "switch": 0x260,
                              "button": 0x360, "select": 0x478, "text_input": 0x310, **extra}
    return c


def row(spacing=SPACING, path: Optional[str] = FORMS, size=0x260):
    return (0xbc, [("bl", f"#{DIV:#x}"), ("bl", "#0x7000"), ("bl", "#0x7100"), ("bl", f"#{spacing:#x}"),
                   ("bl", "#0x7200"), ("mov", f"w2, #{size:#x}"), ("bl", "#0x900000"), ("bl", "#0x7300"), ("ret", "")])


SPACING_OPS = (0x28, [("adrp", "x8, #0x1000"), ("ldr", "x9, [x18, #0x58]"), ("and", "w10, w0, #0xff"),
                      ("ldr", "w8, [x8, #0xf70]"), ("ucvtf", "s0, w10"), ("ldr", "s1, [x8, #0xa4]"),
                      ("fmul", "s0, s1, s0"), ("ret", "")])


def test_ui_switch_row():
    funcs = {0x1000: row(), 0x2000: row(path=None), 0x3000: row(size=0x258), SPACING: SPACING_OPS,
             0x6100: (0x28, SPACING_OPS[1][:4] + [("ret", "")])}
    c = sizes_memo(UiFake(funcs, paths={0x1000: [FORMS], 0x2000: ["src\\other.rs"], 0x3000: [FORMS]}))
    assert W.ui_switch_row(c) == 0x1000 and c.memo["fn:ui_switch_row"] == 0x1000
    funcs[0x1000] = row(spacing=0x6100)   # its 4th call doesn't scale
    c = sizes_memo(UiFake(funcs, paths={0x1000: [FORMS]}))
    with pytest.raises(M.MachOError, match="ui_switch_row"):
        W.ui_switch_row(c)


def switch_new(checked=0x258, two=0x25b, slot=0x248, inner=0x1f0):
    return (0x130, [("mov", "x20, x8"), ("mov", "w8, #0x18"), ("mov", "w21, w2"), ("strb", "w8, [x19, #0x10]"),
                    ("stp", "x0, x1, [x19, #0x18]"), ("bl", "#0x7000"), ("mov", f"w2, #{inner:#x}"),
                    ("add", "x8, x20, #0x259"), ("mov", "w8, #2"), ("strb", f"w21, [x20, #{checked:#x}]"),
                    ("strb", f"w8, [x20, #{two:#x}]"), ("str", f"xzr, [x20, #{slot:#x}]"), ("bl", "#0x900000"),
                    ("ret", "")])


def test_ui_switch_new():
    funcs = {0x1000: switch_new(), **callers(0x1000, 40, 0x100000)}
    c = sizes_memo(UiFake(funcs))
    assert W._switch_new(c) == {"fn": 0x1000, "checked": 0x258, "inner": 0x1f0, "slot": 0x248}
    assert c.memo["sizes"]["switch_inner"] == 0x1f0
    for bad in (switch_new(two=0x25a), switch_new(slot=0x240), switch_new(inner=0x250)):
        with pytest.raises(M.MachOError, match="ui_switch_new"):
            W._switch_new(sizes_memo(UiFake({0x1000: bad, **callers(0x1000, 40, 0x100000)})))
    funcs[0x2000] = switch_new(inner=0x1e8)   # another copy, another layout
    with pytest.raises(M.MachOError, match="different layouts"):
        W._switch_new(sizes_memo(UiFake({**funcs, **callers(0x2000, 5, 0x200000)})))


def button_new(tag=0x18, label=0x1e0, call=False):
    return (0x11c, [("ldr", "q0, [x2]"), ("ldr", "x11, [x2, #0x10]"), ("mov", f"w9, #{tag:#x}"),
                    ("str", f"q0, [x8, #{label:#x}]"), ("str", "x11, [x8, #0x1f0]"), ("strb", "w9, [x8, #0x1c0]"),
                    ("stp", "x0, x1, [x8, #0x1c8]"), *([("bl", "#0x7000")] if call else []), ("ret", "")])


def test_ui_button_new():
    funcs = {0x1000: button_new(), 0x2000: button_new(), **callers(0x1000, 900, 0x1000000), **callers(0x2000, 10, 0x2000000)}
    c = sizes_memo(UiFake(funcs))
    assert W._button_new(c) == {"fn": 0x1000, "id": 0x1c0, "label": 0x1e0}
    for bad in (button_new(tag=0x17), button_new(label=0x350), button_new(call=True)):
        with pytest.raises(M.MachOError, match="ui_button_new"):
            W._button_new(sizes_memo(UiFake({0x1000: bad, **callers(0x1000, 900, 0x1000000)})))


def scroll(acc, off=0x3c8, cmp="w8, #0xff"):
    return (0x100, [("bl", f"#{acc:#x}"), ("ldrb", f"w8, [x0, #{off:#x}]"), ("cmp", cmp), ("ret", "")])


ACC = (0x44, [("ldr", "x8, [x0]"), ("cbz", "x8, #8"), ("ldr", "x0, [x0, #8]"), ("ret", "")])


def test_ui_element_id():
    c = sizes_memo(UiFake({0x1000: scroll(0x9000), 0x2000: scroll(0x9000), 0x9000: ACC}, refs={"mana-scroll": [0x1000, 0x2000]}))
    assert W._element_id(c) == 0x3c8
    for funcs, what in (({0x1000: scroll(0x9000), 0x2000: scroll(0x9100), 0x9000: ACC, 0x9100: ACC}, "accessor"),
                        ({0x1000: scroll(0x9000), 0x2000: scroll(0x9000, off=0x3d0), 0x9000: ACC}, "mana-scroll"),
                        ({0x1000: scroll(0x9000, off=0x440), 0x9000: ACC}, "may write"),
                        ({0x1000: scroll(0x9000), 0x9000: (8, [("ldr", "x0, [x0, #0x10]"), ("ret", "")])}, "not the Interactivity")):
        c = sizes_memo(UiFake(funcs, refs={"mana-scroll": [f for f in funcs if f < 0x9000]}))
        with pytest.raises(M.MachOError, match=what):
            W._element_id(c)


def test_ui_arg_bytes():
    spill = [("sub", "sp, sp, #0x90"), ("mov", "x19, x8"), ("stur", "x0, [x29, #-0x58]"), ("bl", "#0x7000"),
             ("ldur", "x8, [x29, #-0x58]"), ("ldr", "q0, [x8]"), ("ldr", "x9, [x8, #0x10]"), ("ret", "")]
    c = UiFake({0x1000: (0x198, spill), 0x2000: (8, [("b", "#0x1000")]),
                0x3000: (0x40, [("ldp", "q0, q1, [x0]"), ("ldr", "x8, [x0, #0x80]"), ("ret", "")]),
                0x4000: (0x48, [("mov", "x1, x0"), ("mov", "w2, #0x2a0"), ("bl", "#0x900000"), ("ret", "")]),
                0x5000: (0x40, [("bl", "#0x7000"), ("ldr", "q0, [x0]"), ("ret", "")])})
    assert W._arg_bytes(c, 0x1000) == 0x18 and W._arg_bytes(c, 0x2000) == 0x18
    assert W._arg_bytes(c, 0x3000) == 0x88
    assert W._arg_bytes(c, 0x4000) is None    # moved on through memcpy
    assert W._arg_bytes(c, 0x5000) == 0       # x0 is gone after the call
    care = UiFake({0x1000: (8, [("mov", "x0, x9"), ("ldr", "q0, [x0]"), ("ret", "")]),
                   0x2000: (8, [("add", "x0, x0, #0x10"), ("ldr", "x8, [x0, #0x20]"), ("ret", "")]),
                   0x3000: (0x40, [("stur", "x0, [x29, #-0x58]"), ("stur", "x9, [x29, #-0x58]"), ("bl", "#0x7000"),
                                   ("ldur", "x8, [x29, #-0x58]"), ("ldr", "q0, [x8]"), ("ret", "")]),
                   0x4000: (0x40, [("stp", "x1, x0, [sp, #0x10]"), ("bl", "#0x7000"), ("ldr", "x8, [sp, #0x18]"),
                                   ("ldr", "x9, [x8, #0x20]"), ("ret", "")]),
                   0x5000: (0x40, [("str", "x0, [sp, #0x10]"), ("stp", "x29, x30, [sp, #-0x20]!"), ("bl", "#0x7000"),
                                   ("ldr", "x8, [sp, #0x10]"), ("ldr", "x9, [x8, #0x20]"), ("ret", "")])})
    assert W._arg_bytes(care, 0x1000) == 0    # mov x0 ends x0
    assert W._arg_bytes(care, 0x2000) == 0    # and so does add x0
    assert W._arg_bytes(care, 0x3000) == 0    # another register stored in the slot ends it
    assert W._arg_bytes(care, 0x4000) == 0x28   # x0 as stp's second register: its own slot
    assert W._arg_bytes(care, 0x5000) == 0    # sp moved: the slot isn't where it was


def test_ui_child_str(monkeypatch):
    STR, FOLD, DIV24 = 0x8000, 0x8100, 0x8200
    spill = [("stur", "x0, [x29, #-0x58]"), ("bl", "#0x7000"), ("ldur", "x8, [x29, #-0x58]"),
             ("ldr", "q0, [x8]"), ("ldr", "x9, [x8, #0x10]"), ("cmp", "w9, #0x19"), ("ret", "")]
    funcs = {STR: (0x198, spill), FOLD: (8, [("b", f"#{STR:#x}")]),
             DIV24: (0x1c4, [("ldp", "q0, q1, [x0]"), ("ldr", "x8, [x0, #0x80]"), ("ret", "")]),
             **callers(0x1000, 60, 0x100000), **callers(0x1100, 70, 0x200000), **callers(0x1200, 5, 0x300000)}
    c = UiFake(funcs)
    monkeypatch.setattr(W, "ui_switch_row", lambda c: 0)
    kids = {STR: [0x1000], FOLD: [0x1100, 0x1200], DIV24: [0x3000]}
    monkeypatch.setattr(W.U, "_children", lambda c: kids)
    assert W.ui_child_str(c) == 0x1100   # the folded copy is the same into_any
    funcs[STR] = (0x198, [x for x in spill if x[0] != "cmp"])   # 0x18 bytes, but no tag: a String
    with pytest.raises(M.MachOError, match="tag"):
        W.ui_child_str(UiFake(funcs))
    funcs[STR] = (0x198, spill)
    kids[0x8300] = [0x4000]
    funcs[0x8300] = (0x40, [("ldr", "q0, [x0]"), ("ldr", "x9, [x0, #0x10]"), ("ret", "")])   # a second 0x18 reader
    with pytest.raises(M.MachOError, match="SharedString"):
        W.ui_child_str(c)


def sel_label():
    return (0x9c, [("mov", "x2, #-2"), ("mov", "x19, x8"), ("add", "x8, x0, #0x300"), ("stur", "x1, [x29, #-0x10]"),
                   ("bl", "#0x7000"), ("ldur", "x9, [x29, #-0x10]"), ("ldr", "q0, [x9]"), ("ldr", "x9, [x9, #0x10]"),
                   ("mov", "w2, #0x478"), ("b", "#0x900000")])


SEL_LABEL_STR = (0x9c, [("mov", "x3, #-2"), ("mov", "x0, x1"), ("mov", "x1, x2"), ("bl", "#0x7100"),
                        ("mov", "w2, #0x478"), ("b", "#0x900000")])
SEL_VALUE = (0xbc, [("mov", "x2, #-2"), ("ldrb", "w10, [x1]"), ("cmp", "w10, #0xff"), ("add", "x0, x9, #0x2a0"),
                    ("bl", "#0x7000"),
                    ("mov", "w2, #0x478"), ("b", "#0x900000")])
SEL_OPTIONS = (0x80, [("mov", "w9, #0x138"), ("ldp", "x10, x8, [x1, #8]"), ("madd", "x8, x8, x9, x10"),
                      ("add", "x0, x0, #0x200"), ("bl", "#0x7200"), ("mov", "w2, #0x478"), ("bl", "#0x900000"), ("ret", "")])
SEL_NEW = (0x1dc, [("mov", "w8, #0x18"), ("strb", "w8, [x19, #0x10]"), ("stp", "x0, x1, [x19, #0x18]"),
                   ("strb", "wzr, [x20, #0x473]"), ("ret", "")])


def test_ui_select(monkeypatch):
    funcs = {0x1000: SEL_NEW, 0x1400: sel_label(), 0x1500: SEL_LABEL_STR, 0x1600: SEL_VALUE, 0x1700: SEL_OPTIONS,
             0x9000: SEL_NEW, **callers(0x1000, 100, 0x100000), **callers(0x9000, 25, 0x200000)}
    monkeypatch.setattr(W, "_location_funcs", lambda c, s: {0x1000, 0x9000})
    c = sizes_memo(UiFake(funcs))
    assert W._select(c) == {"new": 0x1000, "label": 0x1400, "value": 0x1600, "options": 0x1700, "option_size": 0x138}
    funcs2 = {**funcs, **callers(0x9000, 75, 0x300000)}   # 100 calls each: no Select::new
    with pytest.raises(M.MachOError, match="equally often"):
        W._select(sizes_memo(UiFake(funcs2)))
    funcs4 = dict(funcs)   # a first 0x18-byte reader that drops something else (a list): no label
    funcs4[0x1400] = (0x9c, [("bl", "#0x7300") if x == ("bl", "#0x7000") else x for x in sel_label()[1]])
    with pytest.raises(M.MachOError, match="label None"):
        W._select(sizes_memo(UiFake(funcs4)))
    funcs3 = dict(funcs)
    funcs3[0x1800], funcs3[0x1400] = funcs3[0x1400], (0x10, [("ret", "")])   # the label after the value
    with pytest.raises(M.MachOError, match="label None"):
        W._select(sizes_memo(UiFake(funcs3)))


def test_ui_writes_first():
    assert W._writes_first([("mov", "x2, #-2"), ("stur", "x2, [x29, #0x18]")], "2")
    assert not W._writes_first([("mov", "x3, #-2"), ("mov", "x1, x2")], "2")
    assert not W._writes_first([("ldr", "q0, [x2]")], "2")


def rc_site(slot, vt=True):
    return [("ldp", "x8, x9, [x29, #-0x50]"), ("str", f"x8, [x9, #{slot:#x}]"),
            ("adrp", "x8, #0x11f24000"), ("add", "x8, x8, #0x4b0") if vt else ("ldr", "x8, [x8, #0x4b0]"),
            ("str", f"x8, [x9, #{slot + 8:#x}]"), ("ret", ""), ("mov", "w2, #0x360"), ("bl", "#0x900000")]


CTOR, CTOR_KEEPS = 0x900000, 0x900100


def rc_image(sites):
    ops = [("nop", "")] * 64 + [o for s in sites for o in s]
    c = UiFake({0x1000: (4 * len(ops), ops), CTOR: (8, [("str", "xzr, [x8, #0x2e8]"), ("ret", "")]),
                CTOR_KEEPS: (8, [("str", "x9, [x8, #0x2e8]"), ("ret", "")])})
    words = np.array([0x52800002 | 0x360 << 5 if (m, o) == ("mov", "w2, #0x360") else 0 for m, o in ops], dtype=np.uint32)
    c.img.text, c.img.text_rva = words, 0x1000
    return c


np = pytest.importorskip("numpy")


def test_ui_rc_slot():
    assert W._rc_slot(rc_image([rc_site(0x2e8)] * 24 + [rc_site(0x2f8)] * 3), 0x360, "slot", CTOR) == 0x2e8
    with pytest.raises(M.MachOError, match="not clear"):
        W._rc_slot(rc_image([rc_site(0x2e8)] * 24 + [rc_site(0x2f8)] * 8), 0x360, "slot", CTOR)
    with pytest.raises(M.MachOError, match="does not clear"):
        W._rc_slot(rc_image([rc_site(0x2e8)] * 24), 0x360, "slot", CTOR_KEEPS)
    with pytest.raises(M.MachOError, match="no Rc setter"):
        W._rc_slot(rc_image([rc_site(0x2e8, vt=False)] * 24), 0x360, "slot", CTOR)
    with pytest.raises(M.MachOError, match="not clear"):
        W._rc_slot(rc_image([rc_site(0x2e8)] * 12), 0x360, "slot", CTOR)


SW_LABEL = [("mov", "x2, #-2"), ("mov", "x19, x8"), ("stur", "x0, [x29, #-0x20]"), ("ldrb", "w9, [x0, #0x98]!"),
            ("stp", "x1, x0, [x29, #-0x30]"), ("cmp", "w9, #0xff"), ("ldur", "x20, [x29, #-0x20]"),
            ("ldr", "x1, [x20, #0xa0]!"), ("bl", "#0x7000"), ("ldp", "x9, x10, [x29, #-0x30]"),
            ("sub", "x11, x10, #0x80"), ("ldr", "q0, [x9]"), ("ldr", "x8, [x11]"), ("ldr", "x9, [x9, #0x10]"),
            ("str", "q0, [x10]"), ("str", "x9, [x10, #0x10]"), ("mov", "w2, #0x1f0"), ("b", "#0x900000")]
SW_DESC = [("mov", "x2, #-2"), ("str", "x1, [x29, #0x10]"), ("str", "x0, [x29, #0x20]"), ("add", "x0, x0, #0xb0"),
           ("bl", "#0x7000"), ("ldr", "x8, [x29, #0x10]"), ("ldr", "x9, [x29, #0x20]"), ("ldr", "q0, [x8]"),
           ("ldr", "x8, [x8, #0x10]"), ("stur", "q0, [x9, #0xb0]"), ("stur", "x8, [x9, #0xc0]"),
           ("mov", "w2, #0x1f0"), ("b", "#0x900000")]


def test_ui_x1_copies():
    assert W._x1_copies(SW_LABEL) == {(0x98 + i, i) for i in range(0x18)}   # through stp/ldp and a writeback
    assert W._x1_copies(SW_DESC) == {(0xb0 + i, i) for i in range(0x18)}
    lost = [x for x in SW_DESC if x != ("ldr", "x9, [x29, #0x20]")]          # x9 never holds the inner part
    assert W._x1_copies(lost) == set()
    called = SW_DESC[:7] + [("bl", "#0x7100")] + SW_DESC[7:]                 # a call ends x8 and x9
    assert W._x1_copies(called) == set()

# Real instruction words (assembled with armasm64, read back with capstone) for the look-back helpers.
WORDS = {
    "mov w8, #0xff": 0x52801fe8, "strb w8, [x0, #0x10]": 0x39004008,
    "stxr w8, w1, [x2]": 0x88087c41, "stlxr w8, w1, [x2]": 0x8808fc41, "stxp w8, x1, x2, [x3]": 0xc8280861,
    "stlxp w8, x1, x2, [x3]": 0xc8288861, "ldp x9, x8, [sp]": 0xa94023e9, "ldr x9, [x8, #8]!": 0xf8408d09,
    "ldr x9, [x8], #8": 0xf8408509, "swp w1, w8, [x2]": 0xb8218048, "ldadd w1, w8, [x2]": 0xb8210048,
    "ldaddal w1, w8, [x2]": 0xb8e10048, "cas w8, w1, [x2]": 0x88a87c41, "bl": 0x94000000, "mov x8, x1": 0xaa0103e8,
    "mov w8, #5": 0x528000a8, "mov x8, #0x18": 0xd2800308, "mov w8, #-1": 0x12800008,
    "stxr w9, w8, [x2]": 0x88097c48, "str w8, [x1]": 0xb9000028, "cmp w8, #1": 0x7100051f, "stadd w1, [x2]": 0xb821005f,
    "ldr q0, [x1]": 0x3dc00020, "ldr x8, [x1, #0x10]": 0xf9400828, "stur q0, [x0, #0x98]": 0x3c898000,
    "str x8, [x0, #0xa8]": 0xf9005408, "movi d0, #0": 0x2f00e400, "ldp x9, x8, [x3], #0x10": 0xa8c12069,
    "ld1 {v0.16b, v1.16b}, [x1]": 0x4c40a020, "mov v0.s[1], w8": 0x4e0c1d00,
    "stp x29, x30, [sp, #-0x20]!": 0xa9be7bfd, "mov x29, sp": 0x910003fd, "str x1, [sp, #0x10]": 0xf9000be1,
    "ldr x9, [x29, #0x10]": 0xf9400ba9, "strh w10, [sp, #0x10]": 0x790023ea, "add x8, sp, #0x10": 0x910043e8,
    "add x8, sp, #0x18": 0x910063e8, "mov x19, x0": 0xaa0003f3, "stur q0, [x19, #0x98]": 0x3c898260,
    "str x8, [x19, #0xa8]": 0xf9005668, "ldr q0, [x9]": 0x3dc00120, "ldr x8, [x9, #0x10]": 0xf9400928,
    "ldr x9, [x1], #8": 0xf8408429, "ldr x8, [x1]": 0xf9400028, "str x8, [x0]": 0xf9000008,
}


def real(*names):
    """The ops capstone reads from the real words of names."""
    import capstone
    code = b"".join(WORDS[n].to_bytes(4, "little") for n in names)
    md = capstone.Cs(getattr(capstone, "CS_ARCH_ARM64", None) or capstone.CS_ARCH_AARCH64, capstone.CS_MODE_ARM)
    out = [(x.mnemonic, x.op_str) for x in md.disasm(code, 0)]
    assert len(out) == len(names), names
    return out


@pytest.mark.parametrize("between, want", [
    ((), 0xff), (("stxr w9, w8, [x2]",), 0xff), (("str w8, [x1]",), 0xff), (("cmp w8, #1",), 0xff),
    (("stadd w1, [x2]",), 0xff),
    (("stxr w8, w1, [x2]",), None), (("stlxr w8, w1, [x2]",), None), (("stxp w8, x1, x2, [x3]",), None),
    (("stlxp w8, x1, x2, [x3]",), None), (("ldp x9, x8, [sp]",), None), (("ldr x9, [x8, #8]!",), None),
    (("ldr x9, [x8], #8",), None), (("swp w1, w8, [x2]",), None), (("ldadd w1, w8, [x2]",), None),
    (("ldaddal w1, w8, [x2]",), None), (("cas w8, w1, [x2]",), None), (("bl",), None), (("mov x8, x1",), None),
    (("mov w8, #5",), 5), (("mov x8, #0x18",), 0x18), (("mov w8, #-1",), 0xFFFFFFFF),
])
def test_const_w_real_words(between, want):
    ops = real("mov w8, #0xff", *between, "strb w8, [x0, #0x10]")
    assert W._const_w(ops, len(ops) - 1, "8") == want


@pytest.mark.parametrize("between, want", [
    ([], 0xff), ([("bfi", "x8, x9, #0, #8")], None), ([("movk", "w8, #1, lsl #16")], None),
    ([("csel", "w8, w1, w2, eq")], None), ([("ldrb", "w8, [x0]")], None), ([("ldr", "x9, [x1, x8, lsl #3]")], 0xff),
    ([("ldxr", "x8, [x1]")], None), ([("casp", "x8, x9, x2, x3, [x4]")], None), ([("blr", "x9")], None),
    ([("b.eq", "#0x40")], 0xff), ([("tbnz", "w8, #0, #0x40")], 0xff), ([("ldr", "x8, [x29, #-8]")], None),
])
def test_const_w_made_up(between, want):
    ops = [("mov", "w8, #0xff"), *between, ("strb", "w8, [x0, #0x10]")]
    assert W._const_w(ops, len(ops) - 1, "8") == want
    assert W._const_w([("strb", "wzr, [x0]")], 0, "zr") == 0


FULL = {(0x98 + i, i) for i in range(0x18)}
Q_PART = {(0x98 + i, i) for i in range(0x10)}
X_PART = {(0xa8 + i, 0x10 + i) for i in range(8)}


@pytest.mark.parametrize("between, want", [
    ((), FULL), (("stxr w9, w8, [x2]",), FULL), (("movi d0, #0",), X_PART), (("mov w8, #5",), Q_PART),
    (("ldp x9, x8, [x3], #0x10",), Q_PART), (("stxr w8, w1, [x2]",), Q_PART), (("ld1 {v0.16b, v1.16b}, [x1]",), X_PART),
    (("mov v0.s[1], w8",), X_PART), (("bl",), set()),
])
def test_x1_copies_real_words(between, want):
    ops = real("ldr q0, [x1]", "ldr x8, [x1, #0x10]", *between, "stur q0, [x0, #0x98]", "str x8, [x0, #0xa8]")
    assert W._x1_copies(ops) == want


@pytest.mark.parametrize("between, want", [
    ((), FULL),
    (("strh w10, [sp, #0x10]",), set()),                 # the slot is overwritten in part
    (("bl",), FULL),                                     # no stack address in a register: the slot stays
    (("add x8, sp, #0x10", "bl"), set()),                # the callee gets the slot's address
    (("add x8, sp, #0x18", "bl"), set()),                # ... or any stack address: a call ends all slots then
])
def test_x1_copies_stack_slots_real_words(between, want):
    # x1 is spilled through sp after a frame push and read back through x29: one slot
    ops = real("mov x19, x0", "stp x29, x30, [sp, #-0x20]!", "mov x29, sp", "str x1, [sp, #0x10]", *between,
               "ldr x9, [x29, #0x10]", "ldr q0, [x9]", "ldr x8, [x9, #0x10]", "stur q0, [x19, #0x98]",
               "str x8, [x19, #0xa8]")
    assert W._x1_copies(ops) == want


def test_x1_copies_made_up():
    assert W._x1_copies(real("ldr x9, [x1], #8", "ldr x8, [x1]", "str x8, [x0]")) == {(i, 8 + i) for i in range(8)}
    spill = [("str", "q0, [sp, #0x20]"), ("ldr", "x8, [sp, #0x20]")]          # 8 of a 16-byte spill
    assert W._x1_copies([("ldr", "q0, [x1]"), *spill, ("str", "x8, [x0]")]) == {(i, i) for i in range(8)}
    narrow = [("str", "x8, [sp, #0x20]"), ("ldr", "q0, [sp, #0x20]")]         # more than was spilled
    assert W._x1_copies([("ldr", "x8, [x1]"), *narrow, ("str", "q0, [x0]")]) == set()
    moved = [("sub", "sp, sp, #0x40"), ("ldr", "x9, [sp, #0x48]")]              # sp moved: the slot is at +0x48
    assert W._x1_copies([("str", "x1, [sp, #8]"), *moved, ("ldr", "x8, [x9]"), ("str", "x8, [x0]")]) == {(i, i) for i in range(8)}
    lost = [("str", "x1, [sp, #8]"), ("sub", "sp, sp, x10"), ("ldr", "x9, [sp, #8]")]   # sp moved by an unknown amount
    assert W._x1_copies([*lost, ("ldr", "x8, [x9]"), ("str", "x8, [x0]")]) == set()
    stored = [("str", "x1, [sp, #8]"), ("str", "x9, [sp, x10]"), ("ldr", "x9, [sp, #8]")]  # a store we can't place
    assert W._x1_copies([*stored, ("ldr", "x8, [x9]"), ("str", "x8, [x0]")]) == set()
    assert W._x1_copies([("ldr", "x8, [x1]"), ("swp", "x2, x8, [x3]"), ("str", "x8, [x0]")]) == set()

# What the review of the look-back helpers found (vector lanes, stores that leave a slot stale, calls).
def test_written_vector_lanes_and_odd_writers():
    assert W._written("ld1", "{v0.s}[1], [x3]") == {"v0"}
    assert W._written("ld2", "{v0.s, v1.s}[1], [x3], #8") == {"v0", "v1", "r3"}
    assert W._written("ld4", "{v4.b, v5.b, v6.b, v7.b}[0xc], [x0]") == {"v4", "v5", "v6", "v7"}
    assert W._written("mov", "v0.b[0xa], w8") == {"v0"} and W._written("ins", "v3.h[0xf], w8") == {"v3"}
    assert W._written("add", "z0.s, z1.s, z2.s") == {"v0"}
    assert W._written("pacia1716", "") == {"r17"} and W._written("autib1716", "") == {"r17"}
    assert W._written("paciasp", "") == {"r30"} and W._written("xpaclri", "") == {"r30"}
    assert W._written("st64bv", "x21, x6, [x22]") == {"r21"} and W._written("st64bv0", "x2, x6, [x22]") == {"r2"}
    assert W._written("cpyfp", "[x19]!, [x0]!, x21!") == {"r19", "r0", "r21"}
    assert W._written("setp", "[x0]!, x1!, x2") == {"r0", "r1"}
    assert W._written("dc", "zva, x10") == set() and W._writes_memory("dc", "zva, x10")
    copied = [("ldr", "q0, [x1]"), ("mov", "v0.b[0xa], w8"), ("str", "q0, [x0]")]
    assert W._x1_copies(copied) == set()
    assert W._x1_copies([("ldr", "q0, [x1]"), ("ld1", "{v0.s}[1], [x3]"), ("str", "q0, [x0]")]) == set()


def test_const_w_stops_at_a_jump_or_return():
    for end in [("ret", ""), ("b", "#0x40"), ("br", "x16"), ("retaa", "")]:
        assert W._const_w([("mov", "w8, #0xff"), end, ("strb", "w8, [x0]")], 2, "8") is None
    assert W._const_w([("mov", "w8, #0xff"), ("b.ne", "#0x40"), ("strb", "w8, [x0]")], 2, "8") == 0xff
    assert W._x1_copies([("ldr", "x8, [x1]"), ("ret", ""), ("str", "x8, [x0]")]) == set()


SPILL = [("mov", "x19, x0"), ("ldr", "x8, [x1]"), ("str", "x8, [sp, #0x10]")]
RELOAD = [("ldr", "x9, [sp, #0x10]"), ("str", "x9, [x19]")]


@pytest.mark.parametrize("between", [
    [("add", "x10, sp, #0x10"), ("swp", "x2, x3, [x10]")], [("swp", "x2, x3, [sp]")],
    [("add", "x10, sp, #0x10"), ("ldadd", "x2, x3, [x10]")], [("add", "x10, sp, #0x10"), ("cas", "x2, x3, [x10]")],
    [("add", "x10, sp, #0x10"), ("stxr", "w2, x3, [x10]")], [("add", "x10, sp, #0, lsl #12"), ("str", "x3, [x10, #0x10]")],
    [("add", "x10, sp, x11"), ("str", "x3, [x10]")], [("add", "x10, sp, x11"), ("strb", "w3, [x10]")],
    [("str", "x3, [x12]")], [("strh", "w3, [x12, #2]")], [("str", "z3, [x12]")],
    [("str", "x3, [x29, #-0x10]")],                                   # through fp: sp's slots are gone
    [("add", "x10, sp, #0"), ("dc", "zva, x10")], [("cpyfp", "[x19]!, [x0]!, x21!")],
    [("add", "x0, sp, x11"), ("bl", "#0x7100")],                       # an address it can't follow
    [("add", "x8, sp, #0x10"), ("str", "x8, [sp, #0x40]"), ("mov", "x8, #1"), ("add", "x0, sp, #0x40"), ("bl", "#0x7100")],
    [("add", "x0, sp, #0x40"), ("bl", "#0x7100")], [("add", "x0, sp, #0, lsl #12"), ("bl", "#1")],
    [("mov", "x10, sp"), ("bl", "#1")], [("add", "x0, sp, #0"), ("bl", "#1"), ("mov", "x8, #1"), ("bl", "#1")],
])
def test_x1_copies_a_slot_that_may_be_written(between):
    assert W._x1_copies(SPILL + RELOAD) == {(i, i) for i in range(8)}
    assert W._x1_copies(SPILL + between + RELOAD) == set()


@pytest.mark.parametrize("between", [
    [], [("bl", "#0x7100")], [("str", "x3, [x19, #8]")], [("swp", "x2, x3, [x19]")],   # x19 = x0: not the stack
    [("str", "z3, [x1]")], [("str", "x3, [sp, #0x18]")], [("strb", "w3, [sp, #0x18]")],   # z3: no size, no KeyError [("ldrh", "w3, [sp, #0x10]")],
    [("stp", "x29, x30, [sp, #-0x20]!"), ("mov", "x29, sp"), ("bl", "#1"), ("add", "sp, sp, #0x20")],
])
def test_x1_copies_a_slot_that_stays(between):
    assert W._x1_copies(SPILL + between + RELOAD) == {(i, i) for i in range(8)}


def sw_new(none_at=(0x2b8, 0x2d0)):
    return (0x130, [("mov", "w22, #0xff"), *[("strb", f"w22, [x19, #{a:#x}]") for a in none_at],
                    ("add", "x0, x19, #0x220"), ("add", "x1, x19, #8"), ("bl", "#0x6000"), ("ret", "")])


def test_ui_switch_inner():
    INNER_NEW = (0x1e0, [("mov", "w2, #0x1f0"), ("mov", "x20, x8"), ("bl", "#0x900000"), ("ret", "")])
    funcs = {0x5000: sw_new(), 0x6000: INNER_NEW, 0x1000: (0xbc, SW_LABEL), 0x2000: (0x94, SW_DESC),
             0x3000: (0xbc, [x for x in SW_LABEL if x[1] != "q0, [x10]"]),      # copies only 8 of the bytes
             **callers(0x1000, 12, 0x100000), **callers(0x2000, 12, 0x200000), **callers(0x3000, 40, 0x300000)}
    for k in (0x100000, 0x200000, 0x300000):     # each call site moves a whole Switch right after
        for f in range(k, k + 0x100 * 40, 0x100):
            if f in funcs:
                funcs[f] = (0x10, funcs[f][1][:1] + [("mov", "w2, #0x260"), ("ret", "")])

    def ctx(funcs):
        c = sizes_memo(UiFake(funcs))
        c.memo["win:switch_new"] = {"fn": 0x5000, "checked": 0x258, "inner": 0x1f0, "slot": 0x248}
        return c
    assert W.ui_switch_inner_label(ctx(funcs)) == 0x1000
    assert W.ui_switch_inner_description(ctx(funcs)) == 0x2000
    with pytest.raises(M.MachOError, match="to None"):
        W.ui_switch_inner_description(ctx({**funcs, 0x5000: sw_new(none_at=(0x2b8,))}))
    with pytest.raises(M.MachOError, match="to None"):    # 0xff in another register than the stores use
        W.ui_switch_inner_label(ctx({**funcs, 0x5000: (0x130, [("mov", "w21, #0xff")] + sw_new()[1][1:])}))
