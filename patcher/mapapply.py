"""Install a signed prebuilt patch map (docs/patch-maps.md, issue #173) instead of scanning Discord.

A map is applied only when its Ed25519 signature verifies against map_pubkey.PUBLIC_KEY, its
discord{build, platform, arch, channel} match the installed Discord, and every file it lists hashes
to its stock_sha256 (patched) or its patched_sha256 (already patched, left alone). The patched bytes
must then hash to patched_sha256; each file is written whole to a temp file and renamed. Nothing is
written until every file has been checked, so a refused map changes nothing.

Pure stdlib: the signature is checked with PyNaCl when it is installed, else with ed25519.py.
tools/patchmap.py (building, signing, checking maps) imports the shared parts from here.
"""
import base64
import hashlib
import json
import os
import urllib.request

FORMAT = 1
SIG_PREFIX = "ed25519:"
MAP_URL_ENV = "CINDER_MAP_URL"


class MapError(Exception):
    """The map can't be used: the reason is the message."""


# --- canonical JSON (what a signature covers)

def canonical_json(obj):
    """The bytes a signature covers: UTF-8 JSON with sorted keys and no whitespace. Maps hold only
    ASCII keys and strings, ints, lists, objects and null (check_plain), so every JSON library that
    sorts keys and drops whitespace writes the same bytes."""
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def signing_bytes(m):
    """canonical_json of a map without its "signature" field."""
    return canonical_json({k: v for k, v in m.items() if k != "signature"})


def check_plain(obj, where="map"):
    """Raise ValueError unless obj holds only ASCII-keyed objects, lists, ASCII strings, ints and null
    (no floats, no bools, no non-ASCII text): the canonical JSON rule."""
    if obj is None or (isinstance(obj, int) and not isinstance(obj, bool)):
        return
    if isinstance(obj, str):
        if not obj.isascii():
            raise ValueError(f"{where}: non-ASCII string")
        return
    if isinstance(obj, list):
        for i, v in enumerate(obj):
            check_plain(v, f"{where}[{i}]")
        return
    if isinstance(obj, dict):
        for k, v in obj.items():
            if not isinstance(k, str) or not k.isascii():
                raise ValueError(f"{where}: key {k!r} is not an ASCII string")
            check_plain(v, f"{where}.{k}")
        return
    raise ValueError(f"{where}: {type(obj).__name__} is not allowed in a map")


# --- signatures

def check_signature(m, pubkey_b64, backend=None):
    """True when the map's "ed25519:<base64>" signature is valid for the base64 public key.
    backend: None (PyNaCl if installed, else ed25519.py), "nacl" or "pure"."""
    sig = m.get("signature") if isinstance(m, dict) else None
    if not pubkey_b64 or not isinstance(sig, str) or not sig.startswith(SIG_PREFIX):
        return False
    try:
        pub = base64.b64decode(pubkey_b64, validate=True)
        raw = base64.b64decode(sig[len(SIG_PREFIX):], validate=True)
        msg = signing_bytes(m)
    except (ValueError, TypeError):
        return False
    if backend in (None, "nacl"):
        try:
            import nacl.exceptions
            import nacl.signing
        except ImportError:
            if backend == "nacl":
                raise
        else:
            try:
                nacl.signing.VerifyKey(pub).verify(msg, raw)
                return True
            except (nacl.exceptions.BadSignatureError, ValueError, TypeError):
                return False
    import ed25519
    return ed25519.verify(pub, msg, raw)


def default_pubkey():
    from map_pubkey import PUBLIC_KEY
    return PUBLIC_KEY


# --- applying edits

def _int(v):
    return int(v, 0) if isinstance(v, str) else int(v)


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


def _sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(1 << 20):
            h.update(chunk)
    return h.hexdigest()


def _write_atomic(path, data):
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    tmp = f"{path}.{os.getpid()}.map-tmp"
    try:
        with open(tmp, "wb") as f:
            f.write(data)
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.remove(tmp)
        raise


# --- checking and applying a map

def check_map(m, expect, pubkey=None):
    """Raise MapError unless the map is format 1, signed with pubkey (default map_pubkey.PUBLIC_KEY)
    and for the Discord in `expect` ({"build", "platform", "arch", "channel"}; a value of None is not
    checked: the files' hashes still tie the map to the build)."""
    if not isinstance(m, dict) or m.get("format") != FORMAT:
        raise MapError(f"unknown map format {m.get('format') if isinstance(m, dict) else None!r}")
    pub = default_pubkey() if pubkey is None else pubkey
    if not pub:
        raise MapError("no public key to check the map's signature with")
    if not check_signature(m, pub):
        raise MapError("the signature doesn't verify")
    have = m.get("discord") or {}
    for k in ("build", "platform", "arch", "channel"):
        want = (expect or {}).get(k)
        if want is not None and have.get(k) != want:
            raise MapError(f"the map is for {k} {have.get(k)!r}, this Discord is {want!r}")


def symbol_map(m, version):
    """vp-symbols.json as the runtime reads it (runtime/core/symbols.cpp): {"version", "symbols":
    {name: {"rva": int, "head": hex}}, "fields": {name: int}}."""
    return {"version": version,
            "symbols": {n: {"rva": _int(s["rva"]), "head": s["head"]} for n, s in m.get("symbols", {}).items()},
            "fields": dict(m.get("fields", {}))}


def apply_map(m, install_dir, pubkey=None, expect=None, out_dir=None, version=None):
    """Check the map (check_map) and patch its files: stock files in install_dir are patched into
    out_dir (default: in place), files already patched are left as they are. With `version`, also
    writes out_dir/vp-symbols.json from the map's symbols and fields. Returns {file: "patched",
    "already patched" or "unchanged" (no edits, in place)}. Raises MapError, before writing anything, when any check fails."""
    check_map(m, expect, pubkey)
    out_dir = out_dir or install_dir
    edits = {}
    for e in m.get("edits", []):
        edits.setdefault(e.get("file"), []).append(e)
    unknown = set(edits) - set(m.get("files", {}))
    if unknown:
        raise MapError(f"edits for files the map doesn't list: {sorted(unknown)}")
    plan, result = [], {}
    for rel, h in m.get("files", {}).items():
        src = os.path.join(install_dir, *rel.split("/"))
        if not os.path.isfile(src):
            raise MapError(f"{rel}: not in {install_dir}")
        got = _sha256(src)
        stock, patched = h.get("stock_sha256"), h.get("patched_sha256")
        if patched and got == patched and got != stock:
            result[rel] = "already patched"
            if out_dir != install_dir:
                plan.append((rel, None, src))
            continue
        if got != stock:
            raise MapError(f"{rel}: sha256 {got[:16]}... is neither this map's stock nor its patched file")
        with open(src, "rb") as f:
            data = f.read()
        try:
            new = apply_file(data, edits.get(rel, []))
        except ValueError as e:
            raise MapError(f"{rel}: {e}")
        if hashlib.sha256(new).hexdigest() != (patched or stock):
            raise MapError(f"{rel}: the patched file doesn't hash to the map's patched_sha256")
        if new == data and out_dir == install_dir:
            result[rel] = "unchanged"          # no edits for this file: nothing to write in place
            continue
        plan.append((rel, new, src))
        result[rel] = "patched"
    for rel, new, src in plan:
        dst = os.path.join(out_dir, *rel.split("/"))
        if new is None:
            with open(src, "rb") as f:
                new = f.read()
        _write_atomic(dst, new)
    if version:
        _write_atomic(os.path.join(out_dir, "vp-symbols.json"),
                      json.dumps(symbol_map(m, version), indent=2).encode())
    return result


# --- finding a map

def map_name(expect):
    """<channel>-<platform>-<arch>-<build>.json, the name a map has in a maps folder."""
    return f"{expect['channel']}-{expect['platform']}-{expect['arch']}-{expect['build']}.json"


def _load(where):
    if where.startswith(("https://", "http://")):
        req = urllib.request.Request(where, headers={"User-Agent": "cinder-patch-map"})
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.loads(r.read().decode("utf-8"))
    with open(where, encoding="utf-8") as f:
        return json.load(f)


def candidates(expect, dirs=(), env=None):
    """Where to look, in order: $CINDER_MAP_URL (a URL, a map file, or a folder of maps), then each
    folder in dirs. Folders are searched for map_name(expect) when the build, platform, arch and
    channel are all known, else for every *.json."""
    env = os.environ if env is None else env
    out = []
    where = env.get(MAP_URL_ENV, "").strip()
    folders = []
    if where:
        if os.path.isdir(where):
            folders.append(where)
        else:
            out.append(where)
    folders += [d for d in dirs if d and os.path.isdir(d)]
    exact = all((expect or {}).get(k) for k in ("build", "platform", "arch", "channel"))
    for d in folders:
        if exact:
            path = os.path.join(d, map_name(expect))
            if os.path.isfile(path):
                out.append(path)
        else:
            out += sorted(os.path.join(d, n) for n in os.listdir(d) if n.endswith(".json"))
    return out


def find_map(expect, dirs=(), pubkey=None, env=None, accept=None):
    """(map, where, why) for the first map that loads and passes check_map (and `accept(map)`, if
    given, which raises MapError to refuse it), else (None, None, why); why lists each map refused
    on the way."""
    why = []
    for where in candidates(expect, dirs, env):
        try:
            m = _load(where)
            check_map(m, expect, pubkey)
            if accept:
                accept(m)
            return m, where, why
        except MapError as e:
            why.append(f"{where}: {e}")
        except (OSError, ValueError) as e:
            why.append(f"{where}: unreadable ({e})")
    return None, None, why
