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


def version_of(app):
    try:
        with open(os.path.join(app, "Contents", "Info.plist"), "rb") as f:
            return "mac-" + plistlib.load(f).get("CFBundleShortVersionString", "unknown")
    except OSError:
        return "mac-unknown"


def build_map(app):
    img = M.MachOImage(os.path.join(app, "Contents", "MacOS", "Discord"))
    found, problems = {}, []
    try:
        found["gateway_peek"], found["gateway_parse_a"], found["gateway_parse_b"] = gateway_parsers(img)
    except M.MachOError as e:
        problems.append(str(e))
    try:
        for i, rva in enumerate(crash_gate_branches(img)):
            found["crash_reports_gate_branch" + (f"_{i + 1}" if i else "")] = rva
    except M.MachOError as e:
        problems.append(str(e))
    try:
        import native_anchors
        finder = Finder(img)
        for name, rules in sorted(native_anchors.ANCHORS.items()):
            if name in found:
                continue
            rva = finder.anchor(rules)
            if rva is None:
                problems.append(f"{name}: no unique match")
            else:
                found[name] = rva
    except ImportError:
        problems.append("native_anchors.py missing: anchor symbols skipped")
    symbols = {}
    for name, rva in sorted(found.items()):
        off = img.rva_to_off(rva)
        symbols[name] = {"rva": int(rva), "head": bytes(img.data[off:off + HEAD]).hex()}
    return {"version": version_of(app), "symbols": symbols, "fields": {}}, problems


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
