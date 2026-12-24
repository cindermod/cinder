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
- the settings entry (settings_sidebar, settings_category_header, settings_set_page and what the
  mac finders hang off them): no "sidebar.nitro.offer-badge" to anchor the sidebar on, and set_page
  stores the page through a conversion (as x64 2.0.101989); Developer Options is checked to be the
  page the runtime borrows.

fields() works out struct sizes the runtime needs from the code that uses them:
- rest_opts_size: sizeof(RequestOpts), from the routes' copies or inline fills of their options
  before rest_request, checked against rest_encode_body's reads of its opts argument.
- settings_page_off, settings_prev_off: the page byte set_page's conversion stores, and the one
  page_changed compares it with.
- settings_jump_width: the body dispatcher's table entries, 1 or 2 bytes.
- ws_message_tag: the tag of gateway_ws_next's Ready(Message) result, from the select's jump table
  in gateway_poll (the one branch whose own code calls gateway_decode_text).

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


WS_CASE_MAX = 0x400     # bytes of a select branch's own code that are read for its calls


def _ws_dispatch(c, ws):
    """(poll, base B, branches N, cases): the jump on gateway_ws_next's result in gateway_poll. After
    the one `bl ws` and its Pending test (`cmn xT, #2`): `sub xA, xT, #B`, `cmp xT, #B-1`,
    `mov wN, #N`, `csel xD, xA, xN, gt` (branch k is tag B + k for k < N), then the table
    (adrp/add), `adr xL, #base`, `ldrh wE, [table, xD, lsl #1]` (u16) or `ldrb wE, [table, xD]` (u8),
    `add xL, xL, xE, lsl #2` and `br xL`: branch k's code is at base + 4 * table[k]."""
    poll = _one(c.caller_funcs(ws), "gateway_poll (the caller of gateway_ws_next)")
    ins = c.ins(poll)
    sites = [k for k, x in enumerate(ins) if x.mnemonic == "bl" and x.op_str.startswith("#")
             and c.resolve(int(x.op_str[1:], 16)) == ws]
    k = _one(sites, "ws_message_tag: the call of gateway_ws_next in gateway_poll")
    cmp = next((j for j in range(k + 1, min(k + 5, len(ins)))
                if ins[j].mnemonic == "cmn" and ins[j].op_str.endswith(", #2")), None)
    if cmp is None:
        raise M.MachOError("ws_message_tag: gateway_ws_next's result is not tested for Pending")
    reg = ins[cmp].op_str.split(",")[0]
    window = []
    for y in ins[cmp + 1:cmp + 49]:
        window.append(y)
        if y.mnemonic == "br":
            break
    else:
        raise M.MachOError("ws_message_tag: no jump on gateway_ws_next's result")
    ops = [(y.mnemonic, y.op_str) for y in window]
    subs = {U._imm(o): o.split(",")[0] for m, o in ops if m == "sub" and re.match(rf"^x\d+, {reg}, #(0x[0-9a-f]+|\d+)$", o)}
    found = []
    for j, (m, o) in enumerate(ops):
        mm = re.match(r"^(x\d+), (x\d+), x(\d+), gt$", o) if m == "csel" else None
        if not mm:
            continue
        b = next((v for v, a in subs.items() if a == mm.group(2)), None)
        ns = [U._imm(o2) for m2, o2 in ops[:j] if m2 == "mov" and re.match(rf"^w{mm.group(3)}, #(0x[0-9a-f]+|\d+)$", o2)]
        cmps = {U._imm(o2) for m2, o2 in ops[:j] if m2 == "cmp" and re.match(rf"^{reg}, #(0x[0-9a-f]+|\d+)$", o2)}
        if b is None or not ns or b - 1 not in cmps:
            continue
        found.append((j, mm.group(1), b, ns[-1]))
    j, idx, base_tag, n = _one(found, "ws_message_tag: the select mapping of gateway_ws_next's result")
    if not 6 <= n <= 16:
        raise M.MachOError(f"ws_message_tag: {n} branches")
    tbl, label, width = _ws_table(window, j, idx)
    o = c.img.rva_to_off(tbl)
    raw = bytes(c.img.data[o:o + width * n])
    beg, end = c.img.func_of(poll)
    cases = [label + 4 * int.from_bytes(raw[i:i + width], "little") for i in range(0, width * n, width)]
    if len(cases) != n or any(not beg <= t < end for t in cases):
        raise M.MachOError("ws_message_tag: a branch of the select lies outside gateway_poll")
    return poll, base_tag, n, cases


def _ws_table(window, j, idx):
    """(table, label, width) of the jump after the csel at window[j] on the branch index idx, each
    tied to the registers the jump really uses: the one load indexed by idx, `ldrh wE, [xT, idx,
    lsl #1]` (u16) or `ldrb wE, [xT, idx]` (u8); `add xL, xL, xE, lsl #2`; `br xL`; the table is
    what the last adrp/add pair into xT before the load makes, the label the last `adr xL` before
    the add. Anything else (another load on idx, no such add or br, xT or xL not set there): MachOError."""
    rest = window[j + 1:]
    loads = []
    for q, y in enumerate(rest):
        mh = re.match(rf"^w(\d+), \[(x\d+), {idx}, lsl #1\]$", y.op_str) if y.mnemonic == "ldrh" else None
        mb = re.match(rf"^w(\d+), \[(x\d+), {idx}\]$", y.op_str) if y.mnemonic == "ldrb" else None
        if m := mh or mb:
            loads.append((q, f"x{m.group(1)}", m.group(2), 2 if mh else 1))
        elif y.mnemonic.startswith("ldr") and re.search(rf"\[x\d+, {idx}(, lsl #\d)?\]$", y.op_str):
            raise M.MachOError(f"ws_message_tag: a table load this finder doesn't read ({y.mnemonic} {y.op_str})")
    if len(loads) != 1:
        raise M.MachOError(f"ws_message_tag: the jump table on gateway_ws_next's result is not read as expected "
                           f"({len(loads)} table loads on {idx})")
    q, entry, treg, width = loads[0]
    add = next((k for k in range(q + 1, len(rest)) if rest[k].mnemonic == "add"
                and re.match(rf"^(x\d+), \1, {entry}, lsl #2$", rest[k].op_str)), None)
    if add is None:
        raise M.MachOError("ws_message_tag: the jump table on gateway_ws_next's result is not read as expected (no add)")
    lreg = rest[add].op_str.split(",")[0]
    if rest[-1].mnemonic != "br" or rest[-1].op_str != lreg:
        raise M.MachOError("ws_message_tag: the jump table on gateway_ws_next's result is not read as expected (br)")
    tbl = next((_adr_target(rest, k) for k in range(q - 1, -1, -1)
                if rest[k].mnemonic == "adrp" and rest[k].op_str.startswith(f"{treg}, ")), None)
    label = next((U._imm(rest[k].op_str) for k in range(add - 1, -1, -1)
                  if rest[k].mnemonic == "adr" and rest[k].op_str.startswith(f"{lreg}, ")), None)
    if tbl is None or label is None:
        raise M.MachOError("ws_message_tag: the jump table on gateway_ws_next's result is not read as expected "
                           "(table or label not set in its register)")
    return tbl, label, width


def _case_calls(c, poll, at):
    """Resolved bl targets of one branch's own code: from at up to its first `b`, `br` or `ret`
    (a branch that only jumps elsewhere goes on in a shared tail, not its own code)."""
    ins = c.ins(poll)
    k = next((i for i, x in enumerate(ins) if x.address == at), None)
    if k is None:
        raise M.MachOError(f"ws_message_tag: no instruction at {at:#x}")
    out = set()
    for x in ins[k:]:
        if x.address >= at + WS_CASE_MAX or x.mnemonic in ("b", "br", "ret"):
            break
        if x.mnemonic == "bl" and x.op_str.startswith("#"):
            out.add(c.resolve(int(x.op_str[1:], 16)))
    return out


def ws_message_tag(c, ws=None):
    """The tag of gateway_ws_next's Ready(Message) result, which the runtime writes when it injects
    (gateway_arm64.cpp): B + k for the one numbered branch k whose own code calls
    gateway_decode_text (27 = 0x18 + 3 on stable 2.0.102170, as x64 2.0.101989). Exactly one such
    branch, else MachOError and no field."""
    ws = gateway_ws_next(c) if ws is None else ws
    poll, base_tag, n, cases = _ws_dispatch(c, ws)
    dec = U.gateway_decode_text(c)
    msg = [k for k, t in enumerate(cases) if dec in _case_calls(c, poll, t)]
    if len(msg) != 1:
        raise M.MachOError(f"ws_message_tag: expected 1 branch of {n} calling gateway_decode_text, found {msg}")
    return base_tag + msg[0]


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


# --- settings: the Staff Only category Cinder borrows (runtime/platform/win_arm64/settings_entry_arm64.cpp)
#
# The mac finders anchor the sidebar on "sidebar.nitro.offer-badge", which win arm64 2.0.102170 doesn't have
# (as x64 2.0.101989), and expect set_page to store the page itself, which it no longer does: everything
# that hangs off those two is found here, and the rest by the mac finders once these are known.

SETTINGS_DEV_OPTIONS = 24       # the borrowed category's page the runtime looks for (Developer Options)
SETTINGS_PAGES = 31             # Phoenix's settings pages (a u8 it indexes tables with)


def _u16(img, rva):
    o = img.rva_to_off(rva)
    return int.from_bytes(bytes(img.data[o:o + 2]), "little")


def _adr_target(ins, k):
    """The address `adrp rX; add rX, rX, #lo` at ins[k] forms, or None."""
    x = ins[k]
    if x.mnemonic != "adrp" or k + 1 >= len(ins):
        return None
    r, y = x.op_str.split(",")[0], ins[k + 1]
    if y.mnemonic == "add" and y.op_str.startswith(f"{r}, {r}, #"):
        page, lo = U._imm(x.op_str), U._imm(y.op_str)
        return page + lo if page is not None and lo is not None else None
    return None


def _page_switch(ins):
    """(table, base) of a `switch` on the page in w0 at the head of ins: `and xI, x0, #0xff`, the u16
    table (adrp/add), `adr base`, `ldrh wN, [table, xI, lsl #1]`, `add, lsl #2`, `br`; or None."""
    idx = tbl = base = None
    for k, x in enumerate(ins[:12]):
        if x.mnemonic == "and" and re.match(r"^x\d+, x0, #0xff$", x.op_str):
            idx = x.op_str.split(",")[0]
        elif x.mnemonic == "adrp" and tbl is None:
            tbl = _adr_target(ins, k)
        elif x.mnemonic == "adr":
            base = U._imm(x.op_str)
        elif x.mnemonic == "ldrh" and (idx is None or f", {idx}, lsl #1]" not in x.op_str):
            return None
        elif x.mnemonic == "br":
            return (tbl, base) if idx is not None and tbl is not None and base is not None else None
    return None


def _title_pages(c, title, text):
    """The pages whose case in settings_page_title loads the string `text` (adrp/add), from its u16
    jump table on the page argument."""
    sw = _page_switch(c.ins(title))
    if sw is None:
        raise M.MachOError(f"settings_page_title: {title:#x} doesn't switch on the page in w0")
    want, pages = set(c.img.strings(text)), []
    for p in range(SETTINGS_PAGES):
        case = sw[1] + 4 * _u16(c.img, sw[0] + 2 * p)
        ins = c.img.disasm(case, case + 0x60)
        for k, x in enumerate(ins[:20]):
            if _adr_target(ins, k) in want:
                pages.append(p)
                break
            if x.mnemonic in ("b", "br", "ret"):
                break
    return pages


def _settings_title(c):
    """settings_page_title: the function naming both "DESKTOP_PHOENIX_DEV" and "USER_SETTINGS_PROFILES"
    (as phxpatch's x64 finder), checked to switch on the page in w0 with Developer Options at the page
    the runtime borrows."""
    title = _one(c.funcs_ref("DESKTOP_PHOENIX_DEV") & c.funcs_ref("USER_SETTINGS_PROFILES"), "settings_page_title")
    pages = _title_pages(c, title, "Developer Options")
    if pages != [SETTINGS_DEV_OPTIONS]:
        raise M.MachOError(f"settings_page_title: Developer Options is page {pages} at {title:#x}, "
                           f"the runtime borrows {SETTINGS_DEV_OPTIONS}")
    return title


def settings_sidebar(c):
    """fn(state: x0, ...) building the user-settings sidebar: of the functions that reference a
    settings category table (as mac_ui_symbols.settings_category_table finds them), the one that
    calls settings_page_title. Kept where the mac finders look it up."""
    key = "fn:settings_sidebar"
    if key not in c.memo:
        title = _settings_title(c)
        name, hits = "USER_SETTINGS_USER_SECTION", set()
        for s in c.img.strings(name):
            for sec, q in c.img.qwords():
                for i in np.nonzero(q == np.uint64(s))[0].tolist():
                    if not (i >= 1 and i + 6 < len(q) and int(q[i + 1]) == len(name) and 0 < int(q[i + 6]) < 64):
                        continue
                    for r in c.img.refs(sec + (i - 1) * 8):
                        try:
                            f = c.img.func_of(r)[0]
                        except M.MachOError:
                            continue
                        if title in c.calls(f):
                            hits.add(f)
        c.memo[key] = _one(hits, "settings_sidebar")
    return c.memo[key]


def settings_category_header(c):
    """fn(category: x0, out: x8): a category's header label {u32 kind, SmolStr at +8}. Anchor: the
    sidebar callee that keeps x8 (`mov xK, x8`), reads the entry's tag with `ldr xN, [x0], #8`, calls
    one intl lookup on both paths with x8 = out + 8, and stores kind 3 or 2 as a u32 at out."""
    hits = set()
    for t in set(c.calls(settings_sidebar(c))):
        try:
            if c.size(t) > 0x200:
                continue
        except M.MachOError:
            continue
        ins = c.ins(t)
        keep = next((x.op_str.split(",")[0] for x in ins[:8]
                     if x.mnemonic == "mov" and re.match(r"^x(19|2[0-8]), x8$", x.op_str)), None)
        if keep is None or not any(x.mnemonic == "ldr" and re.match(r"^x\d+, \[x0\], #8$", x.op_str) for x in ins[:8]):
            continue
        ops = [(x.mnemonic, x.op_str) for x in ins]
        calls = [k for k, (m, o) in enumerate(ops) if m == "bl"]
        if len(calls) != 2 or len({ops[k][1] for k in calls}) != 1:
            continue
        if not all(("add", f"x8, {keep}, #8") in ops[max(0, k - 4):k] for k in calls):
            continue
        tags = {U._imm(o) for m, o in ops if m == "mov" and re.match(r"^w\d+, #\d$", o)}
        if {2, 3} <= tags and any(m == "str" and re.match(rf"^w\d+, \[{keep}\]$", o) for m, o in ops):
            hits.add(t)
    return _one(hits, "settings_category_header")


def _writes_arg(x, regs):
    """x writes one of the argument registers regs (as x or w)."""
    if x.mnemonic in ("bl", "blr"):
        return True
    if x.mnemonic.startswith("st") or x.mnemonic in ("cmp", "cmn", "tst", "cbz", "cbnz", "tbz", "tbnz", "b", "ret"):
        return False
    dst = x.op_str.split(",")[0].strip()
    return any(dst in (f"x{r}", f"w{r}") for r in regs)


def _page_store(c, conv, page):
    """conv(state: x0, page: w1, cx: x2) turns the page into a navigation entry and stores it: it keeps
    x0 and w1 (`mov xS, x0`, `mov wP, w1`), later calls the converter with `mov w0, wP` and stores its
    (x0, w1) at state + page - 8 and state + page."""
    ins = c.ins(conv)
    head = ins[:24]
    st = next((x.op_str.split(",")[0] for x in head if x.mnemonic == "mov" and re.match(r"^x(19|2[0-8]), x0$", x.op_str)), None)
    pg = next((x.op_str.split(",")[0] for x in head if x.mnemonic == "mov" and re.match(r"^w(19|2[0-8]), w1$", x.op_str)), None)
    if st is None or pg is None:
        return False
    for k, x in enumerate(ins):
        if x.mnemonic == "mov" and x.op_str == f"w0, {pg}":
            rest = [(y.mnemonic, y.op_str) for y in ins[k + 1:k + 8]]
            if rest and rest[0][0] != "bl" and not any(m == "bl" for m, _ in rest[:3]):
                continue
            if ("str", f"x0, [{st.replace('w', 'x')}, #{page - 8:#x}]") in rest and \
                    ("strb", f"w1, [{st.replace('w', 'x')}, #{page:#x}]") in rest:
                return True
    return False


def _page_change(c):
    """(page_changed, set_page, PAGE_OFF, PREV_OFF), kept where the mac finders look it up: the mac's
    own when set_page stores the page itself, else (win arm64 2.0.102170, as x64 2.0.101989) the same
    page_changed and a set_page(state: x0, page: w1, cx: x2) of <= 0x80 bytes whose first call gets
    x0..x2 untouched and stores the page (_page_store), and whose second is page_changed(state, cx)."""
    key = "fn:_page_change"
    if key in c.memo:
        return c.memo[key]
    try:
        return U._page_change(c)
    except M.MachOError as e:
        mac = e
    out = []
    for f in c.funcs_ref("account_paneldata_and_privacy_panel"):
        ins = c.ins(f)
        page = prev = None
        for k, x in enumerate(ins[:40]):
            if x.mnemonic != "cmp" or not re.match(r"^w\d+, w\d+$", x.op_str):
                continue
            a, b = [r.strip() for r in x.op_str.split(",")]
            offs = {}
            for y in ins[max(0, k - 6):k]:
                m = re.match(r"^(w\d+), \[(x\d+), #(0x[0-9a-f]+)\]$", y.op_str)
                if y.mnemonic == "ldrb" and m:
                    offs[m.group(1)] = (m.group(2), int(m.group(3), 16))
            if a in offs and b in offs and offs[a][0] == offs[b][0]:
                page, prev = offs[a][1], offs[b][1]
            break
        if page is None:
            continue
        for s in c.caller_funcs(f):
            if c.size(s) > 0x80:
                continue
            sins = c.ins(s)
            bls = [k for k, x in enumerate(sins) if x.mnemonic == "bl"]
            if len(bls) < 2 or int(sins[bls[1]].op_str[1:], 16) != f:
                continue
            if any(_writes_arg(x, (0, 1, 2)) for x in sins[:bls[0]]):
                continue
            saved = {x.op_str.split(", ")[1]: x.op_str.split(",")[0] for x in sins[:bls[0]]
                     if x.mnemonic == "mov" and re.match(r"^x(19|2[0-8]), x[02]$", x.op_str)}
            between = [(x.mnemonic, x.op_str) for x in sins[bls[0] + 1:bls[1]]]
            if "x0" not in saved or "x2" not in saved or ("mov", f"x0, {saved['x0']}") not in between or \
                    ("mov", f"x1, {saved['x2']}") not in between:
                continue
            if _page_store(c, c.resolve(int(sins[bls[0]].op_str[1:], 16)), page):
                out.append((f, s, page, prev))
    if len(out) != 1:
        raise M.MachOError(f"settings_set_page: expected 1 (page_changed, set_page) pair, found {len(out)} (the mac's: {mac})")
    c.memo[key] = out[0]
    return out[0]


def _dispatch(c):
    """(dispatcher, table, base, width): the mac finder's body dispatcher, checked here for what the
    runtime writes into its table. The table load right after the page byte's is
    `ldrh wN, [table, xI, lsl #1]` (u16 entries, stable 2.0.102170) or `ldrb wN, [table, xI]` (u8,
    canary 2.0.102180); every page's case (base + 4 * entry) lies inside the dispatcher; and page 1's
    case (drawn elsewhere: the Empty element) is the one the most pages share."""
    key = "fn:win_dispatch"
    if key in c.memo:
        return c.memo[key]
    page = _page_change(c)[2]
    f, tbl, base = U._dispatch(c)
    ins, width = c.ins(f), None
    for k, x in enumerate(ins):
        if x.mnemonic == "ldrb" and x.op_str.endswith(f", #{page:#x}]"):
            idx = x.op_str.split(",")[0].replace("w", "x")
            for y in ins[k + 1:k + 8]:
                if y.mnemonic == "ldrh" and y.op_str.endswith(f", {idx}, lsl #1]"):
                    width = 2
                elif y.mnemonic == "ldrb" and re.match(rf"^w\d+, \[x\d+, {idx}\]$", y.op_str):
                    width = 1
                if y.mnemonic == "br" or width:
                    break
            if width:
                break
    if width is None:
        raise M.MachOError(f"settings_page_dispatch: no u8 or u16 table load after the page byte at {f:#x}")
    o = c.img.rva_to_off(tbl)
    raw = bytes(c.img.data[o:o + width * SETTINGS_PAGES])
    entries = [int.from_bytes(raw[i:i + width], "little") for i in range(0, len(raw), width)]
    beg, end = c.img.func_of(f)
    outside = [p for p, e in enumerate(entries) if not beg <= base + 4 * e < end]
    if outside:
        raise M.MachOError(f"settings_page_dispatch: the cases of pages {outside[:6]} lie outside {f:#x}..{end:#x}")
    if entries.count(entries[1]) != max(entries.count(e) for e in entries):
        raise M.MachOError(f"settings_page_dispatch: page 1's case ({entries[1]}) is not the most shared one")
    c.memo[key] = (f, tbl, base, width)
    return c.memo[key]


def _after(first, fn):
    """fn(c) once first(c) has put what the mac finder hangs off where it looks it up."""
    def run(c):
        first(c)
        return fn(c)
    run.__name__ = fn.__name__
    return run


SETTINGS_LOCATORS = {
    "settings_sidebar": settings_sidebar,
    "settings_category_table": _after(settings_sidebar, U.settings_category_table),
    "settings_page_icons": _after(settings_sidebar, U.settings_page_icons),
    "settings_page_visible": _after(settings_sidebar, U.settings_page_visible),
    "settings_category_header": settings_category_header,
    "settings_set_page": lambda c: _page_change(c)[1],
    "settings_page_changed": lambda c: _page_change(c)[0],
    "settings_page_dispatch": lambda c: _dispatch(c)[0],
    "settings_page_dispatch_table": lambda c: _dispatch(c)[1],
    "settings_page_dispatch_base": lambda c: _dispatch(c)[2],
}


# --- native pages (ui_*)
#
# Windows ARM64's gpui is the Windows layout (the sizes differ from the mac's) and inlines a few
# helpers the mac finders anchor on. _ui_sizes() reads every size off this exe's own code and puts
# it in c.memo["sizes"], where the mac finders look first; the shapes that differ get their own
# locators below, put where the mac finders look them up (their memo key), so the mac finders that
# hang off them run unchanged. A size or shape that isn't proven gives nothing.

# AnyElement::new::<T> names T (its type_name) and moves the T in: the type's size.
UI_TYPES = {"switch": "leyline::hosted::Switch", "button": "mana_gpui::components::button::Button",
            "select": "leyline::hosted::select::Select", "text_input": "leyline::hosted::text_input::TextInput"}
UI_INTO_ANY_MAX = 0xa0                  # AnyElement::new::<T>: 0x84-0x88 bytes on 2.0.102170
_MOVW = re.compile(r"^w(\d+), #(0x[0-9a-f]+|\d+)$")


def _moves(ops, reach=12):
    """Sizes moved by memcpy: `mov w2, #size` and then a bl (or a tail call, b) within `reach`
    instructions that don't set x2 again (the mac's memcpy_sizes wants it right before the bl;
    here other stores are often scheduled in between)."""
    out = set()
    for k, (m, o) in enumerate(ops):
        if m != "mov" or not o.startswith("w2, #"):
            continue
        for x, y in ops[k + 1:k + 1 + reach]:
            if x in ("bl", "b") and y.startswith("#"):
                out.add(_imm_of(o))
                break
            if y.startswith(("w2, ", "x2, ")) or x in ("ret", "br", "blr"):
                break
    return out


def _type_into_any(c, key):
    """(into_any, size): the one short function naming UI_TYPES[key] that memcpy's one size
    (`mov w2, #size; bl memcpy`). Two such functions (another type whose name starts the same) or a
    size that isn't a struct's: MachOError."""
    name = UI_TYPES[key]
    found = set()
    for f in c.funcs_ref(name):
        if c.size(f) > UI_INTO_ANY_MAX:
            continue
        sizes = _moves(c.ops(f))
        if len(sizes) == 1:
            found.add((f, sizes.pop()))
    if len(found) != 1:
        raise M.MachOError(f"ui sizes: expected 1 short into_any naming {name}, found {len(found)}")
    f, size = found.pop()
    if not 0x100 <= size <= 0x1000 or size % 8:
        raise M.MachOError(f"ui sizes: {name} moves {size:#x} bytes, not a size it can have")
    return f, size


def _interactivity(c):
    """(Div::new, size of its boxed Interactivity): the most called function (over 5000 calls, 3x the
    next) that allocates `mov w0, #S; mov w1, #8; bl` and moves the same S in (`mov w2, #S; bl`)."""
    scored = []
    for f, imm in _movz_w0_funcs(c, 0x400, 0x800):
        ops = c.ops(f)
        alloc = any(ops[k] == ("mov", f"w0, #{imm:#x}") and ops[k + 1] == ("mov", "w1, #8")
                    for k in range(len(ops) - 1))
        if alloc and imm in _moves(ops):
            scored.append((c.ncallers(f), (f, imm)))
    return U._top(scored, "ui sizes: Div::new", ratio=3, floor=5000)


def _movz_w0_funcs(c, lo, hi, maxsize=0x200):
    """{(function, imm)}: the <= maxsize-byte functions with a `mov w0, #imm`, lo <= imm <= hi, imm % 8 == 0."""
    w = c.img.text
    at = np.nonzero((w & np.uint32(0xFFE0001F)) == np.uint32(0x52800000))[0]   # movz w0, #imm
    imms = (w[at] >> 5) & 0xFFFF
    keep = (imms >= lo) & (imms <= hi) & (imms % 8 == 0)
    fs = set()
    for i, imm in zip(at[keep].tolist(), imms[keep].tolist()):
        try:
            b, e = c.img.func_of(c.img.text_rva + 4 * i)
        except M.MachOError:
            continue
        if e - b <= maxsize:
            fs.add((b, int(imm)))
    return fs


def ui_style_mut(c):
    """fn(div: x0) -> &mut StyleRefinement: the mac's accessor (`ldr x8, [x0]; cbz; ...; ldr x8,
    [x0, #8]; ldr x0, [x8, #BOX]; ...; ret`) with a frame here (0x44 bytes, over the mac finder's
    0x40). The most called <= 0x60-byte function with that pair and over 100 calls, 2x the next
    accessor; BOX is the style box. Put where the mac finders look it up (gap, items_center)."""
    key = "fn:ui_style_mut"
    if "win:style_box" not in c.memo:   # (not a mac finder's result: that one had the mac's limits)
        scored = {}
        for f in c.scan(0xFFC003FF, 0xF9400100, maxsize=0x60):   # ldr x0, [x8, #imm]
            ops = c.ops(f)
            if ops[:4] and ("ldr", "x8, [x0]") not in ops[:4]:
                continue
            for k in range(1, len(ops)):
                m = re.match(r"^x0, \[x8, #(0x[0-9a-f]+)\]$", ops[k][1]) if ops[k][0] == "ldr" else None
                if m and ops[k - 1] == ("ldr", "x8, [x0, #8]") and ("ret", "") in ops[k + 1:k + 3]:
                    scored[f] = (c.ncallers(f), int(m.group(1), 16))
        f = U._top([(n, f) for f, (n, _) in scored.items()], "ui_style_mut", ratio=2, floor=100)
        c.memo[key] = f
        c.memo["win:style_box"] = scored[f][1]
    return c.memo[key]


def _ui_sizes(c):
    """The sizes the mac finders anchor on, from this exe (and set where they look): interactivity
    from Div::new; style_box from the style accessor (ui_style_mut; Div::flex, which reads it inline,
    is then found with it by the mac finder); switch, button, select and text_input from their
    AnyElement::new."""
    key = "win:ui_sizes"
    if key not in c.memo:
        out = {}
        out["div"], out["interactivity"] = _interactivity(c)
        ui_style_mut(c)
        box = c.memo["win:style_box"]
        if not 0x100 <= box < out["interactivity"] or box % 8:
            raise M.MachOError(f"ui sizes: style box {box:#x} doesn't fit a {out['interactivity']:#x}-byte Interactivity")
        out["style_box"] = box
        for k in UI_TYPES:
            out[k + "_into_any"], out[k] = _type_into_any(c, k)
        c.memo[key] = out
        sizes = dict(c.memo.get("sizes", {}))
        sizes.update({k: out[k] for k in ("interactivity", "style_box", "switch", "button", "select")})
        c.memo["sizes"] = sizes
        for name in UI_SIZE_CACHED:   # a mac finder that ran before with the mac's sizes
            c.memo.pop("fn:" + name, None)
    return c.memo[key]


# The mac finders' cached results that depend on the sizes (dropped when the sizes are set).
UI_SIZE_CACHED = ("ui_div", "ui_switch_row", "_row_child", "_push", "_children", "ui_div_into_any")


def _is_spacing(c, f):
    """The spacing scale: `and wA, w0, #0xff; ...; ucvtf s0, wA; ...; fmul s0` in its first 10
    instructions (the rem size from TLS, through x18 here)."""
    ops = c.ops(f)[:10]
    for m, o in ops:
        mm = re.match(r"^w(\d+), w0, #0xff$", o) if m == "and" else None
        if mm and ("ucvtf", f"s0, w{mm.group(1)}") in ops and any(x == "fmul" for x, _ in ops):
            return True
    return False


def ui_switch_row(c):
    """The mac's ui_switch_row (a <= 0x200-byte caller of Div::new, Location in forms.rs, the
    spacing scale as its 4th call, memcpy of the Switch) with this build's path (backslashes) and
    spacing shape. Put where the mac finders look it up."""
    key = "fn:ui_switch_row"
    if key in c.memo:
        return c.memo[key]
    sz = _ui_sizes(c)
    div = sz["div"]
    hits = set()
    for f in c.caller_funcs(div):
        if c.size(f) > 0x200:
            continue
        cs = c.calls(f)
        if len(cs) < 5 or cs[0] != div or sz["switch"] not in c.memcpy_sizes(f) or not _is_spacing(c, cs[3]):
            continue
        locs = [c.location_path(a) for _, a in c.adr_pairs(f, "x0")]
        if any(p and p.replace("\\", "/").endswith(U.FORMS_RS) for p in locs):
            hits.add(f)
    if len(hits) > 1:   # identical copies: the most called
        shapes = {tuple(m for m, _ in c.ops(f)) for f in hits}
        if len(shapes) == 1:
            hits = {max(hits, key=c.ncallers)}
    c.memo[key] = _one(hits, "ui_switch_row")
    return c.memo[key]


_STRB_REG = re.compile(r"^w(\d+|zr), \[x(\d+), #(0x[0-9a-f]+|\d+)\]$")


def _switch_new(c):
    """{"fn", "checked", "inner", "slot"}: Switch::new(id: x0 ptr, x1 len, checked: w2, out: x8). The
    Switch's last field block, as on x64: `checked` (w2, kept in a callee-saved register) stored at C
    with (C + 4 + 7) & ~7 = the Switch's size, C + 3 set to 2, the on_change slot C - 0x10 cleared,
    the inner part moved in (`mov w2, #inner; bl memcpy`, inner <= slot), the id built from x0/x1
    (`stp x0, x1, [xN, #..]` with the 0x18 tag). The most called (over 20 calls) of those."""
    key = "win:switch_new"
    if key in c.memo:
        return c.memo[key]
    size = _ui_sizes(c)["switch"]
    found = {}
    for C in range(size - 0x10, size - 3):
        if (C + 4 + 7) & ~7 != size:
            continue
        for f in c.scan(0xFFFFFC00, 0x39000000 | C << 10, maxsize=0x200):
            ops = c.ops(f)
            if not any(m == "stp" and re.match(r"^x0, x1, \[x\d+, #(0x[0-9a-f]+|\d+)\]$", o) for m, o in ops[:24]):
                continue
            saved = {o.split(", ")[0][1:] for m, o in ops if m == "mov" and re.match(r"^w(19|2[0-8]), w2$", o)}
            stores = {}
            for k, (m, o) in enumerate(ops):
                mm = _STRB_REG.match(o) if m == "strb" else None
                if mm:
                    stores.setdefault((mm.group(2), int(mm.group(3), 0)), set()).add((mm.group(1), _const_w(ops, k, mm.group(1))))
            for (base, off), vals in stores.items():
                if off != C or not any(r in saved for r, _ in vals):
                    continue
                if not any(v == 2 for _, v in stores.get((base, C + 3), ())):
                    continue
                if ("str", f"xzr, [x{base}, #{C - 0x10:#x}]") not in ops:
                    continue
                inner = sorted(s for s in _moves(ops) if 0x100 <= s <= C - 0x10)
                if len(inner) == 1:
                    found[f] = {"fn": f, "checked": C, "inner": inner[0], "slot": C - 0x10}
    if not found:
        raise M.MachOError(f"ui_switch_new: no Switch::new writing a {size:#x}-byte Switch")
    layouts = {(v["checked"], v["inner"], v["slot"]) for v in found.values()}
    if len(layouts) != 1:
        raise M.MachOError(f"ui_switch_new: copies write different layouts {sorted(layouts)}")
    f = U._top([(c.ncallers(f), f) for f in found], "ui_switch_new", ratio=2, floor=20)
    c.memo[key] = found[f]
    sizes = dict(c.memo.get("sizes", {}))
    sizes["switch_inner"] = found[f]["inner"]
    c.memo["sizes"] = sizes
    return found[f]


def _operands(o):
    """The operands of an op string, split at the commas outside [] and {}."""
    out, depth, cur = [], 0, ""
    for ch in o:
        if ch in "[{":
            depth += 1
        elif ch in "]}":
            depth -= 1
        if ch == "," and depth == 0:
            out.append(cur.strip())
            cur = ""
        else:
            cur += ch
    if cur.strip():
        out.append(cur.strip())
    return out


_GPR = re.compile(r"^[wx](\d+)$")
_FPR = re.compile(r"^[bhsdqvz](\d+)$")
# A register's name in an op string: not part of a number (#0x10, a lane [0xa]) or of another word.
_NAME = re.compile(r"(?<![\w.#])(wsp|sp|wzr|xzr|[wx]\d+|[bhsdqvz]\d+)(?!\w)")


def _reg(r):
    """One name for a register however it is written: "r8" for w8 and x8, "v8" for b8/h8/s8/d8/q8/v8/z8
    (also v8.16b, v8.s[1] and v8.b[0xa]), "sp" for sp and wsp, "zr" for wzr and xzr; None for anything else."""
    names = _NAME.findall(r.strip())
    if len(names) != 1:
        return None
    r = names[0]
    if r in ("sp", "wsp"):
        return "sp"
    if r in ("wzr", "xzr"):
        return "zr"
    mm = _GPR.match(r) or _FPR.match(r)
    return ("r" if r[0] in "wx" else "v") + mm.group(1) if mm else None


def _one_reg(r):
    """_reg for text a pattern matched as one register's name (so never None)."""
    name = _reg(r)
    if name is None:
        raise ValueError(f"not a register: {r!r}")
    return name


def _names(text):
    """Every register named in text (an operand, a {list} with a lane, or several), as _reg names them."""
    return [_reg(n) for n in _NAME.findall(text)]


_CALLED_OVER = frozenset([f"r{i}" for i in range(19)] + ["r30"] + [f"v{i}" for i in range(32)])
_EXCLUSIVE_STORES = ("stxr", "stlxr", "stxp", "stlxp", "stxrb", "stxrh", "stlxrb", "stlxrh", "st64bv", "st64bv0")
_ATOMIC = re.compile(r"^(?:swp|ld(?:add|clr|eor|set|smax|smin|umax|umin))(?:a|al|l)?[bh]?$")
_READS_ONLY = frozenset(("cmp", "cmn", "tst", "ccmp", "ccmn", "fcmp", "fcmpe", "fccmp", "fccmpe", "b", "br", "ret",
                         "cbz", "cbnz", "tbz", "tbnz", "nop", "prfm", "prfum", "dmb", "dsb", "isb", "hint", "msr",
                         "bti", "brk", "udf", "clrex", "yield", "csdb", "sev", "sevl", "wfe", "wfi", "svc", "dc", "ic"))
_MOVES_MEMORY = re.compile(r"^(?:cpy|set)\w*$")   # cpy*/set*: the registers they move along end in "!"


def _is_call(m):
    return m in ("bl", "blr") or m.startswith("blra")


def _ends_path(m):
    """An unconditional jump or return: the next op isn't reached from this one."""
    return m in ("b", "br", "ret") or m.startswith(("braa", "brab", "reta", "eret"))


def _written(m, o):
    """The registers (as _reg names them) that the instruction m o can change. A call changes every
    register a callee may: x0 to x18, x30 and the vector registers. Stores change only a base they
    write back, the exclusive stores (and st64bv) also their status register; swp and ld<op> change
    their second register, cas their first one(s); loads every register before the address."""
    if _is_call(m):
        return set(_CALLED_OVER)
    if m in _READS_ONLY or m.startswith(("b.", "bc.", "br", "ret", "eret")):
        return set()
    if m.startswith(("pac", "aut", "xpac")) and m.endswith("1716"):
        return {"r17"}
    if m.startswith(("pac", "aut", "xpac")) and not o:
        return {"r30"}
    if _MOVES_MEMORY.match(m) and "[" in o:
        return {r for r in (_reg(x) for x in re.findall(r"([wx]\d+)\]?!", o)) if r and r != "zr"}
    ops = _operands(o)
    mem = next((k for k, p in enumerate(ops) if p.startswith("[")), None)
    out = set()
    if mem is not None:
        base = _reg(ops[mem].strip("[]!").split(",")[0])
        if base and (ops[mem].endswith("!") or len(ops) > mem + 1):   # pre-index !, or post-index
            out.add(base)
        before = [r for p in ops[:mem] for r in _names(p)]
        if m in _EXCLUSIVE_STORES:
            out.update(before[:1])
        elif _ATOMIC.match(m):
            out.update(before[1:2])
        elif m.startswith("casp"):
            out.update(before[:2])
        elif m.startswith("cas"):
            out.update(before[:1])
        elif m.startswith("ld"):
            out.update(before)
        out.discard("zr")
        return out
    out.update(_names(ops[0]) if ops else [])
    out.discard("zr")
    return out


def _writes_memory(m, o):
    """Whether m o can write memory: stores, swp, cas, ld<op>, cpy*/set* and the cache operations."""
    return m.startswith(("st", "swp", "cas", "cpy", "dc", "sys")) or bool(_ATOMIC.match(m)) or \
        bool(_MOVES_MEMORY.match(m) and "[" in o)


def _const_w(ops, k, reg):
    """The constant in w<reg> at ops[k]: from the last instruction before it that changes the
    register, if that is `mov wR, #imm` or `mov xR, #imm` (wzr = 0), else None. Reads the ops in a
    straight line back, and not past an unconditional jump or return."""
    if reg == "zr":
        return 0
    want = "r" + reg
    for m, o in reversed(ops[:k]):
        if _ends_path(m):
            return None
        if want not in _written(m, o):
            continue
        mm = _MOVWX.match(o)
        return int(mm.group(2), 0) & 0xFFFFFFFF if m == "mov" and mm and mm.group(1) == reg else None
    return None


_MOVWX = re.compile(r"^[wx](\d+), #(-?0x[0-9a-f]+|-?\d+)$")
_MEM_ADDR = re.compile(r"^\[(x\d+|sp)(?:, #(-?0x[0-9a-f]+|-?\d+))?\](!?)$")
_SIZE_OF_REG = {"q": 16, "x": 8, "d": 8, "w": 4, "s": 4, "h": 2, "b": 1}
_STORE_BYTES = {"strb": 1, "sturb": 1, "strh": 2, "sturh": 2}
_FOLLOWED = ("ldr", "ldur", "ldp", "ldrb", "str", "stur", "stp", "strb", "sturb", "strh", "sturh")


def _mem_op(o):
    """(registers, base, offset, writeback) of a load or store with an immediate offset, where
    writeback is the amount the base changes by (0 for none), else None."""
    ops = _operands(o)
    mem = next((k for k, p in enumerate(ops) if p.startswith("[")), None)
    if mem is None or mem == 0:
        return None
    mm = _MEM_ADDR.match(ops[mem])
    if not mm:
        return None
    off = int(mm.group(2) or "0", 0)
    if len(ops) == mem + 1:
        return ops[:mem], mm.group(1), off, off if mm.group(3) else 0
    if len(ops) == mem + 2 and not mm.group(2) and (pm := re.match(r"^#(-?0x[0-9a-f]+|-?\d+)$", ops[mem + 1])):
        return ops[:mem], mm.group(1), 0, int(pm.group(1), 0)   # post-index: at the base, then moved
    return None


def _x1_copies(ops):
    """{(destination offset from x0, source offset from x1)} of the bytes ops copies from [x1] to
    [x0 + d] through registers, following x0/x1 into other registers, adds and writeback loads,
    and spills to the stack (str/stur/stp, then ldr/ldur/ldp of the same slot). Reads the ops in a
    straight line, up to an unconditional jump or return.

    What a register held ends when an instruction changes it (see _written: w and x, or b/h/s/d/q/v/z,
    are one register). Stack slots are counted from sp at the start ("sp") or from x29 as it came in
    ("fp"), so a slot is the same through sp, x29 and registers made from them. A store ends the slots
    it overlaps, and through sp all fp slots (or the other way round). Anything else that can write
    memory somewhere not known as sp+n, fp+n, x0+n or x1+n ends all slots. Once a stack address
    has left sp and x29 (into another register, into memory, or through an op this doesn't follow),
    a call ends all slots too; before that, the callee can't know where they are."""
    frame = ("sp", "fp")
    val = {"r0": ("x0", 0), "r1": ("x1", 0), "sp": ("sp", 0), "r29": ("fp", 0)}   # register -> (what, offset)
    data = {}                                  # register -> (source offset, bytes)
    slot = {}                                  # (sp or fp, offset) -> (what a register held, bytes)
    out = set()
    escaped = False

    def clear(r):
        val.pop(r, None)
        data.pop(r, None)

    def leaks(r):
        """r holds a stack address, and isn't sp or x29 (the incoming x29 isn't one of ours)."""
        v = val.get(r)
        return bool(v) and v[0] in frame and r not in ("sp", "r29") and v != ("fp", 0)

    def store_at(kind, at, width):
        for (k, a), (_, w) in list(slot.items()):
            if k != kind or a < at + width and at < a + w:
                del slot[(k, a)]

    for m, o in ops:
        if _ends_path(m):
            break
        changed = _written(m, o)
        if _is_call(m):
            if escaped:
                slot.clear()
            for r in changed:
                clear(r)
            continue
        if m == "mov" and (mm := re.match(r"^(x\d+|sp), (x\d+|sp)$", o)):
            d, s = _one_reg(mm.group(1)), _one_reg(mm.group(2))
            v, dv = val.get(s), data.get(s)
            clear(d)
            if v:
                val[d] = v
            if dv:
                data[d] = dv
            escaped |= leaks(d)
            continue
        if m in ("add", "sub") and (mm := re.match(r"^(x\d+|sp), (x\d+|sp), #(0x[0-9a-f]+|\d+)(, lsl #12)?$", o)):
            d, s = _one_reg(mm.group(1)), _one_reg(mm.group(2))
            k = (int(mm.group(3), 0) << (12 if mm.group(4) else 0)) * (1 if m == "add" else -1)
            v = val.get(s)
            clear(d)
            if v:
                val[d] = (v[0], v[1] + k)
            escaped |= leaks(d)
            continue
        a = _mem_op(o) if m in _FOLLOWED else None
        if a and not all(_SIZE_OF_REG.get(r[:1]) for r in a[0]):
            a = None   # an SVE or other register this doesn't know the size of
        if a is None:
            ops_ = _operands(o)
            at = next((k for k, p in enumerate(ops_) if p.startswith("[")), None)
            if at is None:
                reads = [r for p in ops_[1:] for r in _names(p)]
            else:
                reads = [r for p in ops_[:at] for r in _names(p)] if _writes_memory(m, o) else []
            if (changed - {"sp", "r29"} or _writes_memory(m, o)) and any(r in ("sp", "r29") or leaks(r) for r in reads):
                escaped = True
            if _writes_memory(m, o):
                base = _reg(ops_[at].strip("[]!").split(",")[0]) if at is not None else None
                if not (base and val.get(base, ("",))[0] in ("x0", "x1")) or _MOVES_MEMORY.match(m):
                    slot.clear()
            for r in changed:
                clear(r)
            continue
        regs, base, off, wb = a
        b = _one_reg(base)
        bv = val.get(b)
        kind = bv[0] if bv else None
        if m.startswith("st"):
            for k, r in enumerate(regs):
                width = _STORE_BYTES.get(m) or _SIZE_OF_REG[r[0]]
                at, rc = (bv[1] if bv else 0) + off + k * width, _one_reg(r)
                escaped |= leaks(rc) or rc == "r29" and val.get("r29", ("fp", 0)) != ("fp", 0)
                if kind in frame:
                    store_at(kind, at, width)
                    held = ("val", val[rc]) if rc in val else ("data", data[rc]) if rc in data else None
                    if held:
                        slot[(kind, at)] = (held, width)
                elif kind is None:
                    slot.clear()       # somewhere this doesn't know: it may be a slot
                elif kind == "x0" and rc in data:
                    src, n = data[rc]
                    out |= {(at + i, src + i) for i in range(min(n, width))}
        else:
            for k, r in enumerate(regs):           # a load
                width = 1 if m == "ldrb" else _SIZE_OF_REG[r[0]]
                at, rc = (bv[1] if bv else 0) + off + k * width, _one_reg(r)
                held, w = slot.get((kind, at), (None, 0)) if kind in frame else (None, 0)
                clear(rc)
                if held and held[0] == "val" and width == 8 == w:
                    val[rc] = held[1]
                elif held and held[0] == "data" and w >= width:
                    data[rc] = (held[1][0], min(held[1][1], width))
                elif kind == "x1" and m != "ldrb":
                    data[rc] = (at, width)
        if wb and (m.startswith("st") or b not in {_reg(r) for r in regs}):
            clear(b)
            if bv:
                val[b] = (bv[0], bv[1] + wb)
    return out


def _string_setter(c, f, off):
    """True if f copies a whole 0x18-byte string from [x1] to [x0 + off]."""
    return _x1_copies(c.ops(f)) >= {(off + i, i) for i in range(0x18)}


def _switch_none_at(c, off):
    """True if Switch::new, building the inner part, sets the Option at inner + off to None
    (`strb wN, [xB, #base + off]` with wN = 0xff, where `add x0, xB, #base` is the inner part
    it hands to the call that moves the inner part in)."""
    sw, inner = _switch_new(c)["fn"], _switch_new(c)["inner"]
    ops = c.ops(sw)
    bases = set()
    for k, (m, o) in enumerate(ops):
        mm = re.match(r"^x0, (x\d+), #(0x[0-9a-f]+)$", o) if m == "add" else None
        if not mm:
            continue
        t = next((y for x, y in ops[k + 1:k + 4] if x == "bl"), None)
        if t and inner in c.memcpy_sizes(c.resolve(int(t[1:], 16))) | _moves(c.ops(c.resolve(int(t[1:], 16)))):
            bases.add((mm.group(1), int(mm.group(2), 16)))
    for k, (m, o) in enumerate(ops):
        mm = re.match(r"^w(\d+), \[(x\d+), #(0x[0-9a-f]+)\]$", o) if m == "strb" else None
        if mm and (mm.group(2), int(mm.group(3), 16) - off) in bases and _const_w(ops, k, mm.group(1)) == 0xff:
            return True
    return False


def _switch_inner(c, pred, what, off):
    """A setter on the Switch's inner part (out: x8, inner: x0, arg: x1 = &SharedString) that moves
    the whole inner part to out (`mov w2, #inner`): of those matching pred(first 24 ops) that copy
    the 0x18-byte string from [x1] to inner + off, the one with the most call sites that move a
    whole Switch soon after (`mov w2, #size` within 0x80 bytes): the mac's, with this build's
    sizes. Switch::new must set that field to None (0xff), or it is no Option<SharedString>."""
    inner, size = _switch_new(c)["inner"], _ui_sizes(c)["switch"]
    if not _switch_none_at(c, off):
        raise M.MachOError(f"{what}: Switch::new does not set inner + {off:#x} to None")
    fs = c.scan(0xFFFFFFFF, 0x52800002 | inner << 5, maxsize=0x200)
    scored = []
    for f in fs:
        if not pred(c.ops(f)[:24]) or not _string_setter(c, f, off):
            continue
        n = 0
        for s in c.sites(f):
            if any(x.mnemonic == "mov" and x.op_str == f"w2, #{size:#x}" for x in c.img.disasm(s, s + 0x80)):
                n += 1
        scored.append((n, f))
    return U._top(scored, what, ratio=2, floor=10)


def ui_switch_inner_label(c):
    """Switch inner label setter: checks the old Option<SharedString> at inner+0x98 first
    (`ldrb wN, [x0, #0x98]!`, as on the mac)."""
    return _switch_inner(c, lambda ops: any(m == "ldrb" and o.endswith(", #0x98]!") for m, o in ops),
                         "ui_switch_inner_label", 0x98)


def ui_switch_inner_description(c):
    """Switch inner description setter: inner+0xb0 (`add x0, x0, #0xb0`, as on the mac)."""
    return _switch_inner(c, lambda ops: ("add", "x0, x0, #0xb0") in ops, "ui_switch_inner_description", 0xb0)


def _button_new(c):
    """{"fn", "id", "label"}: Button::new(id: x0 ptr, x1 len, label: x2 = &SharedString, out: x8), a
    leaf (no calls): the id SharedString built in place (`strb wN, [x8, #T]` with N = 0x18, then
    `stp x0, x1, [x8, #T + 8]`) and the label copied from [x2] (`ldr qA, [x2]`, `str qA, [x8, #L]`),
    both inside the Button. The most called (over 200 calls, 3x the next) of those."""
    key = "win:button_new"
    if key in c.memo:
        return c.memo[key]
    size = _ui_sizes(c)["button"]
    found = {}
    for T in range(0x100, size - 0x18, 8):
        v = 0xA9000000 | ((T + 8) // 8) << 15 | 1 << 10 | 8 << 5   # stp x0, x1, [x8, #T + 8]
        for f in c.scan(0xFFFFFFFF, v, maxsize=0x200):
            ops = c.ops(f)
            if any(m in ("bl", "blr") for m, _ in ops):
                continue
            tag = any(m == "strb" and (mm := _STRB_REG.match(o)) and mm.group(2) == "8" and int(mm.group(3), 0) == T
                      and _const_w(ops, k, mm.group(1)) == 0x18 for k, (m, o) in enumerate(ops))
            q = {o.split(",")[0] for m, o in ops if m == "ldr" and re.match(r"^q\d+, \[x2\]$", o)}
            labels = {int(mm.group(2), 0) for m, o in ops if m == "str" and (mm := re.match(r"^(q\d+), \[x8, #(0x[0-9a-f]+)\]$", o))
                      and mm.group(1) in q}
            if tag and len(labels) == 1 and next(iter(labels)) + 0x18 <= size:
                found[f] = {"fn": f, "id": T, "label": labels.pop()}
    f = U._top([(c.ncallers(f), f) for f in found], "ui_button_new", ratio=3, floor=200)
    c.memo[key] = found[f]
    return found[f]


def ui_button_new(c):
    """Button::new (see _button_new); put where the mac's _button_style looks it up."""
    return _button_new(c)["fn"]


def _rc_slot(c, size, what, ctor):
    """The Rc<dyn Fn> callback slot Phoenix's setters fill most often on a value of `size` bytes:
    `stp xP, xV, [xR, #X]` (or `str xP, [xR, #X]` and `str xV, [xR, #X + 8]`) with xV the vtable
    (`adrp xV; add xV, xV, #lo`), at most 64 instructions before the value is moved on (`mov w2,
    #size`; the stores sit in the closure's own block, the move after it). The most common X (over
    20 setters, 4x the next), with X + 16 <= size, that the constructor ctor clears (`str xzr`)."""
    w = c.img.text
    sites = np.nonzero(w == np.uint32(0x52800002 | size << 5))[0]
    counts = {}
    for i in sites.tolist():
        at = c.img.text_rva + 4 * i
        ins = c.img.disasm(at - 0x100, at)
        vt = set()
        pair = {}
        hit = set()
        for k, x in enumerate(ins):
            o = x.op_str
            if x.mnemonic == "add" and k and ins[k - 1].mnemonic == "adrp" and re.match(r"^(x\d+), \1, #", o) \
                    and ins[k - 1].op_str.startswith(o.split(",")[0] + ", "):
                vt.add(o.split(",")[0])
                continue
            if not x.mnemonic.startswith("st"):        # a register set again is no vtable any more
                vt -= set(o.split(", ")[:2] if x.mnemonic == "ldp" else o.split(", ")[:1])
            mm = re.match(r"^(x\d+), (x\d+), \[(x\d+), #(0x[0-9a-f]+|\d+)\]$", o) if x.mnemonic == "stp" else None
            if mm and mm.group(2) in vt:
                hit.add(int(mm.group(4), 0))
                continue
            mm = re.match(r"^(x\d+), \[(x\d+), #(0x[0-9a-f]+|\d+)\]$", o) if x.mnemonic == "str" else None
            if mm:
                off = int(mm.group(3), 0)
                pair[(mm.group(2), off)] = mm.group(1)
                if mm.group(1) in vt and (mm.group(2), off - 8) in pair:
                    hit.add(off - 8)
        for X in hit:
            if X + 16 <= size:
                counts[X] = counts.get(X, 0) + 1
    if not counts:
        raise M.MachOError(f"{what}: no Rc setter on a {size:#x}-byte value")
    (slot, n), *rest = sorted(counts.items(), key=lambda kv: -kv[1])[:2]
    if n < 20 or (rest and rest[0][1] * 4 > n):
        raise M.MachOError(f"{what}: slot {slot:#x} ({n} setters) is not clear" + (f" ({rest[0][0]:#x}: {rest[0][1]})" if rest else ""))
    # The constructor starts the slot empty (None: a null pointer), as Button::new and Select::new do.
    if not any(m == "str" and re.match(rf"^xzr, \[x\d+, #{slot:#x}\]$", o) for m, o in c.ops(ctor)):
        raise M.MachOError(f"{what}: the constructor {ctor:#x} does not clear slot {slot:#x}")
    return slot


SELECT_RS = "leyline/src/hosted/select.rs"


def _select(c):
    """Leyline's Select, as phxpatch's _win_select finds it on x64: {"new", "label", "value",
    "options", "option_size"}. Select::new(id: x0 ptr, x1 len, out: x8) is the most called function
    referring to a hosted/select.rs Location that builds the id in place (`stp x0, x1, [xN, #..]`)
    and writes into the whole Select (a store at 0x400 or past it); a tie leaves it unknown. Its
    setters follow it within 0x2000 bytes, each moving the whole Select on (out: x8, select: x0,
    arg: x1): label first (it copies a SharedString from [x1] and takes no x2), then value (an
    Option by pointer: `ldrb wN, [x1]; cmp wN, #0xff`), then options (a Vec of options:
    `mov wS, #option size; ldp xP, xL, [x1, #8]; madd`)."""
    if "win:select" in c.memo:
        return c.memo["win:select"]
    size = _ui_sizes(c)["select"]
    news = []
    for f in _location_funcs(c, SELECT_RS):
        ops = c.ops(f)
        if c.size(f) > 0x400 or not any(m == "stp" and re.match(r"^x0, x1, \[x\d+, #", o) for m, o in ops[:40]):
            continue
        hi = [int(mm.group(1), 16) for m, o in ops if m.startswith("st")
              for mm in [re.search(r"\[x\d+, #(0x[0-9a-f]+)\]$", o)] if mm]
        if hi and 0x400 <= max(hi) < size:
            news.append(f)
    calls = sorted(((c.ncallers(f), f) for f in news), reverse=True)
    if not calls:
        raise M.MachOError("ui_select_new: no id constructor in hosted/select.rs")
    if len(calls) > 1 and calls[0][0] == calls[1][0]:
        raise M.MachOError(f"ui_select_new: {calls[0][1]:#x} and {calls[1][1]:#x} are called equally often")
    new = calls[0][1]
    movers = sorted(f for f in c.scan(0xFFFFFFFF, 0x52800002 | size << 5, maxsize=0x200) if new < f < new + 0x2000)
    label = value = options = None
    labels, opt = [], 0
    for f in movers:
        ops = c.ops(f)
        if size not in _moves(ops):
            continue
        head = ops[:24]
        if value is None and any(m == "ldrb" and (mm := re.match(r"^w(\d+), \[x1\]$", o))
                                 and ("cmp", f"w{mm.group(1)}, #0xff") in head for m, o in head):
            value = f
        elif options is None and any(m == "madd" for m, _ in head) and any(
                m == "ldp" and re.match(r"^x\d+, x\d+, \[x1, #8\]$", o) for m, o in head):
            mul = {o.split(", ")[2] for m, o in head if m == "madd"}
            sizes = [_imm_of(o) for m, o in head if m == "mov" and re.match(r"^w\d+, #0x[0-9a-f]+$", o)
                     and "x" + o.split(",")[0][1:] in mul]
            if len(sizes) == 1:
                options, opt = f, sizes[0]
        elif value is None and options is None and _arg_bytes_spilled(c, f, "x1") == 0x18 \
                and _writes_first(head, "2"):
            labels.append(f)
    # The label drops the old string with the call the value setter drops its old value with first
    # (a list read the same way would drop something else).
    drop = c.calls(value)[:1] if value else []
    label = next((f for f in labels if drop and c.calls(f)[:1] == drop), None)
    if not (label and value and options) or not label < value < options or opt is None or not 0x40 <= opt <= 0x400:
        raise M.MachOError(f"ui_select setters after {new:#x}: label {label}, value {value}, options {options}")
    c.memo["win:select"] = {"new": new, "label": label, "value": value, "options": options, "option_size": opt}
    return c.memo["win:select"]


def _writes_first(ops, n):
    """True if the first instruction that touches x<n>/w<n> sets it (a `mov` into it): the function
    takes no argument in that register."""
    for m, o in ops:
        regs = re.findall(r"\b[xw](\d+)\b", o)
        if n in regs:
            return m == "mov" and regs[0] == n
    return True


def ui_fields(c, out, problems):
    """The native pages' fields into out (each one proven, else left out with its reason in problems)."""
    steps = [
        ("ui_style_box", lambda: _ui_sizes(c)["style_box"]),
        ("ui_switch_size", lambda: _ui_sizes(c)["switch"]),
        ("ui_switch_inner", lambda: _switch_new(c)["inner"]),
        ("ui_switch_slot", lambda: _switch_new(c)["slot"]),
        ("ui_button_size", lambda: _ui_sizes(c)["button"]),
        ("ui_button_slot", lambda: _rc_slot(c, _ui_sizes(c)["button"], "ui_button_slot", _button_new(c)["fn"])),
        ("ui_select_size", lambda: _ui_sizes(c)["select"]),
        ("ui_select_slot", lambda: _rc_slot(c, _ui_sizes(c)["select"], "ui_select_slot", _select(c)["new"])),
        ("ui_select_option_size", lambda: _select(c)["option_size"]),
        ("ui_text_input_size", lambda: _ui_sizes(c)["text_input"]),
        ("ui_element_id", lambda: _element_id(c)),
    ]
    for name, fn in steps:
        try:
            out[name] = int(fn())
        except M.MachOError as e:
            problems.append(f"fields: win arm64: {name}: {e}")
    return out


def _location_funcs(c, suffix):
    """Functions referencing a panic Location {file ptr, len, line, col} whose file ends with
    `suffix` (path separators either way, a separator right before it). Windows paths start
    with the build's external/... prefix, so the mac's whole-path lookup misses them."""
    key = "win:loc:" + suffix
    if key in c.memo:
        return c.memo[key]
    norm = suffix.replace("\\", "/")
    ends = np.array(sorted({h + len(suffix) for h in c.img.strings(suffix)}), dtype=np.uint64)
    out = set()
    if len(ends):
        for sec_rva, q in c.img.qwords():
            if len(q) < 2:
                continue
            hit = np.nonzero(np.isin(q[:-1] + q[1:], ends) & (q[1:] <= 400) & (q[1:] > len(suffix)))[0]
            for i in hit.tolist():
                path = c.location_path(sec_rva + 8 * i)
                if not path or not path.replace("\\", "/").endswith("/" + norm):
                    continue
                for site in c.img.refs(sec_rva + 8 * i):
                    try:
                        out.add(c.img.func_of(site)[0])
                    except M.MachOError:
                        pass
    c.memo[key] = out
    return out


_MEM = re.compile(r"^((?:[xwqsd]\d+|xzr|wzr)(?:, (?:[xwqsd]\d+|xzr|wzr))?), \[(x\d+|sp)(?:, #(-?0x[0-9a-f]+|-?\d+))?\]$")
_REG_BYTES = {"x": 8, "w": 4, "q": 16, "d": 8, "s": 4}


def _tail(c, a):
    """a, or the function a only branches to (`b #t` as its first instruction: folded code)."""
    ops = c.ops(a)
    if ops and ops[0][0] == "b" and ops[0][1].startswith("#"):
        return c.resolve(int(ops[0][1][1:], 16))
    return a


def _arg_bytes(c, a):
    """_arg_bytes_spilled for x0, with a folded branch followed."""
    return _arg_bytes_spilled(c, _tail(c, a), "x0")


def _arg_bytes_spilled(c, a, arg):
    """How many bytes a reads through its pointer argument `arg`: the furthest load through it, or
    through the register it is reloaded into after a spill (`str arg, [B, #o]` ... `ldr xR, [B,
    #o]`). None if it copies arg to another register, or (for x0, AnyElement::new::<T>) moves T
    through memcpy.

    As in _x1_copies: what a register held ends when an instruction changes it (_written: `mov x0, ..`
    or `add x0, ..` end x0, a call every register a callee may change), and a slot when another
    register is stored over it, its base register changes, or memory is written some other way."""
    ops = c.ops(a)
    if arg == "x0" and (c.memcpy_sizes(a) or _moves(ops)):
        return None
    want = _reg(arg)
    live, slots, end = {want}, set(), 0   # slots: (base, offset) that hold arg
    for m, o in ops:
        mm = _MEM.match(o)
        changed = _written(m, o)
        if not mm:
            if m == "mov" and o.endswith(f", {arg}") and want in live:
                return None
            if _writes_memory(m, o):
                slots.clear()
            live -= changed
            slots = {s for s in slots if s[0] not in changed}
            continue
        regs, base, off = mm.group(1).split(", "), _reg(mm.group(2)), int(mm.group(3) or "0", 0)
        width = _REG_BYTES[regs[0][0]]
        if m.startswith("st"):
            for k, r in enumerate(regs):
                at = off + k * width
                slots = {s for s in slots if s[0] != base or not (s[1] < at + width and at < s[1] + 8)}
                if _reg(r) in live:
                    slots.add((base, at))
            continue
        if m.startswith("ld"):
            if base in live:
                end = max(end, off + width * len(regs))
            reload = len(regs) == 1 and (base, off) in slots and regs[0].startswith("x")
            live -= changed
            slots = {s for s in slots if s[0] not in changed}
            if reload:
                live.add(_reg(regs[0]))
    return end


def ui_child_str(c):
    """Div::child::<SharedString>: of the into_any's the Div's children call (folded copies, which
    only branch to their twin, read as that twin), the one that reads exactly a 0x18-byte
    SharedString from its argument (spilled or not, no memcpy) must be the only one; child_str is
    the most called copy that calls it (the mac's rule, with the spill and the folding seen
    through)."""
    ui_switch_row(c)
    by_tail = {}
    for a, copies in U._children(c).items():
        by_tail.setdefault(_tail(c, a), []).extend(copies)
    str_any = _one({t for t in by_tail if not U._is_identity(c, t) and _arg_bytes(c, t) == 0x18},
                   "ui_child_str (into_any of a 0x18-byte SharedString)")
    # 0x18 bytes also fits a String: a SharedString's into_any tests its tag (`cmp wN, #0x19`).
    if not any(m == "cmp" and re.match(r"^w\d+, #0x19$", o) for m, o in c.ops(str_any)):
        raise M.MachOError(f"ui_child_str: {str_any:#x} does not test a SharedString's tag")
    return U._top([(c.ncallers(f), f) for f in set(by_tail[str_any])], "ui_child_str", floor=50)


def _element_id(c):
    """Interactivity's element_id (Option<ElementId>, 0xff = None), as phxpatch's _win_element_id:
    mana's Scroll names its div "mana-scroll" when it has no id: each function referencing that
    string calls the Interactivity accessor and tests `ldrb wN, [x0, #X]; cmp wN, #0xff` right after.
    One accessor (it returns [div + 8]: `ldr x0, [x0, #8]`), one X, inside the Interactivity and
    clear of the style box (the runtime writes 0x20 bytes there)."""
    offs, accessors = set(), set()
    for f in c.funcs_ref("mana-scroll"):
        ins = c.ins(f)
        for k, x in enumerate(ins[:-2]):
            m = re.match(r"^w(\d+), \[x0, #(0x[0-9a-f]+)\]$", ins[k + 1].op_str)
            if x.mnemonic == "bl" and ins[k + 1].mnemonic == "ldrb" and m and \
                    (ins[k + 2].mnemonic, ins[k + 2].op_str) == ("cmp", f"w{m.group(1)}, #0xff"):
                accessors.add(c.resolve(int(x.op_str[1:], 16)))
                offs.add(int(m.group(2), 16))
                break
    acc = _one(accessors, "ui_element_id (the accessor the mana-scroll functions call)")
    if ("ldr", "x0, [x0, #8]") not in c.ops(acc) or ("ret", "") not in c.ops(acc):
        raise M.MachOError(f"ui_element_id: {acc:#x} is not the Interactivity accessor")
    off = _one(offs, "ui_element_id (mana-scroll)")
    sz = _ui_sizes(c)
    if not 0x100 <= off <= sz["interactivity"] - 0x20 or not (off + 0x20 <= sz["style_box"] or off >= sz["style_box"] + 8):
        raise M.MachOError(f"ui_element_id: {off:#x} is not a place the runtime may write 0x20 bytes")
    return off


def _child_typed(key):
    """Div::child::<T> for a T found by its type name (UI_TYPES): the most called Div::child copy
    (the mac's _children: into_any, push, the Div moved) whose into_any is T's AnyElement::new."""
    def run(c):
        into_any = _ui_sizes(c)[key + "_into_any"]
        ui_switch_row(c)
        copies = U._children(c).get(into_any)
        if not copies:
            raise M.MachOError(f"ui_child_{key}: no Div::child copy calls {into_any:#x}")
        return max(copies, key=c.ncallers)
    run.__name__ = f"ui_child_{key}"
    return run


def _ui(fn):
    """A mac finder run once the sizes and the Windows shapes are where it looks."""
    def run(c):
        _ui_sizes(c)
        ui_switch_row(c)
        return fn(c)
    run.__name__ = fn.__name__
    return run


def _ui_soft(fn):
    """As _ui, but the switch row is only tried (finders that don't hang off it)."""
    def run(c):
        _ui_sizes(c)
        try:
            ui_switch_row(c)
        except M.MachOError:
            pass
        return fn(c)
    run.__name__ = fn.__name__
    return run


UI_LOCATORS = {
    "ui_div": lambda c: _ui_sizes(c)["div"],
    "ui_style_mut": lambda c: (_ui_sizes(c), ui_style_mut(c))[1],
    "ui_flex": _ui_soft(U.ui_flex),
    "ui_flex_col": _ui_soft(U.ui_flex_col),
    "ui_items_center": _ui_soft(U.ui_items_center),
    "ui_gap": _ui_soft(U.ui_gap),
    "ui_switch_row": ui_switch_row,
    "ui_spacing": _ui(U.ui_spacing),
    "ui_div_into_any": _ui(U.ui_div_into_any),
    "ui_child_div": _ui(U.ui_child_div),
    "ui_child_str": ui_child_str,
    "ui_child_any": _ui(U.ui_child_any),
    "ui_child_button": _child_typed("button"),
    "ui_child_text_input": _child_typed("text_input"),
    "ui_select_into_any": lambda c: _ui_sizes(c)["select_into_any"],
    "ui_deferred_into_any": _ui(U.ui_deferred_into_any),
    "ui_switch_new": lambda c: _switch_new(c)["fn"],
    "ui_switch_inner_label": ui_switch_inner_label,
    "ui_switch_inner_description": ui_switch_inner_description,
    "ui_button_new": ui_button_new,
    "ui_select_new": lambda c: _select(c)["new"],
    "ui_select_label": lambda c: _select(c)["label"],
    "ui_select_value": lambda c: _select(c)["value"],
    "ui_select_options": lambda c: _select(c)["options"],
    "ui_select_option_new": _ui_soft(U.ui_select_option_new),
    "ui_field_state_new": _ui_soft(U.ui_field_state_new),
    "ui_field_state_text": _ui_soft(U.ui_field_state_text),
    "ui_entity_map_get": _ui_soft(U.ui_entity_map_get),
    "ui_update_entity": _ui_soft(U.ui_update_entity),
    "ui_field_set_value_call": _ui_soft(U.ui_field_set_value_call),
}


LOCATORS = {
    "tokio_enter": tokio_enter, "tokio_try_current": tokio_try_current,
    "text_paint": text_paint, "wrapped_line_paint": wrapped_line_paint, "shaped_line_paint": shaped_line_paint,
    "shaped_line_paint_runs": shaped_line_paint_runs, "rich_text_glyph_runs": rich_text_glyph_runs,
    "gateway_ws_next": gateway_ws_next, "ws_buffer_frame_a": ws_buffer_frame_a, "ws_buffer_frame_b": ws_buffer_frame_b,
    **SETTINGS_LOCATORS,
    **UI_LOCATORS,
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


def _encode_sizes(c, encode):
    """The RequestOpts sizes rest_encode_body's reads through its opts argument allow: the layouts
    whose own offset it reads, besides the raw body and multipart fields all layouts share."""
    reads = _opts_reads(c.ins(encode))
    if not all(o in reads for o in OPTS_COMMON):
        raise M.MachOError(f"rest_opts_size: rest_encode_body does not read opts+{OPTS_COMMON[0]:#x}/+{OPTS_COMMON[1]:#x}")
    return [size for off, sizes in OPTS_LAYOUTS.items() if off in reads for size in sizes]


_ADDR = re.compile(r"^(x\d+), (sp|x\d+)(?:, #(0x[0-9a-f]+|\d+))?$")


def _writes(x, reg):
    """Whether instruction x writes reg (x or w form)."""
    if x.mnemonic.startswith("st") or x.mnemonic in ("cmp", "cmn", "tst") or x.mnemonic.startswith("b"):
        return x.mnemonic == "bl" and reg not in CALLEE_SAVED
    dests = x.op_str.split(", ")[:2 if x.mnemonic == "ldp" else 1]
    return any(d in (reg, "w" + reg[1:]) for d in dests)


CALLEE_SAVED = {f"x{n}" for n in range(19, 29)} | {"sp", "x29"}


def _where(ins, k, reg, limit=24):
    """(base, offset) that reg holds at ins[k]: the last `mov reg, xB` or `add reg, B, #O` before
    it, within limit instructions, or None."""
    for j in range(k - 1, max(k - 1 - limit, -1), -1):
        x = ins[j]
        if not _writes(x, reg):
            continue
        mm = _ADDR.match(x.op_str) if x.mnemonic in ("mov", "add") else None
        if not mm or mm.group(1) != reg or (x.mnemonic == "mov" and mm.group(3)):
            return None
        return j, mm.group(2), int(mm.group(3), 0) if mm.group(3) else 0
    return None


def _route_sizes(c, request, limit=96):
    """{size: [call sites]}: at each `bl rest_request`, where x5 (&RequestOpts, the 6th argument;
    the future comes back in x0:x1) points, and the size of the `mov w2, #size; ...; bl` copy
    into that same place (x0 = the same base and offset, the base unchanged since) before it."""
    out = {}
    for f in c.caller_funcs(request):
        ins = c.ins(f)
        for k, x in enumerate(ins):
            if not (x.mnemonic == "bl" and x.op_str.startswith("#") and c.resolve(int(x.op_str[1:], 16)) == request):
                continue
            at = _where(ins, k, "x5")
            if not at:
                continue
            _, base, off = at
            for j in range(k - 1, max(k - 1 - limit, -1), -1):
                y = ins[j]
                if base != "sp" and _writes(y, base):
                    break
                if y.mnemonic != "bl":
                    continue
                dst = _where(ins, j, "x0", limit=8)
                size = next((_imm_of(ins[i].op_str) for i in range(j - 1, max(j - 9, -1), -1)
                             if ins[i].mnemonic == "mov" and ins[i].op_str.startswith(("w2, #", "x2, #"))), None)
                if dst and dst[1:] == (base, off) and size and 0x100 <= size < 0x1000:
                    out.setdefault(size, []).append(x.address)
                    break
    return out


_STORE = re.compile(r"^((?:[wxq](?:\d+|zr), )+)\[(x\d+)(?:, #(-?0x[0-9a-f]+|-?\d+))?\]$")
_WIDTH = {"strb": 1, "sturb": 1, "strh": 2, "sturh": 2}


def _inline_ends(c, request, lo=0x2a0, hi=0x2e0, limit=200):
    """[(call site, end, live, zeros)]: routes that write RequestOpts' defaults inline (ARM64
    Phoenix copies none: the routes build their options in place, then call rest_request with x5
    pointing at them). Stores through x5 or a register made from it (`add xN, x5, #imm`), up to
    the call:
    - end: where the last byte or halfword field they write at +lo..+hi ends. Past the 0x2a0
      layout's end, the byte fields of the 0x2b8 layout end at +0x2b8 (+0x2b5..+0x2b7), the 0x2e0
      layout's at +0x2d7 (+0x2c8, +0x2d5, +0x2d6);
    - live: offsets where a whole register that isn't zero is stored: the future keeps its own
      fields after the options that way (path, client, the options' address);
    - zeros: (offset, width) where xzr or a vector register (zeroed fields, as in the options) is
      stored.
    A route whose x5 is made right before the call (a finished struct passed on) says nothing."""
    out = []
    for f in c.caller_funcs(request):
        ins = c.ins(f)
        for k, x in enumerate(ins):
            if not (x.mnemonic == "bl" and x.op_str.startswith("#") and c.resolve(int(x.op_str[1:], 16)) == request):
                continue
            start = max(k - limit, 0)
            for j in range(k - 1, start - 1, -1):
                if _writes(ins[j], "x5"):
                    start = j + 1
                    break
            regs, end, live, zeros = {"x5": 0}, 0, set(), set()
            for y in ins[start:k]:
                ms = _STORE.match(y.op_str) if y.mnemonic in ("str", "stur", "stp") or y.mnemonic in _WIDTH else None
                if ms and ms.group(2) in regs:
                    off = regs[ms.group(2)] + (int(ms.group(3), 0) if ms.group(3) else 0)
                    if y.mnemonic in _WIDTH:
                        if lo <= off < hi:
                            end = max(end, off + _WIDTH[y.mnemonic])
                        continue
                    for r in ms.group(1).rstrip(", ").split(", "):
                        w = 16 if r.startswith("q") else 8 if r[0] == "x" else 4
                        if r.startswith("q") or r in ("xzr", "wzr"):
                            zeros.add((off, w))
                        elif r.startswith("x"):
                            live.add(off)
                        off += w
                    continue
                ma = _ADDR.match(y.op_str) if y.mnemonic == "add" else None
                for d in y.op_str.split(", ")[:2 if y.mnemonic == "ldp" else 1]:
                    if d != "x5" and not y.mnemonic.startswith("st"):
                        regs.pop(d, None)
                if ma and ma.group(2) in regs and ma.group(3) and ma.group(1) != "x5":
                    regs[ma.group(1)] = regs[ma.group(2)] + int(ma.group(3), 0)
            if end:
                out.append((x.address, end, live, zeros))
    return out


def _imm_of(op):
    try:
        return int(op.rsplit("#", 1)[1], 0)
    except (IndexError, ValueError):
        return None


def rest_opts_size(c, encode, request=None):
    """sizeof(RequestOpts) (field rest_opts_size; core/rest.cpp builds it for Cinder's own requests).
    As phxpatch._rest_opts_size on x64: the routes copy their options into their future right
    before rest_request, and every such copy must have the same size. That size must also be one
    rest_encode_body's reads allow (_encode_sizes). ARM64 Phoenix copies none (2.0.102170): its routes
    fill the options in place, and the end of the byte fields they write past +0x2a0 tells the
    layout (_inline_ends; the smallest size the reads allow from there, where a route must store a
    field of the future's own from a live register and none a zero). All routes that show
    either must agree. Without rest_request, only the reads: exactly
    one layout must match them, which tells 0x2a0 alone (0x2b8 and 0x2e0 are read alike).
    MachOError otherwise (the field stays out of the map: the runtime then makes no requests of
    its own)."""
    allowed = _encode_sizes(c, encode)
    if request is None:
        if len(allowed) != 1:
            raise M.MachOError(f"rest_opts_size: layouts matching rest_encode_body's reads: {[hex(h) for h in allowed]}")
        return allowed[0]
    sizes = set(_route_sizes(c, request))
    fills = {}
    for site, end, live, zeros in _inline_ends(c, request):
        fits = [s for s in sorted(allowed) if s >= end]
        fills.setdefault(fits[0] if fits else end, []).append((site, live, zeros))
    # Where the options end, the future's own fields begin, stored from live registers. A rounded-up
    # end that falls inside the options (a bigger layout whose late fields are zeroed in whole words)
    # shows as a zero stored at or past it, or as one that starts before it and runs past it (a
    # 16-byte store across the end): refused, the size would be too short.
    for size, routes in fills.items():
        for site, _, zeros in routes:
            bad = sorted(z for z, w in zeros if z + w > size and z < 0x2e0)
            if bad:
                raise M.MachOError(f"rest_opts_size: the route at {site:#x} stores a zero at "
                                   f"+{bad[0]:#x}, inside what would be the options past +{size:#x}")
        if not any(size in live for _, live, _ in routes):
            raise M.MachOError(f"rest_opts_size: no route stores a field of the future's own at +{size:#x}, where the options would end")
        sizes.add(size)
    if len(sizes) != 1:
        raise M.MachOError(f"rest_opts_size: callers of rest_request copy or fill RequestOpts of sizes {sorted(map(hex, sizes))}")
    size = sizes.pop()
    if size not in allowed:
        raise M.MachOError(f"rest_opts_size: the routes copy or fill {size:#x} bytes, rest_encode_body's reads allow {[hex(h) for h in allowed]}")
    return size


def fields(img, syms, problems):
    """Fields from the symbols found ({name: value}); a field whose check fails is left out and its
    reason added to problems."""
    c = context(img)
    out = {}
    if "rest_encode_body" in syms:
        try:
            out["rest_opts_size"] = rest_opts_size(c, int(syms["rest_encode_body"]),
                                                   int(syms["rest_request"]) if "rest_request" in syms else None)
        except M.MachOError as e:
            problems.append(f"fields: win arm64: {e}")
    if "settings_set_page" in syms:     # the page byte and the one page_changed compares it with
        try:
            _, _, out["settings_page_off"], out["settings_prev_off"] = _page_change(c)
        except M.MachOError as e:
            problems.append(f"fields: win arm64: {e}")
    if "gateway_ws_next" in syms:     # the Ready(Message) tag the runtime writes when it injects
        try:
            ws = gateway_ws_next(c)
            if ws != int(syms["gateway_ws_next"]):
                raise M.MachOError(f"ws_message_tag: the map's gateway_ws_next {int(syms['gateway_ws_next']):#x} "
                                   f"is not the select poll {ws:#x}")
            out["ws_message_tag"] = ws_message_tag(c, ws)
        except M.MachOError as e:
            problems.append(f"fields: win arm64: {e}")
    if "ui_div" in syms:            # the native pages' sizes, slots and offsets, once their finders ran
        ui_fields(c, out, problems)
    if "settings_page_dispatch_table" in syms:     # what the runtime writes into it: u8 or u16 entries
        try:
            out["settings_jump_width"] = _dispatch(c)[3]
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
