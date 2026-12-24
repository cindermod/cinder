"""A patch map the user chose from a file, for trying one out ("Use a patch map from a file (experimental)" in
the installer; docs/patch-maps.md, "A map of your own").

This is the only place in Cinder that takes a map without a valid signature. Everything else that looks for
maps goes through mapapply.check_map, which has no way around the signature. A map gets here only through
`Cinder --build-only --map-file FILE`, which the installer runs for the file the user picked in its window:
never from an address, a link, the settings, the environment or a map file lying in a folder. What was chosen is
kept in Cinder's folder, which Cinder trusts like its other files there.

Everything but the signature is checked, and more than for a signed map, as nobody looked at this one:
its shape (tools/mapshape.py, what a map must look like before it gets signed), the system, the exact
Discord version, the hash of Discord's program, and every address against that program. A Mac map changes no
file. What can't be checked is whether an address is the right one, so the window says to use only a map
from somebody you trust.

The file is read once. The bytes that were checked are the ones that are used, and they are kept, with their
SHA-256, in one file in Cinder's folder (save), for exactly that Discord version and program. When Discord
changes, kept() refuses it and Cinder goes back to normal.
"""
import collections
import hashlib
import json
import os
import stat
import sys

FORMAT = 1
STATUSES = ("verified-static", "verified", "supported")     # as mapapply.check_content
SYSTEMS = {"win": "Windows", "linux": "Linux", "osx": "Mac", "ios": "iPhone", "android": "Android"}

# raw: the file's bytes. m: the map, None until check() has passed it. replaces: the signed map it is used
# instead of, or None.
Own = collections.namedtuple("Own", "raw sha256 version program_sha256 m replaces", defaults=(None, None))


class Refused(Exception):
    """The map isn't used; str(e) tells the user why."""


def _mapshape():
    tools = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "tools")
    if not getattr(sys, "frozen", False) and tools not in sys.path:
        sys.path.append(tools)
    import mapshape
    return mapshape


def read(path):
    """The bytes of the file the user chose."""
    import mapapply
    try:
        with open(path, "rb") as f:
            if not stat.S_ISREG(os.fstat(f.fileno()).st_mode):
                raise Refused("it isn't a file")
            raw = f.read(mapapply.MAX_MAP_BYTES + 1)
    except (OSError, ValueError) as e:
        raise Refused(f"the file can't be read ({e})") from None
    if len(raw) > mapapply.MAX_MAP_BYTES:
        raise Refused("the file is too large for a patch map")
    return raw


def same(raw, sha256):
    """raw, or Refused unless these are the bytes the installer read: sha256 is what it worked out (None: not said)."""
    if sha256 is not None and hashlib.sha256(raw).hexdigest() != sha256:
        raise Refused("it changed after you chose it")
    return raw


def check(raw, version, program_sha256, program, required):
    """The Own for these bytes, or Refused. version: "2.0.7", the Discord to use it with. program: the path of
    Discord's own program, whose SHA-256 is program_sha256. required: the symbols Cinder can't start without."""
    import mapapply
    shape = _mapshape()
    try:
        m = json.loads(raw.decode("utf-8"))
    except (ValueError, RecursionError):
        raise Refused("it isn't a patch map") from None
    d = m.get("discord") if isinstance(m, dict) else None
    if not isinstance(d, dict):
        raise Refused("it isn't a patch map")
    # First what somebody is most likely to get wrong, in words that say what to do about it
    expect = {"platform": "osx", "arch": "arm64", "channel": "stable", "build": version}
    say = lambda v: shape.shown(v)[:40]                                                      # noqa: E731
    if d.get("platform") != "osx":
        raise Refused(f"it is for {SYSTEMS.get(str(d.get('platform')), 'another system')}, not for a Mac")
    if d.get("build") != version:
        raise Refused(f"it is for Discord {say(d.get('build'))}, and this Mac has Discord {version}")
    for key in ("arch", "channel"):
        if d.get(key) != expect[key]:
            raise Refused(f"it is for {key} {say(d.get(key))}, and this Discord is {expect[key]}")
    if m.get("edits"):
        raise Refused("it changes Discord's files, and a Mac map must not")
    # The signature is the one thing that may be missing; one that is there doesn't count here.
    why = shape.why_not(mapapply.map_name(expect), {**m, "signature": None}, statuses=STATUSES, ai=True)
    if why:
        raise Refused(shape.shown(why))
    try:
        mapapply.check_content(m, expect)
    except mapapply.MapError as e:
        raise Refused(shape.shown(e)) from None
    if [h["stock_sha256"] for h in m["files"].values()] != [program_sha256]:
        raise Refused(f"it was made from another copy of Discord {version} than the one on this Mac")
    lacks = [n for n in required if n not in m["symbols"]]
    if lacks:
        raise Refused(f"it lacks what Cinder can't start without: {', '.join(lacks)}")
    check_places(program, m["symbols"])
    return Own(raw, hashlib.sha256(raw).hexdigest(), version, program_sha256, m)


def check_places(program, symbols):
    """Refused unless every symbol is inside Discord's program, at the bytes the map says."""
    import struct
    import macho
    try:
        img = macho.MachOImage(program)
    except (macho.MachOError, struct.error, KeyError, ValueError) as e:
        raise Refused(f"Discord's program can't be checked against it ({type(e).__name__})") from None
    for name, s in symbols.items():
        head = bytes.fromhex(s["head"])
        try:
            at = img.rva_to_off(int(s["rva"], 16))
        except macho.MachOError:
            raise Refused(f"the address of {name} is outside Discord's program") from None
        if bytes(img.data[at:at + len(head)]) != head:
            raise Refused(f"the address of {name} doesn't fit Discord's program")


# --- the kept one

def save(path, own):
    """Keep the map for the next starts, in one step: there is never half a file."""
    import mapapply
    mapapply._write_atomic(path, json.dumps({
        "format": FORMAT, "version": own.version, "program_sha256": own.program_sha256, "map_sha256": own.sha256,
        "replaces": own.replaces, "map": own.raw.decode("utf-8")}, indent=1).encode("utf-8"))


def kept(path, version, program_sha256):
    """The Own save() kept, not checked yet (m is None), or None without one. Refused when it isn't for this
    Discord, or isn't what was kept. program_sha256: a function, as it reads the whole program."""
    if not os.path.lexists(path):
        return None
    try:
        with open(path, encoding="utf-8") as f:
            r = json.load(f)
        if r["format"] != FORMAT:
            raise ValueError
        raw, was, program = r["map"].encode("utf-8"), str(r["version"]), r["program_sha256"]
        digest, replaces = r["map_sha256"], r.get("replaces")
    except (OSError, ValueError, KeyError, TypeError, AttributeError, RecursionError):
        raise Refused("the kept file can't be read") from None
    if was != version:
        raise Refused(f"it was for Discord {was}, and this is Discord {version}")
    if hashlib.sha256(raw).hexdigest() != digest:
        raise Refused("the kept file isn't what was chosen any more")
    if program_sha256() != program:
        raise Refused("Discord's program has changed")
    return Own(raw, digest, version, program, None, replaces if isinstance(replaces, str) else None)
