"""Prebuilt patch maps: build one from a patcher output folder, and verify one against an install.

    python tools/patchmap.py build <patched folder> --platform win --arch x64 --channel stable
                                   --cinder-min 0.96.0 [--status supported|experimental] [-o map.json]
    python tools/patchmap.py verify <map.json> <install folder> [--exe Discord.exe|DiscordPTB.exe|DiscordCanary.exe]
    python tools/patchmap.py sign <map.json> [--key FILE] [-o signed.json] [--unchecked]
    python tools/patchmap.py verify-signature <map.json> [--pubkey BASE64]

A map (format 1, docs/patch-maps.md, issue #173) says exactly what Cinder does to one Discord
build on one platform and arch: the files' stock and patched hashes, every byte edit (with the
original bytes, so it doubles as the unpatch record), the symbols with the first bytes of each
function, the fields, and what is missing. `build` reads the folder's build.json and
vp-symbols.json, which the patcher writes, with "signature": null. `sign` signs signing_bytes()
(the map without "signature", as canonical JSON) with Ed25519: the private key is a base64 32-byte
seed, from --key FILE or the CINDER_MAP_SIGNING_KEY environment variable. `verify-signature` checks
it against --pubkey or patcher/map_pubkey.py. Signing needs PyNaCl (tools/requirements-maps.txt);
everything else is stdlib.

`verify` checks a map against an installed build: each file must hash to its stock or its patched
sha256, and each symbol's head bytes must be at its rva in the executable. Exit 0 when it matches.

Its own small PE/ELF section readers stand in for the patcher's images, which need pefile, numpy
and capstone and load the whole binary for analysis.
"""
import argparse
import base64
import hashlib
import json
import os
import struct
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "patcher"))
from mapapply import FORMAT, SIG_PREFIX, apply_file, canonical_json, check_plain, check_signature, map_name, signing_bytes  # noqa: E402,F401
import map_notes  # noqa: E402
import mapapply  # noqa: E402

RUNTIME_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "runtime")

STATUSES = ("supported", "verified", "verified-static", "experimental")   # "verified": mapverify.promote only


# --- executable sections

def _sections_pe(f):
    """[(rva, virtual size, file offset, raw size)] of a PE file, or None when it isn't one."""
    f.seek(0)
    if f.read(2) != b"MZ":
        return None
    f.seek(0x3C)
    lfanew = struct.unpack("<I", f.read(4))[0]
    f.seek(lfanew)
    if f.read(4) != b"PE\0\0":
        return None
    _, nsec, _, _, _, opt_size, _ = struct.unpack("<HHIIIHH", f.read(20))
    f.seek(lfanew + 24 + opt_size)
    out = []
    for _ in range(nsec):
        _, vsize, rva, raw_size, raw_off = struct.unpack("<8sIIII", f.read(24))
        f.read(16)
        out.append((rva, vsize, raw_off, raw_size))
    return out


def _sections_elf(f):
    """[(vaddr, mem size, file offset, file size)] of a little-endian ELF64 file's PT_LOAD segments, or None."""
    f.seek(0)
    ident = f.read(16)
    if ident[:4] != b"\x7fELF" or ident[4] != 2:
        return None
    f.seek(0x20)
    phoff = struct.unpack("<Q", f.read(8))[0]
    f.seek(0x36)
    phentsize, phnum = struct.unpack("<HH", f.read(4))
    out = []
    for i in range(phnum):
        f.seek(phoff + i * phentsize)
        p_type, _, p_off, p_vaddr, _, p_filesz, p_memsz, _ = struct.unpack("<IIQQQQQQ", f.read(56))
        if p_type == 1:
            out.append((p_vaddr, p_memsz, p_off, p_filesz))
    return out


def rva_to_offset(sections, rva):
    """The file offset of an RVA (a PE RVA, or an ELF virtual address), or None if it isn't in a
    section's file bytes."""
    for va, vsize, off, raw in sections:
        if va <= rva < va + max(vsize, raw) and rva - va < raw:
            return off + rva - va
    firsts = [off for _, _, off, raw in sections if raw and off]
    if firsts and 0 <= rva < min(va for va, *_ in sections) and rva < min(firsts):
        return rva          # the headers, mapped 1:1 below the first section
    return None


def read_sections(path):
    try:
        with open(path, "rb") as f:
            secs = _sections_pe(f)
            if secs is None:
                secs = _sections_elf(f)
    except struct.error:
        secs = None        # cut short
    if secs is None:
        raise ValueError(f"{path}: not a PE or ELF file")
    return secs


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(1 << 20):
            h.update(chunk)
    return h.hexdigest()


def _int(v):
    return int(v, 0) if isinstance(v, str) else int(v)


# --- build

def _in_folder(folder, rel):
    """A path from build.json (written on Windows: modules\\clips\\clips.exe) inside folder, on any OS."""
    return os.path.join(folder, *rel.replace("\\", "/").split("/"))


def build_map(folder, platform, arch, channel, cinder_min, status="experimental", checks=None, removed=(), earlier=None):
    """A map (with "signature": null) from a patcher output folder (build.json, vp-symbols.json and
    the patched files). removed: symbols and fields that are wrong: they are left out, and builds that
    have them from an older map or a scan lose them. earlier: the map this one takes the place of: what that
    one removed stays removed, or a build that never took that map would refuse this one."""
    if status not in STATUSES:
        raise ValueError(f"status must be one of {STATUSES}")
    with open(os.path.join(folder, "build.json"), encoding="utf-8") as f:
        info = json.load(f)
    if info.get("status") != "ok":
        raise ValueError(f"{folder}: build.json status is {info.get('status')!r}, not 'ok'")
    syms_path = os.path.join(folder, "vp-symbols.json")
    vp = {}
    if os.path.isfile(syms_path):
        with open(syms_path, encoding="utf-8") as f:
            vp = json.load(f)
    version = info["version"]
    build = version.split("-", 1)[1] if version.startswith("phoenix-") else version

    files = {}
    for rel, stock in sorted(info.get("sources", {}).items()):
        path = _in_folder(folder, rel)
        files[rel.replace("\\", "/")] = {"stock_sha256": stock,
                                         "patched_sha256": sha256_file(path) if os.path.isfile(path) else None}

    sections = {}
    edits = []
    for e in info.get("edits", []):
        rel = e["file"]
        if "kind" in e:           # not a byte edit (append_section, strip_cert): as the patcher wrote it
            edits.append({k: v for k, v in e.items() if k != "why"} | {"file": rel.replace("\\", "/")})
            continue
        if rel not in sections:
            path = _in_folder(folder, rel)
            sections[rel] = read_sections(path) if os.path.isfile(path) else None
        rva = _int(e["rva"])
        off = rva_to_offset(sections[rel], rva) if sections[rel] else None
        edits.append({"file": rel.replace("\\", "/"), "patch": e["patch"], "rva": hex(rva),
                      "offset": None if off is None else hex(off), "old": e["old"], "new": e["new"]})

    symbols = {}
    for name, s in sorted((vp.get("symbols") or info.get("symbols") or {}).items()):
        symbols[name] = {"rva": hex(_int(s["rva"])), "head": s["head"]}

    # The scan's own list also has the names that another one stands in for (phxpatch.Absent, no warning).
    # Without them a map looks as if it was made before Cinder looked for them (mapapply.not_looked_for).
    missing = sorted(({w["patch"].split(":", 1)[1] for w in info.get("warnings", []) if w.get("patch", "").startswith("symbol:")}
                      | {w["id"] for w in (info.get("scan") or {}).get("missing", [])}) - set(symbols))
    fields = dict(vp.get("fields", {}))
    # A field Cinder can do without that was looked for: explain() gives it its reason, in not_in_this_build.
    missing = sorted({*missing, *(n for w in info.get("warnings", []) if (n := w.get("patch", "").removeprefix("field:")) in map_notes.EXTRAS and n not in fields)})
    for name in removed:
        if symbols.pop(name, None):
            missing = sorted({*missing, name})
        elif fields.pop(name, None) is None and name not in missing:
            raise ValueError(f"{name!r} can't be removed: the build has no such symbol or field")
    stay, before = set((earlier or {}).get("removed") or ()) - set(removed), earlier or {}
    for name in stay:                       # (this scan may not have found it at all)
        if symbols.pop(name, None) or name in before.get("missing", ()) or name in mapapply.not_needed(before):
            missing = sorted({*missing, name})
        fields.pop(name, None)
    removed = sorted({*removed, *stay})
    m = {
        "format": FORMAT,
        "status": status,
        "discord": {"build": build, "platform": platform, "arch": arch, "channel": channel},
        "cinder_min": cinder_min,
        "files": files,
        "edits": edits,
        "symbols": symbols,
        "fields": fields,
        "missing": missing,
        **({"removed": removed} if removed else {}),
        # when the finders ran. Signed: it says which of two maps for a build is newer (mapapply.supersedes)
        "made": int(os.path.getmtime(os.path.join(folder, "build.json"))),
        "checks": checks or {},
        "signature": None,
    }
    m = map_notes.explain(m)
    check_plain(m)        # the canonical JSON rule: ASCII keys and strings, ints, lists, objects, null
    return m


# --- signing (Ed25519, PyNaCl)

KEY_ENV = "CINDER_MAP_SIGNING_KEY"


def _nacl():
    try:
        import nacl.signing
        import nacl.exceptions
    except ImportError:
        raise SystemExit("signing needs PyNaCl: pip install -r tools/requirements-maps.txt")
    return nacl


def load_signing_key(path=None):
    """The base64 32-byte Ed25519 seed from a file, or else from $CINDER_MAP_SIGNING_KEY."""
    if path:
        with open(path, encoding="ascii") as f:
            text = f.read()
    else:
        text = os.environ.get(KEY_ENV, "")
    if not text.strip():
        raise ValueError(f"no signing key: pass --key FILE or set {KEY_ENV}")
    seed = base64.b64decode(text.strip(), validate=True)
    if len(seed) != 32:
        raise ValueError("the signing key must be 32 bytes (base64)")
    return seed


def sign_map(m, seed):
    """The map with "signature": "ed25519:<base64>" over signing_bytes(m)."""
    sig = _nacl().signing.SigningKey(seed).sign(signing_bytes(m)).signature
    return {**m, "signature": SIG_PREFIX + base64.b64encode(sig).decode()}


def public_key_of(seed):
    return base64.b64encode(bytes(_nacl().signing.SigningKey(seed).verify_key)).decode()


# --- verify

def _exe_of(m, exe):
    if exe:
        return exe
    exes = {"Discord.exe", "DiscordPTB.exe", "DiscordCanary.exe"}   # buildinfo.CHANNEL_EXES
    for rel in m.get("files", {}):
        if rel in exes:   # the app is at the top of the folder; helpers in modules/ never are
            return rel
    if m["discord"]["platform"] != "win":
        return "Discord"
    return {"ptb": "DiscordPTB.exe", "canary": "DiscordCanary.exe"}.get(m["discord"].get("channel"), "Discord.exe")


def verify(m, install, exe=None, sections=None):
    """Problems (a list of strings, empty when the map matches) and the state of each file
    ("stock" or "patched"). sections(path): the executable's section table (default
    read_sections: PE or ELF)."""
    problems, states = [], {}
    if m.get("format") != FORMAT:
        return [f"unknown map format {m.get('format')!r}"], states
    for rel, h in m.get("files", {}).items():
        path = os.path.join(install, rel)
        if not os.path.isfile(path):
            problems.append(f"{rel}: missing")
            continue
        got = sha256_file(path)
        if got == h.get("stock_sha256"):
            states[rel] = "stock"
        elif h.get("patched_sha256") and got == h["patched_sha256"]:
            states[rel] = "patched"
        else:
            problems.append(f"{rel}: sha256 {got} is neither the stock nor the patched build's")
    exe = _exe_of(m, exe)
    path = os.path.join(install, exe)
    if m.get("symbols"):
        if not os.path.isfile(path):
            problems.append(f"{exe}: missing, symbols not checked")
            return problems, states
        try:
            secs = (sections or read_sections)(path)
        except ValueError as e:
            problems.append(f"{e}, symbols not checked")
            return problems, states
        with open(path, "rb") as f:
            for name, s in sorted(m["symbols"].items()):
                want = bytes.fromhex(s["head"])
                off = rva_to_offset(secs, _int(s["rva"]))
                if off is None:
                    problems.append(f"symbol {name}: rva {s['rva']} is not in {exe}")
                    continue
                f.seek(off)
                got = f.read(len(want))
                if got != want:
                    problems.append(f"symbol {name}: bytes at {s['rva']} are {got.hex()}, the map says {s['head']}")
    return problems, states


def debug_path(map_path):
    """<name>.debug.jsonc next to <name>.json."""
    base = map_path[:-5] if map_path.endswith(".json") else map_path
    return base + ".debug.jsonc"


def _j(v):
    return json.dumps(v, separators=(", ", ": "))


def pe_header_spans(path):
    """[(offset, size, what)] for the PE header fields the entry loader changes, from a patched file."""
    with open(path, "rb") as f:
        h = f.read(0x1000)
    lf = struct.unpack_from("<I", h, 0x3c)[0]
    nsec, optsz = struct.unpack_from("<H", h, lf + 6)[0], struct.unpack_from("<H", h, lf + 20)[0]
    opt = lf + 24
    dirs = opt + (112 if struct.unpack_from("<H", h, opt)[0] == 0x20b else 96)
    spans = [(lf + 6, 2, "NumberOfSections"), (opt + 56, 4, "SizeOfImage"), (opt + 60, 4, "SizeOfHeaders"),
             (opt + 64, 4, "CheckSum"), (dirs + 4 * 8, 8, "the certificate directory")]
    table = opt + optsz
    for i in range(nsec):
        at = table + 40 * i
        if at + 40 > len(h):
            break
        sec = h[at:at + 8].rstrip(b"\0").decode("ascii", "replace")
        spans += [(at, 36, f"the {sec} section header"), (at + 36, 4, f"{sec} Characteristics")]
    return spans


def _header_what(spans, off, old, new):
    """The header fields whose bytes the edit (at `off`, hex old -> new) changes."""
    a, b = bytes.fromhex(old), bytes.fromhex(new)
    hit = []
    for o, n, w in spans:
        lo, hi = max(o, off), min(o + n, off + len(b))
        if lo < hi and a[lo - off:hi - off] != b[lo - off:hi - off]:
            hit.append(w)
    return ", ".join(dict.fromkeys(hit))


def debug_jsonc(m, name, info=None, runtime_dir=RUNTIME_DIR, folder=None):
    """The commented debug copy of map `m` (file name `name`): the same data, one entry per line,
    each with a // comment. `info` is the build.json the map came from (its edit notes and the
    scan's missing list) and `folder` the patcher output with the patched files (to name the PE
    header fields an edit changes), if there are. Never signed, never read by the installer."""
    info = info or {}
    spans = {}
    whys = {}
    for e in info.get("edits", []):
        rel = e.get("file", "").replace("\\", "/")
        key = (rel, e["kind"]) if "kind" in e else (rel, _int(e["rva"]))
        whys.setdefault(key, e.get("why"))
    whats = {w.get("id"): w.get("what") for w in (info.get("scan") or {}).get("missing", [])}
    names = list(m.get("symbols") or {}) + list(m.get("fields") or {})
    uses = map_notes.runtime_uses(runtime_dir, names)

    def note(section, k, v):
        if section == "files":
            return map_notes.file_note(k)
        if section == "symbols":
            return map_notes.symbol_note(k, uses.get(k, ()))
        if section == "fields":
            return map_notes.field_note(k, uses.get(k, ()))
        if section == "checks":
            return {"verified_by": "who checked the map, and how"}.get(k, "check")
        if section == "edits":
            key = (v.get("file"), v["kind"]) if "kind" in v else (v.get("file"), _int(v["rva"]))
            why = whys.get(key)
            if "kind" not in v and folder and v.get("offset") and _int(v["offset"]) < 0x1000:
                path = os.path.join(folder, v["file"])
                if v["file"] not in spans:
                    try:
                        spans[v["file"]] = pe_header_spans(path)
                    except (OSError, struct.error):
                        spans[v["file"]] = []
                what = _header_what(spans[v["file"]], _int(v["offset"]), v["old"], v["new"])
                if what:
                    why = f"PE header: {what}"
            return map_notes.edit_note(v, why)
        if section in ("missing", "not_in_this_build"):
            return whats.get(v if k is None else k) or map_notes.describe(v if k is None else k)
        return ""

    def comment(text):
        return "  // " + " ".join(str(text).split()) if text else ""

    out = [f"// Debug copy, not signed: Cinder only uses {name}", "{"]
    keys = list(m)
    for i, k in enumerate(keys):
        v, comma = m[k], ("," if i < len(keys) - 1 else "")
        top = map_notes.TOP.get(k, "")
        if isinstance(v, dict) and v and k in ("files", "symbols", "fields", "not_in_this_build", "checks"):
            items = list(v.items())
            out.append(f"  {_j(k)}: {{{comment(top)}")
            for n, (ik, iv) in enumerate(items):
                c = "," if n < len(items) - 1 else ""
                out.append(f"    {_j(ik)}: {_j(iv)}{c}{comment(note(k, ik, iv))}")
            out.append("  }" + comma)
        elif isinstance(v, list) and v and k in ("edits", "missing"):
            out.append(f"  {_j(k)}: [{comment(top)}")
            for n, iv in enumerate(v):
                c = "," if n < len(v) - 1 else ""
                out.append(f"    {_j(iv)}{c}{comment(note(k, None, iv))}")
            out.append("  ]" + comma)
        else:
            out.append(f"  {_j(k)}: {_j(v)}{comma}{comment(top)}")
    out.append("}")
    return "\n".join(out) + "\n"


def strip_comments(text):
    """JSON from JSONC: drops // comments outside strings."""
    out, i, n, in_str = [], 0, len(text), False
    while i < n:
        ch = text[i]
        if in_str:
            out.append(ch)
            if ch == "\\" and i + 1 < n:
                out.append(text[i + 1])
                i += 1
            elif ch == '"':
                in_str = False
        elif ch == '"':
            in_str = True
            out.append(ch)
        elif text.startswith("//", i):
            j = text.find("\n", i)
            i = n if j < 0 else j
            continue
        else:
            out.append(ch)
        i += 1
    return "".join(out)


def write_debug(m, map_path, info=None, folder=None):
    """Writes <name>.debug.jsonc next to map_path; returns its path."""
    path = debug_path(map_path)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(debug_jsonc(m, os.path.basename(map_path), info, folder=folder))
    return path


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build", help="a map from a patcher output folder")
    b.add_argument("folder")
    b.add_argument("--platform", required=True, choices=("win", "linux", "osx"))
    b.add_argument("--arch", required=True, choices=("x64", "arm64"))
    b.add_argument("--channel", required=True, choices=("stable", "ptb", "canary"))
    b.add_argument("--cinder-min", required=True)
    b.add_argument("--status", default="experimental", choices=tuple(x for x in STATUSES if x != "verified"),
                   help="'supported' only once the verification gate passed (docs/patch-maps.md)")
    b.add_argument("--checks", help="JSON object of the checks that ran, e.g. '{\"scans\": \"65/65\"}'")
    b.add_argument("--removed", action="append", default=[], metavar="NAME",
                   help="leave out this symbol or field, and take it away from builds that have it: it is wrong")
    b.add_argument("-o", "--out", help="write here instead of stdout")
    v = sub.add_parser("verify", help="check a map against an installed build")
    v.add_argument("map")
    v.add_argument("install")
    v.add_argument("--exe", help="the executable the symbols are in, relative to the install")
    sg = sub.add_parser("sign", help="sign a map (Ed25519)")
    sg.add_argument("map")
    sg.add_argument("--key", help=f"file with the base64 private key (default: ${KEY_ENV})")
    sg.add_argument("-o", "--out", help="write here instead of over the map")
    sg.add_argument("--unchecked", action="store_true",
                    help="sign it although it doesn't look like a map Cinder's tools make (mapshape.py). Only after "
                         "looking at every edit in it yourself")
    d = sub.add_parser("debug", help="write the commented debug copy (<name>.debug.jsonc) of a map")
    d.add_argument("map")
    d.add_argument("--folder", help="the patcher output folder it came from (adds build.json's edit notes)")
    d.add_argument("-o", "--out", help="write here instead of next to the map")
    vs = sub.add_parser("verify-signature", help="check a map's signature")
    vs.add_argument("map")
    vs.add_argument("--pubkey", help="base64 public key (default: patcher/map_pubkey.py)")
    a = ap.parse_args(argv)
    if a.cmd == "sign":
        import mapshape
        with open(a.map, encoding="utf-8") as f:
            m = json.load(f)
        why = None if a.unchecked else mapshape.why_not(
            os.path.basename(a.map), {**m, "signature": None} if isinstance(m, dict) else m, ("verified-static", "verified", "supported"))
        import mapneeds
        why = why or isinstance(m, dict) and mapneeds.why_not(m)       # --unchecked doesn't skip this one
        if why:
            print(mapshape.shown(f"{a.map}: {why}: nothing was written"), file=sys.stderr)
            return 1
        m = sign_map(m, load_signing_key(a.key))
        with open(a.out or a.map, "w", encoding="utf-8") as f:
            f.write(json.dumps(m, indent=1) + "\n")
        return 0
    if a.cmd == "verify-signature":
        pub = a.pubkey
        if pub is None:
            from map_pubkey import PUBLIC_KEY as pub
        if not pub:
            print("no public key: patcher/map_pubkey.py is empty and no --pubkey was given")
            return 2
        with open(a.map, encoding="utf-8") as f:
            ok = check_signature(json.load(f), pub)
        print("signature ok" if ok else "BAD signature")
        return 0 if ok else 1
    if a.cmd == "debug":
        with open(a.map, encoding="utf-8") as f:
            m = json.load(f)
        info = None
        if a.folder:
            with open(os.path.join(a.folder, "build.json"), encoding="utf-8") as f:
                info = json.load(f)
        name = map_name(m["discord"])
        text = debug_jsonc(m, name, info, folder=a.folder)
        out = a.out or os.path.join(os.path.dirname(os.path.abspath(a.map)), debug_path(name))
        with open(out, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
        print(out)
        return 0
    if a.cmd == "build":
        m = build_map(a.folder, a.platform, a.arch, a.channel, a.cinder_min, a.status,
                      json.loads(a.checks) if a.checks else None, a.removed)
        text = json.dumps(m, indent=1) + "\n"
        if a.out:
            with open(a.out, "w", encoding="utf-8") as f:
                f.write(text)
            with open(os.path.join(a.folder, "build.json"), encoding="utf-8") as f:
                info = json.load(f)
            print(f"debug copy (not signed): {write_debug(m, a.out, info, a.folder)}", file=sys.stderr)
        else:
            sys.stdout.write(text)
        return 0
    with open(a.map, encoding="utf-8") as f:
        m = json.load(f)
    problems, states = verify(m, a.install, a.exe)
    for rel, st in sorted(states.items()):
        print(f"{rel}: {st}")
    for p in problems:
        print(f"MISMATCH {p}")
    print("ok" if not problems else f"{len(problems)} problem(s)")
    return 0 if not problems else 1


if __name__ == "__main__":
    sys.exit(main())
