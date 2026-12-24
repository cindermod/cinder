"""Install a signed prebuilt patch map (docs/patch-maps.md, issue #173) instead of scanning Discord.

A map is applied only when its Ed25519 signature verifies against map_pubkey.PUBLIC_KEY, its
discord{build, platform, arch, channel} match the installed Discord, and every file it lists hashes
to its stock_sha256 (patched) or its patched_sha256 (already patched, left alone). The patched bytes
must then hash to patched_sha256; each file is written whole to a temp file and renamed. Nothing is
written until every file has been checked, so a refused map changes nothing.

Maps are looked for in $CINDER_MAP_URL, the local maps folders, then the hosted map tree
(DEFAULT_MAP_BASE: <base>/index.json and <base>/<name>.json), within HOSTED_DEADLINE seconds. A
hosted map is checked like any other and cached in the local maps folder, and takes the place of a
local one only when it supersedes it. When the server is down or has no map, the local map is used,
or without one the lookup just finds nothing and the local scan runs.

A map is stale when it was made by finders that never looked for a symbol this Cinder knows
(not_looked_for). It is used all the same, and refresh_build takes a newer one later.

Pure stdlib: the signature is checked with PyNaCl when it is installed, else with ed25519.py.
tools/patchmap.py (building, signing, checking maps) imports the shared parts from here.
"""
import base64
import contextlib
import hashlib
import json
import os
import re
import struct
import sys
import tempfile
import threading
import time

FORMAT = 1
SIG_PREFIX = "ed25519:"
MAP_URL_ENV = "CINDER_MAP_URL"
# The hosted map tree (docs/patch-maps.md, "Hosted maps"): <base>/index.json and <base>/<name>.json.
# CINDER_MAP_URL overrides it (an https URL not ending in .json is another base; "off" turns
# remote maps off).
DEFAULT_MAP_BASE = "https://cinder.inimi.dev/maps"
# Seconds for the whole hosted lookup (index and maps). Without a map Linux scans for a few seconds, Windows
# for minutes; and on a new Windows the first request also fetches the server's root certificate (net.py).
HOSTED_DEADLINE = 20.0 if sys.platform == "win32" else 5.0
MAX_INDEX_BYTES = 1 << 20
MAX_MAP_BYTES = 16 << 20
MAX_HOSTED_TRIES = 3                    # maps downloaded per lookup when the name isn't known (Linux)
REFRESH_EVERY = 6 * 3600                # seconds between looks for a newer map (Linux: stale maps only)
OLDER_THAN_SCAN = 7 * 86400              # how much older than Cinder's own scan a build's first map may be
REFRESH_DEADLINE = 60.0                 # that look runs in the background: it can wait for a slow server
OFF = ("off", "none", "0")
_TOKEN = re.compile(r"[a-z0-9][a-z0-9._]{0,63}\Z")    # a channel, platform, arch or build in a map name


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
    except (ValueError, TypeError, RecursionError):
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
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path) or ".")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.remove(tmp)
        raise


# --- checking and applying a map

# Revocations ship with the trusted client, never with the unsigned hosted index.
# Each entry is SHA-256 over signing_bytes, so reformatting or re-signing cannot restore it, with the
# symbols that are at a wrong place in that map. A client takes a newer map or scans Discord itself;
# only when it can do neither, what is right in the map still counts (without_wrong).
_WRONG_TWINS = ("ui_select_option_new_str", "click_hitbox_is_hovered")     # fixed in #370 and #257
REVOKED_MAPS = {
    "bcd5756abb9c987be259454a6721c217e80f2a0ce5bace1e8398462fe7868640": _WRONG_TWINS,    # ptb-linux-x64-2.0.101966
    "eb8ff69aa184ada5af8eee15d03f8c7c71e14117069f389bf75ab00834c8b03d": _WRONG_TWINS,    # canary-linux-x64-2.0.102033
}
# What a map's edits may be for, spelled exactly like this. "app-access" and "app-access-off" are missing on
# purpose: only the user's own setting changes who Discord lets in.
MAP_PATCHES = ("crash-reports-off", "krisp-host-check", "entry-loader")
ACCESS_BYTES = bytes.fromhex("0f94c0"), bytes.fromhex("b00190")   # phxpatch.ACCESS_STOCK, ACCESS_OPEN
VERSION_FLOOR = (0, 96, 0)  # source checkout or package without version.txt


def _version(v):
    if not isinstance(v, str) or not re.fullmatch(r"[0-9]{1,9}\.[0-9]{1,9}\.[0-9]{1,9}", v):
        raise MapError("invalid Cinder version")
    return tuple(map(int, v.split(".")))


def _client_version():
    if not getattr(sys, "frozen", False):
        folder = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    elif sys.platform == "darwin":       # Cinder.app/Contents/Resources: beside the program it can't be signed
        folder = os.path.join(os.path.dirname(os.path.dirname(sys.executable)), "Resources")
    else:
        folder = os.path.dirname(sys.executable)
    try:
        with open(os.path.join(folder, "version.txt"), encoding="utf-8") as f:
            return _version(f.read(128).strip().split("+", 1)[0])
    except FileNotFoundError:
        return VERSION_FLOOR


def _parts(rel):
    if not isinstance(rel, str) or not rel or any(ord(c) < 32 or c in "\\:" for c in rel):
        raise MapError("invalid map file path")
    parts = rel.split("/")
    for part in parts:
        if not part or part.endswith((".", " ")) or re.fullmatch(
                r"(?i)(con|prn|aux|nul|com[1-9]|lpt[1-9])", part.split(".")[0]):
            raise MapError("invalid map file path")
    return parts


def _inside(root, rel):
    root = os.path.realpath(root)
    path = os.path.join(root, *_parts(rel))
    try:
        if os.path.commonpath((root, os.path.realpath(path))) == root:
            return path
    except ValueError:
        pass
    raise MapError("map file resolves outside the selected folder")


def revoked(m):
    """None, or the symbols a revoked map has at a wrong place (empty: nothing in it can be trusted)."""
    return REVOKED_MAPS.get(hashlib.sha256(signing_bytes(m)).hexdigest())


def without_wrong(m):
    """A revoked map without the symbols that are wrong in it, for this start only: it has no valid
    signature any more. None when nothing in it can be trusted."""
    wrong = revoked(m)
    if not wrong:
        return None
    return {**m, "symbols": {n: s for n, s in m["symbols"].items() if n not in wrong},
            "missing": sorted({*(m.get("missing") or ()), *wrong}), "signature": None}


def check_map(m, expect, pubkey=None, only_revoked=False):
    """Raise MapError unless the map is format 1, signed with pubkey (default map_pubkey.PUBLIC_KEY)
    and for the Discord in `expect` ({"build", "platform", "arch", "channel"}; a value of None is not
    checked: the files' hashes still tie the map to the build). A revoked map is refused, and with
    only_revoked every other one."""
    if not isinstance(m, dict) or m.get("format") != FORMAT:
        raise MapError(f"unknown map format {m.get('format') if isinstance(m, dict) else None!r}")
    pub = default_pubkey() if pubkey is None else pubkey
    if not pub:
        raise MapError("no public key to check the map's signature with")
    if not check_signature(m, pub):
        raise MapError("it isn't signed with the key this Cinder trusts")
    if m.get("status") not in ("verified-static", "verified", "supported"):
        raise MapError("unapproved map status")
    if _version(m.get("cinder_min")) > _client_version():
        raise MapError("map requires a newer Cinder")
    wrong = revoked(m)
    if wrong is not None and not only_revoked:
        raise MapError("this map was revoked" + (f": it has {' and '.join(wrong)} at a wrong place" if wrong else ""))
    if wrong is None and only_revoked:
        raise MapError("this map was not revoked")
    if not isinstance(m.get("files"), dict) or not isinstance(m.get("discord"), dict):
        raise MapError("invalid map metadata")
    removed = m.get("removed", [])
    if not isinstance(removed, list) or not all(isinstance(n, str) for n in removed):
        raise MapError("invalid map removals")
    seen = set()
    for rel, hashes in m["files"].items():
        _parts(rel)
        if rel.casefold() in seen or not isinstance(hashes, dict):
            raise MapError("duplicate or malformed map file")
        seen.add(rel.casefold())
    if not isinstance(m.get("edits", []), list):
        raise MapError("invalid map edits")
    for edit in m.get("edits", []):
        _parts(edit.get("file") if isinstance(edit, dict) else None)
        # Only the user's own setting changes who Discord lets in (update.py), so a map can bring neither
        # that patch nor its bytes under a name it may use (_opens_gate).
        name = edit.get("patch")
        if name not in MAP_PATCHES:
            raise MapError(f"a map can't bring the patch {name!r}: only {', '.join(MAP_PATCHES)}")
        for k in ("offset", "rva"):   # below 0 Python counts from the end of the file: a second name for a place
            try:
                below = k in edit and _int(edit[k]) < 0
            except (TypeError, ValueError, OverflowError):
                raise MapError(f"a map's edit has no number as its {k}") from None
            if below:
                raise MapError(f"a map's edit has a negative {k}")
    if _opens_gate(m.get("edits", [])):
        raise MapError("a map can't change who Discord lets in")
    have = m["discord"]
    for k in ("build", "platform", "arch", "channel"):
        want = (expect or {}).get(k)
        if want is not None and have.get(k) != want:
            raise MapError(f"the map is for {k} {have.get(k)!r}, this Discord is {want!r}")


def _opens_gate(edits):
    """Whether the byte edits together make the app-access patch's change, whatever they are called and
    however it is split up. Values that can't be read are apply_file's to refuse."""
    was, now = {}, {}   # (file, offset): the byte before all edits, and after them
    for e in edits:
        try:
            at, old, new = _int(e["offset"]), bytes.fromhex(e["old"]), bytes.fromhex(e["new"])
        except (KeyError, TypeError, ValueError):
            continue
        if len(old) != len(new):   # everything after it would move, and nobody could tell what changes
            raise MapError("a map's edit changes the length")
        for i in range(len(old)):
            was.setdefault((e["file"], at + i), old[i])
            now[e["file"], at + i] = new[i]
    return any(tuple(bytes(d[f, at + i] for i in range(3)) for d in (was, now)) == ACCESS_BYTES
               for f, at in was if (f, at + 1) in was and (f, at + 2) in was)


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
        src = _inside(install_dir, rel)
        _inside(out_dir, rel)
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
        dst = _inside(out_dir, rel)
        if new is None:
            with open(src, "rb") as f:
                new = f.read()
        _write_atomic(dst, new)
    if version:
        _write_atomic(os.path.join(out_dir, "vp-symbols.json"),
                      json.dumps(symbol_map(m, version), indent=2).encode())
    return result


# --- stale maps

# The finders behind each map platform (cinder_symbols' letters).
FINDERS = {"win": "w", "linux": "l", "osx": "m", "ios": "m", "android": "m"}
NOT_LOOKED_FOR = "the signed patch map was made before Cinder looked for it"
WRONG_IN_MAP = "it is at a wrong place in the only signed patch map there is"


def not_needed(m):
    """The names in the map's not_in_this_build ({symbol: why Cinder doesn't need it there}). The reasons are
    for people. Signing and publishing check them; here anything odd counts as nothing, never as an error."""
    why = m.get("not_in_this_build")
    return set(why) if isinstance(why, dict) else set()


def not_looked_for(m):
    """The symbols this Cinder's finders look for on the map's platform that the finders behind the
    map never did, sorted; the map is stale when there are any. A map says what became of every
    symbol its finders knew: found (symbols) or not in this build (missing, or not_in_this_build with
    the reason). One in none of them wasn't known yet. crash_reports_gate_branch_2 and up don't count
    (a build has as many as it has)."""
    import cinder_symbols                # plain data
    known = set(m.get("symbols") or {}) | set(m.get("missing") or ()) | not_needed(m)
    letter = FINDERS.get((m.get("discord") or {}).get("platform"))
    return sorted(n for n in (cinder_symbols.declared(letter) if letter else ())
                  if n not in known and not n.startswith("crash_reports_gate_branch_"))


def made(m):
    """When the map was made (signed; seconds since 1970), or 0 for a map from before "made"."""
    t = m.get("made")
    return t if isinstance(t, int) and not isinstance(t, bool) and t > 0 else 0


def supersedes(m, than_made, than_lacks):
    """Whether map m may take the place of one for the same Discord with that made() and
    not_looked_for(): never older, never lacking a symbol the other's finders looked for, and better
    in one of the two. Whoever controls the server can offer any map ever signed, so this is what
    keeps an old one from replacing a newer one."""
    t, lacks, than_lacks = made(m), set(not_looked_for(m)), set(than_lacks)
    return t >= than_made and lacks <= than_lacks and (t > than_made or lacks < than_lacks)


def build_record(m, where):
    """What build.json says about a build made from the map: its symbols, what the map lists as
    missing (not what it says Cinder doesn't need), and patch_map, from which refresh_build tells a stale build and a newer map."""
    return {
        "symbols": {n: {"rva": hex(_int(s["rva"])), "head": s["head"]} for n, s in m.get("symbols", {}).items()},
        "warnings": [{"patch": f"symbol:{n}", "error": "not in the patch map"} for n in m.get("missing", [])],
        "patch_map": {"from": where, "status": m.get("status"), "discord": m["discord"],
                      "signature": (m.get("signature") or "")[:24], "made": made(m),
                      "not_looked_for": not_looked_for(m)},
    }


def _same_edits(m, info):
    """Whether a build's byte edits are the map's. A build from a scan notes them in its own way (a reason,
    no file offset), and the app-access patch is the user's setting, which no map brings."""
    def plain(e):
        drop = ("why",) if "kind" in e else ("why", "offset")
        return {**{k: v for k, v in e.items() if k not in drop}, "file": str(e.get("file")).replace("\\", "/")}
    return [plain(e) for e in m.get("edits", [])] == [plain(e) for e in info.get("edits") or []
                                                      if e.get("patch") != "app-access"]


def _scanned(info):
    """When a build was made, by its build.json (seconds since 1970); now when that can't be read."""
    try:
        return time.mktime(time.strptime(info["built"], "%Y-%m-%dT%H:%M:%S"))
    except (KeyError, TypeError, ValueError, OverflowError):
        return time.time()


def refresh_build(build_dir, cache_dir, lock=contextlib.nullcontext, expect=None, **kw):
    """Look for a newer map for a Windows build, also one that Cinder's own scan made, and put its
    symbols and fields into the build: vp-symbols.json, which the runtime reads at Discord's next
    start, and build.json. Discord's files in the build stay as they are, so Discord may be running.
    The map must have every symbol and field the build has, but for those it takes away by name
    ("removed"), and supersede the map the build is from. One for a build from a scan may be at most
    OLDER_THAN_SCAN older than the scan: a map comes out a while after it was made, but whoever controls
    the server can also offer one that is long out of date.
    Returns (symbols gained, why nothing changed); (None, "") when this build takes no other map: it
    failed, has no runtime, or is from a map of the user's own ("own_map").
    lock: a context manager held while the build is written, not while the server is asked. expect:
    the Discord to look for when the build isn't from a map. kw: for find_map. A map whose edits
    differ from the build's only waits in cache_dir for the next build."""
    path, symbols = os.path.join(build_dir, "build.json"), os.path.join(build_dir, "vp-symbols.json")

    def read():
        with open(path, encoding="utf-8") as f, open(symbols, encoding="utf-8") as g:
            return json.load(f), json.load(g)
    info, have = read()
    used = info.get("patch_map") or {}
    if info.get("status") != "ok" or not info.get("runtime") or info.get("own_map") or not (used or expect):
        return None, ""

    def accept(m):
        import cinder_symbols                # plain data
        gone = set(m.get("removed") or ()) - set(cinder_symbols.required("w"))
        lost = sorted(n for k in ("symbols", "fields") for n in have.get(k) or {} if n not in (m.get(k) or {}) and n not in gone)
        if lost:
            raise MapError(f"it lacks {', '.join(lost)}, which this build has")
        if not used and made(m) < _scanned(info) - OLDER_THAN_SCAN:
            raise MapError("much older than Cinder's own scan of this Discord")
        if used and not supersedes(m, made(used), used.get("not_looked_for") or ()):
            raise MapError("no newer than the map in use, or made by older finders")
    expect = used.get("discord") or expect
    # what isn't worth another download: the map in the cache, else the file the build is from (a release's maps folder)
    kept = next((p for p in (os.path.join(cache_dir, map_name(expect)), used.get("from")) if isinstance(p, str) and os.path.isfile(p)), None)
    m, where, why = find_map(expect, [cache_dir], accept=accept, hosted=True, cache_dir=cache_dir,
                             have=_sha256(kept) if kept else None,
                             **{"deadline": REFRESH_DEADLINE, **kw})
    if m is None:
        return [], "; ".join(why) or "no newer map yet"
    with lock():
        if read() != (info, have):
            return [], "the build changed meanwhile"
        stock = {rel.replace("\\", "/"): h for rel, h in info.get("sources", {}).items()}
        if {f: h.get("stock_sha256") for f, h in m["files"].items()} != stock:
            return [], f"{where} is for other files of Discord than this build's"
        if not _same_edits(m, info):
            return [], f"{where} also changes how Discord's files are patched: the next build uses it"
        new = build_record(m, where)
        new["patch_map"]["files"] = used.get("files")
        new["warnings"] += [w for w in info.get("warnings") or [] if not str(w.get("patch")).startswith("symbol:")]
        _write_atomic(symbols, json.dumps(symbol_map(m, info["version"]), indent=2).encode())
        _write_atomic(path, json.dumps({**info, "scan": None, **new}, indent=2).encode())
    return sorted(set(m.get("symbols", {})) - set(have.get("symbols") or {})), ""


def _pe_reader(f):
    """read(rva, size) for the open 64-bit PE file f, or MapError when it isn't one."""
    try:
        f.seek(0x3c)
        at, = struct.unpack("<I", f.read(4))
        f.seek(at)
        sig, count, opt = struct.unpack("<4s2xH12xH2x", f.read(24))
        f.seek(at + 24 + opt)
        table = [struct.unpack("<8x4I16x", f.read(40)) for _ in range(min(count, 96))]
    except struct.error:
        sig = None
    if sig != b"PE\0\0":
        raise MapError("Discord's program can't be read")

    def read(rva, size):
        for _, start, raw, off in table:
            if start <= rva and rva + size <= start + raw:
                f.seek(off + rva - start)
                return f.read(size)
        return None
    return read


def check_fit(m, folder, exe, required=()):
    """Raise MapError unless the map fits the unpatched Windows Discord in folder exactly: every file
    has the hash the map is for, every symbol's first bytes are in the program exe where the map says,
    and no symbol in `required` is missing. For a map that check_map has passed."""
    lacks = [n for n in required if n not in (m.get("symbols") or {})]
    if lacks:
        raise MapError(f"it lacks {', '.join(lacks)}")
    if exe not in m["files"]:
        raise MapError(f"it isn't for {exe}")
    for rel, h in m["files"].items():
        path = _inside(folder, rel)
        if not os.path.isfile(path) or _sha256(path) != h.get("stock_sha256"):
            raise MapError(f"{rel}: not the file the map is for")
    with open(os.path.join(folder, exe), "rb") as f:
        read = _pe_reader(f)
        for name, s in m["symbols"].items():
            try:
                rva, head = _int(s["rva"]), bytes.fromhex(s["head"])
            except (KeyError, TypeError, ValueError):
                raise MapError(f"{name}: its place can't be read") from None
            if not head or read(rva, len(head)) != head:
                raise MapError(f"{name}: other bytes at its place in {exe}")


# --- finding a map

def map_name(expect):
    """<channel>-<platform>-<arch>-<build>.json, the name a map has in a maps folder."""
    return f"{expect['channel']}-{expect['platform']}-{expect['arch']}-{expect['build']}.json"


def _load(where):
    if where.startswith(("https://", "http://")):
        return json.loads(_get(where, MAX_MAP_BYTES, time.monotonic() + 30).decode("utf-8"))
    with open(where, encoding="utf-8") as f:
        return json.load(f)


def _get(url, limit, deadline, opener=None):
    """The body of url, at most `limit` bytes, read before `deadline` (time.monotonic()); raises
    OSError otherwise. Each socket wait is bounded by the time left."""
    left = deadline - time.monotonic()
    if left <= 0:
        raise OSError(f"{url}: out of time")
    import urllib.request   # here: they take most of this module's import time, and most starts ask nothing
    import net
    req = urllib.request.Request(url, headers={"User-Agent": "cinder-patch-map"})
    with (opener or net.urlopen)(req, timeout=left) as r:
        out = bytearray()
        while chunk := r.read(1 << 16):
            out += chunk
            if len(out) > limit:
                raise OSError(f"{url}: more than {limit} bytes")
            if time.monotonic() > deadline:
                raise OSError(f"{url}: out of time")
        return bytes(out)


def map_source(env=None):
    """What $CINDER_MAP_URL says: ("base", url) for a hosted map tree (also when it is unset: the
    DEFAULT_MAP_BASE), ("map", url) for a URL of one map (ending in .json), ("path", p) for a map
    file or a folder of maps, ("off", None) for "off"/"none"/"0" (no remote maps at all)."""
    env = os.environ if env is None else env
    where = env.get(MAP_URL_ENV, "").strip()
    if not where:
        return ("base", DEFAULT_MAP_BASE) if DEFAULT_MAP_BASE else ("off", None)
    if where.lower() in OFF:
        return ("off", None)
    if where.startswith(("https://", "http://")):
        path = where.split("?", 1)[0].split("#", 1)[0]
        return ("map", where) if path.lower().endswith(".json") else ("base", where.rstrip("/"))
    return ("path", where)


def candidates(expect, dirs=(), env=None):
    """Where to look, in order: $CINDER_MAP_URL when it names one map (a URL or a file) or a folder
    of maps, then each folder in dirs. Folders are searched for map_name(expect) when the build,
    platform, arch and channel are all known, else for every *.json. A hosted map tree (a base URL)
    is not here: find_map asks it last (hosted_maps)."""
    kind, where = map_source(env)
    out, folders = [], []
    if kind == "map":
        out.append(where)
    elif kind == "path":
        if os.path.isdir(where):
            folders.append(where)
        else:
            out.append(where)
    folders += [d for d in dirs if d and os.path.isdir(d)]
    exact = _exact(expect)
    for d in folders:
        if exact:
            path = os.path.join(d, map_name(expect))
            if os.path.isfile(path):
                out.append(path)
        else:
            out += sorted(os.path.join(d, n) for n in os.listdir(d) if n.endswith(".json"))
    return out


def _exact(expect):
    return all((expect or {}).get(k) for k in ("build", "platform", "arch", "channel"))


# --- the hosted map tree

def _hosted_names(index, expect, files_hint=None):
    """The map names to download from a hosted index.json. The index isn't signed, so it is only a
    hint: each name is rebuilt from safe tokens (map_name), and every downloaded map is still
    checked in full. With the build and channel known the name is map_name(expect), if the index
    lists it as signed; else (Linux) the signed entries for this platform and arch whose "files"
    give a stock sha256 in files_hint ({file name: sha256}), newest build first."""
    if not isinstance(index, dict) or index.get("format") != 1 or not isinstance(index.get("maps"), list):
        raise ValueError("not a format 1 map index")
    entries = {}
    for e in index["maps"]:
        if not isinstance(e, dict) or not e.get("signed") or not isinstance(e.get("discord"), dict):
            continue
        d = {k: e["discord"].get(k) for k in ("channel", "platform", "arch", "build")}
        if not all(isinstance(v, str) and _TOKEN.match(v) for v in d.values()) or e.get("name") != map_name(d):
            continue
        entries[map_name(d)] = (d, e)
    if _exact(expect):
        name = map_name(expect)
        return [(name, entries[name][1].get("sha256"))] if name in entries else []
    hint = {k: str(v).lower() for k, v in (files_hint or {}).items()}
    out = []
    for name, (d, e) in entries.items():
        if any(expect.get(k) and d[k] != expect[k] for k in ("platform", "arch", "channel", "build")):
            continue
        files = e.get("files") if isinstance(e.get("files"), dict) else {}
        if hint and not any(hint.get(str(rel).rsplit("/", 1)[-1]) == str(h).lower() for rel, h in files.items()):
            continue
        out.append((d["build"], name, e.get("sha256")))
    out.sort(key=lambda t: [int(x) if x.isdigit() else 0 for x in t[0].split(".")], reverse=True)
    return [(n, h) for _, n, h in out[:MAX_HOSTED_TRIES]]


def hosted_maps(base, expect, files_hint=None, deadline=None, opener=None, have=None):
    """[(url, bytes or None, why)] for the maps the hosted tree at base offers for expect (without
    one whose sha256 in the index is `have`: the caller has that map already), all read in a background thread that is given up after `deadline` seconds (HOSTED_DEADLINE), so a slow
    DNS lookup or server never holds up the install. Raises OSError when the index can't be had in
    time; nothing here is trusted until find_map has checked it."""
    deadline = HOSTED_DEADLINE if deadline is None else deadline
    stop = time.monotonic() + deadline
    box = {}

    def run():
        try:
            index = json.loads(_get(f"{base}/index.json", MAX_INDEX_BYTES, stop, opener).decode("utf-8"))
            got = []
            for name, want in _hosted_names(index, expect, files_hint):
                if have and want == have:
                    continue
                url = f"{base}/{name}"
                try:
                    raw = _get(url, MAX_MAP_BYTES, stop, opener)
                except Exception as e:          # noqa: BLE001  (HTTPException, timeouts, ...)
                    got.append((url, None, f"unreadable ({type(e).__name__}: {e})"))
                    continue
                if isinstance(want, str) and hashlib.sha256(raw).hexdigest() != want.lower():
                    got.append((url, None, "its sha256 isn't the one in index.json"))
                    continue
                got.append((url, raw, ""))
            box["maps"] = got
        except Exception as e:                  # noqa: BLE001
            box["error"] = f"{type(e).__name__}: {e}"

    t = threading.Thread(target=run, name="cinder-hosted-maps", daemon=True)
    t.start()
    t.join(max(0.0, stop - time.monotonic()) + 0.2)
    if t.is_alive() or "maps" not in box and "error" not in box:
        raise OSError(f"{base}: no answer within {deadline:g} s")
    if "error" in box:
        raise OSError(f"{base}/index.json: {box['error']}")
    return box["maps"]


def find_map(expect, dirs=(), pubkey=None, env=None, accept=None, hosted=False, cache_dir=None,
             files_hint=None, deadline=None, opener=None, only_revoked=False, have=None):
    """(map, where, why) for a map that loads and passes check_map (and `accept(map)`, if given, which
    raises MapError to refuse it), else (None, None, why); why lists each map refused on the way.
    That is the first one when $CINDER_MAP_URL names a map or a folder, else the best local one
    (supersedes).

    hosted: also ask the hosted map tree (map_source: DEFAULT_MAP_BASE or the base $CINDER_MAP_URL
    names) within `deadline` seconds. A hosted map that passes, and supersedes the local one if there
    is one, is written to cache_dir as map_name (so the next lookup finds it locally). A server that
    is down, slow or has no map leaves the local map in use, or without one only adds a line to why. files_hint: {file name: sha256} picks the map when the build
    isn't known (Linux). have: the SHA-256 of a map file that isn't worth downloading again."""
    why, best = [], None
    kind, base = map_source(env)
    for where in candidates(expect, dirs, env):
        try:
            m = _load(where)
            check_map(m, expect, pubkey, only_revoked)
            if accept:
                accept(m)
            if kind in ("map", "path"):
                return m, where, why
            if best is None or supersedes(m, made(best[0]), not_looked_for(best[0])):
                best = (m, where)
        except MapError as e:
            why.append(f"{where}: {e}")
        except (OSError, ValueError, RecursionError) as e:
            why.append(f"{where}: unreadable ({e})")
    local = (*(best or (None, None)), why)
    if not hosted or kind != "base":
        return local
    try:
        offered = hosted_maps(base, expect, files_hint, deadline, opener, _sha256(best[1]) if best else have)
    except OSError as e:
        if not best:
            why.append(f"hosted maps: {e}")
        return local
    if not offered and not best:
        why.append(f"hosted maps: {base} has no signed map for this Discord")
    for url, raw, problem in offered:
        if raw is None:
            why.append(f"{url}: {problem}")
            continue
        try:
            m = json.loads(raw.decode("utf-8"))
            check_map(m, expect, pubkey, only_revoked)
            d = m.get("discord") or {}
            if not all(isinstance(d.get(k), str) and _TOKEN.match(d[k]) for k in ("channel", "platform", "arch", "build")) \
                    or url.rsplit("/", 1)[-1] != map_name(d):
                raise MapError("its discord block doesn't match its name")
            if accept:
                accept(m)
            if best and not supersedes(m, made(best[0]), not_looked_for(best[0])):
                raise MapError(f"no newer than {best[1]}, or made by older finders")
        except MapError as e:
            why.append(f"{url}: {e}")
            continue
        except (ValueError, RecursionError) as e:
            why.append(f"{url}: unreadable ({e})")
            continue
        if cache_dir:
            try:
                _write_atomic(os.path.join(cache_dir, map_name(m["discord"])), raw)
            except OSError as e:
                why.append(f"{url}: used, but not cached ({e})")
        return m, url, why
    return local
