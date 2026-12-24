"""Symbol map (vp-symbols.json) for Phoenix on macOS (arm64 Mach-O).

The Windows map comes from phxpatch's PE locators. Here the same names are found in the Mach-O
binary: the shared anchor rules (native_anchors.ANCHORS: strings and Rust source paths a function
references) plus arm64 versions of the hand-written locators. The runtime reads the map the same
way on both systems: {"version", "symbols": {name: {"rva", "head"}}, "fields"}, rva relative to
the __TEXT segment (the image's load address), head = the first 16 bytes at that address.

    python3 -I mac_symbols.py /path/to/Discord.app out.json
"""
import json
import os
import plistlib
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import macho as M  # noqa: E402

HEAD = 16
MAX_FANOUT = 400   # a reference shared by more functions than this tells nothing


class Finder:
    def __init__(self, img):
        self.img = img
        self.cache = {}

    def by_ref(self, key):
        """Functions referencing an anchor: 'S:<string>' or 'L:<rust source path>'."""
        if key in self.cache:
            return self.cache[key]
        out = set()
        if key.startswith("S:"):
            for at in self.img.strings(key[2:])[:64]:
                for site in self.img.refs(at):
                    try:
                        out.add(self.img.func_of(site)[0])
                    except M.MachOError:
                        pass
        else:
            out = M.location_funcs_any(self.img, key[2:].replace("\\", "/"))
        self.cache[key] = out
        return out

    def anchor(self, rules):
        """The one function every rule of a symbol agrees on, or None."""
        answers = set()
        for rule in rules:
            refs, need = (rule["refs"], rule["need"]) if isinstance(rule, dict) else rule
            score = {}
            for r in refs:
                fs = self.by_ref(r)
                if not fs or len(fs) > MAX_FANOUT:
                    continue
                for f in fs:
                    score[f] = score.get(f, 0) + 1
            top = sorted(score.items(), key=lambda kv: -kv[1])[:2]
            if not top:
                continue
            best, second = top[0], (top[1][1] if len(top) > 1 else 0)
            if best[1] >= need and best[1] > second:
                answers.add(best[0])
        return answers.pop() if len(answers) == 1 else None


# phxpatch._EMOJI_FAVORITE and _EMOJI_COPY (a Mac's own files don't have phxpatch; a test compares them)
EMOJI_FAVORITE = ("Favorite Emoji", "Unfavorite Emoji", "FAVORITE_EMOJI", "UNFAVORITE_EMOJI")
EMOJI_COPY = ("Copy Emoji ID", "Copy Emoji Image Link", "COPY_ID_EMOJI", "COPY_EMOJI_IMAGE_LINK")


def check_emoji_menu_build(finder, rva):
    """menu_emoji_build only when one function builds that menu, as phxpatch._emoji_build has it: 2.0.101989 has
    the old builder and a new one, and the anchor rule fits the old one. A function that nothing seems to call
    counts too: then the symbol is missing, which is better than wrong."""
    def funcs(texts):
        got = {}
        for t in texts:
            for f in finder.by_ref("S:" + t):
                got[f] = got.get(f, 0) + 1
        return {f for f, n in got.items() if n >= 2}
    both = sorted(funcs(EMOJI_FAVORITE) & funcs(EMOJI_COPY))
    if both != [rva]:
        raise M.MachOError(f"the emoji menu is built by {len(both)} functions ({', '.join(map(hex, both)) or 'none'}), "
                           f"its rule fits {rva:#x}: which one the picker uses is not known")


CHECKS = {"menu_emoji_build": check_emoji_menu_build}      # {anchor symbol: a check that refuses it}


def gateway_parsers(img):
    """(peek, parse_a, parse_b). peek: the one function referencing '"READY"' (gateway
    compression.rs); the parsers are its two callers, fn(ptr, len) -> out in x8 on arm64."""
    fns = {img.func_of(site) for s in img.strings('"READY"') for site in img.refs(s)}
    if len(fns) != 1:
        raise M.MachOError(f"gateway_peek: {len(fns)} functions reference '\"READY\"'")
    peek = fns.pop()[0]
    callers = sorted({img.func_of(c)[0] for c in img.callers(peek, "bl")})
    if len(callers) != 2:
        raise M.MachOError(f"gateway_parse: expected 2 callers of gateway_peek, found {len(callers)}")
    return peek, callers[0], callers[1]


def crash_gate_branches(img):
    """The crash-report gate's DSN-is-None checks (cmn xN, #1; b.eq) into its "no DSN in this
    build" block, one per path through the CRASH_REPORTS variable. Cinder
    makes it unconditional at startup: status Disabled, so no crash report (with Cinder's dylib
    in its module list) ever leaves the machine. The macOS counterpart of phxpatch's
    crash-reports-off patch."""
    sites = [site for s in img.strings("no DSN in this build") for site in img.refs(s)]
    if len(sites) != 1:
        raise M.MachOError(f"crash_reports_gate_branch: {len(sites)} references to 'no DSN in this build'")
    site = sites[0]
    start, end = img.func_of(site)
    ins = img.disasm(start, end)
    hits = []
    for i, y in enumerate(ins):
        if y.mnemonic == "b.eq" and y.op_str.startswith("#") and i > 0:
            to = int(y.op_str[1:], 16)
            prev = ins[i - 1]
            if to <= site < to + 0x40 and y.address < to and prev.mnemonic == "cmn" and prev.op_str.endswith("#1"):
                hits.append(y.address)
    if not 1 <= len(hits) <= 4:
        raise M.MachOError(f"crash_reports_gate_branch: {len(hits)} DSN checks into the no-DSN block")
    return hits


# ---------------------------------------------------------------- REST (http.cpp / rest.cpp)
# The arm64 counterparts of phxpatch's _rest_future, sym_rest_request, _tokio,
# sym_tokio_try_current, sym_rust_dealloc and sym_bytes_static_clone. See
# docs/http-hooks-research.md; the macOS ABI notes are in platform/mac/http_mac.cpp.

def _one(hits, what):
    hits = set(hits)
    if len(hits) != 1:
        raise M.MachOError(f"{what}: expected 1, found {len(hits)} {sorted(hex(h) for h in hits)[:6]}")
    return hits.pop()


def _funcs_ref(img, text):
    out = set()
    for at in img.strings(text):
        for site in img.refs(at):
            try:
                out.add(img.func_of(site)[0])
            except M.MachOError:
                pass
    return out


def _callers(img, target, kinds=("bl", "b")):
    """Functions with a direct call (or tail branch) to target, other than target itself."""
    out = set()
    for kind in kinds:
        for site in img.callers(target, kind):
            try:
                f = img.func_of(site)[0]
            except M.MachOError:
                continue
            if f != target:
                out.add(f)
    return out


def _callers_upto(img, func, goal, depth):
    frontier, seen = {func}, {func}
    for _ in range(depth):
        frontier = set().union(*(_callers(img, f, ("bl",)) for f in frontier)) - seen
        hit = frontier & goal
        if hit:
            return hit
        seen |= frontier
    return set()


def _ins(img, f):
    return img.disasm(*img.func_of(f))


def _size(img, f):
    b, e = img.func_of(f)
    return e - b


def _imm(op):
    """The #immediate at the end of an operand string, or None."""
    if "#" not in op:
        return None
    try:
        return int(op.rsplit("#", 1)[1].split()[0].rstrip("]!"), 0)
    except ValueError:
        return None


def _branch_targets(ins):
    return {int(x.op_str[1:], 16) for x in ins if x.mnemonic in ("b", "bl") and x.op_str.startswith("#")}


_RF = {}


def rest_future(img):
    """libdiscord http client.rs: the boxed request future's vtable {drop, size, align, poll}.
    The REST executor ("rest gate: waiting out the route's pause") is reached from the future's
    poll through a few levels of direct calls; of the functions on the way, the poll is the one
    that handles "captcha: retry answered". Its vtable is the one __DATA_CONST slot holding it
    after {drop, size 0x1000..0x10000, align 8/16}."""
    if img in _RF:
        return _RF[img]
    exe = _one(_funcs_ref(img, "rest gate: waiting out the route's pause"), "rest executor")
    captcha = _funcs_ref(img, "captcha: retry answered")
    poll = _one(_callers_upto(img, exe, captcha, 3), "rest future poll")
    hits = []
    for sec_rva, q in img.qwords():
        for i in np.nonzero(q == np.uint64(poll))[0]:
            i = int(i)
            if i >= 3 and 0x1000 <= int(q[i - 2]) <= 0x10000 and int(q[i - 1]) in (8, 16):
                hits.append((sec_rva + (i - 3) * 8, int(q[i - 3]), int(q[i - 2]), int(q[i - 1])))
    if len(hits) != 1:
        raise M.MachOError(f"rest future vtable: expected 1, found {len(hits)}")
    vt, drop, size, align = hits[0]
    _RF[img] = {"poll": poll, "drop": drop, "vtable": vt, "size": size, "align": align}
    return _RF[img]


def rest_request(img):
    """rest_request(&Client, &Method, path ptr, path len, Option<&Value>, &RequestOpts) ->
    Pin<Box<dyn Future>> in x0:x1. Many route polls reference the future's vtable (they inline
    the boxing), so: the boxer is the small referrer that allocates exactly {size, align}
    (mov w0, #size; mov w1, #align); rest_request is its one small caller that writes the
    generator state byte (mov wN, #size-8 ... strb wzr, [xM, xN]) and calls it."""
    fut = rest_future(img)
    size, align, state = fut["size"], fut["align"], fut["size"] - 8
    boxers = set()
    for site in img.refs(fut["vtable"]):
        try:
            b, e = img.func_of(site)
        except M.MachOError:
            continue
        if e - b > 0x100:
            continue
        ops = [(x.mnemonic, x.op_str) for x in img.disasm(b, e)]
        if ("mov", f"w0, #{size:#x}") in ops and ("mov", f"w1, #{align}") in ops:
            boxers.add(b)
    boxer = _one(boxers, "rest future boxer")
    hits = set()
    for req in _callers(img, boxer):
        b, e = img.func_of(req)
        if e - b > 0x80:
            continue
        ins = img.disasm(b, e)
        regs = {x.op_str.split(",")[0] for x in ins if x.mnemonic == "mov" and x.op_str.endswith(f"#{state:#x}")}
        regs |= {"x" + r[1:] for r in regs}
        if any(x.mnemonic == "strb" and x.op_str.startswith("wzr, [") and x.op_str.rstrip("]").split(", ")[-1] in regs
               for x in ins):
            hits.add(b)
    return _one(hits, "rest_request")


def _is_tlv_call(ins, k):
    """adrp x0, D; add x0, x0, #lo; ldr x8, [x0]; blr x8 starting at ins[k]: a thread-local
    variable access through its descriptor D. Returns D or None."""
    if k + 3 >= len(ins):
        return None
    a, b, c, d = ins[k:k + 4]
    if a.mnemonic == "adrp" and a.op_str.startswith("x0, #") and b.mnemonic == "add" and b.op_str.startswith("x0, x0, #") \
            and c.mnemonic == "ldr" and c.op_str == "x8, [x0]" and d.mnemonic == "blr" and d.op_str == "x8":
        return int(a.op_str.split("#")[1], 16) + _imm(b.op_str)   # disasm addresses are RVAs
    return None


_TK = {}


def tokio(img):
    """tokio's set_current ("reached max `enter` depth"); try_set_current, its caller that keeps
    x8 (sret) and starts with the CONTEXT thread-local access; Handle::enter, the small caller of
    try_set_current that passes x0 through untouched; try_current, the small CONTEXT reader that
    writes Err as {2, kind} through x8."""
    if img in _TK:
        return _TK[img]
    sc = _one(_funcs_ref(img, "reached max `enter` depth"), "tokio set_current")
    tsc, tlv = [], None
    for c in _callers(img, sc):
        ins = _ins(img, c)[:16]
        keeps_x8 = any(x.mnemonic == "mov" and x.op_str.endswith(", x8") for x in ins)
        d = next((d for k in range(len(ins)) if (d := _is_tlv_call(ins, k)) is not None), None)
        if keeps_x8 and d is not None:
            tsc.append((c, d))
    if len(tsc) != 1:
        raise M.MachOError(f"tokio try_set_current: expected 1, found {len(tsc)}")
    tsc, tlv = tsc[0]
    enter = set()
    for c in _callers(img, tsc):
        if _size(img, c) > 0x80:
            continue
        ins = _ins(img, c)
        call = next((k for k, x in enumerate(ins) if x.mnemonic == "bl" and x.op_str == f"#{tsc:#x}"), None)
        if call is None:
            continue
        writes_x0 = any(x.op_str.split(",")[0] in ("x0", "w0") and not x.mnemonic.startswith("st") for x in ins[:call])
        keeps_x8 = any(x.mnemonic == "mov" and x.op_str.endswith(", x8") for x in ins[:call])
        if not writes_x0 and keeps_x8:
            enter.add(c)
    enter = _one(enter, "tokio Handle::enter")
    cur = set()
    for site in img.refs(tlv):
        try:
            b, e = img.func_of(site)
        except M.MachOError:
            continue
        if e - b > 0x180 or b in (tsc, sc):
            continue
        ins = img.disasm(b, e)
        out = {x.op_str.split(",")[0] for x in ins if x.mnemonic == "mov" and x.op_str.endswith(", x8")}
        ok = False
        for k, x in enumerate(ins[:-1]):
            # mov wK, #2 ; str xK, [xOut]   and   strb wzr, [xOut, #8]
            if x.mnemonic == "mov" and x.op_str.endswith(", #2"):
                reg = "x" + x.op_str.split(",")[0][1:]
                for y in ins[k + 1:k + 3]:
                    if y.mnemonic == "str" and y.op_str.startswith(reg + ", [") and y.op_str[len(reg) + 3:].rstrip("]") in out:
                        ok = True
        if ok and any(x.mnemonic == "strb" and x.op_str in {f"wzr, [{o}, #8]" for o in out} for x in ins) \
                and sc not in _branch_targets(ins):
            cur.add(b)
    _TK[img] = {"set_current": sc, "try_set_current": tsc, "enter": enter, "tlv": tlv,
                "try_current": _one(cur, "tokio Handle::try_current")}
    return _TK[img]


def rust_dealloc(img):
    """__rust_dealloc(ptr, size, align): the callee of the Box<dyn> drop idiom
    `ldr x1, [vt, #8]; cbz x1; ldr x2, [vt, #0x10]; (mov x0, p;) bl X` in rest_request's callers.
    Cross-checked: rest_future_drop branches to it too (freeing an owned extension Method)."""
    from collections import Counter
    seen = Counter()
    for f in _callers(img, rest_request(img)):
        ins = _ins(img, f)
        for k in range(len(ins) - 3):
            a = ins[k]
            if a.mnemonic != "ldr" or not a.op_str.startswith("x1, [x") or not a.op_str.endswith(", #8]"):
                continue
            vt = a.op_str[5:].split(",")[0]
            if ins[k + 1].mnemonic != "cbz" or not ins[k + 1].op_str.startswith("x1, "):
                continue
            if ins[k + 2].mnemonic != "ldr" or ins[k + 2].op_str != f"x2, [{vt}, #0x10]":
                continue
            for y in ins[k + 3:k + 5]:
                if y.mnemonic == "bl" and y.op_str.startswith("#"):
                    seen[int(y.op_str[1:], 16)] += 1
                    break
                if not (y.mnemonic == "mov" and y.op_str.startswith("x0, ")):
                    break
    if not seen:
        raise M.MachOError("__rust_dealloc: drop idiom not found")
    (top, n), *rest = seen.most_common(2) + [(None, 0)]
    if n < 3 or (rest and rest[0][1] * 2 >= n):
        raise M.MachOError(f"__rust_dealloc: no clear winner {[(hex(a), c) for a, c in seen.most_common(3)]}")
    if top not in _branch_targets(_ins(img, rest_future(img)["drop"])):
        raise M.MachOError(f"__rust_dealloc: {top:#x} is not called by rest_future_drop")
    return top


def bytes_static_clone(img):
    """bytes::Bytes STATIC_VTABLE.clone (static_clone(data, ptr, len) -> Bytes in x8):
    `stp x2, xzr, [x8, #0x10]; adrp/add x9, STATIC_VTABLE; stp x9, x1, [x8]; ret`. Found as the
    tiny function that is slot 0 of a 5-entry vtable it references itself and that writes a null
    `data` field. The runtime reads STATIC_VTABLE from its adrp/add."""
    t0, t1 = img.text_rva, img.text_rva + len(img.text) * 4
    img.refs(0)
    T, S = img._refs
    sec = img.secs["__DATA_CONST,__const"][0]
    hits = set()
    for sec_rva, q in img.qwords():
        if sec_rva != sec:
            continue
        intext = (q >= np.uint64(t0)) & (q < np.uint64(t1))
        run = intext[:-4] & intext[1:-3] & intext[2:-2] & intext[3:-1] & intext[4:]
        idx = np.nonzero(run)[0]
        addrs = sec_rva + idx.astype(np.int64) * 8
        lo, hi = np.searchsorted(T, addrs, "left"), np.searchsorted(T, addrs, "right")
        for k in np.nonzero(hi > lo)[0]:
            f = int(q[int(idx[k])])
            try:
                b, e = img.func_of(f)
            except M.MachOError:
                continue
            if b != f or e - b > 0x20 or not any(b <= int(s) < e for s in S[lo[k]:hi[k]]):
                continue
            ops = [(x.mnemonic, x.op_str) for x in img.disasm(b, e)]
            if ("stp", "x2, xzr, [x8, #0x10]") in ops and not any(m.startswith("ld") for m, _ in ops):
                hits.add(b)
    return _one(hits, "bytes_static_clone")


def version_of(app):
    try:
        with open(os.path.join(app, "Contents", "Info.plist"), "rb") as f:
            return "mac-" + plistlib.load(f).get("CFBundleShortVersionString", "unknown")
    except OSError:
        return "mac-unknown"


CORE_NAMES = ("gateway_peek", "gateway_parse_a", "gateway_parse_b", "crash_reports_gate_branch",
              "rest_future_poll", "rest_future_drop", "rest_request", "tokio_try_current", "tokio_enter",
              "rust_dealloc", "bytes_static_clone")


def symbol_names():
    """The symbols build_map looks for (crash_reports_gate_branch_N past the first only when the
    build has them), for the installers' headline and list."""
    try:
        import native_anchors
        anchors = sorted(native_anchors.ANCHORS)
    except ImportError:
        anchors = []
    return list(CORE_NAMES) + [n for n in anchors if n not in CORE_NAMES]


def build_map(app, progress=None, on_found=None):
    """progress(done, total, name), if given, is called before each symbol (or group of symbols
    found together, under its first name) is looked up; on_found(name, rva) once for each symbol
    found, soon after (the installers' live list)."""
    return build_map_binary(os.path.join(app, "Contents", "MacOS", "Discord"), version_of(app), progress, on_found)


def build_map_binary(path, version, progress=None, on_found=None):
    """build_map for a bare arm64 Mach-O (the iOS app's PhoenixFatClient framework binary, or
    the mac app's executable): (map, problems)."""
    return build_map_image(M.MachOImage(path), version, progress, on_found)


def build_map_image(img, version, progress=None, on_found=None):
    """build_map on an image with macho.MachOImage's interface (strings, refs, callers, func_of,
    qwords, rva_to_off, data): (map, problems)."""
    found, problems = {}, []
    rest = [("rest_future_poll", lambda: rest_future(img)["poll"]),
            ("rest_future_drop", lambda: rest_future(img)["drop"]),
            ("rest_request", lambda: rest_request(img)),
            ("tokio_try_current", lambda: tokio(img)["try_current"]),
            ("tokio_enter", lambda: tokio(img)["enter"]),
            ("rust_dealloc", lambda: rust_dealloc(img)),
            ("bytes_static_clone", lambda: bytes_static_clone(img))]
    try:
        import native_anchors
        anchors = sorted(native_anchors.ANCHORS.items())
    except ImportError:
        native_anchors = anchors = None
    total, done = 2 + len(rest) + len(anchors or ()), [0]
    told = set()

    def tell():
        for n in [n for n in found if n not in told]:
            told.add(n)
            on_found(n, int(found[n]))

    def step(name):
        if on_found:
            tell()
        if progress:
            progress(done[0], total, name)
        done[0] += 1
    step("gateway_peek")
    try:
        found["gateway_peek"], found["gateway_parse_a"], found["gateway_parse_b"] = gateway_parsers(img)
    except M.MachOError as e:
        problems.append(str(e))
    step("crash_reports_gate_branch")
    try:
        for i, rva in enumerate(crash_gate_branches(img)):
            found["crash_reports_gate_branch" + (f"_{i + 1}" if i else "")] = rva
    except M.MachOError as e:
        problems.append(str(e))
    fields = {}
    for name, fn in rest:
        step(name)
        try:
            found[name] = fn()
        except M.MachOError as e:
            problems.append(f"{name}: {e}")
    try:
        fields["rest_future_size"] = rest_future(img)["size"]
    except M.MachOError:
        pass
    if native_anchors is None:
        problems.append("native_anchors.py missing: anchor symbols skipped")
    else:
        finder = Finder(img)
        for name, rules in anchors:
            step(name)
            if name in found:
                continue
            rva = finder.anchor(rules)
            if rva is None:
                problems.append(f"{name}: no unique match")
                continue
            try:
                if name in CHECKS:
                    CHECKS[name](finder, rva)
            except M.MachOError as e:
                problems.append(f"{name}: {e}")
                continue
            found[name] = rva
    if on_found:
        tell()
    symbols = {}
    for name, rva in sorted(found.items()):
        off = img.rva_to_off(rva)
        symbols[name] = {"rva": int(rva), "head": bytes(img.data[off:off + HEAD]).hex()}
    return {"version": version, "symbols": symbols, "fields": fields}, problems


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    m, problems = build_map(sys.argv[1])
    with open(sys.argv[2], "w") as f:
        json.dump(m, f, indent=2)
    print(f"{m['version']}: {len(m['symbols'])} symbols")
    for p in problems:
        print("  missing:", p)


if __name__ == "__main__":
    main()
