"""patcher/winarm64_symbols.py: the tokio TEB locator on a made-up ARM64 PE, the others on a fake
mac_ui_symbols context (no Discord bytes): python -m pytest patcher/tests/test_winarm64_symbols.py"""
import os
import struct
import sys
from types import SimpleNamespace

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
