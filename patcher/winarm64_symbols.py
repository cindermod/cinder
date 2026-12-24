"""Windows ARM64 locators for the symbols the mac arm64 finders (mac_symbols, mac_ui_symbols) miss
on a win arm64 Discord.exe: the same functions, found the way the build differs.

- tokio (tokio_enter, tokio_try_current): tokio's CONTEXT thread-local is a Mach-O TLV call on
  the mac; on Windows it is the TEB's TLS slot array (`ldr xT, [x18, #0x58]`, the module's
  _tls_index, `ldr xB, [xT, xI, lsl #3]`, then CONTEXT's offset in the TLS block added).
- text_paint and the line painters (wrapped_line_paint, shaped_line_paint,
  shaped_line_paint_runs, rich_text_glyph_runs): gpui's text.rs moved its panic Locations
  (857/878 are 947/968/979 on 2.0.101989) and paint_line no longer has line.rs Locations, as
  phxpatch's x64 finders found. text_paint is the text.rs function with the 0x38/0x5c strides at
  any line; paint_line is the callee of it that both line wrappers call.
- gateway_ws_next: the gateway select's branch tags start at 0x18 with 8 numbered branches here
  (the mac's 2.0.101652: 0x17 and 7); found by the shape (`sub xA, xT, #B; cmp xT, #B-1;
  mov wK, #N; csel`, N >= 6), not the numbers.
- ws_buffer_frame_a/b: the WebSocketContext test of self+0xf8 loads into any register.

fields() works out struct sizes the runtime needs from the code that uses them:
- rest_opts_size: sizeof(RequestOpts), from rest_encode_body's reads of its opts argument.

Each locator takes the mac_ui_symbols context (c.img is the PeArm64Image) and returns an rva or
raises MachOError. find() runs the ones the mac finders left out.
"""
import re

import numpy as np

import macho as M
import mac_ui_symbols as U

TEB_TLS_POINTER = 0x58                  # TEB.ThreadLocalStoragePointer


def _one(hits, what):
    return U._one(hits, what)


# --- tokio

def teb_tls(ins, k):
    """The TLS access starting at ins[k], `ldr xT, [x18, #0x58]`: (the CONTEXT offset into the
    module's TLS block, index of the instruction that forms it), or None. Follows xT into
    `ldr xB, [xT, xI, lsl #3]` and xB's `add` chain (#hi, lsl #12 and #lo) within 8 instructions."""
    x = ins[k]
    m = re.match(r"^(x\d+), \[x18, #(0x[0-9a-f]+)\]$", x.op_str) if x.mnemonic == "ldr" else None
    if not m or int(m.group(2), 16) != TEB_TLS_POINTER:
        return None
    t, block, off, last = m.group(1), None, 0, None
    for j in range(k + 1, min(k + 9, len(ins))):
        y = ins[j]
        if block is None:
            mm = re.match(rf"^(x\d+), \[{t}, x\d+, lsl #3\]$", y.op_str) if y.mnemonic == "ldr" else None
            if mm:
                block = mm.group(1)
            continue
        ma = re.match(rf"^(x\d+), {block}, #(0x[0-9a-f]+|\d+)(, lsl #12)?$", y.op_str) if y.mnemonic == "add" else None
        if ma:
            off += int(ma.group(2), 0) << (12 if ma.group(3) else 0)
            block, last = ma.group(1), j
    return (off, last) if last is not None else None


def _teb_funcs(img):
    """{function start: [(CONTEXT offset)]} of the functions with a TEB TLS access (`ldr xN,
    [x18, #0x58]` words in .text), at most 0x180 bytes long."""
    words = img.text
    at = np.nonzero((words & 0xFFFFFFE0) == 0xF9402E40)[0]   # ldr xN, [x18, #0x58]
    out = {}
    for i in at.tolist():
        site = img.text_rva + 4 * i
        try:
            b, e = img.func_of(site)
        except M.MachOError:
            continue
        if e - b > 0x180 or b in out:
            continue
        ins = img.disasm(b, e)
        out[b] = {r[0] for k in range(len(ins)) if (r := teb_tls(ins, k))}
    return out


def tokio(c):
    """{try_set_current, enter, try_current, tls}: as mac_symbols.tokio, with the TEB access in
    place of the TLV call. try_set_current: the caller of set_current ("reached max `enter`
    depth") that keeps x8 and starts with the CONTEXT access; enter: its small caller that leaves
    x0 alone and keeps x8; try_current: the other small CONTEXT reader that writes Err as {2,
    kind} through x8 and never reaches set_current."""
    memo = c.memo.setdefault("win:tokio", {})
    if memo:
        return memo
    import mac_symbols as MS
    img = c.img
    sc = _one(MS._funcs_ref(img, "reached max `enter` depth"), "tokio set_current")
    tsc = []
    for f in MS._callers(img, sc):
        ins = MS._ins(img, f)[:20]
        keeps_x8 = any(x.mnemonic == "mov" and x.op_str.endswith(", x8") for x in ins)
        r = next((r for k in range(len(ins)) if (r := teb_tls(ins, k))), None)
        if keeps_x8 and r:
            tsc.append((f, r[0]))
    if len(tsc) != 1:
        raise M.MachOError(f"tokio try_set_current (TEB): expected 1, found {len(tsc)}")
    tsc, tls = tsc[0]
    enter = set()
    for f in MS._callers(img, tsc):
        if MS._size(img, f) > 0x80:
            continue
        ins = MS._ins(img, f)
        call = next((k for k, x in enumerate(ins) if x.mnemonic == "bl" and x.op_str == f"#{tsc:#x}"), None)
        if call is None:
            continue
        writes_x0 = any(x.op_str.split(",")[0] in ("x0", "w0") and not x.mnemonic.startswith("st") for x in ins[:call])
        keeps_x8 = any(x.mnemonic == "mov" and x.op_str.endswith(", x8") for x in ins[:call])
        if not writes_x0 and keeps_x8:
            enter.add(f)
    enter = _one(enter, "tokio Handle::enter")
    cur = set()
    for b, offs in _teb_funcs(img).items():
        if tls not in offs or b in (tsc, sc):
            continue
        ins = img.disasm(*img.func_of(b))
        out = {x.op_str.split(",")[0] for x in ins if x.mnemonic == "mov" and x.op_str.endswith(", x8")}
        err = False
        for k, x in enumerate(ins[:-1]):                    # mov wK, #2 ; str xK, [xOut]
            if x.mnemonic == "mov" and x.op_str.endswith(", #2"):
                reg = "x" + x.op_str.split(",")[0][1:]
                err |= any(y.mnemonic == "str" and y.op_str.startswith(reg + ", [")
                           and y.op_str[len(reg) + 3:].rstrip("]") in out for y in ins[k + 1:k + 3])
        if err and any(x.mnemonic == "strb" and x.op_str in {f"wzr, [{o}, #8]" for o in out} for x in ins) \
                and sc not in MS._branch_targets(ins):
            cur.add(b)
    memo.update(set_current=sc, try_set_current=tsc, enter=enter, tls=tls,
                try_current=_one(cur, "tokio Handle::try_current"))
    return memo


def tokio_enter(c):
    return tokio(c)["enter"]


def tokio_try_current(c):
    return tokio(c)["try_current"]


# --- text painting

_STRIDES = {"#0x38", "#0x5c"}


def text_paint(c):
    """TextLayout::paint: of the functions with an elements/text.rs panic Location (any line), the
    one using the 0x38 (line) and 0x5c (decoration run) strides."""
    memo = c.memo
    if "win:text_paint" not in memo:
        hits = [f for f in c.location_funcs(U.TEXT_RS)
                if _STRIDES <= {o.split(", ")[-1] for m, o in c.ops(f) if m == "mov"}]
        memo["win:text_paint"] = _one(hits, "text_paint (text.rs, 0x38/0x5c strides)")
    return memo["win:text_paint"]


def _caps(c, f):
    """The `cmp xN, #imm` immediates of f."""
    out = set()
    for m, o in c.ops(f):
        mm = re.match(r"^x\d+, #(0x[0-9a-f]+|\d+)$", o) if m == "cmp" else None
        if mm:
            out.add(int(mm.group(1), 0))
    return out


WRAPPED_CAPS, SHAPED_CAPS = {1, 2}, {0x20, 0x21}     # SmallVec<[_; 1]> / <[_; 32]> capacity tests


def paint_line(c):
    """gpui paint_line: the callee of text_paint (2..16 callers) whose small callers (<= 0x400
    bytes) include both line wrappers, the SmallVec<[_; 1]> one (`cmp xN, #1`) and the
    SmallVec<[_; 32]> one (`cmp xN, #0x20`)."""
    memo = c.memo
    if "win:paint_line" not in memo:
        tp = text_paint(c)
        hits = []
        for t in dict.fromkeys(c.calls(tp)):
            if not 2 <= c.ncallers(t) <= 16:
                continue
            caps = set().union(*[_caps(c, f) for f in c.caller_funcs(t) if f != tp and c.size(f) <= 0x400] or [set()])
            if caps & WRAPPED_CAPS and caps & SHAPED_CAPS:
                hits.append(t)
        memo["win:paint_line"] = _one(hits, "paint_line (text_paint callee the line wrappers call)")
    return memo["win:paint_line"]


def _wrappers(c):
    pl, tp = paint_line(c), text_paint(c)
    return [f for f in c.caller_funcs(pl) if f != tp and c.size(f) <= 0x400]


def wrapped_line_paint(c):
    """WrappedLine::paint(self: x0, ...): the paint_line caller testing a SmallVec<[_; 1]> capacity."""
    return _one([f for f in _wrappers(c) if _caps(c, f) & WRAPPED_CAPS], "wrapped_line_paint")


def shaped_line_paint(c):
    """ShapedLine::paint(self: x0, ...): the paint_line caller testing a SmallVec<[_; 32]> capacity."""
    return _one([f for f in _wrappers(c) if _caps(c, f) & SHAPED_CAPS], "shaped_line_paint")


def shaped_line_paint_runs(c):
    """ShapedLine paint with caller runs (runs: x3 ptr / x4 len): the small paint_line caller
    (<= 0x200 bytes) without a capacity test that keeps x3 and x4 (`stp x3, x4, [sp...]` or two
    moves out of them)."""
    hits = []
    for f in _wrappers(c):
        ops = c.ops(f)
        if c.size(f) > 0x200 or _caps(c, f) & (WRAPPED_CAPS | SHAPED_CAPS):
            continue
        keeps = any(m == "stp" and o.startswith("x3, x4, [") for m, o in ops) or \
            {"x3", "x4"} <= {o.split(", ")[1] for m, o in ops if m == "mov" and o.count(", ") == 1}
        if keeps:
            hits.append(f)
    return _one(hits, "shaped_line_paint_runs")


def rich_text_glyph_runs(c):
    """mana rich_text span painter (self: x0): the caller of shaped_line_paint_runs that forms
    self+0x28 (the span text SmolStr) with `add x0, xN, #0x28`."""
    hits = [f for f in c.caller_funcs(shaped_line_paint_runs(c))
            if any(m == "add" and re.match(r"^x0, x\d+, #0x28$", o) for m, o in c.ops(f))]
    return _one(hits, "rich_text_glyph_runs")


# --- the gateway

def _select_map(body, reg):
    """N of a select-result mapping in body (the ops after the Pending test, up to the next write
    of reg): `sub xA, reg, #B`, `cmp reg, #B-1` and `csel xD, xA, xN, ...` with `mov wN, #N` (the
    count of numbered branches), or None."""
    subs = {int(mm.group(2), 0): mm.group(1) for m, o in body if m == "sub"
            for mm in [re.match(rf"^(x\d+), {reg}, #(0x[0-9a-f]+|\d+)$", o)] if mm}
    cmps = {int(mm.group(1), 0) for m, o in body if m == "cmp"
            for mm in [re.match(rf"^{reg}, #(0x[0-9a-f]+|\d+)$", o)] if mm}
    for b, a in subs.items():
        if b - 1 not in cmps:
            continue
        for k, (m, o) in enumerate(body):
            mm = re.match(rf"^x\d+, {a}, x(\d+), \w+$", o) if m == "csel" else None
            if not mm:
                continue
            ns = [int(mv.group(1), 0) for m2, o2 in body[:k] if m2 == "mov"
                  for mv in [re.match(rf"^w{mm.group(1)}, #(0x[0-9a-f]+|\d+)$", o2)] if mv]
            if ns:
                return ns[-1]
    return None


def _until_written(ins, k, reg, limit=48):
    """(mnemonic, op_str) of ins[k:k + limit], up to the first instruction that writes reg."""
    out = []
    for y in ins[k:k + limit]:
        if y.op_str.split(",")[0] == reg and y.mnemonic not in ("cmp", "cmn", "tst") and not y.mnemonic.startswith("st"):
            break
        out.append((y.mnemonic, y.op_str))
    return out


def gateway_ws_next(c):
    """The gateway task's main tokio::select! poll: of gateway_poll's calls whose result tag is
    compared with Pending (-2, `cmn xT, #2`), the one mapped onto 6 or more numbered branches (the
    HELLO-only select maps onto 3), with gateway_poll its only caller."""
    on = U._gateway_on_message(c)
    poll = _one(c.caller_funcs(on), "gateway_poll (structural)")
    ins = c.ins(poll)
    out = set()
    for k, x in enumerate(ins):
        if x.mnemonic != "bl" or not x.op_str.startswith("#"):
            continue
        cmp = next((y for y in ins[k + 1:k + 5] if y.mnemonic == "cmn" and y.op_str.endswith(", #2")), None)
        if cmp is None:
            continue
        reg = cmp.op_str.split(",")[0]
        n = _select_map(_until_written(ins, ins.index(cmp) + 1, reg), reg)
        if n is not None and n >= 6:
            out.add(c.resolve(int(x.op_str[1:], 16)))
    f = _one(out, "gateway_ws_next")
    if c.caller_funcs(f) != {poll}:
        raise M.MachOError(f"gateway_ws_next: {f:#x} has callers besides gateway_poll")
    return f


# --- the websocket

def _ws_buffer_frames(c):
    """Both WebSocketContext::buffer_frame copies: the one caller of each FrameCodec::buffer_frame
    ("Bug: can't write to vector"), testing self+0xf8 first (`ldrb wN, [x0, #0xf8]`)."""
    memo = c.memo
    if "win:ws" not in memo:
        codecs = sorted(c.funcs_ref("Bug: can't write to vector"))
        if len(codecs) != 2:
            raise M.MachOError(f"ws_buffer_frame: expected 2 FrameCodec::buffer_frame copies, found {len(codecs)}")
        out = []
        for cd in codecs:
            f = _one(c.caller_funcs(cd), f"ws_buffer_frame (caller of {cd:#x})")
            if not any(m == "ldrb" and re.match(r"^w\d+, \[x0, #0xf8\]$", o) for m, o in c.ops(f)[:16]):
                raise M.MachOError(f"ws_buffer_frame: {f:#x} does not test self+0xf8")
            out.append(f)
        memo["win:ws"] = sorted(out)
    return memo["win:ws"]


def ws_buffer_frame_a(c):
    return _ws_buffer_frames(c)[0]


def ws_buffer_frame_b(c):
    return _ws_buffer_frames(c)[1]


LOCATORS = {
    "tokio_enter": tokio_enter, "tokio_try_current": tokio_try_current,
    "text_paint": text_paint, "wrapped_line_paint": wrapped_line_paint, "shaped_line_paint": shaped_line_paint,
    "shaped_line_paint_runs": shaped_line_paint_runs, "rich_text_glyph_runs": rich_text_glyph_runs,
    "gateway_ws_next": gateway_ws_next, "ws_buffer_frame_a": ws_buffer_frame_a, "ws_buffer_frame_b": ws_buffer_frame_b,
}


# --- fields

# RequestOpts layouts core/request_opts.h knows: an offset rest_encode_body reads -> the sizes that have it. 2.0.101989
# added a None at +0x210 and moved everything from there on by 0x18, so the read at +0x258 (0x2a0 layout) became +0x270
# (0x2b8). Canary 2.0.102155 (0x2e0) grew behind +0x280 and is read at +0x270 too: this function can't tell those two
# apart, and with the smaller size Discord would read past Cinder's buffer.
OPTS_LAYOUTS = {0x258: (0x2a0,), 0x270: (0x2b8, 0x2e0)}
OPTS_COMMON = (0x178, 0x1b0)          # raw body and multipart: the fields Cinder sets, read in both


def _opts_reads(ins):
    """Offsets rest_encode_body(x8 = out, x0 = json, x1 = opts) reads through opts: loads off x1
    until x1 is written, and off the callee-saved copy it makes (`mov xS, x1`) before its first call."""
    regs, out = {"x1"}, set()
    for x in ins:
        m, o = x.mnemonic, x.op_str
        if m == "mov" and re.match(r"^x(19|2[0-8]), x1$", o) and "x1" in regs:
            regs.add(o.split(",")[0])
            continue
        mm = re.match(r"^[wxqs]\d+(?:, [wxqs]\d+)?, \[(x\d+), #(0x[0-9a-f]+|\d+)\]$", o) if m.startswith("ld") else None
        if mm and mm.group(1) in regs:
            out.add(int(mm.group(2), 0))
        dests = [] if m.startswith("st") or m in ("cmp", "cmn", "tst") else o.split(", ")[:2 if m == "ldp" else 1]
        if m == "bl":
            regs.discard("x1")
        regs.difference_update(dests)
    return out


def rest_opts_size(c, encode):
    """sizeof(RequestOpts) (field rest_opts_size; core/rest.cpp builds it for Cinder's own requests):
    the layout whose own offset rest_encode_body reads through its opts argument, besides the raw
    body and multipart fields all layouts share. Exactly one size must match, else MachOError
    (and the field stays out of the map: the runtime then makes no requests of its own). So for now
    only 0x2a0 is ever found. The bigger ones need the size from where routes copy their options
    before rest_request, as phxpatch._rest_opts_size has it on x64."""
    reads = _opts_reads(c.ins(encode))
    if not all(o in reads for o in OPTS_COMMON):
        raise M.MachOError(f"rest_opts_size: rest_encode_body does not read opts+{OPTS_COMMON[0]:#x}/+{OPTS_COMMON[1]:#x}")
    hits = [size for off, sizes in OPTS_LAYOUTS.items() if off in reads for size in sizes]
    if len(hits) != 1:
        raise M.MachOError(f"rest_opts_size: layouts matching rest_encode_body's reads: {[hex(h) for h in hits]}")
    return hits[0]


def fields(img, syms, problems):
    """Fields from the symbols found ({name: value}); a field whose check fails is left out and its
    reason added to problems."""
    c = context(img)
    out = {}
    if "rest_encode_body" in syms:
        try:
            out["rest_opts_size"] = rest_opts_size(c, int(syms["rest_encode_body"]))
        except M.MachOError as e:
            problems.append(f"fields: win arm64: {e}")
    return out


def context(img):
    """The mac_ui_symbols context of img (the one mac_ui_symbols.build made, when it kept it)."""
    c = img.__dict__.get("_ui_ctx")
    if c is None:
        c = img.__dict__["_ui_ctx"] = U._Ctx(img)
    return c


def find(img, syms, problems):
    """Run the locators for the names syms lacks; add what they find to syms, and put each one's
    own problem first in problems (the map's warning gives the first per name)."""
    c = context(img)
    for name, fn in LOCATORS.items():
        if name in syms:
            continue
        try:
            syms[name] = int(fn(c))
            problems[:] = [p for p in problems if not str(p).startswith(name + ":")]
        except M.MachOError as e:
            problems.insert(0, f"{name}: win arm64: {e}")
    return syms
