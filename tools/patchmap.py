"""Prebuilt patch maps: build one from a patcher output folder, and verify one against an install.

    python tools/patchmap.py build <patched folder> --platform win --arch x64 --channel stable
                                   --cinder-min 0.36.0 [--status supported|experimental] [-o map.json]
    python tools/patchmap.py verify <map.json> <install folder> [--exe Discord.exe]
    python tools/patchmap.py sign <map.json> [--key FILE] [-o signed.json]
    python tools/patchmap.py verify-signature <map.json> [--pubkey BASE64]

A map (format 1, docs/patch-maps.md, issue #173) says exactly what Cinder does to one Discord
build on one platform and arch: the files' stock and patched hashes, every byte edit (with the
original bytes, so it doubles as the unpatch record), the symbols with the first bytes of each
function, the fields, and what is missing. `build` reads the folder's build.json and
vp-symbols.json, which the patcher writes, with "signature": null. `sign` signs signing_bytes()
(the map without "signature", as canonical JSON) with Ed25519: the private key is a base64 32-byte
seed, from --key FILE or the CINDER_MAP_SIGNING_KEY environment variable. `verify-signature` checks
it against --pubkey or tools/map_pubkey.py. Signing needs PyNaCl (tools/requirements-maps.txt);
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

FORMAT = 1
STATUSES = ("supported", "experimental")


# --- canonical JSON (what a signature covers)

def canonical_json(obj):
    """The bytes a signature covers: UTF-8 JSON with sorted keys and no whitespace."""
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def signing_bytes(m):
    """canonical_json of a map without its "signature" field."""
    return canonical_json({k: v for k, v in m.items() if k != "signature"})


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
    """[(vaddr, mem size, file offset, file size)] of an x86-64 ELF's PT_LOAD segments, or None."""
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


def build_map(folder, platform, arch, channel, cinder_min, status="experimental", checks=None):
    """A map (with "signature": null) from a patcher output folder (build.json, vp-symbols.json and
    the patched files)."""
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

    missing = sorted(w["patch"].split(":", 1)[1] for w in info.get("warnings", [])
                     if w.get("patch", "").startswith("symbol:"))
    return {
        "format": FORMAT,
        "status": status,
        "discord": {"build": build, "platform": platform, "arch": arch, "channel": channel},
        "cinder_min": cinder_min,
        "files": files,
        "edits": edits,
        "symbols": symbols,
        "fields": vp.get("fields", {}),
        "missing": missing,
        "checks": checks or {},
        "signature": None,
    }


# --- apply (the reference for what a map's edits mean)

def apply_file(stock, edits):
    """The patched bytes of one file from its stock bytes and the map's edits for it, in this order:
    strip_cert (cut the file at the certificate; the blob's hash must match), the byte edits (at their
    file offsets; the old bytes must match), then append_section (zero-pad to its offset, write the
    body, zero-pad to raw_size)."""
    out = bytearray(stock)
    for e in edits:
        if e.get("kind") == "strip_cert":
            off = _int(e["offset"])
            if len(out) != e["file_size"] or hashlib.sha256(out[off:off + e["size"]]).hexdigest() != e["blob_sha256"]:
                raise ValueError("strip_cert: the certificate isn't the one the map was made from")
            del out[off:]
    for e in edits:
        if "kind" not in e:
            off, old = _int(e["offset"]), bytes.fromhex(e["old"])
            if out[off:off + len(old)] != old:
                raise ValueError(f"{e['patch']}: bytes at {e['offset']} are not the expected old bytes")
            out[off:off + len(old)] = bytes.fromhex(e["new"])
    for e in edits:
        if e.get("kind") == "append_section":
            off, body = _int(e["offset"]), bytes.fromhex(e["body"])
            if off < len(out):
                raise ValueError(f"append_section {e['name']}: offset {e['offset']} is inside the file")
            out += b"\0" * (off - len(out)) + body + b"\0" * (e["raw_size"] - len(body))
        elif e.get("kind") not in (None, "strip_cert"):
            raise ValueError(f"unknown edit kind {e['kind']!r}")
    return bytes(out)


# --- signing (Ed25519, PyNaCl)

SIG_PREFIX = "ed25519:"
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


def check_signature(m, pubkey_b64):
    """True when the map's signature is valid for the base64 public key."""
    nacl = _nacl()
    sig = m.get("signature")
    if not pubkey_b64 or not isinstance(sig, str) or not sig.startswith(SIG_PREFIX):
        return False
    try:
        key = nacl.signing.VerifyKey(base64.b64decode(pubkey_b64, validate=True))
        key.verify(signing_bytes(m), base64.b64decode(sig[len(SIG_PREFIX):], validate=True))
        return True
    except (nacl.exceptions.BadSignatureError, ValueError, TypeError):
        return False


# --- verify

def _exe_of(m, exe):
    if exe:
        return exe
    for rel in m.get("files", {}):
        if os.path.basename(rel) == "Discord.exe":
            return rel
    return "Discord.exe" if m["discord"]["platform"] == "win" else "Discord"


def verify(m, install, exe=None):
    """Problems (a list of strings, empty when the map matches) and the state of each file
    ("stock" or "patched")."""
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
            secs = read_sections(path)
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


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build", help="a map from a patcher output folder")
    b.add_argument("folder")
    b.add_argument("--platform", required=True, choices=("win", "linux", "osx"))
    b.add_argument("--arch", required=True, choices=("x64", "arm64"))
    b.add_argument("--channel", required=True, choices=("stable", "ptb", "canary"))
    b.add_argument("--cinder-min", required=True)
    b.add_argument("--status", default="experimental", choices=STATUSES,
                   help="'supported' only once the verification gate passed (docs/patch-maps.md)")
    b.add_argument("--checks", help="JSON object of the checks that ran, e.g. '{\"scans\": \"65/65\"}'")
    b.add_argument("-o", "--out", help="write here instead of stdout")
    v = sub.add_parser("verify", help="check a map against an installed build")
    v.add_argument("map")
    v.add_argument("install")
    v.add_argument("--exe", help="the executable the symbols are in, relative to the install")
    sg = sub.add_parser("sign", help="sign a map (Ed25519)")
    sg.add_argument("map")
    sg.add_argument("--key", help=f"file with the base64 private key (default: ${KEY_ENV})")
    sg.add_argument("-o", "--out", help="write here instead of over the map")
    vs = sub.add_parser("verify-signature", help="check a map's signature")
    vs.add_argument("map")
    vs.add_argument("--pubkey", help="base64 public key (default: tools/map_pubkey.py)")
    a = ap.parse_args(argv)
    if a.cmd == "sign":
        with open(a.map, encoding="utf-8") as f:
            m = sign_map(json.load(f), load_signing_key(a.key))
        with open(a.out or a.map, "w", encoding="utf-8") as f:
            f.write(json.dumps(m, indent=1) + "\n")
        return 0
    if a.cmd == "verify-signature":
        pub = a.pubkey
        if pub is None:
            sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
            from map_pubkey import PUBLIC_KEY as pub
        if not pub:
            print("no public key: tools/map_pubkey.py is empty and no --pubkey was given")
            return 2
        with open(a.map, encoding="utf-8") as f:
            ok = check_signature(json.load(f), pub)
        print("signature ok" if ok else "BAD signature")
        return 0 if ok else 1
    if a.cmd == "build":
        m = build_map(a.folder, a.platform, a.arch, a.channel, a.cinder_min, a.status,
                      json.loads(a.checks) if a.checks else None)
        text = json.dumps(m, indent=1) + "\n"
        if a.out:
            with open(a.out, "w", encoding="utf-8") as f:
                f.write(text)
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
