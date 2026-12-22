"""Signed fixes for one Discord build (docs/build-fixes.md).

Cinder finds Discord's functions by scanning the build on the user's machine. A fix corrects single
answers of that scan, for one build, until the scanner itself is right:

    {"format": 1, "kind": "cinder-fixes",
     "build": {"platform": "linux", "arch": "x64", "id": "<the linker's build-id>", "discord": "2.0.101989"},
     "serial": 1,
     "fixes": [
       {"symbol": "a", "scan": "0x1000", "use": {"rva": "0x2000", "head": "<first bytes>"}, "why": "..."},
       {"symbol": "b", "scan": null,     "use": {...},                                      "why": "..."},
       {"symbol": "c", "scan": "0x3000", "use": null,    "before": "0.55.0",                "why": "..."},
       {"field":  "d", "scan": 8,        "use": 16,                                         "why": "..."}],
     "signature": "ed25519:..."}

Every fix says what it replaces: it applies only while the scan's answer is exactly `scan` (null: not
found). So a scanner that finds something else, because it got better, is never overruled by an old fix.
`use` null turns the feature off. `before` ends a fix at that Cinder version (for a fault in Cinder
itself, where the address is right).

The file is <base>/<platform>-<arch>-<build id>.json; no file means no fixes. The scan never waits for
the server and works without it. The newest file seen is kept and only a higher serial replaces it, so
withdrawing a fix means publishing the file again without it. Standard library only.
"""
import json
import os
import re
import threading
import time
import urllib.error

import mapapply

FORMAT, KIND = 1, "cinder-fixes"
ENV = "CINDER_FIXES"                    # a base URL, a local file (needs no signature: for trying a fix), or "off"
DEFAULT_BASE = "https://cinder.inimi.dev/fixes"
MAX_BYTES = 1 << 18
MAX_FIXES = 256
MIN_HEAD, MAX_HEAD = 8, 64               # bytes: enough to tell one function from another
_ID = re.compile(r"[0-9a-f]{16,128}\Z")
_NAME = re.compile(r"[a-z][a-z0-9_]{0,95}\Z")
_HEX = re.compile(r"0x[0-9a-f]{1,16}\Z")


class FixError(Exception):
    """The file can't be used: the reason is the message."""


def file_name(platform, arch, build_id):
    return f"{platform}-{arch}-{build_id}.json"


def _int(v):
    return isinstance(v, int) and not isinstance(v, bool)


def check(doc, platform, arch, build_id, signed=True, pubkey=None):
    """Raise FixError unless doc is a well-formed fixes file for this build, signed with pubkey
    (default map_pubkey.PUBLIC_KEY). All or nothing: one malformed fix refuses the file."""
    if not isinstance(doc, dict) or doc.get("kind") != KIND or doc.get("format") != FORMAT:
        raise FixError("not a format 1 fixes file")
    if signed and not mapapply.check_signature(doc, mapapply.default_pubkey() if pubkey is None else pubkey):
        raise FixError("the signature doesn't verify")
    if set(doc) != {"format", "kind", "build", "serial", "fixes", "signature"}:
        raise FixError("it has fields this Cinder doesn't know, or lacks some")
    build = doc["build"]
    if not isinstance(build, dict) or not _ID.match(str(build.get("id"))) or \
            [build.get(k) for k in ("platform", "arch", "id")] != [platform, arch, build_id]:
        raise FixError("it is for another Discord build")
    if not _int(doc["serial"]) or doc["serial"] < 1 or not isinstance(doc["fixes"], list) or len(doc["fixes"]) > MAX_FIXES:
        raise FixError(f"no serial, or no list of at most {MAX_FIXES} fixes")
    seen = set()
    for i, f in enumerate(doc["fixes"]):
        problem = _problem(f)
        if not problem:
            key = (*_target(f), f["scan"])
            problem = "the same thing is fixed twice" if key in seen else None
            seen.add(key)
        if problem:
            raise FixError(f"fix {i + 1}: {problem}")


def _target(f):
    return ("symbol", f["symbol"]) if "symbol" in f else ("field", f["field"])


def _problem(f):
    if not isinstance(f, dict) or not {"scan", "use", "why"} <= set(f) or \
            set(f) - {"symbol", "field", "scan", "use", "why", "before"} or ("symbol" in f) == ("field" in f):
        return "it needs symbol or field, scan, use and why, and nothing else but before"
    kind, name = _target(f)
    if not isinstance(name, str) or not _NAME.match(name):
        return "bad name"
    if not isinstance(f["why"], str) or not f["why"].strip():
        return f"{name}: no reason given"
    if "before" in f and _version(f["before"]) is None:
        return f"{name}: bad version"
    scan, use = f["scan"], f["use"]
    if kind == "symbol":
        ok = (scan is None or isinstance(scan, str) and _HEX.match(scan)) and (use is None or (
            isinstance(use, dict) and set(use) == {"rva", "head"} and isinstance(use["rva"], str)
            and _HEX.match(use["rva"]) and int(use["rva"], 16) and isinstance(use["head"], str)
            and re.fullmatch(r"(?:[0-9a-f]{2}){%d,%d}" % (MIN_HEAD, MAX_HEAD), use["head"])))
        same = use is not None and scan is not None and int(use["rva"], 16) == int(scan, 16) if ok else False
    else:
        ok = all(v is None or _int(v) for v in (scan, use))
        same = scan is not None and scan == use
    if not ok:
        return f"{name}: bad address or number"
    if same or scan is None and use is None:
        return f"{name}: it changes nothing"
    return None


def _version(v):
    m = re.match(r"(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?![\d.])", v) if isinstance(v, str) else None
    return tuple(map(int, m.groups())) if m else None


def apply(scan, doc, version=None):
    """(map, applied) for a scan's map ({"version", "symbols", "fields"}, left as it is) with doc's
    fixes for a Cinder of that version. applied: [(name, "corrected" | "added" | "off", why)]."""
    symbols, fields, applied = dict(scan["symbols"]), dict(scan["fields"]), []
    for f in (doc or {}).get("fixes", ()):
        kind, name = _target(f)
        table, was, use = (symbols, f["scan"], f["use"]) if kind == "symbol" else (fields, f["scan"], f["use"])
        if kind == "symbol":
            found = scan["symbols"][name]["rva"] if name in scan["symbols"] else None
            was = None if was is None else int(was, 16)
            use = use and {"rva": int(use["rva"], 16), "head": use["head"]}
        else:
            found = scan["fields"].get(name)
        if found != was:
            continue            # this scanner answers differently from the one the fix is about
        if "before" in f and version and _version(version) and _version(version) >= _version(f["before"]):
            continue
        if use is None:
            del table[name]
        else:
            table[name] = use
        applied.append((name, "off" if use is None else "added" if was is None else "corrected", f["why"]))
    return {**scan, "symbols": symbols, "fields": fields}, applied


class Lookup:
    """The fixes for one build: the copy kept in <root>/fixes, and the server's, asked for on a thread
    from the moment this is made. Never raises and never holds anything up longer than result() is
    told to wait."""

    def __init__(self, platform, arch, build_id, root, env=None, opener=None, pubkey=None, timeout=10.0):
        self.key, self.pubkey, self.opener = (platform, arch, build_id), pubkey, opener
        self.kept = os.path.join(root, "fixes", file_name(*self.key))
        self.answered, self.notes, self._new = False, [], None
        self.where = ((os.environ if env is None else env).get(ENV) or "").strip() or DEFAULT_BASE
        self._thread = None
        if self.where.startswith(("https://", "http://")) and _ID.match(build_id):
            self._stop = time.monotonic() + timeout
            self._thread = threading.Thread(target=self._ask, name="cinder-fixes", daemon=True)
            self._thread.start()

    def _ask(self):
        url = f"{self.where.rstrip('/')}/{file_name(*self.key)}"
        try:
            self._new = mapapply._get(url, MAX_BYTES, self._stop, self.opener)
            self.answered = True
        except urllib.error.HTTPError as e:
            self.answered = e.code == 404       # no fixes for this build: the usual answer
            if not self.answered:
                self.notes.append(f"{url}: {e}")
        except Exception as e:                  # noqa: BLE001  (offline, DNS, timeouts, HTTPException, ...)
            self.notes.append(f"{url}: {type(e).__name__}: {e}")

    def _read(self, raw, where, signed=True):
        try:
            doc = json.loads(raw.decode("utf-8"))
            check(doc, *self.key, signed=signed, pubkey=self.pubkey)
            return doc
        except (FixError, ValueError, RecursionError) as e:
            self.notes.append(f"{where} refused: {e}")
            return None

    def result(self, wait):
        """The fixes file to use now, or None, waiting at most `wait` seconds for the server. A newer
        one from the server is kept for the next starts."""
        if self.where.lower() in mapapply.OFF:
            return None
        if self._thread is None:                # a local file, to try a fix before it is signed
            try:
                with open(self.where, "rb") as f:
                    return self._read(f.read(MAX_BYTES), self.where, signed=False)
            except OSError as e:
                self.notes.append(f"{self.where}: {e}")
                return None
        self._thread.join(wait)
        kept = None
        try:
            with open(self.kept, "rb") as f:
                kept = self._read(f.read(MAX_BYTES), self.kept)
        except OSError:
            pass
        raw = None if self._thread.is_alive() else self._new
        new = raw and self._read(raw, "the server's file")
        if not new or kept and new["serial"] <= kept["serial"]:
            return kept
        try:
            os.makedirs(os.path.dirname(self.kept), exist_ok=True)
            mapapply._write_atomic(self.kept, raw)
        except OSError as e:
            self.notes.append(f"used, but not kept: {e}")
        return new
