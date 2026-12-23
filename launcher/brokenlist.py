"""The signed list of what a new Discord version broke (docs/patch-maps.md, "The off list").

<base>/broken.json turns single plugins or parts of Cinder off for one Discord version until a Cinder
update fixes them. It can turn nothing on and holds no addresses. The launcher asks for it each time it
starts Discord; begin() does that beside its other work, and wait() holds the start up for ASK_SECS
at most. An answer that comes later is kept for the next start. When the server didn't answer in time or
couldn't be reached, starts in the hour after that still ask, but wait only DOWN_SECS.

In Cinder's folder:
  broken-list.json  the newest list that checked, as signed. An older one never takes its place, and
                    it stays in use while the server can't be reached
  blocked.json      what the runtime reads (runtime/core/broken.h): that list without the entries the
                    installed Cinder already fixes
  broken-list.down  when the server last failed to answer (seconds since 1970)

A list counts only with a valid signature by the map key. Its signed bytes start with PREFIX, and a
map's with "{", so neither passes as the other. CINDER_MAP_URL=off turns all of this off. Nothing here
ever raises: without a usable list, Discord starts as if there were none. Pure stdlib.
"""
import base64
import contextlib
import hashlib
import json
import logging
import os
import threading
import time
import urllib.error

import mapapply

log = logging.getLogger("cinder")

NAME = "broken.json"
KIND = "cinder-broken"
PREFIX = b"cinder-broken-1\n"
KEPT = "broken-list.json"
FOR_CORE = "blocked.json"
DOWN = "broken-list.down"
MAX_BYTES = 48 << 10        # (the runtime reads at most 64 KB)
MAX_ENTRIES = 200
ASK_SECS = 2.0              # what a start waits for the server at most
DOWN_SECS = 0.3             # and when it didn't answer within the last DOWN_FOR seconds
DOWN_FOR = 3600
READ_SECS = 30.0            # how long the answer may take before it is given up


class ListError(Exception):
    """The list can't be used: the reason is the message."""


def signing_bytes(m):
    return PREFIX + mapapply.canonical_json({k: v for k, v in m.items() if k != "signature"})


def check(m, pubkey=None):
    """Raise ListError unless m is a list signed with pubkey (default: the map key)."""
    if not isinstance(m, dict) or m.get("format") != 1 or m.get("kind") != KIND:
        raise ListError("not a format 1 list")
    made, entries, sig = m.get("made"), m.get("entries"), m.get("signature")
    if not isinstance(made, int) or isinstance(made, bool) or made <= 0:
        raise ListError("it doesn't say when it was made")
    if not isinstance(entries, list) or len(entries) > MAX_ENTRIES:
        raise ListError("no list of entries, or too many")
    if not isinstance(sig, str) or not sig.startswith(mapapply.SIG_PREFIX):
        raise ListError("unsigned")
    import ed25519
    try:
        mapapply.check_plain(m)
        pub = base64.b64decode(mapapply.default_pubkey() if pubkey is None else pubkey, validate=True)
        good = ed25519.verify(pub, signing_bytes(m), base64.b64decode(sig[len(mapapply.SIG_PREFIX):], validate=True))
    except (ValueError, TypeError, RecursionError):
        good = False
    if not good:
        raise ListError("the signature doesn't verify")


def parse(raw, pubkey=None):
    """The checked list in these bytes, or ListError."""
    if len(raw) > MAX_BYTES:
        raise ListError(f"more than {MAX_BYTES >> 10} KB")
    try:
        m = json.loads(raw.decode("ascii"))
    except (ValueError, RecursionError):
        raise ListError("not JSON") from None
    check(m, pubkey)
    return m


def version(text):
    """(1, 2, 3) of "1.2.3", else None."""
    try:
        return mapapply._version(text)
    except mapapply.MapError:
        return None


def for_core(m, installed):
    """The entries for the runtime: without those that `installed`, this Cinder's version, fixes. An
    entry whose fixed_in can't be read counts, as the runtime leaves out what it can't read itself."""
    out = []
    for e in m["entries"]:
        fixed = version(e.get("fixed_in")) if isinstance(e, dict) else None
        if isinstance(e, dict) and not (fixed and installed and installed >= fixed):
            out.append({k: v for k, v in e.items() if k != "fixed_in"})
    return out


def _read(path):
    with open(path, "rb") as f:
        return f.read(MAX_BYTES + 1)


def kept(home, pubkey=None):
    """The list kept in Cinder's folder, checked again, or None."""
    try:
        return parse(_read(os.path.join(home, KEPT)), pubkey)
    except (OSError, ListError):
        return None


def _put(path, data):
    """data in path (None: no such file), written only when that changes something."""
    try:
        with open(path, "rb") as f:
            now = f.read(1 << 20)
    except OSError:
        now = None
    if data is None:
        with contextlib.suppress(FileNotFoundError):
            os.remove(path)
    elif now != data:
        mapapply._write_atomic(path, data)


def write_core(home, m, installed=None):
    """blocked.json from the list m (None: no list)."""
    entries = for_core(m, installed or mapapply._client_version()) if m else []
    data = json.dumps({"format": 1, "entries": entries}, indent=1).encode("ascii") + b"\n" if entries else None
    _put(os.path.join(home, FOR_CORE), data)


def fetch(home, base, pubkey=None, opener=None, installed=None):
    """Ask the server once. True when a newer list was taken; raises OSError or ListError."""
    raw = mapapply._get(f"{base}/{NAME}", MAX_BYTES, time.monotonic() + READ_SECS, opener)
    m = parse(raw, pubkey)
    have = kept(home, pubkey)
    if have and m["made"] <= have["made"]:
        return False
    mapapply._write_atomic(os.path.join(home, KEPT), raw)
    write_core(home, m, installed)
    log.info("off list: %d entries, made %s", len(m["entries"]), time.strftime("%Y-%m-%d %H:%M", time.gmtime(m["made"])))
    return True


def is_down(home, now=None):
    """Whether the server failed to answer within the last hour."""
    try:
        with open(os.path.join(home, DOWN), encoding="ascii") as f:
            return 0 <= (time.time() if now is None else now) - int(f.read(32)) < DOWN_FOR
    except (OSError, ValueError):
        return False


def _note_down(home, down):
    with contextlib.suppress(OSError, ValueError):
        _put(os.path.join(home, DOWN), str(int(time.time())).encode("ascii") if down else None)


class Asking:
    """What begin() started. wait(): until the server answered, at most `secs` after begin()."""

    def __init__(self, thread=None, home=None, secs=0.0):
        self.thread, self.home, self.began = thread, home, time.monotonic()
        self.until = self.began + secs

    def late(self):
        return time.monotonic() >= self.began + ASK_SECS

    def wait(self):
        if self.thread:
            self.thread.join(max(0.0, self.until - time.monotonic()))
            if self.thread.is_alive() and not is_down(self.home):    # (in that hour: it runs from the first failure)
                _note_down(self.home, True)


def begin(home, env=None, pubkey=None, opener=None, installed=None):
    """Bring blocked.json up to date with the list there is, and ask for a newer one meanwhile."""
    try:
        source, base = mapapply.map_source(env)
        if source == "off":
            write_core(home, None)
            return Asking()
        write_core(home, kept(home, pubkey), installed)
        if source != "base":       # one map or a folder was named: no server is asked
            return Asking()

        down = is_down(home)

        def run():
            answered = True
            try:
                fetch(home, base, pubkey, opener, installed)
            except Exception as e:      # noqa: BLE001  (no network, 404, a bad list: the kept one stays)
                answered = isinstance(e, (ListError, urllib.error.HTTPError))
                log.info("off list: none taken (%s)", f"{e}" if isinstance(e, ListError) else type(e).__name__)
            if not answered and not down:
                _note_down(home, True)
            elif answered and not asking.late():
                _note_down(home, False)
        t = threading.Thread(target=run, name="cinder-off-list", daemon=True)
        asking = Asking(t, home, DOWN_SECS if down else ASK_SECS)
        t.start()
        return asking
    except Exception as e:              # noqa: BLE001
        log.warning("off list: %s", type(e).__name__)
        return Asking()


def mark(home, build):
    """A short name for what is off in this Discord build ("2.0.101321"), "" when nothing is: a crash
    count from before a list turned something off says nothing about the start after it."""
    try:
        with open(os.path.join(home, FOR_CORE), encoding="ascii") as f:
            entries = json.load(f)["entries"]
        mine = [e for e in entries if e.get("platform") == "windows" and str(e.get("build", "")).removeprefix("phoenix-") == build]
        return hashlib.sha256(mapapply.canonical_json(mine)).hexdigest()[:8] if mine else ""
    except Exception:                   # noqa: BLE001
        return ""
