"""Finds Cinder's functions on a new Phoenix build from where they were on the last one.

    python patcher/port_symbols.py <old Discord.exe> <old map.json> <new Discord.exe> <new map.json> <out.json> [names.json]

<old map> holds every symbol on the old build. <new map> is what phxpatch found on the new one
(scans and the patterns that still fit). Every name the new map lacks (or only those listed in
names.json) is looked for in the new build. This is a ranker for review: each answer comes with
its score, the runner-up's, and the score range that pairs known to be right (and wrong) get.

Candidates come from independent sources, each kept apart:
- the functions referencing each Discord source file (panic Locations) or string the old
  function references;
- the callers of each callee whose new address is known;
- the callees of each caller whose new address is known.
A source with more than MAX_SOURCE members (a generic helper) is dropped. Candidates are ranked by
how many sources name them, then by score:
- how alike the instruction sequences are, with registers, displacements and immediates dropped;
- shared references, size, call count, distinctive constants;
- how many of the old function's known callees the candidate calls at their new addresses.

Calibration: positives are the pairs both maps have (found on the new build by scans or by
patterns that still fit); negatives pair each old function with other functions' new addresses.

Each build is read by a worker process, one at a time (each image needs about 1 GB). Answers are
cached next to the output, keyed by the executable's size and modification time.
"""
import difflib
import json
import os
import random
import re
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

MAX_SOURCE = 50
MAX_OPS = 2500
LEAF_SCAN = 0x400

# ---------------------------------------------------------------- worker (one image)

_MEM = re.compile(r"\[[^\]]*\]")
_IMM = re.compile(r"\b0x[0-9a-f]+\b|\b\d+\b")
_REG = re.compile(r"\b(r[a-z0-9]+|e[a-z]{2}|[a-d][lh]|[sd]il?|[bs]pl?|xmm\d+|ymm\d+)\b")


def _norm(ins):
    """mnemonic + operand classes: what stays when registers are reallocated and frame sizes,
    displacements and addresses move."""
    ops = _MEM.sub("m", ins.op_str)
    ops = _IMM.sub("i", ops)
    ops = _REG.sub("r", ops)
    return ins.mnemonic + " " + ops


def _extent(img, P, f):
    try:
        b, e = img.func_of(f)
        return (b, e) if b == f else None
    except P.PatchError:
        pass
    # a leaf without unwind info: up to its first ret (or tail jump through a register)
    try:
        ins = img.disasm(f, f + LEAF_SCAN)
    except Exception:
        return None
    for x in ins:
        if x.mnemonic == "ret" or (x.mnemonic == "jmp" and not x.op_str.startswith("0x")):
            return f, x.address + x.size
    return None


def _features(img, P, f):
    ext = _extent(img, P, f)
    if not ext:
        return None
    b, e = ext
    if e - b > 0x40000:
        return None
    ins = img.disasm(b, e)
    calls, imms = [], set()
    for i, x in enumerate(ins):
        if x.mnemonic == "call" and x.op_str.startswith("0x"):
            calls.append([i, int(x.op_str, 16)])
        if x.mnemonic in ("cmp", "mov", "movabs", "and", "or", "test") and "rip" not in x.op_str \
                and not x.op_str.startswith(("rsp", "rbp")):
            for v in re.findall(r"\b0x[0-9a-f]{4,}\b", x.op_str):
                n = int(v, 16)
                if n not in (0xffffffff, 0xffffffffffffffff):
                    imms.add(n)
    return {"size": e - b, "ops": [_norm(x) for x in ins[:MAX_OPS]], "calls": calls,
            "refs": sorted(P.func_refs(img, b)), "imms": sorted(imms)[:64]}


def _by_ref(img, P, key):
    rd = img.secs[".rdata"]
    lo, hi = rd.VirtualAddress, rd.VirtualAddress + rd.Misc_VirtualSize
    funcs, targets = set(), []
    if key.startswith("S:"):
        targets = img.strings(key[2:])[:8]
    elif key.startswith("L:"):
        # Locations are {&path, len, line, col}: find the structs that point at the path
        path = key[2:].encode()
        raw = bytes(img.data[img.rva_to_off(lo):img.rva_to_off(lo) + (hi - lo)])
        for at in img.strings(key[2:])[:4]:
            ptr = (img.base + at).to_bytes(8, "little") + len(path).to_bytes(8, "little")
            i = -1
            while (i := raw.find(ptr, i + 1)) >= 0 and len(targets) < 400:
                targets.append(lo + i)
    for t in targets:
        for r in img.refs(t):
            try:
                funcs.add(img.func_of(r)[0])
            except P.PatchError:
                pass
            if len(funcs) > MAX_SOURCE:
                return None
    return sorted(funcs)


def worker(exe, req_path, out_path):
    import phxpatch as P
    img = P.Image(exe)
    req = json.load(open(req_path))
    out = {"funcs": {}, "callers": {}, "by_ref": {}}
    for f in req.get("funcs", []):
        out["funcs"][str(f)] = _features(img, P, f)
    for f in req.get("callers", []):
        out["callers"][str(f)] = sorted(P._callers(img, f))[:5000]
    for k in req.get("by_ref", []):
        out["by_ref"][k] = _by_ref(img, P, k)
    json.dump(out, open(out_path, "w"))


# ---------------------------------------------------------------- driver


class Side:
    """One build's answers, cached on disk."""

    def __init__(self, exe, cache_dir):
        st = os.stat(exe)
        self.exe = exe
        self.path = os.path.join(cache_dir, f"port-cache-{st.st_size:x}-{int(st.st_mtime):x}.json")
        self.c = {"funcs": {}, "callers": {}, "by_ref": {}}
        if os.path.exists(self.path):
            self.c = json.load(open(self.path))

    def fetch(self, funcs=(), callers=(), by_ref=()):
        req = {"funcs": sorted({int(f) for f in funcs} - {int(k) for k in self.c["funcs"]}),
               "callers": sorted({int(f) for f in callers} - {int(k) for k in self.c["callers"]}),
               "by_ref": sorted(set(by_ref) - set(self.c["by_ref"]))}
        if not any(req.values()):
            return
        fd, rq = tempfile.mkstemp(suffix=".json")
        os.close(fd)
        json.dump(req, open(rq, "w"))
        subprocess.run([sys.executable, os.path.abspath(__file__), "worker", self.exe, rq, rq + ".out"], check=True)
        res = json.load(open(rq + ".out"))
        os.remove(rq)
        os.remove(rq + ".out")
        for k in self.c:
            self.c[k].update(res[k])
        json.dump(self.c, open(self.path, "w"))

    def feat(self, f):
        return self.c["funcs"].get(str(f))

    def callers(self, f):
        return self.c["callers"].get(str(f))

    def by_ref(self, k):
        return self.c["by_ref"].get(k)


def score(a, b, known):
    """0..1. `known` maps old addresses to new ones (for the callee check)."""
    if not a or not b:
        return 0.0
    seq = difflib.SequenceMatcher(None, a["ops"], b["ops"], autojunk=False).ratio()
    size = min(a["size"], b["size"]) / max(a["size"], b["size"])
    na, nb = len(a["calls"]), len(b["calls"])
    calls = 1.0 if na == nb == 0 else min(na, nb) / max(na, nb)
    ra, rb = set(a["refs"]), set(b["refs"])
    refs = len(ra & rb) / len(ra | rb) if ra | rb else None
    ia, ib = set(a["imms"]), set(b["imms"])
    imms = len(ia & ib) / len(ia | ib) if ia | ib else None
    new_callees = {t for _, t in b["calls"]}
    mapped = {known[t] for _, t in a["calls"] if t in known}
    callee = sum(1 for t in mapped if t in new_callees) / len(mapped) if mapped else None
    parts = [(seq, 4), (size, 1), (calls, 1)]
    for v, w in ((refs, 2), (imms, 1), (callee, 3)):
        if v is not None:
            parts.append((v, w))
    return sum(v * w for v, w in parts) / sum(w for _, w in parts)


def align_calls(a, b):
    """Callee pairs of two matched functions, by the alignment of their instruction sequences."""
    m = difflib.SequenceMatcher(None, a["ops"], b["ops"], autojunk=False)
    pos = {}
    for blk in m.get_matching_blocks():
        # only calls with two matching instructions on each side
        for k in range(2, blk.size - 2):
            pos[blk.a + k] = blk.b + k
    cb = {i: t for i, t in b["calls"]}
    return [(t, cb[pos[i]]) for i, t in a["calls"] if i in pos and pos[i] in cb]


def verify(old, new, known, result, olds):
    """Two checks per found pair, independent of the forward ranking:
    - reverse: candidates for the new function on the old build (functions sharing its
      references, callers of its callees, callees of its callers) must rank the old one first,
      or an identical copy of it;
    - callers: the old function's callers whose new addresses are known must call the new one.
    A pair failing either becomes "doubtful"."""
    inv = {}
    for a_, b_ in known.items():
        inv.setdefault(b_, a_)
    found = {k: v for k, v in result.items() if not k.startswith("_") and v["status"] == "found"}
    ns = {int(v["new"], 16) for v in found.values()}
    new.fetch(callers=ns)
    refs = {r for n in ns if new.feat(n) for r in new.feat(n)["refs"]}
    callees = {inv[t] for n in ns if new.feat(n) for _, t in new.feat(n)["calls"] if t in inv}
    old.fetch(callers=callees, by_ref=refs, funcs={inv[c] for n in ns for c in (new.callers(n) or []) if c in inv})
    for name, v in found.items():
        o, n = int(v["old"], 16), int(v["new"], 16)
        fn = new.feat(n)
        sources = []
        for r in fn["refs"]:
            s = old.by_ref(r)
            if s:
                sources.append(set(s))
        for _, t in fn["calls"]:
            if t in inv:
                s = old.callers(inv[t])
                if s and len(s) <= MAX_SOURCE:
                    sources.append(set(s))
        for c in new.callers(n) or []:
            if c in inv and old.feat(inv[c]):
                s = {t for _, t in old.feat(inv[c])["calls"]}
                if 0 < len(s) <= MAX_SOURCE:
                    sources.append(s)
        votes = {}
        for s_ in sources:
            for c in s_:
                votes[c] = votes.get(c, 0) + 1
        top = sorted(votes, key=lambda c: -votes[c])[:60]
        old.fetch(funcs=top)
        ranked = sorted(((score(old.feat(c), fn, known), c) for c in top), reverse=True)
        fo = old.feat(o)
        if not ranked:
            v["reverse"] = "no candidates"
        else:
            best = ranked[0][1]
            same = best == o or (old.feat(best) and fo and old.feat(best)["ops"] == fo["ops"])
            v["reverse"] = "ok" if same else f"prefers {best:#x} ({ranked[0][0]:.2f})"
        callers = [c for c in (old.callers(o) or []) if c in known and new.feat(known[c])]
        new.fetch(funcs=[known[c] for c in callers])
        hit = [c for c in callers if new.feat(known[c]) and n in {t for _, t in new.feat(known[c])["calls"]}]
        v["callers"] = f"{len(hit)}/{len(callers)}"
        if (v["reverse"] not in ("ok", "no candidates")) or (callers and not hit):
            v["status"] = "doubtful"


def load_map(path):
    return {k: v["rva"] if isinstance(v["rva"], int) else int(v["rva"], 16)
            for k, v in json.load(open(path))["symbols"].items()}


def main(old_exe, old_map, new_exe, new_map, out_path, names_path=None):
    cache = os.path.dirname(os.path.abspath(out_path))
    old, new = Side(old_exe, cache), Side(new_exe, cache)
    olds, news = load_map(old_map), load_map(new_map)
    # The map can name an identical copy of a helper; gen_native_patterns.FUNCS has the copy
    # Phoenix calls (and hooks must sit on). Data symbols score nothing and are left out.
    import gen_native_patterns as G
    olds.update({k: v for k, v in G.FUNCS.items() if k in olds})
    for k in ("icon_names", "settings_page_icons", "theme_tokens_json", "chat_pane_type_id", "modal_opts_vtable_lea"):
        olds.pop(k, None)
    want = set(json.load(open(names_path))) if names_path else set(olds)
    pairs = {olds[k]: news[k] for k in olds if k in news}
    todo = {k: olds[k] for k in sorted(want) if k in olds and k not in news}
    print(f"{len(pairs)} pairs known, {len(todo)} to find", flush=True)

    # calibration
    old.fetch(funcs=list(pairs) + list(todo.values()), callers=todo.values())
    new.fetch(funcs=pairs.values())
    rng = random.Random(1)
    newl = list(pairs.values())
    pos, neg, bad = [], [], []
    names = {v: k for k, v in olds.items()}
    for o, n in pairs.items():
        s = score(old.feat(o), new.feat(n), pairs)
        pos.append(s)
        if s < 0.5:
            bad.append((names.get(o), hex(o), hex(n), round(s, 2)))
        for d in rng.sample(newl, 5):
            if d != n:
                neg.append(score(old.feat(o), new.feat(d), pairs))
    pos.sort()
    neg.sort()

    def q(xs, p):
        return xs[min(len(xs) - 1, int(p * len(xs)))] if xs else 0.0

    print(f"right pairs: min {q(pos, 0):.2f} p10 {q(pos, .1):.2f} median {q(pos, .5):.2f}")
    print(f"wrong pairs: median {q(neg, .5):.2f} p99 {q(neg, .99):.2f} max {q(neg, 1):.2f}")
    for b in bad:
        print("  low-scoring known pair:", *b)
    # The worst wrong pairs are identical small functions (copies of a helper): the bar sits above
    # 99% of the wrong pairs, and the lead over the runner-up separates copies.
    accept = max(q(neg, .99) + 0.05, 0.5)

    known = dict(pairs)

    def add_aligned(src):
        """Callee pairs of matched functions become known once they score above the bar too."""
        cand = {}
        for o, n in src:
            if old.feat(o) and new.feat(n):
                for a_, b_ in align_calls(old.feat(o), new.feat(n)):
                    if a_ not in known:
                        cand.setdefault(a_, set()).add(b_)
        cand = {a_: bs.pop() for a_, bs in cand.items() if len(bs) == 1}
        old.fetch(funcs=cand)
        new.fetch(funcs=cand.values())
        for a_, b_ in cand.items():
            if score(old.feat(a_), new.feat(b_), known) >= accept:
                known[a_] = b_

    add_aligned([(o, n) for o, n in pairs.items() if score(old.feat(o), new.feat(n), pairs) >= accept])

    result = {"_calibration": {"right": [q(pos, 0), q(pos, .1), q(pos, .5)],
                               "wrong": [q(neg, .5), q(neg, .99), q(neg, 1)], "accept": accept,
                               "low_known": bad}}
    for rnd in range(3):
        # Helpers come in identical copies; the old map may name one copy while the matched code
        # calls another. A copy with the same instructions whose new address is known stands in.
        old.fetch(funcs=known)
        twins = {}
        for a_ in known:
            fa = old.feat(a_)
            if fa:
                twins.setdefault((fa["size"], tuple(fa["ops"])), []).append(a_)
        for name, o in todo.items():
            f = old.feat(o)
            if f and o not in known:
                for t in twins.get((f["size"], tuple(f["ops"])), []):
                    known[o] = known[t]
                    break
        need_callers, need_refs, need_feat = set(), set(), set()
        for name, o in todo.items():
            f = old.feat(o)
            if not f:
                continue
            need_refs |= set(f["refs"])
            need_callers |= {known[t] for _, t in f["calls"] if t in known}
            need_feat |= {known[c] for c in (old.callers(o) or []) if c in known}
        new.fetch(funcs=need_feat, callers=need_callers, by_ref=need_refs)
        found, newly = 0, []
        for name, o in list(todo.items()):
            f = old.feat(o)
            if not f:
                result[name] = {"status": "missing", "old": hex(o), "why": "no features on the old build"}
                continue
            sources = []
            for r in f["refs"]:
                s = new.by_ref(r)
                if s:
                    sources.append(set(s))
            if o in known:
                # the call sites of matched functions, aligned, already name it
                sources += [{known[o]}] * 3
            for _, t in f["calls"]:
                if t in known:
                    s = new.callers(known[t])
                    if s and len(s) <= MAX_SOURCE:
                        sources.append(set(s))
            for c in old.callers(o) or []:
                if c in known and new.feat(known[c]):
                    s = {t for _, t in new.feat(known[c])["calls"]}
                    if 0 < len(s) <= MAX_SOURCE:
                        sources.append(s)
            votes = {}
            for s in sources:
                for c in s:
                    votes[c] = votes.get(c, 0) + 1
            if not votes:
                result[name] = {"status": "missing", "old": hex(o), "why": "no candidates"}
                continue
            top = sorted(votes, key=lambda c: -votes[c])[:60]
            new.fetch(funcs=top)
            ranked = sorted(((score(f, new.feat(c), known), votes[c], c) for c in top), reverse=True)
            best, v, n = ranked[0]
            second = ranked[1][0] if len(ranked) > 1 else None
            entry = {"old": hex(o), "new": hex(n), "score": round(best, 3), "votes": v,
                     "runner_up": round(second, 3) if second is not None else None, "candidates": len(votes)}
            lead = best - (second if second is not None else accept - 0.1)
            if best >= accept and lead >= 0.05:
                entry["status"] = "found"
                known[o] = n
                del todo[name]
                found += 1
                newly.append((o, n))
            else:
                entry["status"] = "ambiguous"
            result[name] = entry
        add_aligned(newly)
        print(f"round {rnd + 1}: {found} found, {len(todo)} left, {len(known)} addresses known", flush=True)
        if not found:
            break
    verify(old, new, known, result, olds)
    json.dump(result, open(out_path, "w"), indent=2)
    counts = {}
    for k, v in result.items():
        if not k.startswith("_"):
            counts[v["status"]] = counts.get(v["status"], 0) + 1
    print(counts)


if __name__ == "__main__":
    if sys.argv[1] == "worker":
        worker(*sys.argv[2:5])
    else:
        main(*sys.argv[1:7])
