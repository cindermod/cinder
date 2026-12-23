"""Phoenix UI / settings / text-paint / message-menu symbols on macOS (arm64 Mach-O).

The Windows map gets these from phxpatch's PE locators (sym_settings_*, sym_ui_*, sym_text_paint,
...) and from byte patterns (native_patterns.py). Byte patterns cannot carry over to arm64, so every
symbol here is found again from anchors that hold on the mac build: strings, panic Locations, the
call graph, data shapes (vtables, jump tables) and the struct offsets each function writes. None of
it uses a fixed address. Each locator raises M.MachOError when its anchor is missing or ambiguous.

The ABI of every symbol (registers, sret, struct offsets that differ from Windows) is written up in
docs/mac-ui-abi.md.

    build(img)  -> {name: rva}   code and data symbols (rva = offset from the __TEXT segment)
    fields(img) -> {name: int}   struct offsets read out of the code (settings page byte, ...)

    python3 -I mac_ui_symbols.py /path/to/Discord.app     prints what was found and what is missing

Things to know about the mac build when reading the locators:
  - __text is 237 MB, past BL's +-128 MB reach, so the linker routes far calls through branch
    islands: 4-byte functions that are just `b target`. A call graph that ignores them misses most
    callers. _Ctx resolves islands everywhere (callers, callees, caller counts).
  - Results larger than 16 bytes come back through x8 (sret); Windows passes that pointer in rcx and
    shifts every other argument by one register. Float arguments go in s0..s7 and take no x slot.
  - Small Rust moves (the 0x88-byte Div) are inlined as ldp/stp q pairs; larger ones call memcpy
    with the size in w2 (`mov w2, #size; bl memcpy`). Both are used as shape checks.
"""
import os
import re
import struct
import sys
from collections import Counter

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import macho as M  # noqa: E402

GPUI = "external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/desktop/vendor/gpui-pre/src/"
FORMS_RS = "discord-desktop-kit/src/forms.rs"
FIELD_STATE = "mana_gpui::field_state::FieldState"
BUTTON_TYPE = "mana_gpui::components::button::Button"
SELECT_TYPE = "leyline::hosted::select::Select"
TEXT_INPUT_TYPE = "leyline::hosted::text_input::TextInput"


def _one(hits, what):
    hits = set(hits)
    if len(hits) != 1:
        raise M.MachOError(f"{what}: expected 1, found {len(hits)} {sorted(hex(h) for h in hits)[:6]}")
    return hits.pop()


def _top(scored, what, ratio=1.0, floor=1):
    """The best (score, rva) pair; raises when it does not beat the runner-up by `ratio`."""
    scored = sorted(scored, reverse=True)
    if not scored or scored[0][0] < floor:
        raise M.MachOError(f"{what}: no candidate (best {scored[:1]})")
    if len(scored) > 1 and scored[0][0] <= scored[1][0] * ratio:
        raise M.MachOError(f"{what}: {scored[0][1]:#x} ({scored[0][0]}) and {scored[1][1]:#x} "
                           f"({scored[1][0]}) are too close")
    return scored[0][1]


def _imm(op):
    if "#" not in op:
        return None
    try:
        return int(op.rsplit("#", 1)[1].split()[0].rstrip("]!"), 0)
    except ValueError:
        return None


class _Ctx:
    """Island-aware call graph plus cached disassembly over one MachOImage."""

    def __init__(self, img):
        self.img = img
        self.memo = {}
        if img._funcs is None:
            img._build_funcs()
        b, e = img._funcs
        small = np.nonzero((e - b) == 4)[0]
        starts = b[small]
        words = img.text[(starts - img.text_rva) // 4]
        isb = (words & 0xFC000000) == 0x14000000
        starts, words = starts[isb], words[isb].astype(np.int64)
        imm = words & 0x3FFFFFF
        imm = np.where(imm >= 1 << 25, imm - (1 << 26), imm)
        self.island = dict(zip(starts.tolist(), (starts + imm * 4).tolist()))
        self.via = {}
        for i, t in self.island.items():
            self.via.setdefault(t, []).append(i)

    def resolve(self, t):
        return self.island.get(t, t)

    def sites(self, t):
        """BL sites that reach t, directly or through its islands."""
        out = list(self.img.callers(t, "bl"))
        for i in self.via.get(t, ()):
            out += self.img.callers(i, "bl")
        return out

    def ncallers(self, t):
        return len(self.sites(t))

    def caller_funcs(self, t):
        out = set()
        for s in self.sites(t):
            try:
                out.add(self.img.func_of(s)[0])
            except M.MachOError:
                pass
        return out

    def size(self, f):
        b, e = self.img.func_of(f)
        return e - b

    def ins(self, f):
        if f not in self.memo:
            self.memo[f] = self.img.disasm(*self.img.func_of(f))
        return self.memo[f]

    def calls(self, f):
        """Resolved BL targets in program order."""
        return [self.resolve(int(x.op_str[1:], 16)) for x in self.ins(f)
                if x.mnemonic == "bl" and x.op_str.startswith("#")]

    def ops(self, f):
        return [(x.mnemonic, x.op_str) for x in self.ins(f)]

    def memcpy_sizes(self, f):
        """Sizes moved through memcpy: `mov w2, #size` right before a bl."""
        ins, out = self.ins(f), set()
        for k, x in enumerate(ins[:-1]):
            if x.mnemonic == "mov" and x.op_str.startswith("w2, #") and ins[k + 1].mnemonic == "bl":
                out.add(_imm(x.op_str))
        return out

    def scan(self, mask, value, maxsize=None, maxpos=None):
        """Functions containing an instruction word with (word & mask) == value."""
        w, out = self.img.text, set()
        for c0 in range(0, len(w), M.CHUNK):
            for i in np.nonzero((w[c0:c0 + M.CHUNK] & np.uint32(mask)) == np.uint32(value))[0].tolist():
                a = self.img.text_rva + (c0 + i) * 4
                try:
                    b, e = self.img.func_of(a)
                except M.MachOError:
                    continue
                if (maxsize is None or e - b <= maxsize) and (maxpos is None or a - b <= maxpos):
                    out.add(b)
        return out

    def funcs_ref(self, text):
        out = set()
        for at in self.img.strings(text):
            for site in self.img.refs(at):
                try:
                    out.add(self.img.func_of(site)[0])
                except M.MachOError:
                    pass
        return out

    def qword(self, rva):
        for sec, q in self.img.qwords():
            if sec <= rva < sec + len(q) * 8 and (rva - sec) % 8 == 0:
                return int(q[(rva - sec) // 8])
        return None

    def adr_pairs(self, f, reg=None):
        """[(site, address)] for `adrp xN, P; add xN, xN, #O` pairs in f (optionally only xN = reg)."""
        ins, out = self.ins(f), []
        for k, x in enumerate(ins[:-1]):
            if x.mnemonic != "adrp":
                continue
            r = x.op_str.split(",")[0]
            y = ins[k + 1]
            if reg and r != reg:
                continue
            if y.mnemonic == "add" and y.op_str.startswith(f"{r}, {r}, #"):
                out.append((x.address, _imm(x.op_str) + _imm(y.op_str)))
        return out

    def location_funcs(self, path, line=None):
        """Functions referencing a panic Location {file ptr, len, line, col} in `path`."""
        out = set()
        for path, srva in [(p, s) for p in M.src_path_variants(path) for s in self.img.strings(p)]:
            for sec_rva, q in self.img.qwords():
                for i in np.nonzero(q == np.uint64(srva))[0].tolist():
                    if i + 2 >= len(q) or int(q[i + 1]) != len(path):
                        continue
                    if line is not None and int(q[i + 2]) & 0xFFFFFFFF != line:
                        continue
                    for site in self.img.refs(sec_rva + i * 8):
                        try:
                            out.add(self.img.func_of(site)[0])
                        except M.MachOError:
                            pass
        return out

    def location_path(self, rva):
        """The file of a panic Location at rva, or None."""
        p, n = self.qword(rva), self.qword(rva + 8)
        if not p or not n or n > 400:
            return None
        try:
            o = self.img.rva_to_off(p)
        except M.MachOError:
            return None
        return bytes(self.img.data[o:o + n]).decode("utf-8", "replace")


def _cached(fn):
    def wrap(c):
        key = "fn:" + fn.__name__
        if key not in c.memo:
            c.memo[key] = fn(c)
        return c.memo[key]
    wrap.__name__, wrap.__doc__ = fn.__name__, fn.__doc__
    return wrap


# ============================================================================ settings

@_cached
def _category_tables(c):
    """Settings category tables: 0x40-byte entries {.., name &str at +8, .., pages ptr +0x30, pages
    len +0x38}, found as a qword run where q[i] points at the string "USER_SETTINGS_USER_SECTION",
    q[i+1] is its length and q[i+5]/q[i+6] look like a short page slice (there are two copies)."""
    name = "USER_SETTINGS_USER_SECTION"
    tables = set()
    for s in c.img.strings(name):
        for sec, q in c.img.qwords():
            for i in np.nonzero(q == np.uint64(s))[0].tolist():
                if i + 6 < len(q) and int(q[i + 1]) == len(name) and 0 < int(q[i + 6]) < 64:
                    tables.add(sec + (i - 1) * 8)
    return tables


@_cached
def _title_by_names(c):
    """The page title function as the Linux finder knows it: the only function naming both the
    "DESKTOP_PHOENIX_DEV" and the "USER_SETTINGS_PROFILES" page."""
    return _one(c.funcs_ref("DESKTOP_PHOENIX_DEV") & c.funcs_ref("USER_SETTINGS_PROFILES"),
                "settings page title (by its page names)")


@_cached
def settings_sidebar(c):
    """fn(out, ...) building the user-settings sidebar. Anchor: the only function referencing the
    "sidebar.nitro.offer-badge" string (same anchor as native_anchors' rule). Where that string is
    gone (the settings host was rebuilt, 2.0.101966 and later), as on Linux: the only function that
    calls the page title (_title_by_names) and loads a category table (adrp/add)."""
    hits = c.funcs_ref("sidebar.nitro.offer-badge")
    if hits:
        return _one(hits, "settings_sidebar")
    tables = _category_tables(c)
    found = {f for f in c.caller_funcs(_title_by_names(c)) if tables & {a for _, a in c.adr_pairs(f)}}
    return _one(found, "settings_sidebar (calls the page title and loads a category table)")


@_cached
def settings_category_table(c):
    """Data: the settings category table the sidebar walks (see _category_tables): of the two
    copies, the one the sidebar references (adrp/add)."""
    side = settings_sidebar(c)
    refd = {a for _, a in c.adr_pairs(side)}
    return _one(_category_tables(c) & refd, "settings_category_table")


@_cached
def _sidebar_icon_site(c):
    """(title fn, icon table): the sidebar's `ldrh wN, [xT, xI, lsl #1]` load from an adrp/add table
    right after a call: the call is the page title, the table the page icons."""
    side = settings_sidebar(c)
    ins = c.ins(side)
    hits = set()
    for k, x in enumerate(ins):
        if x.mnemonic != "ldrh" or "lsl #1]" not in x.op_str:
            continue
        base = x.op_str.split("[")[1].split(",")[0]
        tbl = None
        for y in ins[max(0, k - 4):k]:
            if y.mnemonic == "adrp" and y.op_str.startswith(base + ","):
                tbl = _imm(y.op_str)
            elif tbl is not None and y.mnemonic == "add" and y.op_str.startswith(f"{base}, {base}, #"):
                tbl += _imm(y.op_str)
        if tbl is None:
            continue
        call = None
        for y in reversed(ins[max(0, k - 8):k]):
            if y.mnemonic == "bl":
                call = c.resolve(int(y.op_str[1:], 16))
                break
        if call is not None:
            hits.add((call, tbl))
    if len(hits) != 1:
        raise M.MachOError(f"settings_page_icons: expected 1 call + icon-table load in the sidebar, found {len(hits)}")
    return hits.pop()


def settings_page_title(c):
    """fn(page: u8 in w0) -> title (x8 sret passed through to the intl lookup). Anchor: the call the
    sidebar makes right before reading the page icon table; checked: it starts with
    `and x9, x0, #0xff` and dispatches through a u16 jump table."""
    f = _sidebar_icon_site(c)[0]
    ops = c.ops(f)[:12]
    if ("and", "x9, x0, #0xff") not in ops or not any(m == "br" for m, _ in ops):
        raise M.MachOError(f"settings_page_title: {f:#x} is not a jump table on w0")
    if not c.funcs_ref("sidebar.nitro.offer-badge") and f != _title_by_names(c):
        raise M.MachOError(f"settings_page_title: {f:#x} is not the function naming the pages")
    return f


def settings_page_icons(c):
    """Data: u16 icon per settings page (indexed by page). Anchor: the adrp/add table the sidebar
    indexes with `ldrh wN, [xT, xPage, lsl #1]` right after calling settings_page_title."""
    return _sidebar_icon_site(c)[1]


def settings_page_vec(c):
    """fn(iter: x0 = &{cur, end, env, env}, out: x8 = Vec<u8>): the visible pages of one category.
    Anchor: the sidebar call that follows `ldp xA, xB, [xC, #0x30]` (the category's pages slice,
    entry +0x30/+0x38) and passes a stack sret in x8; must be a single target."""
    side = settings_sidebar(c)
    ins = c.ins(side)
    hits = set()
    for k, x in enumerate(ins):
        if x.mnemonic == "ldp" and x.op_str.startswith("x") and x.op_str.endswith(", #0x30]"):
            for j in range(k + 1, min(k + 24, len(ins))):
                y = ins[j]
                if y.mnemonic == "bl":
                    pre = [(z.mnemonic, z.op_str) for z in ins[max(k, j - 6):j]]
                    if any(m == "add" and o.startswith("x8, sp, #") for m, o in pre) and \
                            any(m in ("add", "mov") and o.startswith("x0, ") for m, o in pre):
                        hits.add(c.resolve(int(y.op_str[1:], 16)))
                    break
    return _one(hits, "settings_page_vec")


def settings_page_visible(c):
    """fn(page: w0, gates: x1) -> bool: leaf the sidebar calls per page. Anchor: the sidebar callee
    that makes no calls and tests bit fields of x1 (`ubfx`/`lsr ..., x1, #...`) against the page in
    w0."""
    side = settings_sidebar(c)
    hits = set()
    for t in set(c.calls(side)):
        try:
            if c.size(t) > 0x400:
                continue
        except M.MachOError:
            continue
        ops = c.ops(t)
        if any(m in ("bl", "blr") for m, _ in ops):
            continue
        if any(m in ("ubfx", "lsr") and re.match(r"^[wx]\d+, x1, #", o) for m, o in ops) and \
                any(m == "cmp" and o.startswith("w") for m, o in ops):
            hits.add(t)
    return _one(hits, "settings_page_visible")


def settings_category_header(c):
    """fn(category: x0, out: x8): the header label of one category (None for unnamed ones). Anchor:
    the sidebar callee that starts by reading the category's name with a post-indexed
    `ldr x8, [x0], #8` and stores its result tag (`str w8, [x19]`) after an intl lookup."""
    side = settings_sidebar(c)
    hits = set()
    for t in set(c.calls(side)):
        try:
            if c.size(t) > 0x400:
                continue
        except M.MachOError:
            continue
        ops = c.ops(t)
        if ("ldr", "x8, [x0], #8") in ops[:16] and ("str", "w8, [x19]") in ops:
            hits.add(t)
    return _one(hits, "settings_category_header")


@_cached
def _page_change(c):
    """(page_changed, set_page or None, PAGE_OFF, PREV_OFF). page_changed references
    "account_paneldata_and_privacy_panel" and starts by comparing two state bytes
    (`ldrb wA, [xS, #PAGE]; ldrb wB, [xS, #PREV]; cmp wA, wB`); set_page is its small caller that
    does `strb w1, [x0, #PAGE]`. Where the settings host was rebuilt (2.0.101966 and later) no
    caller stores the page itself: the small caller calls a function that converts the page and
    stores it (`strb wN, [xM, #PAGE]`) right before page_changed. That proves PAGE there; set_page
    is then None."""
    cands = []
    for f in c.funcs_ref("account_paneldata_and_privacy_panel"):
        ins = c.ins(f)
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
                cands.append((f, offs[a][1], offs[b][1]))
            break
    out = []
    for f, page, prev in cands:
        for s in c.caller_funcs(f):
            if c.size(s) <= 0x80 and ("strb", f"w1, [x0, #{page:#x}]") in c.ops(s):
                out.append((f, s, page, prev))
    if not out:
        for f, page, prev in cands:
            store = re.compile(rf"^w\d+, \[x\d+, #{page:#x}\]$")
            for s in c.caller_funcs(f):
                calls = c.calls(s) if c.size(s) <= 0x80 else []
                if f not in calls or calls.index(f) == 0:
                    continue
                try:
                    conv = c.ops(calls[calls.index(f) - 1])
                except M.MachOError:
                    continue
                if any(m == "strb" and store.match(o) for m, o in conv):
                    out.append((f, None, page, prev))
                    break
    if len(out) != 1:
        raise M.MachOError(f"settings_page_changed: expected 1 (page_changed, set_page) pair, found {len(out)}")
    return out[0]


def settings_page_changed(c):
    """fn(state: x0, cx: x1). Anchor: references "account_paneldata_and_privacy_panel", compares the
    current-page byte with the previous-page byte first, and has a set_page caller (see _page_change)."""
    return _page_change(c)[0]


def settings_set_page(c):
    """fn(state: x0, page: w1, cx: x2): `strb w1, [x0, #PAGE]; strb wzr, [x0, #PAGE-1];
    strb #1, [x0, #PAGE-3]`, then page_changed(state, cx). Anchor: the <=0x80-byte caller of
    settings_page_changed that stores w1 at the page byte. Missing where the page is stored through
    a conversion call (see _page_change): the runtime then checks settings_page_off on the
    dispatcher."""
    s = _page_change(c)[1]
    if s is None:
        raise M.MachOError("settings_set_page: the page is stored through a conversion call on this build")
    return s


@_cached
def _dispatch(c):
    """(fn, jump table, base): the function that reads the page byte (`ldrb w8, [xS, #PAGE]`) and
    branches through `ldrh wN, [table, x8, lsl #1]; adr base; add ..., lsl #2; br`."""
    page = _page_change(c)[2]
    cands = c.scan(0xFFFFFC00, 0x39400000 | page << 10)
    hits = set()
    for f in cands:
        if c.size(f) < 0x400:
            continue
        ins = c.ins(f)
        for k, x in enumerate(ins):
            if x.mnemonic != "ldrb" or not x.op_str.endswith(f", #{page:#x}]"):
                continue
            idx = x.op_str.split(",")[0].replace("w", "x")
            win = ins[k + 1:k + 8]
            tbl = base = None
            for j, y in enumerate(win):
                if y.mnemonic == "adrp":
                    r = y.op_str.split(",")[0]
                    nxt = win[j + 1] if j + 1 < len(win) else None
                    if nxt is not None and nxt.mnemonic == "add" and nxt.op_str.startswith(f"{r}, {r}, #"):
                        tbl = _imm(y.op_str) + _imm(nxt.op_str)
                elif y.mnemonic == "adr":
                    base = _imm(y.op_str)
                elif y.mnemonic == "ldrh" and f", {idx}, lsl #1]" not in y.op_str:
                    tbl = None
                elif y.mnemonic == "br":
                    if tbl is not None and base is not None:
                        hits.add((f, tbl, base))
                    break
    if len(hits) != 1:
        raise M.MachOError(f"settings_page_dispatch: expected 1 jump table on the page byte, found {len(hits)}")
    return hits.pop()


def settings_page_dispatch(c):
    """fn(..., out: x8 = AnyElement): builds the page content. Anchor: the only large function that
    loads the page byte (PAGE_OFF from page_changed) and jumps through a u16 table on it. Page 1
    (unused, 'Empty') goes to the shared case that calls the Empty element builder."""
    return _dispatch(c)[0]


def settings_page_dispatch_table(c):
    """Data: the dispatcher's u16 jump table; case i lands at base + 4 * table[i]."""
    return _dispatch(c)[1]


def settings_page_dispatch_base(c):
    """Code: the dispatcher's jump base (the `adr` target the u16 entries are scaled from)."""
    return _dispatch(c)[2]


# ============================================================================ UI builders

@_cached
def ui_div(c):
    """fn(location: x0, out: x8 = Div 0x88) -> Div::new (#[track_caller]). Anchor: the most-called
    function that memcpy's a 0x4f0-byte Interactivity (`mov w2, #0x4f0`); 20k+ callers. The
    Interactivity is 0x4f8 bytes from 2.0.101966 on: that size is tried when 0x4f0 has no such function."""
    for size in (0x4F0, 0x4F8):
        fs = c.scan(0xFFFFFFFF, 0x52800002 | size << 5, maxsize=0x400)
        scored = [(c.ncallers(f), f) for f in fs]
        if scored and max(scored)[0] >= 5000:
            return _top(scored, "ui_div", ratio=3, floor=5000)
    raise M.MachOError("ui_div: no Div::new copying a 0x4f0 or 0x4f8-byte Interactivity")


def _thunk_target(c, f):
    """t for a thunk `add x0, x0, #0x40; b t` (padded with udf), else None."""
    i = (f - c.img.text_rva) // 4
    if int(c.img.text[i]) != 0x91010000 or (int(c.img.text[i + 1]) & 0xFC000000) != 0x14000000:
        return None
    imm = int(c.img.text[i + 1]) & 0x3FFFFFF
    imm = imm - (1 << 26) if imm >= 1 << 25 else imm
    return c.resolve(f + 4 + imm * 4)


@_cached
def _row_child(c):
    """Div::child::<Switch>(out: x8, row: x0, switch: x1): the call the Switch row makes right after
    memcpy'ing the Switch (`mov w2, #size; bl memcpy; ...; bl child`)."""
    size = _switch(c)["size"]
    ins = c.ins(ui_switch_row(c))
    for k, x in enumerate(ins):
        if x.mnemonic == "mov" and x.op_str == f"w2, #{size:#x}":
            bls = [y for y in ins[k + 1:k + 12] if y.mnemonic == "bl"]
            if len(bls) >= 2:
                return c.resolve(int(bls[1].op_str[1:], 16))
    raise M.MachOError(f"ui push: no call after the Switch row's {size:#x} memcpy")


@_cached
def _push(c):
    """(push, thunks): SmallVec<[AnyElement; 2]>::push as Div::child calls it. Anchor: the Switch
    row ends with Div::child::<Switch>(out, row, switch); its second call is the push, either
    directly (`add x0, xS, #0x40; bl push`: children at Div+0x40) or through a thunk
    `add x0, x0, #0x40; b push`. Thunks are collected from the push's B callers."""
    child = _row_child(c)
    cs = c.calls(child)
    if len(cs) < 2:
        raise M.MachOError(f"ui push: Div::child::<Switch> {child:#x} makes {len(cs)} calls")
    push = cs[1]
    if _thunk_target(c, push) is not None:
        push = _thunk_target(c, push)
    elif not any(m == "add" and re.match(r"^x0, x\d+, #0x40$", o) for m, o in c.ops(child)):
        raise M.MachOError(f"ui push: Div::child::<Switch> {child:#x} does not push onto +0x40")
    thunks = []
    for i in c.via.get(push, []) + [push]:
        for s in c.img.callers(i, "b"):
            try:
                b, e = c.img.func_of(s)
            except M.MachOError:
                continue
            if s == b + 4 and _thunk_target(c, b) is not None:
                thunks.append(b)
    return push, thunks


@_cached
def _children(c):
    """{into_any: [Div::child copies]}: Div::child::<T>(out: x8, parent: x0, child: x1) = into_any(child)
    -> push (directly or through the +0x40 thunk) onto the parent's children -> move the 0x88-byte
    Div to out (an `str xN, [out, #0x80]` in the copy). Callers of push/thunks of <= 0x100 bytes."""
    push, thunks = _push(c)
    fs = set()
    for t in [push] + thunks:
        fs |= c.caller_funcs(t)
    out = {}
    for f in fs:
        if c.size(f) > 0x100:
            continue
        cs = c.calls(f)
        if len(cs) < 2 or not (push in cs[1:3] or any(t in cs[1:3] for t in thunks)):
            continue
        ops = c.ops(f)
        if not any(m == "str" and o.endswith(", #0x80]") for m, o in ops):
            continue
        out.setdefault(cs[0], []).append(f)
    return out


def _arena_call(ins, k):
    """True when ins[k] is a bl whose x1 was just set by `adrp x1; add x1, x1, #` (an arena alloc
    taking the element type's vtable)."""
    return ins[k].mnemonic == "bl" and any(y.mnemonic == "add" and y.op_str.startswith("x1, x1, #")
                                           for y in ins[max(0, k - 4):k])


def _src_loads(c, f):
    """Bytes read from the register that took x0 (end of the furthest load), up to the arena call."""
    reg, offs = None, []
    ins = c.ins(f)
    for k, x in enumerate(ins):
        if _arena_call(ins, k):
            break
        if reg is None and x.mnemonic == "mov" and x.op_str.endswith(", x0") and x.op_str.startswith("x"):
            reg = x.op_str.split(",")[0]
        elif reg and x.mnemonic in ("ldr", "ldp", "ldur"):
            m = re.search(r"\[" + reg + r"(?:, #(0x[0-9a-f]+|\d+))?\]", x.op_str)
            if m:
                width = 16 if x.op_str.startswith("q") else 8
                n = 2 if x.mnemonic == "ldp" else 1
                offs.append((int(m.group(1), 0) if m.group(1) else 0) + width * n)
    return max(offs) if offs else 0


def _child_of(c, pred, what):
    """(into_any, the most-called Div::child copy using it) for the into_any matching pred. Several
    element types share a size and shape (e.g. Stateful<Div> and Div both move 0x88 bytes), so the
    into_any whose Div::child is called most is taken; it must have over twice the runner-up's callers."""
    def ok(a):
        try:
            return pred(a)
        except M.MachOError:   # an import stub (memcpy) has no function bounds
            return False
    hits = {a: max(fs, key=c.ncallers) for a, fs in _children(c).items() if ok(a)}
    a = _top([(c.ncallers(f), a) for a, f in hits.items()], what, ratio=2)
    return a, hits[a]


def _is_identity(c, a):
    return c.ops(a)[:3] == [("ldp", "q0, q1, [x0]"), ("stp", "q0, q1, [x8]"), ("ret", "")]


@_cached
def ui_div_into_any(c):
    """fn(out: x8 = AnyElement, div: x0): AnyElement::new::<Div>. Anchor: the into_any of a Div::child
    that copies the 0x88-byte Div inline (a load at [src, #0x80]) and allocates in the element arena."""
    return _child_of(c, lambda a: c.size(a) <= 0x300 and any(
        m == "ldr" and o.endswith(", #0x80]") for m, o in c.ops(a)) and not c.memcpy_sizes(a),
        "ui_div_into_any")[0]


def ui_child_div(c):
    """fn(out: x8, parent: x0, child: x1) -> Div::child::<Div>: the most-called Div::child copy whose
    into_any is ui_div_into_any."""
    return max(_children(c)[ui_div_into_any(c)], key=c.ncallers)


def ui_child_str(c):
    """Div::child::<SharedString>: its into_any copies a 0x18-byte SharedString (loads up to
    [src, #0x10]) and calls nothing through memcpy."""
    return _child_of(c, lambda a: c.size(a) <= 0x300 and not _is_identity(c, a) and not c.memcpy_sizes(a)
                     and _src_loads(c, a) == 0x18, "ui_child_str")[1]


def ui_child_any(c):
    """Div::child::<AnyElement>: its into_any is the identity move `ldp q0, q1, [x0]; stp q0, q1, [x8]; ret`."""
    return _child_of(c, lambda a: _is_identity(c, a), "ui_child_any")[1]


def _child_memcpy(c, size, what):
    return _child_of(c, lambda a: c.size(a) <= 0x400 and size in c.memcpy_sizes(a), what)


def _type_into_any(c, type_name, what):
    """(into_any, size): AnyElement::new::<T>, the one short function (<= 0x100 bytes) that names T
    (its type name, for the element's debug info) and memcpy's the T in; the size is the T's.
    As phxpatch._lx_type_into_any. 2.0.101989: Button 0x360, Select 0x478, TextInput 0x310."""
    key = "type_into_any:" + type_name
    if key not in c.memo:
        found = []
        for f in c.funcs_ref(type_name):
            sizes = c.memcpy_sizes(f) if c.size(f) <= 0x100 else set()
            if len(sizes) == 1:
                found.append((f, sizes.pop()))
        c.memo[key] = found
    found = c.memo[key]
    if len(found) != 1:
        raise M.MachOError(f"{what}: expected 1 short into_any naming {type_name}, found "
                           f"{[(hex(f), hex(n)) for f, n in found][:4]}")
    return found[0]


def _child_typed(c, type_name, what):
    """(into_any, Div::child::<T>) for the into_any naming T."""
    a = _type_into_any(c, type_name, what)[0]
    return _child_of(c, lambda x: x == a, what)


def ui_child_button(c):
    """Div::child::<Button>: its into_any names mana_gpui's Button (and moves the Button in)."""
    return _child_typed(c, BUTTON_TYPE, "ui_child_button")[1]


def ui_child_text_input(c):
    """Div::child::<TextInput>: its into_any names leyline's TextInput."""
    return _child_typed(c, TEXT_INPUT_TYPE, "ui_child_text_input")[1]


def ui_select_into_any(c):
    """fn(out: x8, select: x0): AnyElement::new::<Select>, the into_any naming leyline's Select
    (checked: a Div::child copy calls it)."""
    return _child_typed(c, SELECT_TYPE, "ui_select_into_any")[0]


def ui_child_switch(c):
    """Div::child::<Switch> (not used on Windows; the Switch row calls it): into_any memcpy's a Switch."""
    return _child_memcpy(c, _switch(c)["size"], "ui_child_switch")[1]


@_cached
def _style_box(c):
    """(Div::style, B): fn(div: x0) -> &mut StyleRefinement (x0), `ldr x8, [x0]; cbz ...; ldrb w8,
    [x8, #0x10]; tbz ...; ldr x8, [x0, #8]; ldr x0, [x8, #B]; ret`: the StyleRefinement is boxed at
    Interactivity+B (0x410 up to 2.0.101966, 0x448 on 2.0.101989). Anchor: the most-called
    <=0x80-byte function (its panic path included) of that shape, whatever B; Div::flex and
    flex_col (_style_flag) inline the same two loads with the same B."""
    hits = []
    for f in c.scan(0xFFC003FF, 0xF9400000 | 8 << 5, maxsize=0x80):   # ldr x0, [x8, #imm]
        ops = c.ops(f)
        if ops[:1] != [("ldr", "x8, [x0]")] or ("ldr", "x8, [x0, #8]") not in ops:
            continue
        k = ops.index(("ldr", "x8, [x0, #8]"))
        m = re.match(r"^x0, \[x8, #(0x[0-9a-f]+)\]$", ops[k + 1][1]) if k + 2 < len(ops) else None
        if m and ops[k + 1][0] == "ldr" and ops[k + 2] == ("ret", ""):
            hits.append((c.ncallers(f), f, int(m.group(1), 16)))
    f = _top([(n, f) for n, f, _ in hits], "ui_style_mut", floor=100)
    return f, next(b for _, g, b in hits if g == f)


def ui_style_mut(c):
    """fn(div: x0) -> &mut StyleRefinement (x0): Div::style (see _style_box)."""
    return _style_box(c)[0]


def _style_flag(c, off, what):
    """Div::<setter>(out: x8, div: x0): style() inlined (`ldr x9, [x19, #8]; ldr x9, [x9, #B]`, B
    the style box), `strb #1, [x9, #off]`, the 0x88 move (`str xN, [x8, #0x80]`)."""
    box = _style_box(c)[1]
    fs = c.scan(0xFFFFFC00, 0x39000000 | off << 10, maxsize=0x100)
    good = [f for f in fs if any(m == "ldr" and o.endswith(f", #{box:#x}]") for m, o in c.ops(f))
            and any(m == "str" and o.endswith(", #0x80]") for m, o in c.ops(f))]
    return _top([(c.ncallers(f), f) for f in good], what, floor=500)


def ui_flex(c):
    """Div::flex: sets StyleRefinement+0x277 = 1 (display flex) and moves the Div to x8."""
    return _style_flag(c, 0x277, "ui_flex")


def ui_flex_col(c):
    """Div::flex_col: sets StyleRefinement+0x278 = 1 (direction column) and moves the Div to x8."""
    return _style_flag(c, 0x278, "ui_flex_col")


def _style_call(c, pat, what):
    sm = ui_style_mut(c)
    good = [f for f in c.caller_funcs(sm) if c.size(f) <= 0x100 and c.calls(f)[:1] == [sm]
            and pat(c.ops(f))]
    return _top([(c.ncallers(f), f) for f in good], what, floor=500)


def ui_items_center(c):
    """Div::items_center(out: x8, div: x0): style_mut, `mov w8, #4; strb w8, [x0, #0x279]`, move.
    Identical copies exist (the most called is taken)."""
    return _style_call(c, lambda ops: ("mov", "w8, #4") in ops and ("strb", "w8, [x0, #0x279]") in ops,
                       "ui_items_center")


def ui_gap(c):
    """Div::gap(out: x8, div: x0, px: s0): style_mut, `stp x8, x8, [x0, #0x1b8]` (row and column gap,
    Length::Definite(px) = px << 32), move."""
    return _style_call(c, lambda ops: ("stp", "x8, x8, [x0, #0x1b8]") in ops, "ui_gap")


# ---------------------------------------------------------------- StyleRefinement layout
# gpui's #[derive(Refineable)] with #[refineable(Debug)] gives StyleRefinement (and the refinements
# of its parts: TextStyleRefinement, SizeRefinement, EdgesRefinement, ...) a Debug impl that names
# every field: `debug_struct(f, "StyleRefinement"); if field.is_some() { ds.field("name", &field) }
# ...`. Each field call is `adrp/add x1 = name; mov w2, #len; x3 = &self.field; adrp/add x4 =
# value's Debug vtable; bl DebugStruct::field`. Reading x3 relative to self gives the field's offset
# with its name: the layout itself, not a guess from Windows.

_X = re.compile(r"^[xw](\d+)$")


def _reg(s):
    m = _X.match(s.strip())
    return f"x{m.group(1)}" if m else None


def _str_at(c, rva, n):
    try:
        o = c.img.rva_to_off(rva)
    except M.MachOError:
        return None
    try:
        return bytes(c.img.data[o:o + n]).decode()
    except UnicodeDecodeError:
        return None


def _debug_struct(c, f):
    """(type name, {field name: (offset from self, value Debug vtable)}) for a derived Debug::fmt
    (x0 = self, x1 = Formatter). Every path through the function is followed (branches both ways,
    states deduplicated per address), tracking registers that hold self + k (callee-saved copies
    survive calls), adrp/add addresses and `mov w2, #len`; writeback loads (`ldr w8, [x19, #8]!`)
    move their base. The DebugStruct::field call is the function's most called target; debug_struct
    itself is the first call (x1 = the type name). A field whose offset differs between paths, or is
    not a known self + k, gets None."""
    ins = c.ins(f)
    at = {x.address: k for k, x in enumerate(ins)}
    calls = Counter(c.calls(f))
    if not calls:
        raise M.MachOError(f"debug fmt {f:#x}: no calls")
    field_fn = calls.most_common(1)[0][0]
    first = c.calls(f)[0]
    tname, seen_off, vts = None, {}, {}
    start = (("x0", ("s", 0)),)
    todo, visited, steps = [(0, start)], set(), 0
    while todo:
        k, st = todo.pop()
        while k < len(ins):
            if (k, st) in visited or steps > 200000:
                break
            visited.add((k, st))
            steps += 1
            regs = dict(st)
            x = ins[k]
            m, ops = x.mnemonic, [s.strip() for s in x.op_str.split(",")]
            nxt = [k + 1]

            def kill(r):
                regs.pop(r, None)

            if m == "bl" and x.op_str.startswith("#"):
                t = c.resolve(int(x.op_str[1:], 16))
                a1, n2 = regs.get("x1"), regs.get("x2")
                name = _str_at(c, a1[1], n2[1]) if a1 and a1[0] == "a" and n2 and n2[0] == "i" else None
                if t == first and tname is None and name:
                    tname = name
                elif t == field_fn and name:
                    v3, v4 = regs.get("x3"), regs.get("x4")
                    seen_off.setdefault(name, set()).add(v3[1] if v3 and v3[0] == "s" else None)
                    if v4 and v4[0] == "a":
                        vts.setdefault(name, v4[1])
                for r in [r for r in regs if int(r[1:]) < 19]:
                    kill(r)
            elif m in ("ret", "udf", "brk") or (m in ("b", "br") and not x.op_str.startswith("#")):
                nxt = []
            elif m == "b":
                d = int(x.op_str[1:], 16)
                nxt = [at[d]] if d in at else []
            elif m.startswith("b.") or m in ("cbz", "cbnz", "tbz", "tbnz"):
                d = int(ops[-1][1:], 16)
                if d in at:
                    nxt.append(at[d])
            elif m in ("str", "stp", "strb", "strh", "stur", "sturb", "sturh", "cmp", "cmn", "tst", "st1"):
                pass
            elif m == "mov" and len(ops) == 2 and _reg(ops[0]) and _reg(ops[1]):
                d, s = _reg(ops[0]), _reg(ops[1])
                if s in regs:
                    regs[d] = regs[s]
                else:
                    kill(d)
            elif m == "mov" and len(ops) == 2 and _reg(ops[0]) and ops[1].startswith("#"):
                regs[_reg(ops[0])] = ("i", _imm(x.op_str))
            elif m == "adrp" and _reg(ops[0]):
                regs[_reg(ops[0])] = ("a", _imm(x.op_str))
            elif m == "add" and len(ops) == 3 and _reg(ops[0]) and _reg(ops[1]) and ops[2].startswith("#"):
                d, s = _reg(ops[0]), _reg(ops[1])
                v = regs.get(s)
                if v and v[0] in ("s", "a"):
                    regs[d] = (v[0], v[1] + _imm(x.op_str))
                else:
                    kill(d)
            else:
                for r in ops[:2 if m in ("ldp", "ldpsw") else 1]:
                    rr = _reg(r)
                    if rr:
                        kill(rr)
            wb = re.search(r"\[(x\d+), #(-?0x[0-9a-f]+|-?\d+)\]!$", x.op_str)
            if wb:
                b, v = wb.group(1), regs.get(wb.group(1))
                if v and v[0] == "s":
                    regs[b] = ("s", v[1] + int(wb.group(2), 0))
                else:
                    kill(b)
            st = tuple(sorted(regs.items()))
            if not nxt:
                break
            for j in nxt[1:]:
                todo.append((j, st))
            k = nxt[0]
    out = {n: ((offs.pop() if len(offs) == 1 else None), vts.get(n)) for n, offs in seen_off.items()}
    return tname, out


def _debug_fmt(c, vt):
    """The fmt method of a Debug vtable {drop, size, align, fmt}."""
    f = c.qword(vt + 0x18) if vt else None
    if not f:
        raise M.MachOError(f"debug vtable {vt}: no fmt")
    return c.resolve(f)


def _enum_names(c, vt):
    """Variant names of a fieldless enum from its Debug vtable, through an Option<T> fmt ("Some",
    inner vtable in x4) when there is one. The enum's fmt indexes the tag (`ldrb w9, [x9]`) into
    either an offset table (`ldrh/ldrb w3, [xT, xI(, lsl #1)]`) into one string of all names (x1,
    length w2; each name runs to the next space), or a table of name pointers (`ldr x1, [xP, xI,
    lsl #3]`) with a byte table of lengths (`ldrb w2, [xL, xI]`), or, for two variants, `cmp wTag,
    #0; csel x1, xSecond, xFirst, ne` with one length."""
    f = _debug_fmt(c, vt)
    if c.size(f) <= 0x80 and any(_str_at(c, a, 4) == "Some" for _, a in c.adr_pairs(f, "x1")):
        inner = [a for _, a in c.adr_pairs(f, "x4")]
        if len(inner) != 1:
            raise M.MachOError(f"enum names {f:#x}: Option fmt without one inner vtable")
        f = _debug_fmt(c, inner[0])
    ins = c.ins(f)

    def table(x, reg):
        t = [a for s, a in c.adr_pairs(f, reg) if s < x.address]
        return t[-1] if t else None

    def rd(fmt, a):
        try:
            return struct.unpack_from(fmt, c.img.data, c.img.rva_to_off(a))[0]
        except (M.MachOError, struct.error):
            return None

    names = []
    for x in ins:
        m = re.match(r"^w3, \[(x\d+), x\d+(, lsl #1)?\]$", x.op_str)
        if x.mnemonic in ("ldrh", "ldrb") and m:
            offs, step = table(x, m.group(1)), 2 if m.group(2) else 1
            n = next((_imm(y.op_str) for y in ins if y.mnemonic == "mov" and y.op_str.startswith("w2, #")), None)
            b = [a for _, a in c.adr_pairs(f, "x1")]
            blob = _str_at(c, b[0], n) if offs and n and len(b) == 1 else None
            if not blob:
                break
            for k in range(64):
                o = rd("<H" if step == 2 else "<B", offs + step * k)
                if o is None or o >= len(blob) or (k and o == 0):
                    break
                names.append(blob[o:].split(" ")[0])
            break
        m = re.match(r"^x1, \[(x\d+), x\d+, lsl #3\]$", x.op_str)
        if x.mnemonic == "ldr" and m:
            ptrs = table(x, m.group(1))
            ln = next((re.match(r"^w2, \[(x\d+), x\d+\]$", y.op_str) for y in ins
                       if y.mnemonic == "ldrb" and re.match(r"^w2, \[(x\d+), x\d+\]$", y.op_str)), None)
            lens = table(next(y for y in ins if y.op_str == ln.group(0)), ln.group(1)) if ln else None
            if not ptrs or not lens:
                break
            for k in range(64):
                p, n = c.qword(ptrs + 8 * k), rd("<B", lens + k)
                s = _str_at(c, p, n) if p and n else None
                if not s or not s.isidentifier():
                    break
                names.append(s)
            break
        m = re.match(r"^x1, (x\d+), (x\d+), ne$", x.op_str)
        if x.mnemonic == "csel" and m:
            # two variants: `cmp wTag, #0; csel x1, xSecond, xFirst, ne` (both names one length)
            n = next((_imm(y.op_str) for y in ins if y.mnemonic == "mov" and y.op_str.startswith("w2, #")), None)
            a0, a1 = table(x, m.group(2)), table(x, m.group(1))
            if n and a0 and a1 and any(y.mnemonic == "cmp" and y.op_str.endswith(", #0") for y in ins):
                names = [_str_at(c, a0, n), _str_at(c, a1, n)]
                if None in names:
                    names = []
            break
    if not names:
        raise M.MachOError(f"enum names {f:#x}: no name table")
    return names


def _style_debug(c):
    """StyleRefinement's Debug::fmt: the one function that passes the type name "StyleRefinement"
    (x1, w2 = 15) to its first call."""
    hits = set()
    for at in c.img.strings("StyleRefinement"):
        for site in c.img.refs(at):
            try:
                f = c.img.func_of(site)[0]
            except M.MachOError:
                continue
            if c.size(f) < 0x2000 and _debug_struct(c, f)[0] == "StyleRefinement":
                hits.add(f)
    return _one(hits, "StyleRefinement Debug")


@_cached
def _style_layout(c):
    """{key: offset} of the StyleRefinement fields Cinder's element trees write
    (ui/native_page.cpp tree_style), all read from the Debug impls (see above), plus the
    Interactivity element id (_element_id) and the PointingHand cursor value. Raises unless every
    one is found and the parts have their expected inner order (width before height at +8;
    top, right, bottom, left 8 apart; overflow x, y one byte apart)."""
    tname, top = _debug_struct(c, _style_debug(c))
    need = ["display", "flex_direction", "overflow", "position", "inset", "size", "max_size", "margin",
            "padding", "gap", "align_items", "justify_content", "background", "corner_radii", "text",
            "mouse_cursor"]
    miss = [k for k in need if k not in top or top[k][0] is None]
    if miss:
        raise M.MachOError(f"StyleRefinement Debug: no offset for {miss}")

    def parts(key, names):
        _, sub = _debug_struct(c, _debug_fmt(c, top[key][1]))
        got = [sub.get(n, (None,))[0] for n in names]
        if None in got:
            raise M.MachOError(f"{key}: fields {names} -> {got}")
        return got

    out = {k: top[k][0] for k in need}
    # Not written by tree_style yet, mapped for later use when the walk finds them (flex items,
    # borders): Option<f32> flex_grow/flex_shrink, Option<Length> flex_basis, EdgesRefinement
    # border_widths, Option<Hsla> border_color, SizeRefinement min_size, Option<AlignSelf>.
    for k in ("min_size", "flex_grow", "flex_shrink", "flex_basis", "flex_wrap", "border_widths", "border_color",
              "align_self", "align_content", "opacity"):
        if k in top and top[k][0] is not None:
            out[k] = top[k][0]
    if parts("size", ["width", "height"]) != [0, 8] or parts("max_size", ["width", "height"]) != [0, 8]:
        raise M.MachOError("SizeRefinement: width/height not at +0/+8")
    for k in ("inset", "margin", "padding"):
        if parts(k, ["top", "right", "bottom", "left"]) != [0, 8, 0x10, 0x18]:
            raise M.MachOError(f"{k}: EdgesRefinement not top, right, bottom, left 8 apart")
    if parts("overflow", ["x", "y"]) != [0, 1]:
        raise M.MachOError("overflow: PointRefinement x/y not at +0/+1")
    txt = dict(zip(("color", "font_size", "font_weight"), parts("text", ["color", "font_size", "font_weight"])))
    for k, v in txt.items():
        out["text_" + k] = out["text"] + v
    # Optional: the text's white_space (Option<WhiteSpace>: Normal 0, Nowrap 1), for one-line labels.
    try:
        _, tsub = _debug_struct(c, _debug_fmt(c, top["text"][1]))
        ws = tsub.get("white_space")
        if ws and ws[0] is not None and _enum_names(c, ws[1])[:2] == ["Normal", "Nowrap"]:
            out["text_white_space"] = out["text"] + ws[0]
    except (M.MachOError, KeyError, IndexError, ValueError, TypeError, AttributeError):
        pass
    # The enum values tree_style writes (taffy's and gpui's numbering), checked by name.
    _, ov = _debug_struct(c, _debug_fmt(c, top["overflow"][1]))
    want = {"overflow": (ov["x"][1], {2: "Hidden", 3: "Scroll"}),
            "position": (top["position"][1], {0: "Relative", 1: "Absolute"}),
            "justify_content": (top["justify_content"][1],
                                dict(enumerate(["Start", "End", "FlexStart", "FlexEnd", "Center", "Stretch",
                                                "SpaceBetween", "SpaceEvenly", "SpaceAround"]))),
            "align_items": (top["align_items"][1],
                            dict(enumerate(["Start", "End", "FlexStart", "FlexEnd", "Center", "Baseline",
                                            "Stretch"])))}
    for k, (vt, names) in want.items():
        got = _enum_names(c, vt)
        bad = {i: n for i, n in names.items() if i >= len(got) or got[i] != n}
        if bad:
            raise M.MachOError(f"{k}: variants {got[:10]} differ from {bad}")
    cursors = _enum_names(c, top["mouse_cursor"][1])
    if "PointingHand" not in cursors:
        raise M.MachOError(f"CursorStyle: no PointingHand in {cursors[:8]}")
    out["cursor_pointing_hand"] = cursors.index("PointingHand")
    out["element_id"] = _element_id(c)
    return out


def _element_id(c):
    """Interactivity's element_id (Option<ElementId>, 0xff = None, 2 = Name(SmolStr at +8)).
    Anchor: mana's Scroll component names its div "mana-scroll" when it has no id: the functions
    referencing that string call the Interactivity accessor (`ldr x8, [x0]; cbz; ...; ldr x0,
    [x0, #8]; ret`, Div+8, as style_mut's first loads) and test `ldrb w8, [x0, #K]; cmp w8, #0xff`
    right after it. K must be the same in each."""
    ks = set()
    for f in c.funcs_ref("mana-scroll"):
        ins = c.ins(f)
        for k, x in enumerate(ins[:-2]):
            if x.mnemonic != "bl" or not x.op_str.startswith("#"):
                continue
            try:
                a = c.ops(c.resolve(int(x.op_str[1:], 16)))[:6]
            except M.MachOError:
                continue
            if not (len(a) >= 5 and a[0] == ("ldr", "x8, [x0]") and ("ldr", "x0, [x0, #8]") in a and ("ret", "") in a):
                continue
            m = re.match(r"^w8, \[x0, #(0x[0-9a-f]+)\]$", ins[k + 1].op_str)
            if ins[k + 1].mnemonic == "ldrb" and m and ins[k + 2].op_str == "w8, #0xff":
                ks.add(int(m.group(1), 16))
    return _one(ks, "Interactivity element_id")


@_cached
def ui_switch_row(c):
    """fn(out: x8 = Div (0x88), switch: x0) -> leyline forms.rs row around a Switch. Anchor:
    a <=0x200-byte caller of Div::new whose Location (x0 of the first call) is in forms.rs, whose
    4th call is the spacing scale and which memcpy's a whole Switch (_switch's size)."""
    div = ui_div(c)
    size = _switch(c)["size"]
    hits = set()
    for f in c.caller_funcs(div):
        if c.size(f) > 0x200:
            continue
        cs = c.calls(f)
        if len(cs) < 5 or cs[0] != div or size not in c.memcpy_sizes(f) or not _is_spacing(c, cs[3]):
            continue
        locs = [c.location_path(a) for _, a in c.adr_pairs(f, "x0")]
        if any(p and p.endswith(FORMS_RS) for p in locs):
            hits.add(f)
    if len(hits) > 1:   # identical monomorphised copies are fine: take the most called
        shapes = {tuple(m for m, _ in c.ops(f)) for f in hits}
        if len(shapes) == 1:
            return max(hits, key=c.ncallers)
    return _one(hits, "ui_switch_row")


def _is_spacing(c, f):
    ops = c.ops(f)[:4]
    return ("and", "w8, w0, #0xff") in ops and ("ucvtf", "s0, w8") in ops


def ui_spacing(c):
    """fn(token: w0 u8) -> f32 in s0: the spacing scale (`and w8, w0, #0xff; ucvtf s0, w8`, times
    the rem size from TLS). The 4th call of the Switch row."""
    return c.calls(ui_switch_row(c))[3]


_MOVX = re.compile(r"^x(\d+), x(\d+)$")


@_cached
def _switch(c):
    """Switch::new and the Switch layout {new, checked, size, inner, slot}. Switch::new(id: x0 ptr,
    x1 len, checked: w2, out: x8) builds the id SharedString on its stack (`stp x0, x1, [sp, #0x18]`),
    stores `checked` (the register x2 was moved to) at out+C and 2 at out+C+3, clears the
    on_change Rc at out+C-0x10 (`str xzr`) and memcpy's the inner part (`mov x0, out; ...; mov w2,
    #I; bl memcpy`) to out+0. The Switch ends with those flags: size = (C + 4 + 7) & ~7, as
    phxpatch's Linux finder. 2.0.101652: C 0x250, I 0x1e8 (a 0x258-byte Switch); 2.0.101989: C
    0x258, I 0x1f0 (0x260). Anchor: the most-called function of that shape. Checked: the Rc slot
    Phoenix's setters fill most on a value of that size (_rc_slot) is C-0x10."""
    hits = {}
    for f in c.scan(0xFFFFFFFF, 0xA90187E0, maxsize=0x300):   # stp x0, x1, [sp, #0x18]
        ops = c.ops(f)
        if ("stp", "x0, x1, [sp, #0x18]") not in ops[:16]:
            continue
        movs = [m.groups() for o, a in ops[:16] if o == "mov" for m in [_MOVX.match(a)] if m]
        chk = {d for d, src in movs if src == "2"}
        out = {d for d, src in movs if src == "8"}
        if len(chk) != 1 or len(out) != 1:
            continue
        r, o_ = chk.pop(), out.pop()
        cs = [int(m.group(1), 16) for o, a in ops if o == "strb"
              for m in [re.match(rf"^w{r}, \[x{o_}, #(0x[0-9a-f]+)\]$", a)] if m]
        if len(cs) != 1:
            continue
        C = cs[0]
        regs, two, inner = {}, False, None
        for k, (o, a) in enumerate(ops):
            m = _IMM.match(a)
            if o == "mov" and m:
                regs[m.group(2)] = int(m.group(3), 0)
            m = re.match(rf"^w(\d+), \[x{o_}, #{C + 3:#x}\]$", a)
            if o == "strb" and m and regs.get(m.group(1)) == 2:
                two = True
            if o == "mov" and a.startswith("w2, #") and k + 1 < len(ops) and ops[k + 1][0] == "bl" \
                    and ("mov", f"x0, x{o_}") in ops[max(0, k - 4):k]:
                inner = _imm(a)
        if two and inner and inner < C and ("str", f"xzr, [x{o_}, #{C - 0x10:#x}]") in ops:
            hits[f] = (C, inner)
    f = _top([(c.ncallers(f), f) for f in hits], "ui_switch_new", floor=50)
    C, inner = hits[f]
    size = (C + 4 + 7) & ~7
    slot = _rc_slot(c, size, "ui_switch on_change")
    if slot != C - 0x10:
        raise M.MachOError(f"ui_switch_new: setters fill {slot:#x}, Switch::new clears {C - 0x10:#x}")
    return {"new": f, "checked": C, "size": size, "inner": inner, "slot": slot}


def _rc_slot(c, size, what):
    """Offset of the Rc<dyn Fn> slot Phoenix's setters fill most often on a value of `size` bytes: in
    the 10 instructions before `mov w2, #size` (the move of the whole value out), a store of (data,
    vtable) at X with the vtable register just set by `adrp; add xV, xV, #lo` (`stp xD, xV, [xS, #X]`
    or `str xV, [xS, #X + 8]`). It must beat the runner-up 4 to 1, as phxpatch._lx_rc_slot.
    2.0.101989: Switch 0x248, Button 0x2e8, Select 0x3a0."""
    key = f"rc_slot:{size:#x}"
    if key not in c.memo:
        cnt = Counter()
        for f in c.scan(0xFFFFFFFF, 0x52800002 | size << 5, maxsize=0x400):
            ins = c.ins(f)
            for k, x in enumerate(ins):
                if not (x.mnemonic == "mov" and x.op_str == f"w2, #{size:#x}"):
                    continue
                win = ins[max(0, k - 10):k]
                vt = {m.group(1) for y in win if y.mnemonic == "add"
                      for m in [re.match(r"^(x\d+), \1, #", y.op_str)] if m}
                for y in win:
                    m = re.match(r"^x\d+, (x\d+), \[x\d+, #(0x[0-9a-f]+)\]$", y.op_str)
                    if y.mnemonic == "stp" and m and m.group(1) in vt:
                        cnt[int(m.group(2), 16)] += 1
                    m = re.match(r"^(x\d+), \[x\d+, #(0x[0-9a-f]+)\]$", y.op_str)
                    if y.mnemonic == "str" and m and m.group(1) in vt:
                        cnt[int(m.group(2), 16) - 8] += 1
        c.memo[key] = cnt
    cnt = c.memo[key]
    if not cnt:
        raise M.MachOError(f"{what}: no Rc setter on a {size:#x}-byte value")
    (slot, n), *rest = cnt.most_common(2)
    if rest and rest[0][1] * 4 > n:
        raise M.MachOError(f"{what}: slots {slot:#x} ({n}) and {rest[0][0]:#x} ({rest[0][1]}) are close")
    if slot + 16 > size:
        raise M.MachOError(f"{what}: slot {slot:#x} is outside the {size:#x}-byte value")
    return slot


def ui_switch_new(c):
    """fn(id: x0 ptr, x1 len, checked: w2, out: x8 = Switch): see _switch."""
    return _switch(c)["new"]


def _switch_inner(c, pred, what):
    """A setter on the Switch's inner part: scored by call sites that memcpy a whole Switch soon
    after (Switch::label/description are inlined into callers since 2.0.101652)."""
    sw = _switch(c)
    fs = c.scan(0xFFFFFFFF, 0x52800002 | sw["inner"] << 5, maxsize=0x200)
    good = [f for f in fs if pred(c.ops(f)[:24])]
    scored = []
    for f in good:
        n = 0
        for s in c.sites(f):
            nxt = c.img.disasm(s, s + 0x80)
            if any(x.mnemonic == "mov" and x.op_str == f"w2, #{sw['size']:#x}" for x in nxt):
                n += 1
        scored.append((n, f))
    return _top(scored, what, floor=10)


def ui_switch_inner_label(c):
    """fn(out: x8 Inner, inner: x0, label: x1 = &SharedString): sets Option<SharedString> at
    inner+0x98 (`ldrb w8, [xN, #0x98]!` checks the old value first)."""
    return _switch_inner(c, lambda ops: any(m == "ldrb" and o.endswith(", #0x98]!") for m, o in ops),
                         "ui_switch_inner_label")


def ui_switch_inner_description(c):
    """fn(out: x8 Inner, inner: x0, text: x1): sets the description at inner+0xb0 (`add x0, x0, #0xb0`)."""
    return _switch_inner(c, lambda ops: ("add", "x0, x0, #0xb0") in ops, "ui_switch_inner_description")


def ui_button_new(c):
    """fn(id: x0 ptr, x1 len, label: x2 = &SharedString, out: x8 = Button). Leaf: copies the label
    (`ldr q0, [x2]` early) and stores the id as a static SharedString (`mov wN, #0x18; strb wN,
    [x8, #T]; stp x0, x1, [x8, #T + 8]`): T 0x1b0 on 2.0.101652, 0x1c0 on 2.0.101989 (label 0x1d0,
    0x1e0). Anchor: the most-called leaf of that shape with T + 0x18 inside the Button."""
    size = _button_size(c)
    good = []
    for f in c.scan(0xFFC07FFF, 0xA9000000 | 1 << 10 | 8 << 5, maxsize=0x200):   # stp x0, x1, [x8, #imm]
        ops = c.ops(f)
        if any(o == "bl" for o, _ in ops) or ("ldr", "q0, [x2]") not in ops[:4]:
            continue
        regs = {}
        for o, a in ops:
            m = _IMM.match(a)
            if o == "mov" and m:
                regs[m.group(2)] = int(m.group(3), 0)
            m = re.match(r"^x0, x1, \[x8, #(0x[0-9a-f]+)\]$", a)
            if o == "stp" and m:
                t = int(m.group(1), 16) - 8
                if t + 0x18 <= size and any(
                        o2 == "strb" and regs.get(m2.group(1)) == 0x18 for o2, a2 in ops
                        for m2 in [re.match(rf"^w(\d+), \[x8, #{t:#x}\]$", a2)] if m2):
                    good.append(f)
                break
    return _top([(c.ncallers(f), f) for f in good], "ui_button_new", floor=200)


def _button_size(c):
    """The Button's size: what its into_any moves (_type_into_any)."""
    return _type_into_any(c, BUTTON_TYPE, "ui_button")[1]


_STORE = {"strb": 1, "sturb": 1, "strh": 2, "sturh": 2, "str": 0, "stur": 0}
_IMM = re.compile(r"^([wx])(\d+), #(-?0x[0-9a-f]+|-?\d+)$")
_ADDSP = re.compile(r"^x(\d+), (sp|x29|x\d+), #(0x[0-9a-f]+|\d+)(, lsl #12)?$")
_MEM = re.compile(r"^([wx](?:\d+|zr)), \[(sp|x\d+)(?:, #(-?0x[0-9a-f]+|-?\d+))?\]$")


def _frame_stores(c, site, fend, size, out_reg="8"):
    """[(offset, bytes, value)] stored into the value a call at `site` returns through x8 (a stack
    slot, sp or x29 based): the call site's own writes after the call, following the value through
    memcpy moves (`bl` with x0, x1 = stack slots and a constant w2) to the slot it is moved to.
    Offsets 0..size count (size: the value's). Only constant values (`mov wN, #imm`, wzr) are kept. Stops at any other call or branch."""
    ptrs, consts = {"31": ("sp", 0)}, {}

    def track(x):
        m = _IMM.match(x.op_str)
        if x.mnemonic in ("mov", "movz") and m:
            consts[m.group(2)] = int(m.group(3), 0) & (0xFFFFFFFF if m.group(1) == "w" else ~0)
            ptrs.pop(m.group(2), None)
            return
        m = _ADDSP.match(x.op_str)
        if x.mnemonic in ("add", "sub") and m:
            base = ("x29", 0) if m.group(2) == "x29" else ptrs.get("31" if m.group(2) == "sp" else m.group(2)[1:])
            d = int(m.group(3), 0) << (12 if m.group(4) else 0)
            if base:
                ptrs[m.group(1)] = (base[0], base[1] + (d if x.mnemonic == "add" else -d))
            else:
                ptrs.pop(m.group(1), None)
            consts.pop(m.group(1), None)
            return
        if x.mnemonic == "mov" and re.match(r"^[wx]\d+, (sp|[wx]\d+|[wx]zr)$", x.op_str):
            d, s = x.op_str.split(", ")
            s = "31" if s == "sp" else s[1:]
            ptrs.pop(d[1:], None)
            consts.pop(d[1:], None)
            if s == "zr":
                consts[d[1:]] = 0
            elif s in ptrs and d[0] == "x":
                ptrs[d[1:]] = ptrs[s]
            elif s in consts:
                consts[d[1:]] = consts[s]
            return
        if x.mnemonic.startswith(("st", "b.", "cb", "tb")) or x.mnemonic in ("cmp", "cmn", "tst", "b", "bl", "nop", "prfm"):
            return   # writes no register
        r = x.op_str.split(",")[0]
        if re.match(r"^[wx]\d+$", r):
            ptrs.pop(r[1:], None)
            consts.pop(r[1:], None)
        if x.mnemonic.startswith("ldp") or x.mnemonic == "ldpsw":
            r2 = x.op_str.split(", ")[1]
            ptrs.pop(r2[1:], None)
            consts.pop(r2[1:], None)

    try:
        fbeg = c.img.func_of(site)[0]
    except M.MachOError:
        return []
    for x in c.img.disasm(max(fbeg, site - 0x60), site):
        track(x)
    a = ptrs.get(out_reg)
    if not a or a[0] not in ("sp", "x29"):
        return []
    bufs, out = [a], []
    for x in c.img.disasm(site + 4, min(fend, site + 0x200)):
        if x.mnemonic in _STORE:
            m = _MEM.match(x.op_str)
            if m:
                b = ("x29", 0) if m.group(2) == "x29" else ptrs.get("31" if m.group(2) == "sp" else m.group(2)[1:])
                if b:
                    at = b[1] + int(m.group(3) or "0", 0)
                    r = m.group(1)
                    v = 0 if r[1:] == "zr" else consts.get(r[1:])
                    n = _STORE[x.mnemonic] or (8 if r[0] == "x" else 4)
                    for buf in bufs:
                        if buf[0] == b[0] and 0 <= at - buf[1] < size:
                            if v is not None:
                                out.append((at - buf[1], n, v & ((1 << 8 * n) - 1)))
                            break
            continue
        if x.mnemonic == "bl":
            dst, src, n = ptrs.get("0"), ptrs.get("1"), consts.get("2")
            if not (dst and src in bufs and n):
                break
            bufs.append(dst)   # a move: the value now (also) lives at dst
            for r in range(19):   # caller-saved registers are gone after the call
                ptrs.pop(str(r), None)
                consts.pop(str(r), None)
            continue
        if x.mnemonic in ("b", "br", "blr", "ret") or x.mnemonic.startswith(("cb", "tb", "b.")):
            break
        track(x)
    return out


@_cached
def _button_style(c):
    """Button style fields, written by Phoenix's call sites right after Button::new (as on Linux,
    phxpatch._lx_button_style):
      ui_button_icon     u16, 0xffff in new; of those, the halfword callers set to icon ids most
      ui_button_scale    u8, 2 (medium) in new; of those, the byte callers set to 1 (small) most
      ui_button_variant  u8; the byte callers set to the most different small values (0 primary,
                         1 secondary, 2 critical, ... 8 ghost)
    Callers write them into the Button they got back through x8, or into the copy a memcpy moved
    it to (`add x8, sp, #A; bl new; mov w8, #8; strb w8, [sp, #A + 0x32c]`, or
    `bl memcpy(sp + B, sp + A, 0x312); mov w8, #icon; strh w8, [sp, #B + 0x312]`)."""
    new, size = ui_button_new(c), _button_size(c)
    regs, ffff, twos = {}, set(), set()
    for x in c.ins(new):
        m = _IMM.match(x.op_str)
        if x.mnemonic == "mov" and m:
            regs[m.group(2)] = int(m.group(3), 0) & 0xFFFFFFFF
        m = re.match(r"^w(\d+), \[x8, #(0x[0-9a-f]+|\d+)\]$", x.op_str)
        if m and x.mnemonic in ("strh", "strb"):
            v, off = regs.get(m.group(1)), int(m.group(2), 0)
            if x.mnemonic == "strh" and v == 0xFFFF:
                ffff.add(off)
            elif x.mnemonic == "strb" and v == 2:
                twos.add(off)
    words, bytes_ = Counter(), {}
    for site in sorted(c.sites(new)):
        try:
            fend = c.img.func_of(site)[1]
        except M.MachOError:
            continue
        for off, n, v in _frame_stores(c, site, fend, size):
            if n == 2 and v != 0xFFFF:
                words[off] += 1
            elif n == 1:
                bytes_.setdefault(off, Counter())[v] += 1
    icon = _top([(words[o], o) for o in ffff], "ui_button_icon", ratio=2.0, floor=5)
    scale = _top([(bytes_.get(o, Counter())[1], o) for o in twos], "ui_button_scale", ratio=2.0, floor=5)
    variant = _top([(len([v for v in vs if v < 16]), o) for o, vs in bytes_.items()], "ui_button_variant",
                   ratio=1.5, floor=4)
    if len({icon, scale, variant}) < 3 or max(icon + 2, scale + 1, variant + 1) > size:
        raise M.MachOError(f"button style fields overlap: icon {icon:#x}, scale {scale:#x}, variant {variant:#x}")
    return {"ui_button_icon": icon, "ui_button_scale": scale, "ui_button_variant": variant}


@_cached
def _select(c):
    """Select::new, its setters and the SelectOption size, by shape, on the Select whose size the
    into_any naming leyline's Select gives (0x470 on 2.0.101652, 0x478 on 2.0.101989):
      new      fn(id: x0 ptr, x1 len, out: x8): calls the inner-part builder Switch::new calls second
               (the one taking the id), builds the id on its stack (`stp x0, x1, [sp, #0x18]`) and
               stores fields up to the Select's end (its highest store through out lies in
               0x400..size; Switch::new's own stay below); the most called such function.
      value    fn(out: x8, select: x0, value: x1 = &Option<SharedString>): `ldrb wN, [x1]; cmp wN,
               #0xff` (None) early, then `add x0, x19, #V`.
      options  fn(out: x8, select: x0, options: x1 = &Vec<SelectOption>): the end of the options,
               ptr + len * O (`ldr xL, [x1, #0x10]; mov wK, #O; madd`): O is the SelectOption size.
      label    fn(out: x8, select: x0, label: x1 = &SharedString): drops the old label (`add x0, x0,
               #L; bl drop`) and copies the 0x18-byte SharedString from x1 there (`ldr q0, [x1'];
               str q0, [xL]; ldr x8, [x1', #0x10]; str x8, [xL, #0x10]`). Several string fields
               share that shape; Phoenix sets the label first (`Select::new(id).label(..)`): of
               them, the one called first after Select::new at most of its call sites, by 2 to 1
               (2.0.101989: +0x300 at 60 sites, +0x2e8 at 18).
    Setters are functions of <= 0x200 bytes that end by moving the whole Select out (memcpy, size
    in w2); each is the most called of its shape. 2.0.101989: label +0x300, value +0x2a0,
    options +0x200, SelectOption 0x138."""
    size = _type_into_any(c, SELECT_TYPE, "ui_select")[1]
    inner_new = c.calls(ui_switch_new(c))[1]
    news = []
    for f in c.caller_funcs(inner_new):
        if c.size(f) > 0x400:
            continue
        ops = c.ops(f)
        if ("stp", "x0, x1, [sp, #0x18]") not in ops[:16]:
            continue
        out = {m.group(1) for o, a in ops[:16] if o == "mov" for m in [re.match(r"^(x\d+), x8$", a)] if m}
        hi = [int(m.group(1), 16) for o, a in ops if o.startswith("st") and len(out) == 1
              for m in [re.search(rf"\[{next(iter(out))}, #(0x[0-9a-f]+)\]", a)] if m]
        if hi and 0x400 <= max(hi) < size:
            news.append(f)
    new = _top([(c.ncallers(f), f) for f in news], "ui_select_new", floor=5)
    value, options, label = [], [], []
    for f in c.scan(0xFFFFFFFF, 0x52800002 | size << 5, maxsize=0x200):
        ops = c.ops(f)
        if f"w2, #{size:#x}" not in [a for o, a in ops if o == "mov"]:
            continue
        head = ops[:14]
        if any(o == "ldrb" and re.match(r"^(w\d+), \[x1\]$", a) for o, a in head) and \
                any(o == "cmp" and a.endswith(", #0xff") for o, a in head):
            value.append(f)
            continue
        if any(o == "ldr" and a.endswith("[x1, #0x10]") for o, a in head) and any(o == "madd" for o, _ in head):
            opt = [_imm(a) for o, a in head if o == "mov" and re.match(r"^w\d+, #0x[0-9a-f]+$", a)]
            if len(opt) == 1:
                options.append((f, opt[0]))
            continue
        x1 = {m.group(1) for o, a in head if o == "mov" for m in [re.match(r"^(x\d+), x1$", a)] if m}
        for k in range(len(head) - 3):
            m = re.match(r"^x0, x0, #(0x[0-9a-f]+)$", head[k][1])
            if head[k][0] != "add" or not m or head[k + 1][0] != "bl" or len(x1) != 1:
                continue
            r = next(iter(x1))
            if head[k + 2] == ("ldr", f"q0, [{r}]") and head[k + 3][0] == "str" and head[k + 3][1].startswith("q0, ["):
                label.append((f, int(m.group(1), 16)))
            break
    v = _top([(c.ncallers(f), f) for f in value], "ui_select_value", floor=10)
    o = _top([(c.ncallers(f), f) for f, _ in options], "ui_select_options", floor=10)
    # The label is set first: at Select::new's call sites (all its copies), the first of these
    # string setters called after it.
    shaped, first = dict(label), Counter()
    for n in news:
        for site in c.sites(n):
            for x in c.img.disasm(site + 4, site + 0x300):
                if x.mnemonic == "bl" and c.resolve(int(x.op_str[1:], 16)) in shaped:
                    first[c.resolve(int(x.op_str[1:], 16))] += 1
                    break
    lab = _top([(k, f) for f, k in first.items()], "ui_select_label", ratio=2, floor=10)
    return {"size": size, "new": new, "value": v, "options": o, "label": lab,
            "option_size": dict(options)[o], "label_off": dict(label)[lab]}


def ui_select_label(c):
    """Select::label(out: x8, select: x0, label: x1 = &SharedString): see _select."""
    return _select(c)["label"]


def ui_select_value(c):
    """Select::value(out: x8, select: x0, value: x1): see _select."""
    return _select(c)["value"]


def ui_select_options(c):
    """Select::options(out: x8, select: x0, options: x1 = &Vec<SelectOption>): see _select."""
    return _select(c)["options"]


def ui_select_new(c):
    """fn(id: x0 ptr, x1 len, out: x8 = Select): see _select."""
    return _select(c)["new"]


def ui_select_option_new(c):
    """fn(value: x0 ptr, x1 len, label: x2 = &SharedString, out: x8 = SelectOption, O bytes).
    Anchor: the most-called <=0x100-byte function writing the option's tail fields,
    `str wN, [x20, #O - 8]` and `strb wzr, [x20, #O - 4]` (O from Select::options, 0x138)."""
    o = _select(c)["option_size"]
    fs = c.scan(0xFFFFFFFF, 0x39000000 | (o - 4) << 10 | 20 << 5 | 31, maxsize=0x100)
    good = [f for f in fs if any(m == "str" and re.match(rf"^w\d+, \[x20, #{o - 8:#x}\]$", a) for m, a in c.ops(f))]
    return _top([(c.ncallers(f), f) for f in good], "ui_select_option_new", floor=10)


TEXT_INPUT_SIZE = 0x310   # the TextInput whose layout ui_text_input_new/placeholder rely on


def _text_input_size(c):
    """The TextInput's size (_type_into_any). The two finders below rely on its layout (entity at
    +0x298, placeholder at +0x1d8), the same from 2.0.101652 to 2.0.101989: another size stops them."""
    n = _type_into_any(c, TEXT_INPUT_TYPE, "ui_text_input")[1]
    if n != TEXT_INPUT_SIZE:
        raise M.MachOError(f"ui_text_input: TextInput is {n:#x} bytes, the finders know {TEXT_INPUT_SIZE:#x}")
    return n


def ui_text_input_new(c):
    """fn(field: x0 = &Entity<FieldState>, out: x8 = TextInput 0x310): clones the entity into
    out+0x298 first (`add x8, x8, #0x298; bl clone`). Anchor: most-called function doing that add
    within its first 0x20 bytes."""
    _text_input_size(c)
    fs = c.scan(0xFFFFFFFF, 0x91000000 | 0x298 << 10 | 8 << 5 | 8, maxsize=0x200, maxpos=0x20)
    return _top([(c.ncallers(f), f) for f in fs], "ui_text_input_new", ratio=3, floor=50)


def ui_text_input_placeholder(c):
    """TextInput::placeholder(out: x8, input: x0, text: x1): field at +0x1d8, memcpy's the 0x310 input."""
    fs = c.scan(0xFFFFFFFF, 0x52800002 | _text_input_size(c) << 5, maxsize=0x200)
    good = [f for f in fs if any(o.endswith("#0x1d8]") or o.endswith(", #0x1d8") for _, o in c.ops(f)[:20])]
    return _top([(c.ncallers(f), f) for f in good], "ui_text_input_placeholder", floor=5)


@_cached
def ui_field_state_text(c):
    """fn(field: x0 = &FieldState, app: x1, out: x8 = SharedString): the field's text. Anchor: starts
    with `mov x19, x8; ldp w8, w2, [x0, #0xb0]; add x0, x1, #0x28` (entity id of its RichTextState,
    then App+0x28 = EntityMap) and calls the entity map lookup. A sibling with the same start reads
    another RichTextState field; the text one copies the string {ptr, len} at state+0x38
    (`ldp xA, xB, [xS, #0x38]`), as Windows reads [rdi+0x38]/[rdi+0x40]."""
    fs = c.scan(0xFFFFFFFF, 0x91000000 | 0x28 << 10 | 1 << 5 | 0, maxsize=0x200, maxpos=0x20)
    good = [f for f in fs if ("mov", "x19, x8") in c.ops(f)[:10]
            and any(m == "ldp" and o.endswith("[x0, #0xb0]") for m, o in c.ops(f)[:10])
            and any(m == "ldp" and re.match(r"^x\d+, x\d+, \[x\d+, #0x38\]$", o) for m, o in c.ops(f))]
    return _one(good, "ui_field_state_text")


def ui_entity_map_get(c):
    """fn(map: x0 = App+0x28, id_lo: w1, id_hi: w2) -> *mut T (x0, null if gone): the first call of
    ui_field_state_text; checked by its caller count (thousands)."""
    t = c.calls(ui_field_state_text(c))[0]
    if c.ncallers(t) < 1000:
        raise M.MachOError(f"ui_entity_map_get: {t:#x} has only {c.ncallers(t)} callers")
    return t


def ui_update_entity(c):
    """fn(app: x0, entity: x1, type name: x2, len: x3, env: x4, vtable: x5): App::update_entity (dyn).
    Anchor: of the calls that follow loading "mana_gpui::field_state::FieldState" into x2 with its
    length in x3, the most frequent one that starts by incrementing an App counter (the
    pending-update counter, App+0x5e0 on 2.0.101652, +0x5e8 on 2.0.101989; panics with the same
    type name are the other calls). Checked: FieldState::new bumps the same counter."""
    votes = Counter()
    for s in c.img.strings(FIELD_STATE):
        for site in c.img.refs(s):
            win = c.img.disasm(site, site + 0x40)
            if not win or not win[0].op_str.startswith("x2,"):
                continue
            if not any(x.mnemonic == "mov" and x.op_str == f"w3, #{len(FIELD_STATE):#x}" for x in win):
                continue
            for x in win:
                if x.mnemonic == "bl":
                    votes[c.resolve(int(x.op_str[1:], 16))] += 1
                    break
    def bumps(t):
        try:
            return _app_bump(c, t) is not None
        except M.MachOError:
            return False
    t = _top([(n, t) for t, n in votes.items() if bumps(t)], "ui_update_entity", ratio=2, floor=3)
    k = _app_bump(c, _field_state_new_any(c))
    if _app_bump(c, t) != k:
        raise M.MachOError(f"ui_update_entity: {t:#x} bumps App+{_app_bump(c, t):#x}, FieldState::new App+{k}")
    return t


def _app_bump(c, f):
    """K when f starts (first 16 instructions) by incrementing App+K: `ldr xN, [x0, #K];
    add xN, xN, #1; str xN, [x0, #K]`; else None."""
    ops = c.ops(f)[:16]
    for k in range(len(ops) - 2):
        m = re.match(r"^(x\d+), \[x0, #(0x[0-9a-f]+)\]$", ops[k][1])
        if ops[k][0] == "ldr" and m and ops[k + 1] == ("add", f"{m.group(1)}, {m.group(1)}, #1") \
                and ops[k + 2] == ("str", ops[k][1]):
            return int(m.group(2), 16)
    return None


@_cached
def _field_state_new_any(c):
    """App::new::<FieldState> copies (see ui_field_state_new); returns the chosen one."""
    named = [f for f in c.funcs_ref(FIELD_STATE) if 0x50 <= c.size(f) <= 0xC0]
    if not named:
        raise M.MachOError("ui_field_state_new: no FieldState helper")
    helper = max(named, key=c.ncallers)
    copies = {}
    for f in c.caller_funcs(helper):
        if 0x150 <= c.size(f) <= 0x400:
            copies[f] = len(c.calls(f))
    if not copies:
        raise M.MachOError("ui_field_state_new: no App::new::<FieldState> copies")
    fewest = min(copies.values())
    return _top([(c.ncallers(f), f) for f, n in copies.items() if n == fewest], "ui_field_state_new", floor=3)


def ui_field_state_new(c):
    """fn(app: x0, window: x1, out: x8 = Entity<FieldState> 0x20). The phxpatch rule carried over:
    every App::new::<FieldState> calls one small helper naming "mana_gpui::field_state::FieldState"
    (the most-called such helper); of its 0x150..0x400-byte callers the ones with the fewest calls
    are plain FieldState::new, and the most-called copy is taken. Checked: it bumps the App counter
    App::update_entity bumps (_app_bump; ui_update_entity checks the two agree)."""
    f = _field_state_new_any(c)
    if _app_bump(c, f) is None:
        raise M.MachOError(f"ui_field_state_new: {f:#x} does not bump an App counter")
    ui_update_entity(c)
    return f


@_cached
def _field_state_typeid(c):
    """FieldState's TypeId (two u64): the 16-byte constant field_state_new loads with adrp/add + ldr q."""
    f = _field_state_new_any(c)
    ins = c.ins(f)
    for k, x in enumerate(ins[:-2]):
        if x.mnemonic == "adrp":
            r = x.op_str.split(",")[0]
            y, z = ins[k + 1], ins[k + 2]
            if y.mnemonic == "add" and y.op_str.startswith(f"{r}, {r}, #") and z.mnemonic == "ldr" \
                    and z.op_str == f"q0, [{r}]":
                o = c.img.rva_to_off(_imm(x.op_str) + _imm(y.op_str))
                d = bytes(c.img.data[o:o + 16])
                return int.from_bytes(d[:8], "little"), int.from_bytes(d[8:], "little")
    raise M.MachOError("ui_field_set_value_call: FieldState TypeId not found in field_state_new")


def _movk_values(ins):
    """64-bit constants built by mov/movk sequences."""
    regs, out = {}, set()
    for x in ins:
        m = re.match(r"^(x\d+), #(-?0x[0-9a-f]+|-?\d+)(?:, lsl #(\d+))?$", x.op_str)
        if not m:
            continue
        r, v, sh = m.group(1), int(m.group(2), 0), int(m.group(3) or 0)
        if x.mnemonic == "mov":
            regs[r] = v & 0xFFFFFFFFFFFFFFFF
        elif x.mnemonic == "movk" and r in regs:
            regs[r] = (regs[r] & ~(0xFFFF << sh)) | (v << sh)
            out.add(regs[r])
    return out


@_cached
def _set_value(c):
    lo, hi = _field_state_typeid(c)
    fs = c.scan(0xFFFFFFE0, 0xF2E00000 | (hi >> 48) << 5, maxsize=0x200)
    found = []
    for f in fs:
        if not 0x80 <= c.size(f) <= 0x200:
            continue
        ins = c.ins(f)
        head = [(x.mnemonic, x.op_str) for x in ins[:16]]
        if not (any(m == "mov" and re.match(r"^x\d+, #-1$", o) for m, o in head)
                and any(m == "cmn" and o.endswith(", #1") for m, o in head)):
            continue
        if not {lo, hi} <= _movk_values(ins):
            continue
        if not any(m == "strb" and re.match(r"^w\d+, \[x8\]$", o) for m, o in c.ops(f)):
            continue
        callees = []
        for t in c.calls(f):
            try:
                if c.ncallers(t) >= 2 and c.size(t) >= 0x200:
                    callees.append(t)
            except M.MachOError:
                pass
        if callees:
            found.append((c.size(f), f))
    if not found:
        raise M.MachOError("ui_field_set_value_call: no FieldState set_value closure")
    found.sort()
    if len(found) > 1 and found[1][0] == found[0][0]:
        raise M.MachOError(f"ui_field_set_value_call: {found[0][1]:#x} and {found[1][1]:#x} tie")
    f = found[0][1]
    vt = []
    for sec, q in c.img.qwords():
        for i in np.nonzero(q == np.uint64(f))[0].tolist():
            if i >= 4 and int(q[i - 3]) == 0x18 and int(q[i - 2]) == 8:
                vt.append(sec + (i - 4) * 8)
    return f, vt


def ui_field_set_value_call(c):
    """FieldState::set_value closure, call_mut(env: x0, cx: x1, any: x2 (&dyn Any vtable), x3):
    env = {&Option<String> value, &Entity field, &u8 done}. Anchor: 0x80..0x200-byte functions that
    take the String (`mov xN, #-1` stored over it, `cmn xN, #1`), compare a dyn Any TypeId against
    FieldState's (the 16-byte constant field_state_new loads), set *done = 1, and call a large
    setter with >1 caller; of these the smallest (the plain closure)."""
    return _set_value(c)[0]


def ui_field_set_value_vtable(c):
    """Data: the closure's FnMut vtable {drop, size 0x18, align 8, call_once, call_mut}: the one
    vtable holding ui_field_set_value_call in slot 4 with size 0x18 and align 8."""
    return _one(_set_value(c)[1], "ui_field_set_value_vtable")


def ui_app_notify(c):
    """gpui App::notify(app: x0, entity id: w1 lo, w2 hi): what a view calls after a change
    (cx.notify()); native_page.cpp uses it to redraw the settings view. Anchor: Discord's
    FieldState::set_value closure calls a setter that ends with cx.notify(); among the functions
    those callees call, the one with over 1000 callers that stores its (w1, w2) id pair to the
    stack within its first instructions (the hash-map key of window_invalidators_by_entity)."""
    found = set()
    for t in c.calls(ui_field_set_value_call(c)):
        try:
            inner = c.calls(t)
        except M.MachOError:
            continue
        for u in inner:
            try:
                if c.ncallers(u) < 1000:
                    continue
                head = c.img.disasm(u, u + 0x60)
            except M.MachOError:
                continue
            if any(x.mnemonic == "stp" and re.match(r"^w1, w2, \[sp", x.op_str) for x in head):
                found.add(u)
    return _one(found, "ui_app_notify")


FOOTER_RS = ("external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/desktop/discord-desktop/src/"
             "nav/settings/user/footer.rs")


def ui_site_settings_footer(c):
    """The User Settings sidebar footer (build info, Privacy Policy, Terms of Service, More):
    footer(x8 = out AnyElement, x0, x1, x2), reached through a function pointer. Anchor: the one
    function with a panic Location in nav/settings/user/footer.rs that references the string
    "settings-footer-version" (as on Windows, patcher/phxpatch.py _UI_SITES)."""
    return _one(c.funcs_ref("settings-footer-version") & c.location_funcs(FOOTER_RS), "ui_site_settings_footer")


@_cached
def _arena_alloc(c):
    """The element-arena allocator every AnyElement::new::<T> calls: the call in Div's into_any whose
    x1 is set by adrp/add right before (the element type's arena vtable)."""
    ins = c.ins(ui_div_into_any(c))
    hits = {c.resolve(int(x.op_str[1:], 16)) for k, x in enumerate(ins) if _arena_call(ins, k)}
    t = _one(hits, "arena alloc")
    if c.ncallers(t) < 500:
        raise M.MachOError(f"arena alloc: {t:#x} has only {c.ncallers(t)} callers")
    return t


def ui_deferred_into_any(c):
    """fn(out: x8 = AnyElement, deferred: x0 = {child AnyElement 0x20, priority usize}):
    AnyElement::new::<Deferred>. Anchor: of the arena into_any functions that copy a 0x28-byte
    element, the one whose element vtable (stored to out+0x10) has methods reaching the
    gpui-pre/src/elements/deferred.rs panic Locations within three calls."""
    arena = _arena_alloc(c)
    df = c.location_funcs(GPUI + "elements/deferred.rs")
    if not df:
        raise M.MachOError("ui_deferred_into_any: no deferred.rs Locations")

    def reach(s, depth=3):
        seen, fr = set(), {c.resolve(s)}
        for _ in range(depth + 1):
            if fr & df:
                return True
            nxt = set()
            for g in fr:
                try:
                    if c.size(g) == 4:
                        nxt.add(c.resolve(g))
                    else:
                        nxt |= set(c.calls(g))
                        nxt |= {c.resolve(int(x.op_str[1:], 16)) for x in c.ins(g)
                                if x.mnemonic == "b" and x.op_str.startswith("#")}
                except M.MachOError:
                    pass
            seen |= fr
            fr = nxt - seen
        return False

    hits = set()
    for f in c.caller_funcs(arena):
        if c.size(f) > 0x300 or _src_loads(c, f) != 0x28:
            continue
        vt = None
        ins = c.ins(f)
        for k, x in enumerate(ins[:-2]):
            if x.mnemonic == "adrp" and ins[k + 1].mnemonic == "add" and "[x19, #0x10]" in ins[k + 2].op_str:
                vt = _imm(x.op_str) + _imm(ins[k + 1].op_str)
        if vt is None:
            continue
        slots = [c.qword(vt + 8 * k) for k in range(3, 9)]
        if any(s and reach(s) for s in slots):
            hits.add(f)
    return _one(hits, "ui_deferred_into_any")


def rust_alloc(c):
    """__rust_alloc(size: x0, align: x1) -> ptr or null (seen in its body and at call sites such as
    `mov w0, #0x10; mov w1, #8; bl`). Mapped in place of ui_alloc_or_oom, whose shape (alloc(align,
    size), abort on null) was not found on the mac build: the runtime calls this, never with size 0,
    and handles null itself.
    Anchor: the most-called function referencing the same global-allocator static as
    __rust_dealloc (mac_symbols.rust_dealloc); checked: 10k+ callers, <=0x80 bytes."""
    import mac_symbols
    rd = mac_symbols.rust_dealloc(c.img)
    gl = {a for _, a in c.adr_pairs(rd)}
    if not gl:
        raise M.MachOError("rust_alloc: __rust_dealloc names no allocator static")
    cands = set()
    for g in gl:
        for page_site in c.img.refs(g):
            try:
                b, e = c.img.func_of(page_site)
            except M.MachOError:
                continue
            if e - b <= 0x80 and b != rd:
                cands.add(b)
    cands = {f for f in cands if ("mov", "x20, x1") in c.ops(f)[:8] and ("mov", "x19, x0") in c.ops(f)[:8]}
    return _top([(c.ncallers(f), f) for f in cands], "rust_alloc", ratio=10, floor=10000)


# ============================================================================ text paint

TEXT_RS = GPUI + "elements/text.rs"
LINE_RS = GPUI + "text_system/line.rs"


@_cached
def text_paint(c):
    """TextLayout::paint(state: x0, ...): walks a text block's lines (0x38 each, 0x5c-byte decoration
    runs). Anchor: the only function with panic Locations at elements/text.rs lines 857 and 878;
    checked: it uses the 0x38 and 0x5c strides."""
    f = _one(c.location_funcs(TEXT_RS, 857) & c.location_funcs(TEXT_RS, 878), "text_paint")
    ops = c.ops(f)
    if not ({"w9, #0x38", "w8, #0x38", "x9, #0x38", "x8, #0x38"} & {o for m, o in ops if m == "mov"}) or \
            not any(m == "mov" and o.endswith(", #0x5c") for m, o in ops):
        raise M.MachOError("text_paint: 0x38/0x5c strides not found")
    return f


@_cached
def _paint_line_callers(c):
    pl = _one(c.location_funcs(LINE_RS, 834) & c.location_funcs(LINE_RS, 835), "paint_line (line.rs:834+835)")
    tp = text_paint(c)
    return [f for f in c.caller_funcs(pl) if f != tp and c.size(f) <= 0x400]


def _line_paint(c, cap):
    hits = [f for f in _paint_line_callers(c) if any(m == "cmp" and re.match(rf"^x\d+, #{cap}$", o)
                                                    for m, o in c.ops(f))]
    return _one(hits, f"line paint wrapper (cmp #{cap})")


def wrapped_line_paint(c):
    """WrappedLine::paint(self: x0, ...): the paint_line caller that tests a SmallVec<[_; 1]>
    capacity (`cmp xN, #1`). paint_line = the function with line.rs:834 and :835 Locations."""
    return _line_paint(c, "1")


def shaped_line_paint(c):
    """ShapedLine::paint(self: x0, ...): the paint_line caller that tests a SmallVec<[_; 32]>
    capacity (`ldr x9, [self, #0xba0]; cmp x9, #0x20`)."""
    return _line_paint(c, "0x20")


@_cached
def shaped_line_paint_runs(c):
    """ShapedLine paint with caller runs (self: x0, runs: x3 ptr / x4 len, window: x5, app: x6;
    floats in s0..s3): the small paint_line caller without a capacity compare that passes x3/x4
    into its closure (`stp x3, x4, [sp, #...]`)."""
    hits = [f for f in _paint_line_callers(c) if c.size(f) <= 0x200
            and not any(m == "cmp" for m, _ in c.ops(f))
            and any(m == "stp" and o.startswith("x3, x4, [sp") for m, o in c.ops(f))]
    return _one(hits, "shaped_line_paint_runs")


def rich_text_glyph_runs(c):
    """mana rich_text span painter (self: x0): the caller of shaped_line_paint_runs that forms
    self+0x28 (the span text SmolStr) with `add x0, xN, #0x28`."""
    hits = [f for f in c.caller_funcs(shaped_line_paint_runs(c))
            if any(m == "add" and re.match(r"^x0, x\d+, #0x28$", o) for m, o in c.ops(f))]
    return _one(hits, "rich_text_glyph_runs")


def icon_names(c):
    """Data: the icon enum's variant names, space separated, from variant 1 ("Accessibility"; variant
    0 is "A"). Anchor: the string "A Accessibility Achievements Activities " + 2."""
    hits = c.img.strings("A Accessibility Achievements Activities ")
    if not hits:
        raise M.MachOError("icon_names: icon name list not found")
    return hits[0] + 2


# ============================================================================ message menu

@_cached
def message_menu_item(c):
    """fn(ctx: x0 = &&ctx, kind: w1, flag: w2, out: x8 = item 0x218, tag -1 = none). Anchor: the only
    function referencing the item-id blob "add-reactionreactions..." (as on Windows)."""
    return _one(c.funcs_ref("add-reactionreactions"), "message_menu_item")


def message_menu_collect(c):
    """fn(iter: x0, out: x8 = Vec<Item>): Vec::from_iter over the (kind, flag) byte pairs at
    [iter+8 .. iter+0x18], ctx at iter+0x20. Anchor: the caller of message_menu_item that reads the
    pair (`ldrb w1, [xP]; ldrb w2, [xP, #1]`), passes `add x0, xI, #0x20`, takes its out in x8 and
    writes the empty Vec {0, 8 (dangling), 0} (`mov w8, #8; stp xzr, x8, [out]`)."""
    item = message_menu_item(c)
    hits = []
    for f in c.caller_funcs(item):
        if c.size(f) > 0x300:
            continue
        ops = c.ops(f)
        if not any(m == "ldrb" and re.match(r"^w2, \[x\d+, #1\]$", o) for m, o in ops):
            continue
        if not any(m == "add" and re.match(r"^x0, x\d+, #0x20$", o) for m, o in ops):
            continue
        if not any(m == "mov" and re.match(r"^x\d+, x8$", o) for m, o in ops[:12]):
            continue
        if ("mov", "w8, #8") in ops and any(m == "stp" and o.startswith("xzr, x8, [") for m, o in ops):
            hits.append(f)
    return _one(hits, "message_menu_collect")


def _menu_ctx_message(c):
    """Field: the menu context's message pointer offset (Windows fields.py "menu_ctx_message", 0x40 on
    Windows 2.0.101652). message_menu_item loads the context with `ldr xR, [x0]` in its prologue; the
    message pointer is the field it loads most often from xR (each item case reads it), and the
    loaded pointer is dereferenced at +0 (the message id, its first field) in several cases.
    Raises unless that offset is loaded at least twice as often as any other non-zero one."""
    ins = c.ins(message_menu_item(c))
    reg = None
    for x in ins[:24]:
        m = re.match(r"^(x\d+), \[x0\]$", x.op_str)
        if x.mnemonic == "ldr" and m:
            reg = m.group(1)
            break
    if reg is None:
        raise M.MachOError("menu_ctx_message: no `ldr xR, [x0]` in message_menu_item's prologue")
    loads, derefs = Counter(), Counter()
    for k, x in enumerate(ins):
        m = re.match(rf"^(x\d+), \[{reg}, #(0x[0-9a-f]+|\d+)\]$", x.op_str)
        if x.mnemonic != "ldr" or not m:
            continue
        off = int(m.group(2), 0)
        loads[off] += 1
        for y in ins[k + 1:k + 4]:
            if y.mnemonic == "ldr" and y.op_str.endswith(f", [{m.group(1)}]"):
                derefs[off] += 1
                break
    top = loads.most_common(2)
    if not top or (len(top) > 1 and top[0][1] < 2 * top[1][1]):
        raise M.MachOError(f"menu_ctx_message: no dominant context field {top}")
    off = top[0][0]
    if derefs[off] < 3:
        raise M.MachOError(f"menu_ctx_message: +{off:#x} is dereferenced at +0 only {derefs[off]} times")
    return off


# ============================================================================ toasts (toast_mac.cpp)

@_cached
def _toast_new(c):
    """Toast::new(text: x0 = &SmolStr, out: x8 = Toast): a leaf that moves the text to out+0x48 and
    sets out+0x78 = 0xffff (u32), out+0x60 = 0xff, out+0 = -2 (as Windows 2.0.101652's 0x8f5df19).
    Candidates: leaves of at most 0x80 bytes storing `str wN, [x8, #0x78]` that also write
    [x8, #0x48] and [x8, #0x60] and load #0xffff (several element constructors share this shape;
    toast_show picks the one it calls)."""
    hits = set()
    for f in c.scan(0xFFFFFFE0, 0xB9000000 | (0x78 // 4) << 10 | 8 << 5, maxsize=0x80):
        s = " | ".join(o for _, o in c.ops(f))
        if "[x8, #0x48]" in s and "[x8, #0x60]" in s and "#0xffff" in s and not c.calls(f):
            hits.add(f)
    if not hits:
        raise M.MachOError("Toast::new: no candidate")
    return hits


def toast_show(c):
    """toast_show(target: x0, app: x1, text: x2 = &SmolStr (moved), kind: w3), no result; the same
    shape as Windows. Body: copy the text, Toast::new, `strb w(kind), [sp, #0x7b]` (the Toast is at
    sp), then show(target, app, &toast). Anchor: the one caller of a Toast::new candidate (<= 0x80
    bytes) that keeps x3 (`mov xK, x3`), stores it with `strb wK, [sp, #0x7b]` and passes x2 = sp.
    Its callers pass a target whose first word is 0 (`str xzr, [sp, #N]; add x0, sp, #N`) for every
    window, as on Windows."""
    hits = set()
    for t in _toast_new(c):
        for f in c.caller_funcs(t):
            if c.size(f) > 0x80:
                continue
            ops = c.ops(f)
            keep = [o.split(",")[0] for m, o in ops if m == "mov" and re.match(r"^x\d+, x3$", o)]
            if any(m == "strb" and o == f"w{k[1:]}, [sp, #0x7b]" for k in keep for m, o in ops) and \
                    ("mov", "x2, sp") in ops:
                hits.add(f)
    return _one(hits, "toast_show")


def theme_current(c):
    """theme_current(app: x0) -> &Theme (x0): what every themed element calls (5385 callers here,
    5380 on Windows 2.0.101652). The global lookups are inlined on the mac (Windows calls them), but
    the ThemeDef indexing is the same: `mov wN, #0x180; madd; subs xM, xK, #0x180`, and the 0xd0
    stride of the second table. Anchor: of the functions with `subs xM, xK, #0x180` and a 0xd0
    stride, the most called (more than 3000 callers, 5x the next)."""
    cands = c.scan(0xFFFFFC00, 0xF1000000 | 0x180 << 10)
    scored = []
    for f in cands:
        ops = c.ops(f)
        if not any(m == "mov" and o.endswith(", #0x180") for m, o in ops):
            continue
        if not any(o.endswith("#0xd0") for _, o in ops):
            continue
        scored.append((c.ncallers(f), f))
    return _top(scored, "theme_current", ratio=5, floor=3000)


def smolstr_new(c):
    """SmolStr::new(ptr: x0, len: x1, out: x8 = SmolStr 24 bytes): tries the inline form (an Option
    whose tag 0xff is None), else allocates an Arc<str>, copies the bytes to +0x10 and writes tag
    0x19 (as Windows 2.0.101652's 0xa7ba007). Anchor: among functions of at most 0x100 bytes with
    `mov wN, #0x19` and `cmp wM, #0xff`, the most called (more than 3000 callers, 5x the next)."""
    scored = []
    for f in c.scan(0xFFFFFFE0, 0x52800320, maxsize=0x100):
        ops = c.ops(f)
        if not any(m == "cmp" and o.endswith("#0xff") for m, o in ops):
            continue
        if not any(m == "strb" and re.match(r"^w\d+, \[x\d+\]$", o) for m, o in ops):
            continue
        scored.append((c.ncallers(f), f))
    return _top(scored, "smolstr_new", ratio=5, floor=3000)


# ============================================================================ footer typography

@_cached
def _footer_text(c):
    """How the settings footer draws its build line ("stable 693288 (5d078b9) · 0.0.421 arm64"),
    for ui_inject_mac.cpp to draw the "settings-footer" slot's text the same way:
    (font size px, theme palette offset of its colour).
      - The footer builds it with the design system's Text::new(w0 = typography variant, x1 =
        &String, x2 = Location) (the callee that writes `strh w21, [x20, #0x320]` (variant) and
        `str wzr, [x20, #0x2d8]` (colour)), then sets the colour itself: `mov w8, #k; str w8, [..]`.
      - The variant's font size is entry +0x10 (f32) of the typography table the footer's row
        metrics read (`adrp+add` table, `mov w10, #0x28; umaddl`, `ldr sN, [xM, #0x10]`).
      - Text's render picks the colour with a byte jump table on the colour (`ldrb w12, [x10,
        x22]`, `adr x11`), each case `mov w9, #off`: off is the u32 0xRRGGBBAA at palette + off,
        palette = theme_current()->[+0x18] (+0x10 when [+0x10] is 2, +0x70 unless it is 0)."""
    foot = ui_site_settings_footer(c)
    ins = c.ins(foot)
    new = None
    callees = []
    for t in set(c.calls(foot)):
        try:
            c.size(t)
        except M.MachOError:
            continue
        callees.append(t)
    for t in callees:
        ops = c.ops(t)
        if c.size(t) <= 0x200 and ("str", "wzr, [x20, #0x2d8]") in ops and any(
                m == "strh" and o.endswith(", [x20, #0x320]") for m, o in ops):
            if new is not None and new != t:
                raise M.MachOError("footer text: two Text::new candidates")
            new = t
    if new is None:
        raise M.MachOError("footer text: no Text::new")
    variant = colour = None
    for k, x in enumerate(ins):
        if x.mnemonic == "bl" and x.op_str.startswith("#") and c.resolve(int(x.op_str[1:], 16)) == new:
            back = [y for y in ins[max(0, k - 8):k] if y.mnemonic == "mov" and y.op_str.startswith("w0, #")]
            fwd = ins[k + 1:k + 4]
            for j in range(len(fwd) - 1):
                if fwd[j].mnemonic == "mov" and fwd[j].op_str.startswith("w8, #") and \
                        fwd[j + 1].mnemonic == "str" and fwd[j + 1].op_str.startswith("w8, [sp"):
                    if back and (variant, colour) not in ((None, None), (_imm(back[-1].op_str), _imm(fwd[j].op_str))):
                        raise M.MachOError("footer text: Text::new calls disagree")
                    if back:
                        variant, colour = _imm(back[-1].op_str), _imm(fwd[j].op_str)
    if variant is None:
        raise M.MachOError("footer text: no Text::new call with a colour")
    # font size: the typography table (stride 0x28) in a footer callee
    size = None
    for t in callees:
        tins = c.ins(t)
        ops = [(y.mnemonic, y.op_str) for y in tins]
        if ("mov", "w10, #0x28") not in ops or not any(m == "umaddl" for m, _ in ops):
            continue
        for k, y in enumerate(tins):
            if y.mnemonic == "umaddl":
                tables = [a for s, a in c.adr_pairs(t) if s < y.address]
                if not tables:
                    continue
                base = tables[-1] + variant * 0x28
                o = c.img.rva_to_off(base + 0x10)
                v = struct.unpack("<f", bytes(c.img.data[o:o + 4]))[0]
                if size is not None and size != v:
                    raise M.MachOError("footer text: two typography tables")
                size = v
    if size is None or not 6 <= size <= 30 or size != int(size):
        raise M.MachOError(f"footer text: font size {size}")
    # colour: Text's render
    tc = theme_current(c)
    off = None
    for f in c.scan(0xFFFFFC00, 0xB942D800):
        if tc not in c.calls(f):
            continue
        fins = c.ins(f)
        for k, y in enumerate(fins):
            if y.mnemonic != "ldrb" or not re.match(r"w\d+, \[x\d+, x\d+\]$", y.op_str):
                continue
            pre = fins[max(0, k - 4):k]
            tb = [a for s, a in c.adr_pairs(f) if pre and pre[0].address - 8 <= s < y.address]
            adr = [z for z in pre if z.mnemonic == "adr"]
            if len(tb) != 1 or len(adr) != 1:
                continue
            seq = [(z.mnemonic, z.op_str) for z in fins[max(0, k - 14):k]]
            if ("ldp", "x9, x8, [x0, #0x10]") not in seq or ("add", "x8, x8, #0x70") not in seq:
                continue
            o = c.img.rva_to_off(tb[0] + colour)
            tgt = _imm(adr[0].op_str) + c.img.data[o] * 4
            mv = c.img.disasm(tgt, tgt + 4)
            if mv and mv[0].mnemonic == "mov" and mv[0].op_str.startswith("w9, #"):
                if off is not None and off != _imm(mv[0].op_str):
                    raise M.MachOError("footer text: two colour tables")
                off = _imm(mv[0].op_str)
    if off is None:
        raise M.MachOError("footer text: colour case not found")
    return int(size), off


# ============================================================================ notices (notice_mac.cpp)

_DESKTOP = "external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/desktop/"


def shown_notice_clear(c):
    """shown_notice_clear(x0 = &{u64 1, a, b}, w1 = flag, x2 = App*): as on Windows, the one function
    with at most 8 callers called both from the workspace's shown_notice.rs functions and from
    platform/rpc_modals.rs functions."""
    a = c.location_funcs(_DESKTOP + "discord-desktop-workspace/src/shown_notice.rs")
    b = c.location_funcs(_DESKTOP + "discord-desktop/src/platform/rpc_modals.rs")
    ca, cb = set(), set()
    for f in a:
        ca |= set(c.calls(f))
    for f in b:
        cb |= set(c.calls(f))
    return _one([t for t in ca & cb if c.ncallers(t) <= 8], "shown_notice_clear")


@_cached
def _notice_slot_users(c):
    """Small functions (<= 0x100 bytes) that load an address shown_notice_clear also loads (the
    App-global shown-notice slot table it passes to its lookup)."""
    out = set()
    for _, at in c.adr_pairs(shown_notice_clear(c)):
        for site in c.img.refs(at):
            try:
                b, e = c.img.func_of(site)
            except M.MachOError:
                continue
            if e - b <= 0x100:
                out.add(b)
    return out


def shown_notice_get(c):
    """shown_notice_get(x0 = a, x1 = b, x2 = App*, x8 = out Option<ShownNotice> 0x30; None = first
    word -1): a slot user of at most 0x80 bytes that keeps x8 (`mov x19, x8`) and stores -1 to it."""
    hits = []
    for f in _notice_slot_users(c):
        ops = c.ops(f)
        if c.size(f) <= 0x80 and ("mov", "x19, x8") in ops and ("mov", "x8, #-1") in ops:
            hits.append(f)
    return _one(hits, "shown_notice_get")


def shown_notice_set(c):
    """shown_notice_set(x0 = a, x1 = b, x2 = &ShownNotice (moved), x3 = App*): a slot user of at
    most 0x80 bytes that keeps all four argument registers (`mov x19, x3` ... `mov x22, x0`)."""
    hits = []
    for f in _notice_slot_users(c):
        ops = c.ops(f)
        if c.size(f) <= 0x80 and ("mov", "x19, x3") in ops and ("mov", "x22, x0") in ops:
            hits.append(f)
    return _one(hits, "shown_notice_set")


@_cached
def _notice_render(c):
    """(renderer, get call site): the caller of shown_notice_get that references "shown-notice"."""
    get = shown_notice_get(c)
    users = c.funcs_ref("shown-notice")
    sites = [s for s in c.sites(get) if c.img.func_of(s)[0] in users]
    if len(sites) != 1:
        raise M.MachOError(f"expected 1 notice renderer call of shown_notice_get, found {len(sites)}")
    return c.img.func_of(sites[0])[0], sites[0]


def shown_notice_render_ret(c):
    """The return address of the notice renderer's shown_notice_get call (not a function)."""
    return _notice_render(c)[1] + 4


def message_notice_new(c):
    """message_notice_new(x0 = id, x1 = id_len, w2 = colour, x3 = &String text, x4 = &SmolStr label,
    x8 = out MessageNotice 0x98): the renderer's callee passed the 12-byte id "shown-notice"
    (`mov w1, #0xc` before the bl). Writes +0x58 = 0xff (no second button), +0x80 = 0 (no close
    handler), +0x90 = colour."""
    r, _ = _notice_render(c)
    ins = c.ins(r)
    hits = set()
    for k, x in enumerate(ins):
        if x.mnemonic != "bl" or not x.op_str.startswith("#"):
            continue
        back = [(y.mnemonic, y.op_str) for y in ins[max(0, k - 8):k]]
        if ("mov", "w1, #0xc") in back:
            t = c.resolve(int(x.op_str[1:], 16))
            ops = c.ops(t)
            if any(m == "strb" and o.endswith(", #0x90]") for m, o in ops) and \
                    any(m == "strb" and o.endswith(", #0x58]") for m, o in ops):
                hits.add(t)
    return _one(list(hits), "message_notice_new")


def shown_notice_dismiss(c):
    """The Dismiss button's work (x0 = a, x1 = b, x2 = App*): reached only by `b` from the 16-byte
    click closures `mov x2, x3; ldp x8, x1, [x0]; mov x0, x8; b f` (the Windows symbol
    shown_notice_dismiss_click is that closure; here the target is hooked, with no BL callers).
    Anchor: the slot user that calls shown_notice_get and is the target of such a closure."""
    get = shown_notice_get(c)
    hits = []
    for f in _notice_slot_users(c):
        if get not in c.calls(f) or c.ncallers(f):
            continue
        for s in c.img.callers(f, "b"):
            b, e = c.img.func_of(s)
            ops = c.ops(b)
            if e - b == 16 and ops[0] == ("mov", "x2, x3") and ops[1][0] == "ldp" and ops[1][1].endswith("[x0]"):
                hits.append(f)
                break
    return _one(hits, "shown_notice_dismiss")


# ============================================================================ frames (frame_mac.mm)

@_cached
def _request_frame(c):
    """(closure, call_once shim): GPUI's per-frame closure, the FnMut that Window::new gives the
    platform window as its request-frame callback (`on_request_frame`); the display link's step and
    the view's displayLayer: call it once per frame. call_mut(x0 = &mut env, x1 = &options).
    Anchor: the one function referencing the log string "deferring window draw request while the App
    is borrowed" that also references "frame duration" (its profiler scope). Check: it sits right
    after a call_once shim in a FnMut vtable {drop, size, align, call_once, call_mut}, and that shim
    calls it."""
    f = _one(c.funcs_ref("deferring window draw request while the App is borrowed") &
             c.funcs_ref("frame duration"), "window_request_frame")
    shims = set()
    for sec, q in c.img.qwords():
        for i in np.nonzero(q == np.uint64(f))[0].tolist():
            if i >= 4 and int(q[i - 2]) in (1, 2, 4, 8, 16) and int(q[i - 3]) > 0:
                once = int(q[i - 1])
                try:
                    if f in c.calls(once):
                        shims.add(once)
                except M.MachOError:
                    pass
    return f, _one(shims, "window_request_frame call_once")


def window_request_frame(c):
    """The request-frame closure's call_mut (x0 = &mut env, x1 = &RequestFrameOptions). Discord's
    options are 0x18 bytes (the call_once shim copies `ldr q0, [x1]` and `ldr x8, [x1, #0x10]`):
    a time at +0/+8, then bytes require_presentation, force_render (field request_frame_force),
    and one more. Hooked by frame_mac.mm to force a draw, as Windows posts 0x405."""
    return _request_frame(c)[0]


def _request_frame_force(c):
    """Field: the force_render byte of the options. The closure keeps x0 (env) and x1 (options) in
    callee-saved registers, and when the App is borrowed it remembers the byte in the env
    (`ldrb wA, [xOpts, #F]; ldrb wB, [xEnv, #L]; orr; strb .., [xEnv, #L]`); the draw test then reads
    the remembered value again (`ldrb .., [xEnv, #L]; strb wzr, [xEnv, #L]`) before the draw
    decision. F is that option byte (0x11 on 2.0.101652)."""
    ins = c.ins(window_request_frame(c))
    env = opts = None
    for x in ins[:16]:
        m = re.match(r"^(x\d+), x([01])$", x.op_str)
        if x.mnemonic == "mov" and m:
            if m.group(2) == "0":
                env = m.group(1)
            else:
                opts = m.group(1)
    if not env or not opts:
        raise M.MachOError("request_frame_force: env/options registers not kept")
    hits = set()
    for k in range(len(ins) - 3):
        a, b, o, s = ins[k:k + 4]
        ma = re.match(rf"^(w\d+), \[{opts}, #(0x[0-9a-f]+)\]$", a.op_str)
        mb = re.match(rf"^(w\d+), \[{env}, #(0x[0-9a-f]+)\]$", b.op_str)
        if a.mnemonic != "ldrb" or b.mnemonic != "ldrb" or not ma or not mb or o.mnemonic != "orr":
            continue
        if s.mnemonic == "strb" and s.op_str.endswith(f"[{env}, #{mb.group(2)}]") and \
                any(y.mnemonic == "strb" and y.op_str == f"wzr, [{env}, #{mb.group(2)}]" for y in ins):
            hits.add(int(ma.group(2), 16))
    off = _one(hits, "request_frame_force")
    if not 0x10 <= off < 0x18:
        raise M.MachOError(f"request_frame_force: {off:#x} is outside the options' flag bytes")
    return off


# ============================================================================ inline decorations (decor_mac.cpp)

def _arm_args(c, f):
    """(register arguments, stack arguments) a function reads: x0..x7 read before being written in
    its straight-line start (up to the first branch or call), and the highest caller-frame slot
    read through x29 ([x29 + 16 + 8k] after `stp .., [sp, #-P]!` or `sub sp, sp, #P` and
    `add x29, sp, #Q`: x29 = entry sp - P + Q)."""
    ins = c.ins(f)
    written, regs = set(), set()
    for x in ins:
        if x.mnemonic in ("b", "bl", "blr", "br", "ret", "cbz", "cbnz", "tbz", "tbnz") or x.mnemonic.startswith("b."):
            break
        ops = [o.strip() for o in re.split(r",(?![^\[]*\])", x.op_str)]
        if not ops:
            continue
        dst = ops[0] if x.mnemonic not in ("str", "stp", "stur", "strb", "strh", "cmp", "tst") else None
        for o in ops[1:] if dst else ops:
            for r in re.findall(r"\b[xw]([0-7])\b", o):
                if int(r) not in written:
                    regs.add(int(r))
        if x.mnemonic in ("ldp",):
            for o in ops[:2]:
                m = re.match(r"^[xw]([0-7])$", o)
                if m:
                    written.add(int(m.group(1)))
        elif dst:
            m = re.match(r"^[xw]([0-7])$", dst)
            if m:
                written.add(int(m.group(1)))
    p = q = None
    for x in ins[:16]:
        m = re.match(r"^\w+, \w+, \[sp, #-(0x[0-9a-f]+)\]!$", x.op_str)
        if x.mnemonic == "stp" and m and p is None:
            p = int(m.group(1), 16)
        elif x.mnemonic == "sub" and x.op_str.startswith("sp, sp, #") and p is None:
            p = int(x.op_str[9:], 16)
        elif x.mnemonic == "add" and x.op_str.startswith("x29, sp, #"):
            q = int(x.op_str[10:], 16)
    top = 0
    if p is not None and q is not None:
        base = p - q
        for x in ins:
            for m in re.finditer(r"\[x29, #(0x[0-9a-f]+)\]", x.op_str):
                d = int(m.group(1), 16) - base
                if d >= 0 and d % 8 == 0 and d < 8 * 32:
                    top = max(top, d // 8 + 1)
    return (max(regs) + 1 if regs else 0), top


@_cached
def _time_text_funcs(c):
    fs = sorted(c.funcs_ref("message-time-text"))
    if len(fs) != 2:
        raise M.MachOError(f"expected 2 functions using message-time-text, found {len(fs)}")
    return fs


def header_time_build(c):
    """The message header builder that takes the visible time (x0 = message id; 19 arguments, as on
    Windows 2.0.101652: x0..x7 and 11 on the stack). Of the two "message-time-text" builders, the
    one reading more stack arguments (11 against 8 here). Argument 10 (stack[1]) is &String time
    (moved): the caller passes a stack address there, and decor_mac.cpp checks the text at run time."""
    n = sorted((_arm_args(c, f)[1], f) for f in _time_text_funcs(c))
    if n[0][0] == n[1][0] or n[1][0] < 3:
        raise M.MachOError(f"header_time_build: stack arguments {[(hex(f), k) for k, f in n]}")
    return n[1][1]


def header_author_name(c):
    """The header's author name producer (x0 = message id, x1 = the name's ArcInner<str>, x2 = its
    length, both moved in; 10 arguments, x0..x7 and 2 on the stack, as on Windows 2.0.101652; the
    result comes back in x0, no sret). Of the functions both "message-time-text" builders call and
    nothing else calls, the one reading the most arguments, clearly ahead of the next (4 here).
    Unlike the Windows rule, string references are not excluded: this one loads 7 addresses. Shape
    check: its head copies the name out of the Arc (`add x0, x1, #0x10; mov x1, x2`, then a bl
    within two instructions) after
    keeping x1 and x2 (`stp x1, x2, [sp, ..]`)."""
    fs = set(_time_text_funcs(c))
    common = set(c.calls(min(fs))) & set(c.calls(max(fs)))
    scored = []
    for t in common:
        try:
            if c.img.func_of(t)[0] != t or c.caller_funcs(t) != fs:
                continue
        except M.MachOError:
            continue
        r, s = _arm_args(c, t)
        scored.append((r + s, t))
    scored.sort(reverse=True)
    if not scored or scored[0][0] < 8 or (len(scored) > 1 and scored[1][0] * 2 > scored[0][0]):
        raise M.MachOError(f"header_author_name: argument counts {[(hex(t), n) for n, t in scored]}")
    f = scored[0][1]
    ops = c.ops(f)[:40]
    head = [o for o in ops if o[0] in ("stp", "add", "mov", "bl")]
    keeps = any(m == "stp" and o.startswith("x1, x2, [sp") for m, o in head)
    copy = any(ops[k] == ("add", "x0, x1, #0x10") and ops[k + 1] == ("mov", "x1, x2")
               and any(m == "bl" for m, _ in ops[k + 2:k + 4]) for k in range(len(ops) - 2))
    if not (keeps and copy):
        raise M.MachOError(f"header_author_name: {f:#x} does not copy the name out of x1/x2")
    return f


def voice_user_row(c):
    """The voice channel user row builder (x8 = out, x0, w1/x2 = Option<GuildId> {tag, id}, x3 =
    a record whose +0x48 is the user id, ...; Windows' a3/a4/a5 with the sret shift). Anchor: the
    one function referencing "voice-user-name-leaf" (it also references "voice-user-name-box").
    Shape check: it reads `ldr xN, [x3's copy, #0x48]` early."""
    f = _one(c.funcs_ref("voice-user-name-leaf"), "voice_user_row")
    if f not in c.funcs_ref("voice-user-name-box"):
        raise M.MachOError(f"voice_user_row: {f:#x} does not reference voice-user-name-box")
    ins = c.ins(f)[:80]
    keep = {x.op_str.split(",")[0] for x in ins if x.mnemonic == "mov" and x.op_str.endswith(", x3")}
    if not any(x.mnemonic == "ldr" and re.match(rf"^x\d+, \[({'|'.join(keep) or 'x3'}), #0x48\]$", x.op_str) for x in ins):
        raise M.MachOError(f"voice_user_row: {f:#x} does not read the user id at x3 + 0x48")
    return f


def _branch_targets(c, f):
    """Targets of bl and of tail branches (b out of the function), islands resolved."""
    b, e = c.img.func_of(f)
    out = []
    for x in c.ins(f):
        if x.mnemonic in ("bl", "b") and x.op_str.startswith("#"):
            t = int(x.op_str[1:], 16)
            if x.mnemonic == "bl" or not b <= t < e:
                out.append(c.resolve(t))
    return out


@_cached
def _voice_leaf(c):
    """(leaf, text_color): of the functions only the voice row calls, the one that calls a single
    other function twice (a tail branch when speaking, a call otherwise), as Windows' leaf calls
    Div::text_color(u32) twice. That function copies a 0x88-byte Div (`ldr x8, [x0, #0x80]`)."""
    row = voice_user_row(c)
    hits = []
    for t in set(c.calls(row)):
        try:
            if c.img.func_of(t)[0] != t or c.caller_funcs(t) != {row} or c.size(t) > 0x200:
                continue
        except M.MachOError:
            continue
        n = Counter(_branch_targets(c, t))
        twice = [u for u, k in n.items() if k == 2 and c.ncallers(u) >= 50]
        if len(twice) == 1 and ("ldr", "x8, [x0, #0x80]") in c.ops(twice[0])[:12]:
            hits.append((t, twice[0]))
    if len(hits) != 1:
        raise M.MachOError(f"voice_name_leaf: {len(hits)} candidates {[(hex(a), hex(b)) for a, b in hits]}")
    return hits[0]


def voice_name_leaf(c):
    """The voice user name's styling closure (x8 = out Div, x0 = Div (moved), x1 = env {&u8
    speaking, &u32 speaking colour, &theme, ..}): role_text_color with the speaking colour when
    *env[0], else with the theme's (+0x1fc) and more styling. See _voice_leaf."""
    return _voice_leaf(c)[0]


def role_text_color(c):
    """Div::text_color(u32 0xRRGGBBAA) (x8 = out Div, x0 = Div (moved), w1 = rgba): the function
    the voice name leaf calls twice. See _voice_leaf."""
    return _voice_leaf(c)[1]


def paint_svg(c):
    """Window::paint_svg(x0 = Window*, x1 = &Bounds<f32>, x2 = &SharedString path (moved), x3 = svg
    bytes or NULL, x4 = len, x5 = &[f32; 6] transform, x6 = &Hsla, x7 = App*) -> x0 anyhow::Error*
    (NULL on success); the Windows signature. Anchor: the function elements/svg.rs's paint calls
    three times (an asset path, inline bytes, a plain one); it rounds the bounds with frintp and
    reads the window's scale factor. Checked: its svg.rs callers pass an identity transform in x5."""
    counts = Counter()
    for f in c.location_funcs(GPUI + "elements/svg.rs"):
        counts.update(c.calls(f))
    hits = [t for t, n in counts.items() if n == 3 and any(m == "frintp" for m, o in c.ops(t))]
    return _one(hits, "paint_svg")


@_cached
def _member_rows(c):
    """The member list row builders (x0 = &MemberRowProps, x8 = out): the "member-row" functions
    that call both "member-row" helpers every builder calls (as on Windows). a has one caller; b
    and c two, c reading one more register argument. Checked: all three read the props' name
    (+0x240), user id (+0x270) and is_owner (+0x29e) from x0."""
    rows = c.funcs_ref("member-row")
    callers = {f: c.caller_funcs(f) for f in rows}
    helpers = [f for f in rows if len(callers[f]) == 3 and callers[f] <= rows]
    builders = set.intersection(*(callers[h] for h in helpers)) if helpers else set()
    if len(helpers) < 2 or len(builders) != 3:
        raise M.MachOError(f"member rows: {len(helpers)} helpers, {len(builders)} builders")
    for f in builders:
        ops = {(m, o) for m, o in c.ops(f)[:400]}
        if not {("ldr", "q0, [x0, #0x240]"), ("ldr", "x8, [x0, #0x270]"), ("ldrb", "w8, [x0, #0x29e]")} <= ops:
            raise M.MachOError(f"member row {f:#x}: MemberRowProps reads not found")
    one = [f for f in builders if len(callers[f]) == 1]
    two = sorted((_arm_args(c, f)[0], f) for f in builders if len(callers[f]) == 2)
    if len(one) != 1 or len(two) != 2 or two[0][0] == two[1][0]:
        raise M.MachOError(f"member rows: builders do not split into a, b and c ({two})")
    return {"a": one[0], "b": two[0][1], "c": two[1][1]}


ROW_BODY_RS = ("external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/desktop/"
               "discord-desktop-message-row/src/chat/row_body.rs")


def click_row_render(c):
    """A message row's render (x8 = out element, x0 = &row, x1..x7, s0, one stack argument): the
    largest function with a panic Location in discord-desktop-message-row's chat/row_body.rs (the
    Windows anchor's file), at least 0x8000 bytes (0xf74c here). platform/mac/ui_inject_mac.cpp
    wraps its element with the slot "message:<id>"."""
    fs = sorted((c.size(f), f) for f in c.location_funcs(ROW_BODY_RS))
    if not fs or fs[-1][0] < 0x8000 or (len(fs) > 1 and fs[-2][0] >= 0x8000):
        raise M.MachOError(f"click_row_render: row_body.rs functions {[(hex(f), hex(n)) for n, f in fs]}")
    stack = _arm_args(c, fs[-1][1])[1]
    if stack > 4:   # ui_inject_mac.cpp's entry copies four stack slots
        raise M.MachOError(f"click_row_render: reads {stack} stack arguments, the hook passes 4")
    return fs[-1][1]


def _row_message_id(c):
    """Field: the message id's offset in a message row (0x7e0 on 2.0.101652, as on Windows). The
    render keeps x0 in one stack slot (`str x0, [sp, #S]` before x0 is first overwritten); the field
    is the one offset in 0x700..0x900 read as `ldr x1, [xB, #F]` right after `ldr xB, [sp, #S]`
    (the id passed on as a second argument). Run-time check: the value is a snowflake."""
    ins = c.ins(click_row_render(c))
    slots = set()
    for x in ins[:40]:   # until x0 is overwritten
        m = re.match(r"^x0, \[sp, #(0x[0-9a-f]+)\]$", x.op_str)
        if x.mnemonic == "str" and m:
            slots.add(int(m.group(1), 16))
        elif x.op_str.startswith("x0,") and x.mnemonic not in ("str", "stp", "stur", "cmp", "tst"):
            break
    if len(slots) != 1:
        raise M.MachOError(f"row_message_id: x0 kept in {len(slots)} stack slots")
    slot = slots.pop()
    hits = set()
    for a, b in zip(ins, ins[1:]):
        ma = re.match(rf"^(x\d+), \[sp, #{slot:#x}\]$", a.op_str)
        mb = re.match(r"^x1, \[(x\d+), #(0x[0-9a-f]+)\]$", b.op_str)
        if a.mnemonic == "ldr" and b.mnemonic == "ldr" and ma and mb and mb.group(1) == ma.group(1):
            off = int(mb.group(2), 16)
            if 0x700 <= off < 0x900:
                hits.add(off)
    return _one(hits, "row_message_id")


def member_row_a(c):
    return _member_rows(c)["a"]


def member_row_b(c):
    return _member_rows(c)["b"]


def member_row_c(c):
    return _member_rows(c)["c"]


# ============================================================================ chat bar (ui_inject_mac.cpp)

@_cached
def _chatbar_builders(c):
    """{kind: builder} for the chat bar's buttons: 0 gift, 1 GIF, 2 sticker, 3 emoji, 4 apps, 5 send
    (the Windows order). Each builder is registered at startup by one call
    register(x0 = registry, x1 = builder, w2 = kind, x3 = ...), the six calls in four crates. Anchor:
    the gift builder is the only function referencing "gift-button.wrap"; its registration is the
    first BL after its address is loaded into x1; every BL site of that register function gives
    (x1, w2). Checked: exactly six sites with kinds 0..5 once each, and every builder's first use of
    x8 saves it (the out pointer: `mov xN, x8`, or `str x8, [sp, #N]` in emoji). Sticker and apps
    write None (`str xzr, [xOut]`) when hidden.
    Builder ABI: x8 = out Option<AnyElement> (first qword 0 = None), x0 = &ChatPaneView (emoji reads
    [x0, #0x1590]), x1 = props (visibility bits at +0x2b..+0x2f), x2 = Window*, x3 = &Context with
    [x3] = App* (gif: `ldr x23, [x3]; mov x0, x2; mov x1, x23; bl ...`); Windows: rcx out, rdx, r8, r9
    and one stack argument, the same order."""
    gift = _one(c.funcs_ref("gift-button.wrap"), "chat bar gift builder")
    reg = None
    for s in c.img.refs(gift):
        for x in c.img.disasm(s, s + 0x30):
            if x.mnemonic == "bl" and x.op_str.startswith("#"):
                reg = c.resolve(int(x.op_str[1:], 16))
                break
    if reg is None:
        raise M.MachOError("chat bar: no registration call after the gift builder's address")
    out = {}
    for s in c.sites(reg):
        ins = c.img.disasm(s - 0x28, s + 4)
        x1 = w2 = None
        for k, x in enumerate(ins[:-1]):
            if x.mnemonic == "adrp" and x.op_str.startswith("x1,") and ins[k + 1].op_str.startswith("x1, x1, #"):
                x1 = _imm(x.op_str) + _imm(ins[k + 1].op_str)
            elif x.mnemonic == "mov" and x.op_str.startswith("w2, #"):
                w2 = _imm(x.op_str)
            elif x.mnemonic == "mov" and x.op_str == "w2, wzr":
                w2 = 0
        if x1 is None or w2 is None or w2 in out:
            raise M.MachOError(f"chat bar: registration at {s:#x} unreadable or a repeated kind")
        out[w2] = x1
    if sorted(out) != list(range(6)) or out[0] != gift:
        raise M.MachOError(f"chat bar: kinds {sorted(out)}")
    for k, f in out.items():
        ops = c.ops(f)
        # the first use of x8 saves it: `mov xN, x8` or (emoji) `str x8, [sp, #N]`
        first = next(((mn, o) for mn, o in ops[:60] if re.search(r"\bx8\b", o) and not mn.startswith("stp")), None)
        if not first or not (first[0] == "mov" and re.match(r"^x\d+, x8$", first[1]) or
                             first[0] == "str" and first[1].startswith("x8, [sp")):
            raise M.MachOError(f"chat bar builder {k} at {f:#x}: x8 (the out pointer) not kept")
    return out


def ui_site_chatbar_gift(c):
    return _chatbar_builders(c)[0]


def ui_site_chatbar_gif(c):
    return _chatbar_builders(c)[1]


def ui_site_chatbar_sticker(c):
    return _chatbar_builders(c)[2]


def ui_site_chatbar_emoji(c):
    return _chatbar_builders(c)[3]


def ui_site_chatbar_apps(c):
    return _chatbar_builders(c)[4]


def ui_site_chatbar_send(c):
    return _chatbar_builders(c)[5]


@_cached
def click_hitbox_is_hovered(c):
    """Hitbox::is_hovered(x0 = &Hitbox, x1 = Window*) -> bool, as on Windows (0x9b92300 there:
    `mov rcx,[rcx]; cmp [rdx+0x1c00],1; ...; cmp [rdx+0x1c08],rcx`). Shape: it starts
    `ldr x8, [x0]; ldr x9, [x1, #A]; cbz x9; ldr x9, [x1, #A+8]; cmp x9, x8`. Of the functions with
    that start, the one with the most callers (mouse listeners call it with x0 = x3, x1 = x4)."""
    cands = []
    for f in c.scan(0xFFFFFFFF, 0xF9400008, maxpos=0):   # ldr x8, [x0]
        ops = c.ops(f)[:5]
        if len(ops) < 5:
            continue
        m1 = re.match(r"^x9, \[x1, #(0x[0-9a-f]+)\]$", ops[1][1])
        m3 = re.match(r"^x9, \[x1, #(0x[0-9a-f]+)\]$", ops[3][1])
        if ops[1][0] == "ldr" and m1 and ops[2][0] == "cbz" and ops[2][1].startswith("x9,") and ops[3][0] == "ldr" \
                and m3 and int(m3.group(1), 16) == int(m1.group(1), 16) + 8 and ops[4] == ("cmp", "x9, x8"):
            cands.append((c.ncallers(f), f))
    return _top(cands, "click_hitbox_is_hovered", ratio=2.0, floor=50)


def _listener_vtables(c, funcs):
    """{listener: {vtable}}: the `Box<dyn Fn>` vtables {drop, size, align, call_once, call_mut, call}
    whose call slots hold one of funcs."""
    out = {}
    for sec, q in c.img.qwords():
        m = np.isin(q, np.array(sorted(funcs), dtype=np.uint64))
        for i in np.nonzero(m)[0].tolist():
            for k in (3, 4, 5):
                if i >= k and c.qword(sec + (i - k) * 8 + 16) in (1, 2, 4, 8, 16):
                    out.setdefault(int(q[i]), set()).add(sec + (i - k) * 8)
    return out


def _listener_vecs(c, vtables):
    """Counter {Interactivity offset: pushes} of the inline Vec pushes storing one of vtables:
    `add x0, xI, #V; bl grow_one; ldr x8, [xI, #V+8]; ...; adrp/add vtable; stp data, vtable`."""
    vecs = Counter()
    for v in vtables:
        for s in c.img.refs(v):
            ins = c.img.disasm(s - 0x24, s + 0x10)
            pre = [x for x in ins if x.address < s]
            for x in pre:
                m = re.match(r"^x0, (x\d+), #(0x[0-9a-f]+)$", x.op_str)
                if x.mnemonic == "add" and m:
                    off = int(m.group(2), 16)
                    if any(y.mnemonic == "ldr" and y.op_str == f"x8, [{m.group(1)}, #{off + 8:#x}]" for y in pre):
                        vecs[off] += 1
    return vecs


@_cached
def _listener_fields(c):
    """(mouse-down listeners Vec offset in Interactivity, App's propagate_event byte, mouse-move
    listeners Vec offset), read out of the mouse listeners that call click_hitbox_is_hovered.
    Listeners are `Box<dyn Fn>` called as (x0 = data, x1 = &event, w2 = phase (Bubble 0), x3 =
    &Hitbox, x4 = Window*, x5 = App*), and stop propagation with `strb wzr, [app, #P]` (P = 0x5e8
    here, 0x5f0 on Windows: App moved by 8, like its pending-update counter). Their vtables are
    pushed inline: `ldr xL, [xI, #V+0x10]; ldr x8, [xI, #V]; cmp; b.ne; add x0, xI, #V; bl grow_one;
    ldr x8, [xI, #V+8]; add x8, x8, xL, lsl #4; adrp/add vtable; stp data, vtable, [x8]` (a Vec
    {cap, ptr, len} of 16-byte items, as on Windows). Listeners reading the button ([x1, #0x10],
    MouseButton: Left 2, Right 3) go to two Vecs, 0x198 and 0x1b0 here, the same offsets as Windows'
    mouse-down (0x198) and mouse-up (0x1b0); mouse-down is the lower one, as on Windows.
    Mouse-move: gpui's Interactivity keeps down, up, pressure, move and scroll-wheel listeners in
    that order, 0x18 apart. The listeners that read the event's position (`ldp s0, s1, [event]`)
    and no button are pushed to two Vecs, 0x1e0 and 0x1f8 here (the same closures go to both):
    move is the lower one and must be mouse-up + 0x30 (Windows: 0x1e0, mouse-up 0x1b0)."""
    H = click_hitbox_is_hovered(c)
    stop = Counter()
    button = set()
    position = set()
    for f in c.caller_funcs(H):
        ins = c.ins(f)
        app = {m.group(1) for x in ins[:24] if x.mnemonic == "mov" for m in [re.match(r"^(x\d+), x5$", x.op_str)] if m}
        for x in ins:
            m = re.match(r"^wzr, \[(x\d+), #(0x[0-9a-f]+)\]$", x.op_str)
            if x.mnemonic == "strb" and m and m.group(1) in app:
                stop[int(m.group(2), 16)] += 1
        if any(x.mnemonic == "ldrb" and x.op_str.endswith("[x1, #0x10]") for x in ins[:60]):
            button.add(f)
            continue
        ev = {m.group(1) for x in ins[:24] if x.mnemonic == "mov" for m in [re.match(r"^(x\d+), x1$", x.op_str)] if m}
        if any(x.mnemonic == "ldp" and re.match(rf"^s0, s1, \[({'|'.join(ev) or 'x1'})\]$", x.op_str) for x in ins[:40]):
            position.add(f)
    if not stop:
        raise M.MachOError("listener fields: no stop_propagation store")
    prop = stop.most_common(1)[0][0]
    vecs = _listener_vecs(c, {v for vs in _listener_vtables(c, button).values() for v in vs})
    offs = sorted(o for o, n in vecs.items() if n >= 3)
    if len(offs) != 2 or offs[1] - offs[0] != 0x18:
        raise M.MachOError(f"listener fields: button listener Vecs at {[(hex(o), n) for o, n in vecs.items()]}")
    pos = _listener_vecs(c, {v for vs in _listener_vtables(c, position).values() for v in vs}) if position else Counter()
    above = sorted(o for o in pos if o > offs[1])
    move = above[0] if above and above[0] == offs[1] + 0x30 else None
    return offs[0], prop, move


# ============================================================================ gateway (platform/mac/gateway_mac.cpp)

@_cached
def _gateway_parsers(c):
    import mac_symbols
    _, a, b = mac_symbols.gateway_parsers(c.img)
    return a, b


@_cached
def gateway_decode(c):
    """fn(x8 = out, x0 = transport, x1 = &frame {ptr, len}, x2 = &ctx, ...) in libdiscord's
    gateway/src/transport.rs: decodes one inflated text frame into the transport's event queue.
    As on Windows, the only function that calls both inbound parsers (gateway_parse_a/b, the two
    callers of the function referencing '"READY"'); islands resolved."""
    a, b = _gateway_parsers(c)
    return _one(c.caller_funcs(a) & c.caller_funcs(b), "gateway_decode")


def _decode_wrappers(c):
    dec = gateway_decode(c)
    return [f for f in c.caller_funcs(dec) if c.size(f) <= 0x60]


@_cached
def gateway_decode_text(c):
    """decode_text(x8 = out, x0 = transport, x1 = ptr, x2 = len, x3 = a5, x4 = a6): gateway_decode
    on an uncompressed text frame. The small caller of gateway_decode that stores (ptr, len) as the
    frame slice (`stp x1, x2, [x29, #-0x10]`), as Windows' wrapper stores r8/r9. The other small
    caller takes a &Vec (`stp xzr, x1`). Same trailing arguments as gateway_on_message (gateway_poll
    passes the same time value in x3 and the same state pointer in x4 to both)."""
    out = [f for f in _decode_wrappers(c) if ("stp", "x1, x2, [x29, #-0x10]") in c.ops(f)]
    return _one(out, "gateway_decode_text")


@_cached
def _gateway_on_message(c):
    """on_message(x8 = out, x0 = transport, x1 = ptr, x2 = nbytes, x3 = a5, x4 = a6): the caller of
    gateway_decode that feeds the transport's inflater (`add x0, x0, #0x3xx` before its first call;
    +0x348 on 2.0.101652, as on Windows). The map's gateway_on_message comes from the anchor rules;
    this is the structural check of the same function."""
    out = set()
    for f in c.caller_funcs(gateway_decode(c)):
        if c.size(f) <= 0x60:
            continue
        for x in c.ins(f)[:24]:
            if x.mnemonic == "bl":
                break
            if x.mnemonic == "add" and re.match(r"^x0, x0, #0x3[0-9a-f]{2}$", x.op_str):
                out.add(f)
                break
    return _one(out, "gateway_on_message (structural)")


@_cached
def _gateway_ws(c):
    """{next, message_tag}: the gateway task's main tokio::select! poll and the tag of its websocket
    Message result. gateway_ws_next(x8 = out, x0 = &state, x1 = cx) is what Windows' gateway_ws_next
    is, with the same result layout: Pending = -2 at +0; branch k is tag B + k for k < K, the
    dataful branch any other tag; the Message branch's result is {kind at +8 (Binary 3), Vec<u8>
    {cap, ptr, len} at +0x10}. The call site in gateway_poll (the one caller of on_message) is the
    bl whose result is compared with -2 (`cmn xN, #2`) and then mapped and dispatched with `sub xA,
    xN, #B; mov wK, #K; cmp xN, #B - 1; csel; adrp/add table; adr; ldrh/ldrb; br`. B 0x17 with 7
    kinds up to 2.0.101966, 0x18 with 8 on 2.0.101989 (the item enum grew, as on Windows). The
    Message branch is the one case whose own code (up to its first b, br or ret) calls
    gateway_decode_text, as the Windows finder reads it: case 3 on both, so tag 26 and then 27.
    A 4-way select used only until the first message (HELLO) has no such case and is not this one."""
    on = _gateway_on_message(c)
    dt = gateway_decode_text(c)
    poll = _one(c.caller_funcs(on), "gateway_poll (structural)")
    ins = c.ins(poll)
    out = {}
    for k, x in enumerate(ins):
        if x.mnemonic != "bl" or not x.op_str.startswith("#"):
            continue
        cmp = next((y for y in ins[k + 1:k + 4] if y.mnemonic == "cmn" and y.op_str.endswith(", #2")), None)
        if cmp is None:
            continue
        reg = cmp.op_str.split(",")[0]
        body = ins[k + 1:k + 50]
        for j in range(len(body) - 3):
            a, b, d = body[j], body[j + 1], body[j + 2]
            if not (a.mnemonic == "sub" and re.match(rf"^x\d+, {reg}, #0x[0-9a-f]+$", a.op_str)
                    and b.mnemonic == "mov" and re.match(r"^w\d+, #\d+$", b.op_str) and d.mnemonic == "cmp"):
                continue
            base, kinds = _imm(a.op_str), _imm(b.op_str)
            if d.op_str != f"{reg}, #{base - 1:#x}" or not 0x10 <= base <= 0x40 or not 5 <= kinds <= 12:
                continue
            tail = body[j + 3:j + 14]
            table = adr = width = None
            for i, y in enumerate(tail[:-1]):
                if y.mnemonic == "adrp" and table is None and tail[i + 1].mnemonic == "add":
                    table = _imm(y.op_str) + _imm(tail[i + 1].op_str)
                elif y.mnemonic == "adr":
                    adr = _imm(y.op_str)
                elif y.mnemonic in ("ldrh", "ldrb") and width is None:
                    width = 2 if y.mnemonic == "ldrh" else 1
            if table is None or adr is None or width is None:
                continue
            o = c.img.rva_to_off(table)
            msg = []
            for case in range(kinds):
                e = int.from_bytes(bytes(c.img.data[o + width * case:o + width * (case + 1)]), "little")
                at = adr + 4 * e
                for y in c.img.disasm(at, at + 0x600):
                    if y.mnemonic == "bl" and y.op_str.startswith("#") and c.resolve(int(y.op_str[1:], 16)) == dt:
                        msg.append(case)
                        break
                    if y.mnemonic in ("b", "br", "ret"):
                        break
            out[c.resolve(int(x.op_str[1:], 16))] = (base, kinds, msg)
            break
    if len(out) != 1:
        raise M.MachOError(f"gateway_ws_next: expected 1 websocket select in gateway_poll, found {len(out)}")
    (f, (base, kinds, msg)), = out.items()
    if len(msg) != 1:
        raise M.MachOError(f"gateway_ws_next: expected 1 Message case (code reaching gateway_decode_text) of the "
                           f"{kinds} at tag - {base:#x}, found {msg}")
    if c.caller_funcs(f) != {poll}:
        raise M.MachOError(f"gateway_ws_next: {f:#x} has callers besides gateway_poll")
    return {"next": f, "message_tag": base + msg[0]}


def gateway_ws_next(c):
    """The gateway task's main tokio::select! poll (x8 = out, x0 = &state, x1 = cx): see _gateway_ws."""
    return _gateway_ws(c)["next"]


# RequestOpts layouts core/rest.cpp knows: size -> the offset rest_encode_body reads that only that
# layout has (as winarm64_symbols.OPTS_LAYOUTS). 2.0.101989 added a None at +0x210 and moved
# everything from there on by 0x18: the read at +0x258 (0x2a0 layout) became +0x270 (0x2b8).
REST_OPTS_LAYOUTS = {0x2A0: 0x258, 0x2B8: 0x270}
REST_OPTS_COMMON = (0x178, 0x1B0)     # raw body and multipart: the fields Cinder sets, read in both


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


def _rest_opts_size(c):
    """sizeof(RequestOpts) (field rest_opts_size; rest_mac.cpp builds one for Cinder's own requests),
    read twice, and both must agree:
      - the routes copy their RequestOpts just before calling rest_request (`mov w2, #size; bl
        memcpy` in the 0x80 bytes before the call; sizes 0x200..0x400): one size at every such site;
      - rest_encode_body (the function naming both "invalid Content-Type" and "application/json")
        reads the shared raw body and multipart fields and the one offset only that layout has
        (REST_OPTS_LAYOUTS).
    0x2a0 up to 2.0.101966, 0x2b8 on 2.0.101989."""
    import mac_symbols
    req = mac_symbols.rest_request(c.img)
    sizes = set()
    for site in c.sites(req):
        win = c.img.disasm(max(site - 0x80, 0), site)
        for k in range(len(win) - 1):
            x, y = win[k], win[k + 1]
            if x.mnemonic == "mov" and x.op_str.startswith("w2, #") and y.mnemonic == "bl" \
                    and 0x200 <= _imm(x.op_str) < 0x400:
                sizes.add(_imm(x.op_str))
    if len(sizes) != 1:
        raise M.MachOError(f"rest_opts_size: callers of rest_request copy RequestOpts of sizes {sorted(map(hex, sizes))}")
    size = sizes.pop()
    enc = _one(c.funcs_ref("invalid Content-Type") & c.funcs_ref("application/json"), "rest_encode_body")
    reads = _opts_reads(c.ins(enc))
    if not all(o in reads for o in REST_OPTS_COMMON):
        raise M.MachOError("rest_opts_size: rest_encode_body does not read the raw body and multipart fields")
    hits = [n for n, off in REST_OPTS_LAYOUTS.items() if off in reads]
    if hits != [size]:
        raise M.MachOError(f"rest_opts_size: routes copy {size:#x} bytes, rest_encode_body reads the layouts {[hex(h) for h in hits]}")
    return size


@_cached
def _ws_buffer_frames(c):
    """tungstenite WebSocketContext::buffer_frame(x8 = out, x0 = &mut self, x1 = stream, x2 = &Frame),
    both copies, as on Windows: FrameCodec::buffer_frame is the only function referencing "Bug:
    can't write to vector"; each copy has exactly one caller, the WebSocketContext method, which
    tests self+0xf8 first (`ldrb w8, [x0, #0xf8]`, Windows `cmp byte [rdx+0xf8], 1`). The Frame's
    payload is bytes::Bytes {vtable, ptr, len, data} at +0, still unmasked."""
    codecs = sorted(c.funcs_ref("Bug: can't write to vector"))
    if len(codecs) != 2:
        raise M.MachOError(f"ws_buffer_frame: expected 2 FrameCodec::buffer_frame copies, found {len(codecs)}")
    out = []
    for cd in codecs:
        f = _one(c.caller_funcs(cd), f"ws_buffer_frame (caller of {cd:#x})")
        if ("ldrb", "w8, [x0, #0xf8]") not in c.ops(f)[:16]:
            raise M.MachOError(f"ws_buffer_frame: {f:#x} does not test self+0xf8")
        out.append(f)
    return sorted(out)


def ws_buffer_frame_a(c):
    return _ws_buffer_frames(c)[0]


def ws_buffer_frame_b(c):
    return _ws_buffer_frames(c)[1]


# ============================================================================ above the message text (message_top_mac.cpp)
# The port of ui/message_top.cpp (docs/ui-inject-research.md section 11): msg_text_build, the node
# API calls of the reaction bar (new_node, keyed_element, add_cached) and the message id in
# MessageContentProps.

def _font_pair(c, f):
    """`mov xN, #0x41800000; movk xN, #0x41b0, lsl #48`: the text sizes 16.0 and 22.0 as one
    64-bit immediate (Windows: one x86 immediate 0x41b0000041800000)."""
    ins = c.ins(f)
    for k, x in enumerate(ins[:-1]):
        m = re.match(r"^(x\d+), #0x41800000$", x.op_str)
        if x.mnemonic == "mov" and m and ins[k + 1].mnemonic == "movk" \
                and ins[k + 1].op_str == f"{m.group(1)}, #0x41b0, lsl #48":
            return True
    return False


@_cached
def msg_text_build(c):
    """node fn(x0 = parent node, x1 = &env) -> x0 node: adds the message text (and what follows
    it) to the content column under the header. Anchor (as on Windows): the one callee of the
    function referencing "age-verification-retry" that holds the font sizes 16.0/22.0 as one
    immediate (_font_pair). Its body reads env (`ldr x8, [x1]` flag, then a copy of env+8.. whose
    first word is the MessageContentProps pointer)."""
    av = _one(c.funcs_ref("age-verification-retry"), "age-verification-retry function")
    hits = set()
    for t in set(c.calls(av)):
        try:
            if c.size(t) == 4:
                t = c.resolve(t)
            if c.size(t) < 0x4000 and _font_pair(c, t):
                hits.add(t)
        except M.MachOError:
            pass
    return _one(hits, "msg_text_build")


def _content_props_message_id(c):
    """The message id's offset in MessageContentProps, read in msg_text_build: env is copied to
    the stack (`ldur q0, [xE, #8]; ...; stp q0, q1, [sp]` with xE = x1), props is the first word
    of the copy (`ldp xP, xQ, [sp]`), and the id is the one `ldr x1, [xP, #K]` (passed on to the
    markdown builder; 0x1f8, as on Windows)."""
    f = msg_text_build(c)
    ins = c.ins(f)
    env = {m.group(1) for x in ins[:12] if x.mnemonic == "mov" for m in [re.match(r"^(x\d+), x1$", x.op_str)] if m}
    if not any(x.mnemonic == "ldur" and re.match(rf"^q0, \[({'|'.join(env) or 'x1'}), #8\]$", x.op_str) for x in ins[:24]):
        raise M.MachOError("content_props_message_id: env+8 is not copied")
    props = {m.group(1) for x in ins[:40] if x.mnemonic == "ldp" for m in [re.match(r"^(x\d+), x\d+, \[sp\]$", x.op_str)] if m}
    if len(props) != 1:
        raise M.MachOError(f"content_props_message_id: props register {props}")
    p = props.pop()
    ks = {int(m.group(1), 16) for x in ins if x.mnemonic == "ldr"
          for m in [re.match(rf"^x1, \[{p}, #(0x[0-9a-f]+)\]$", x.op_str)] if m}
    return _one(ks, "content_props_message_id")


@_cached
def _reaction_bar(c):
    """The reaction bar's builder: the one function referencing the format template piece
    "reaction-bar-" (a length byte 13 followed by the text: the reference is to the length byte)."""
    hits = set()
    for a in c.img.strings("reaction-bar-"):
        if c.img.data[c.img.rva_to_off(a) - 1] != 13:
            continue
        for site in c.img.refs(a - 1):
            try:
                hits.add(c.img.func_of(site)[0])
            except M.MachOError:
                pass
    return _one(hits, "reaction bar")


@_cached
def _node_api(c):
    """(new_node, keyed wrapper, keyed_element, add_cached) from the reaction bar, which makes its
    gpui element a node child:
        node = new_node(); box = rust_alloc(8, 8); *box = node; block = {5, box}
        wrapper(x8 = &out, x0 = &key String, x1 = &env, x2 = &block)
        add_cached(x0 = node, x1 = &out) -> node
    new_node: the call whose result (`mov xR, x0`) is stored into the box (`str xR, [x0]` right
    after the rust_alloc call); the wrapper: the first call after `mov w8, #5`; add_cached: the
    call after it, which must store the child tag 0xa (`mov wN, #0xa`). keyed_element: the
    wrapper's call that takes its closure vtable in x2 (adrp/add x2) and the out pointer in x8
    (`keyed_element(x8 = out, x0 = &key, x1 = RcBox, x2 = vtable, x3 = &block)`); new_node must
    allocate its 0x110-byte Rc (`mov w0, #0x110`)."""
    f = _reaction_bar(c)
    ra = rust_alloc(c)
    ins = c.ins(f)
    tgt = lambda x: c.resolve(int(x.op_str[1:], 16)) if x.mnemonic == "bl" and x.op_str.startswith("#") else None
    for k, x in enumerate(ins):
        if tgt(x) != ra:
            continue
        st = next((y for y in ins[k + 1:k + 4] if y.mnemonic == "str" and y.op_str.endswith(", [x0]")), None)
        if not st:
            continue
        r = st.op_str.split(",")[0]
        nn = None
        for j in range(k - 1, max(k - 12, 0), -1):
            if ins[j].mnemonic == "mov" and ins[j].op_str == f"{r}, x0" and tgt(ins[j - 1]):
                nn = c.resolve(tgt(ins[j - 1]))
                break
        five = next((j for j in range(k, min(k + 10, len(ins))) if ins[j].op_str == "w8, #5"), None)
        if nn is None or five is None:
            continue
        after = [tgt(y) for y in ins[five:five + 30] if tgt(y)]
        if len(after) < 2:
            continue
        wrap, add = after[0], after[1]
        if ("mov", "w0, #0x110") not in c.ops(nn):
            raise M.MachOError(f"node api: new_node {nn:#x} does not allocate 0x110 bytes")
        if not any(m == "mov" and re.match(r"^w\d+, #0xa$", o) for m, o in c.ops(add)):
            raise M.MachOError(f"node api: add_cached {add:#x} stores no tag 0xa")
        wi = c.ins(wrap)
        keyed = set()
        for j, y in enumerate(wi):
            t = tgt(y)
            if t and any(z.op_str.startswith("x2, x2, #") for z in wi[max(j - 8, 0):j]) \
                    and any(z.mnemonic == "mov" and z.op_str.startswith("x8, ") for z in wi[max(j - 8, 0):j]):
                keyed.add(t)
        return nn, wrap, _one(keyed, "ui_node_keyed_element"), add
    raise M.MachOError("node api: no boxed node in the reaction bar")


def ui_node_new_node(c):
    return _node_api(c)[0]


def ui_node_keyed_element(c):
    return _node_api(c)[2]


def ui_node_add_cached(c):
    return _node_api(c)[3]


# ============================================================================ map

SYMBOLS = [
    # settings (settings_entry.cpp)
    "settings_sidebar", "settings_category_table", "settings_page_vec", "settings_page_icons",
    "settings_page_title", "settings_page_visible", "settings_category_header", "settings_set_page",
    "settings_page_changed", "settings_page_dispatch", "settings_page_dispatch_table",
    "settings_page_dispatch_base",
    # native pages (native_page.cpp)
    "ui_div", "ui_flex", "ui_flex_col", "ui_gap", "ui_spacing", "ui_style_mut", "ui_items_center",
    "ui_child_div", "ui_child_str", "ui_child_any", "ui_child_button", "ui_child_text_input",
    "ui_child_switch", "ui_div_into_any", "ui_select_into_any", "ui_deferred_into_any",
    "ui_switch_new", "ui_switch_inner_label", "ui_switch_inner_description", "ui_switch_row",
    "ui_button_new", "ui_select_new", "ui_select_label", "ui_select_option_new", "ui_select_options",
    "ui_select_value", "ui_field_state_new", "ui_field_state_text", "ui_text_input_new",
    "ui_text_input_placeholder", "ui_entity_map_get", "ui_update_entity", "ui_field_set_value_call",
    "ui_field_set_value_vtable", "rust_alloc", "ui_app_notify",
    # plugin element sites (platform/mac/ui_inject_mac.cpp)
    "ui_site_settings_footer",
    # text paint (vpcore.cpp, messageLogger/render.cpp)
    "text_paint", "wrapped_line_paint", "shaped_line_paint", "shaped_line_paint_runs",
    "rich_text_glyph_runs", "icon_names",
    # message context menu (context_menu.cpp)
    "message_menu_item", "message_menu_collect",
    # toasts (platform/mac/toast_mac.cpp)
    "toast_show", "theme_current", "smolstr_new",
    # notices (platform/mac/notice_mac.cpp)
    "shown_notice_clear", "shown_notice_get", "shown_notice_set", "shown_notice_render_ret",
    "message_notice_new", "shown_notice_dismiss",
    # frames (platform/mac/frame_mac.mm)
    "window_request_frame",
    # inline decorations (decor_mac.cpp)
    "header_time_build", "header_author_name", "paint_svg", "member_row_a", "member_row_b", "member_row_c",
    # name colours (colors_mac.cpp)
    "voice_user_row", "voice_name_leaf", "role_text_color",
    # message rows (ui_inject_mac.cpp)
    "click_row_render",
    # chat bar buttons and plugin element clicks (ui_inject_mac.cpp)
    "ui_site_chatbar_gift", "ui_site_chatbar_gif", "ui_site_chatbar_sticker", "ui_site_chatbar_emoji",
    "ui_site_chatbar_apps", "ui_site_chatbar_send", "click_hitbox_is_hovered",
    # gateway: outgoing frames and event injection (gateway_mac.cpp)
    "gateway_decode", "gateway_decode_text", "gateway_ws_next", "ws_buffer_frame_a", "ws_buffer_frame_b",
    # above the message text (message_top_mac.cpp)
    "msg_text_build", "ui_node_new_node", "ui_node_keyed_element", "ui_node_add_cached",
]

# Windows symbols with no mac counterpart, and why (see docs/mac-ui-abi.md).
NOT_ON_MAC = {
    "ui_gpui_wndproc": "Win32 window procedure; gpui's mac platform layer has no WndProc",
    "ui_alloc_or_oom": "no alloc(align, size)-or-abort wrapper found; rust_alloc(size, align) is mapped instead",
    "ui_switch_label": "inlined into callers (as on Windows 2.0.101652); use ui_switch_inner_label",
    "ui_switch_description": "inlined into callers; use ui_switch_inner_description",
    "message_menu_next": "no Iterator::next over the menu pairs (inlined, as on Windows 2.0.101652)",
}


def build(img, problems=None, progress=None):
    """{name: rva} for every symbol in SYMBOLS that was found. Failures are appended to `problems`
    (a list) when given, otherwise dropped. progress(done, total, name), if given, is called before
    each symbol is looked up."""
    c = img.__dict__.setdefault("_ui_ctx", None) or _Ctx(img)
    img._ui_ctx = c
    out = {}
    for i, name in enumerate(SYMBOLS):
        if progress:   # outside the try: a broken callback must not read as missing symbols
            progress(i, len(SYMBOLS), name)
        try:
            out[name] = int(globals()[name](c))
        except (M.MachOError, ImportError, AttributeError, KeyError, IndexError, ValueError, TypeError) as e:
            if problems is not None:
                problems.append(f"{name}: {e}")
    return out


def _native_fields(c):
    """The widget layout native_page.cpp builds pages with, under the names Windows and Linux use:
    ui_style_box (_style_box; Div::flex and flex_col must load the same box), ui_switch_size/inner/
    slot (_switch), ui_button_size/slot, ui_select_size/slot (the into_any naming the type, and
    _rc_slot), ui_select_option_size (Select::options). All or nothing: a missing one turns the
    pages off in the runtime anyway. ui_text_input_size is read on its own (fields()): without it
    only the text fields are off."""
    ui_flex(c), ui_flex_col(c)
    sw, sel = _switch(c), _select(c)
    btn = _button_size(c)
    return {
        "ui_style_box": _style_box(c)[1],
        "ui_switch_size": sw["size"], "ui_switch_inner": sw["inner"], "ui_switch_slot": sw["slot"],
        "ui_button_size": btn, "ui_button_slot": _rc_slot(c, btn, "ui_button on_click"),
        "ui_select_size": sel["size"], "ui_select_slot": _rc_slot(c, sel["size"], "ui_select on_change"),
        "ui_select_option_size": sel["option_size"],
    }


def _style_checked(c):
    """_style_layout, checked against the Div setters found by their own stores: Div::flex writes
    display (+0x277), flex_col flex_direction (+0x278), items_center align_items (+0x279, Center
    4) and gap the gap (+0x1b8), each through the style box. The layout read from StyleRefinement's
    Debug impl must name those offsets for those fields, else none of it is used."""
    lay = _style_layout(c)
    for f in (ui_flex, ui_flex_col, ui_items_center, ui_gap):
        f(c)
    want = {"display": 0x277, "flex_direction": 0x278, "align_items": 0x279, "gap": 0x1B8}
    bad = {k: lay.get(k) for k, v in want.items() if lay.get(k) != v}
    if bad:
        raise M.MachOError(f"StyleRefinement Debug layout disagrees with the Div setters: {bad}")
    return lay


# Fields a map carries, besides the style_* ones (on when _style_checked passes). fields(img,
# all_fields=True) also returns the others, read by finders that are not yet checked on current
# builds (2.0.101989 on): they stay out of maps until they are.
FIELDS_ON = {
    "settings_page_off", "settings_prev_off",
    "ui_style_box", "ui_element_id", "ui_switch_size", "ui_switch_inner", "ui_switch_slot",
    "ui_button_size", "ui_button_slot", "ui_select_size", "ui_select_slot", "ui_select_option_size",
    "ui_text_input_size", "ui_button_variant", "ui_button_scale", "ui_button_icon",
    "rest_opts_size", "ws_message_tag",
}


def fields(img, all_fields=False, problems=None):
    """Struct offsets read out of the code: {settings_page_off, settings_prev_off, the widget layout
    (_native_fields), ui_element_id (_element_id), rest_opts_size, ws_message_tag (_gateway_ws),
    ui_button_variant/scale/icon (_button_style),
    menu_ctx_message, footer_text_size, footer_text_colour, request_frame_force, row_message_id,
    listeners_mouse_down, app_propagate, listeners_mouse_move, style_* (StyleRefinement offsets,
    _style_layout, on when _style_checked passes), content_props_message_id}. Only FIELDS_ON and
    the checked style_* are returned unless all_fields; the others are named in problems (a list,
    when given). menu_ctx_message is left out (and
    context_menu.cpp stays off) when its locator fails."""
    c = img.__dict__.get("_ui_ctx") or _Ctx(img)
    img._ui_ctx = c
    _, _, page, prev = _page_change(c)
    out = {"settings_page_off": page, "settings_prev_off": prev}
    try:   # a failure here must not drop the other fields
        out.update(_native_fields(c))
    except (M.MachOError, KeyError, IndexError, ValueError, TypeError, AttributeError) as e:
        if problems is not None:
            problems.append(f"native page fields: {e}")
    try:
        out["ui_text_input_size"] = _text_input_size(c)
    except M.MachOError as e:
        if problems is not None:
            problems.append(f"field ui_text_input_size: {e}")
    try:
        out["ui_element_id"] = _element_id(c)
    except M.MachOError as e:
        if problems is not None:
            problems.append(f"field ui_element_id: {e}")
    try:
        out["rest_opts_size"] = _rest_opts_size(c)
    except (M.MachOError, ImportError) as e:
        if problems is not None:
            problems.append(f"field rest_opts_size: {e}")
    try:
        out["ws_message_tag"] = _gateway_ws(c)["message_tag"]
    except M.MachOError as e:
        if problems is not None:
            problems.append(f"field ws_message_tag: {e}")
    try:
        out["menu_ctx_message"] = _menu_ctx_message(c)
    except M.MachOError:
        pass
    try:
        out["footer_text_size"], out["footer_text_colour"] = _footer_text(c)
    except M.MachOError:
        pass
    try:
        out["request_frame_force"] = _request_frame_force(c)
    except M.MachOError:
        pass
    try:
        out["row_message_id"] = _row_message_id(c)
    except M.MachOError:
        pass
    try:
        out["content_props_message_id"] = _content_props_message_id(c)
    except M.MachOError:
        pass
    on = set(FIELDS_ON)
    try:
        for k, v in _style_checked(c).items():
            out["interactivity_element_id" if k == "element_id" else "style_" + k] = v
            on.add("style_" + k)
    except M.MachOError as e:
        if problems is not None:
            problems.append(f"style fields: {e}")
        try:
            for k, v in _style_layout(c).items():
                out["interactivity_element_id" if k == "element_id" else "style_" + k] = v
        except M.MachOError:
            pass
    try:   # optional: text buttons without them; a failure here must not drop the other fields
        out.update(_button_style(c))
    except (M.MachOError, KeyError, IndexError, ValueError, TypeError, AttributeError):
        pass
    try:
        out["listeners_mouse_down"], out["app_propagate"], move = _listener_fields(c)
        if move is not None:
            out["listeners_mouse_move"] = move
    except M.MachOError:
        pass
    if all_fields:
        return out
    off = sorted(k for k in out if k not in on)
    if off and problems is not None:
        problems.append(f"fields off until checked on current builds: {', '.join(off)}")
    return {k: v for k, v in out.items() if k in on}


def build_map(app, progress=None):
    """For launcher/cinder_mac.py: ({"symbols": {name: rva}, "fields": {...}}, problems) for a
    Discord.app bundle (or the binary itself). Never raises on a missing symbol: those go to problems.
    progress: as for build()."""
    path = os.path.join(app, "Contents", "MacOS", "Discord") if os.path.isdir(app) else app
    img = M.MachOImage(path)
    problems = []
    syms = build(img, problems, progress)
    try:
        flds = fields(img, problems=problems)
    except (M.MachOError, ImportError, AttributeError, KeyError, IndexError, ValueError, TypeError) as e:
        flds = {}
        problems.append(f"fields: {e}")
    if "menu_ctx_message" not in flds:
        problems.append("field menu_ctx_message: not found (plugin message menu items stay off)")
    return {"symbols": syms, "fields": flds}, problems


def main():
    if len(sys.argv) != 2:
        sys.exit("usage: python3 -I mac_ui_symbols.py /path/to/Discord.app")
    app = sys.argv[1]
    path = os.path.join(app, "Contents", "MacOS", "Discord") if os.path.isdir(app) else app
    img = M.MachOImage(path)
    problems = []
    found = build(img, problems)
    for name in SYMBOLS:
        print(f"  {name:32s} {found[name]:#x}" if name in found else f"  {name:32s} MISSING")
    try:
        on = fields(img, problems=problems)
        for k, v in fields(img, all_fields=True).items():
            print(f"  field {k:26s} {v:#x}" + ("" if k in on else "   (off)"))
    except M.MachOError as e:
        problems.append(f"fields: {e}")
    print(f"{len(found)} of {len(SYMBOLS)} found")
    for p in problems:
        print("  missing:", p)
    for k, why in NOT_ON_MAC.items():
        print(f"  n/a: {k}: {why}")


if __name__ == "__main__":
    main()
