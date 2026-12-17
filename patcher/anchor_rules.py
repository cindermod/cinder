"""Finds Cinder's functions on any Phoenix build from what they reference, not from their bytes.

A function's references to Discord's own source files (the panic Locations it can raise) and to
the start of its string literals survive recompiles far better than its instructions do: register
allocation, inlining and moved offsets change the bytes of most functions between builds, while
the source file a function lives in and the messages it logs rarely change.

    python patcher/anchor_rules.py gen <Discord.exe> <map.json> <rules.json>
        For every function in the map: the references it has, scored on that build. A rule is kept
        only if the function is the one best match there, with a margin.
    python patcher/anchor_rules.py resolve <Discord.exe> <rules.json> <out.json>
        Applies the rules to another build: the best match is taken only if it scores at least
        the rule's bar and strictly better than every other function.
    python patcher/anchor_rules.py check <found.json> <truth map.json>
        Compares what resolve found with a map known to be right on that build.
    python patcher/anchor_rules.py merge <out.py> <rules.json>...
        Writes the rules made on several builds into patcher/native_anchors.py, which phxpatch
        uses when a symbol's own finder fails: every rule of the symbol that resolves must name
        the same function.

Scoring: every function sharing a reference with the rule gets one point per shared reference
(references naming more than MAX_FUNCS functions are left out: they tell nothing apart). A rule's
bar is set on the build it was made from: higher than any other function's score there, and at
least two thirds of the rule's own references, so a function that lost most of them on a new
build is not taken for it.
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import phxpatch  # noqa: E402
from phxpatch import PatchError  # noqa: E402

MAX_FUNCS = 400


def funcs_by_ref(img, key):
    """Functions referencing a reference key from phxpatch.func_refs ("S:..." or "L:path")."""
    cache = img.__dict__.setdefault("_by_ref_cache", {})
    if key in cache:
        return cache[key]
    out = set()
    if key.startswith("S:"):
        for at in img.strings(key[2:])[:64]:
            for site in img.refs(at):
                try:
                    out.add(img.func_of(site)[0])
                except PatchError:
                    pass
    elif key.startswith("L:"):
        out = phxpatch._location_funcs_any(img, key[2:])
    # a string prefix can also start a longer literal: keep only functions that really have this key
    if key.startswith("S:") and len(out) <= MAX_FUNCS:
        out = {f for f in out if key in phxpatch.func_refs(img, f)}
    cache[key] = out
    return out


def scores(img, refs):
    """{function: number of `refs` it shares}, over the references that name few functions."""
    out, used = {}, []
    for r in refs:
        fs = funcs_by_ref(img, r)
        if not fs or len(fs) > MAX_FUNCS:
            continue
        used.append(r)
        for f in fs:
            out[f] = out.get(f, 0) + 1
    return out, used


def make_rule(img, func):
    refs = sorted(phxpatch.func_refs(img, func))
    if not refs:
        return None, "references nothing that lasts"
    sc, used = scores(img, refs)
    mine = sc.get(func, 0)
    if not mine:
        return None, "its references name too many functions"
    rivals = sorted((v for f, v in sc.items() if f != func), reverse=True)
    second = rivals[0] if rivals else 0
    if second >= mine:
        same = [f for f, v in sc.items() if v == mine and f != func]
        if same and phxpatch.same_code(img, [func] + same):
            return None, f"{len(same) + 1} identical copies"
        return None, f"{len(same)} other function(s) score as high ({mine})"
    need = max(second + 1, -(-2 * mine // 3))
    return {"refs": used, "need": need, "score": mine, "second": second}, None


def resolve_rule(img, rule):
    sc, _ = scores(img, rule["refs"])
    if not sc:
        return None, "no function has any of its references"
    ranked = sorted(sc.items(), key=lambda kv: -kv[1])
    best, top = ranked[0]
    second = ranked[1][1] if len(ranked) > 1 else 0
    if top < rule["need"]:
        return None, f"best scores {top}, needs {rule['need']}"
    if second == top:
        return None, f"{sum(1 for _, v in ranked if v == top)} functions score {top}"
    return best, None


def load_funcs(map_path):
    m = json.load(open(map_path))
    return {k: v["rva"] for k, v in m["symbols"].items()}


MAX_VIA = 3     # caller rules kept per function
MAX_DEPTH = 3   # levels of callers walked up to reach one that can be found
MAX_NODES = 40  # callers looked at per function
MAX_CALLER = 0x6000   # bytes: larger callers are skipped


def _call_windows(img, target):
    """(caller, window) for each direct call of target: the call's instruction window
    (fields.py: normalized, grown until unique in the caller)."""
    import fields as F
    out = []
    for site in phxpatch._call_sites(img, target):
        try:
            caller, end = img.func_of(site)
            if end - caller > MAX_CALLER:   # a full disassembly of it costs too much memory
                continue
            spec = F.make(img, phxpatch, caller, site, "imm")
        except PatchError:
            continue
        if spec.pop("value") == target:
            out.append((caller, spec))
    return out


def make_via_rules(img, funcs, only=None):
    """Rules for finding each function through its callers: walk up at most MAX_DEPTH levels of
    direct calls to a function that is in the map, or that a reference rule finds by itself, and
    keep the call windows on the way down. Small helpers (allocators, list pushes, builders) have
    no strings of their own, but their callers usually do."""
    by_rva = {v: k for k, v in funcs.items()}
    ref_rule = {}

    def anchor_of(c):
        if c not in ref_rule:
            ref_rule[c] = make_rule(img, c)[0]
        return ref_rule[c]

    out = {}
    for name, rva in sorted(funcs.items()):
        if only is not None and name not in only:
            continue
        rules, seen, nodes = [], {rva}, 0
        frontier = [(c, [w]) for c, w in _call_windows(img, rva)]
        for depth in range(MAX_DEPTH):
            nxt = []
            for c, steps in frontier:
                if len(rules) >= MAX_VIA or nodes >= MAX_NODES:
                    break
                if c in seen:
                    continue
                seen.add(c)
                nodes += 1
                kname = by_rva.get(c)
                if kname:
                    rules.append({"via": kname, "steps": steps})
                elif anchor_of(c):
                    rules.append({"anchor": anchor_of(c), "steps": steps})
                elif depth + 1 < MAX_DEPTH:
                    nxt += [(c2, [w2] + steps) for c2, w2 in _call_windows(img, c)]
            frontier = nxt
        if rules:
            out[name] = rules
    return out


def resolve_via(img, rules, known):
    """The function every rule whose start can be found (a caller in `known` ({name: rva}) or
    found by its own reference rule) leads to through its call windows, or None."""
    import fields as F
    got, why = set(), []
    for r in rules:
        if "via" in r:
            if r["via"] not in known:
                continue
            at = known[r["via"]]
        else:
            at, w = resolve_rule(img, r["anchor"])
            if at is None:
                why.append(f"caller: {w}")
                continue
        try:
            for spec in r.get("steps") or [r["window"]]:
                at = F.find(img, phxpatch, at, spec)
            if img.func_of(at)[0] != at:
                why.append(f"{at:#x} is not a function start")
                continue
            got.add(at)
        except PatchError as e:
            why.append(str(e))
    if len(got) == 1:
        return got.pop(), None
    if got:
        return None, "callers disagree: " + ", ".join(hex(f) for f in sorted(got))
    return None, "; ".join(why) or "no caller found"


def gen(exe, map_path, out_path, only=None):
    """only: comma-separated names to make caller rules for (all of the map by default)."""
    img = phxpatch.Image(exe)
    rules, why = {}, {}
    via = make_via_rules(img, load_funcs(map_path), set(only.split(",")) if only else None)
    for name, rva in sorted(load_funcs(map_path).items()):
        try:
            if img.func_of(rva)[0] != rva:
                why[name] = "not a function start"
                continue
        except PatchError:
            why[name] = "not a function start"
            continue
        r, w = make_rule(img, rva)
        if r:
            rules[name] = r
        else:
            why[name] = w
    json.dump({"rules": rules, "via": via, "skipped": why}, open(out_path, "w"), indent=1)
    print(f"{len(rules)} reference rules, {len(via)} with caller rules, "
          f"{len(set(why) - set(via))} with neither")


def resolve(exe, rules_path, out_path, known_map=None):
    img = phxpatch.Image(exe)
    rules = json.load(open(rules_path))["rules"]
    found, why = {}, {}
    for name, rule in sorted(rules.items()):
        f, w = resolve_rule(img, rule)
        if f is not None:
            found[name] = f
        else:
            why[name] = w
    known = dict(found)
    if known_map:   # what the finders found on that build: callers come from it too
        known.update(load_funcs(known_map))
    via = json.load(open(rules_path)).get("via", {})
    progress = True
    while progress:
        progress = False
        for name, vr in sorted(via.items()):
            if name in found:
                continue
            f, w = resolve_via(img, vr, known)
            if f is not None:
                found[name] = known[name] = f
                why.pop(name, None)
                progress = True
            else:
                why[name] = w
    json.dump({"found": found, "missing": why}, open(out_path, "w"), indent=1)
    print(f"{len(found)} found, {len(why)} not")


def check(found_path, truth_path):
    found = json.load(open(found_path))["found"]
    truth = load_funcs(truth_path)
    right = [n for n, f in found.items() if truth.get(n) == f]
    wrong = [n for n, f in found.items() if n in truth and truth[n] != f]
    unknown = [n for n in found if n not in truth]
    print(f"right {len(right)}, WRONG {len(wrong)}, not in truth {len(unknown)}")
    for n in wrong:
        print(f"  WRONG {n}: found {found[n]:#x}, truth {truth[n]:#x}")
    for n in unknown:
        print(f"  new {n}: {found[n]:#x}")


def merge(out_path, *rule_paths):
    merged, via = {}, {}
    for p in rule_paths:
        d = json.load(open(p))
        for name, rule in d["rules"].items():
            merged.setdefault(name, []).append(rule)
        for name, rules in d.get("via", {}).items():
            via.setdefault(name, []).extend(rules)
    with open(out_path, "w", encoding="utf-8") as f:
        f.write('"""Generated by anchor_rules.py merge: do not edit by hand. Made on: '
                + ", ".join(os.path.basename(p) for p in rule_paths) + '"""\n\nANCHORS = {\n')
        for name in sorted(merged):
            f.write(f"    {name!r}: {merged[name]!r},\n")
        f.write("}\n\nVIA = {\n")
        for name in sorted(via):
            f.write(f"    {name!r}: {via[name]!r},\n")
        f.write("}\n")
    print(f"{len(merged)} symbols with reference rules, {len(via)} with caller rules")


def resolve_symbol(img, rules):
    """The function every resolving rule of a symbol names, or None (with why)."""
    got, why = set(), []
    for rule in rules:
        f, w = resolve_rule(img, rule)
        if f is None:
            why.append(w)
        else:
            got.add(f)
    if len(got) == 1:
        return got.pop(), None
    if got:
        return None, "rules made on different builds disagree: " + ", ".join(hex(f) for f in sorted(got))
    return None, "; ".join(why)


if __name__ == "__main__":
    cmd, *args = sys.argv[1:]
    {"gen": gen, "resolve": resolve, "check": check, "merge": merge}[cmd](*args)
