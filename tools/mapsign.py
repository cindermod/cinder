"""The map signer (docs/map-schedule.md): signs the maps the scheduled job made. It is SWITCHED OFF until
the maintainer switches it on, which may never happen: signing by hand (`mappipeline.py sign --all DIR`) is the
normal way.

    python tools/mapsign.py check --from FOLDER --to FOLDER       which maps it would sign, and why not the others
    python tools/mapsign.py sign  --from FOLDER --to FOLDER [--key-store PATH]      sign them, when it is on
    python tools/mapsign.py on    --to FOLDER                     switch it on: only a person at a terminal can
    python tools/mapsign.py off   --to FOLDER

FROM is the job's maps/ folder, TO a folder of the signer's own. The two run as different users: the job
reads files from the internet and has no key; the signer has the key and reads nothing but small JSON
files. It expects that whoever made them may be an attacker who took the job over. So a map is signed
only when
- it is a plain file of at most 256 KB, with exactly the parts a map has and nothing else (read_map, check);
- Discord's feed says right now that this build is the newest of its channel, system and arch;
- the job's static check passed (`verified-static`; a `verified` map is signed by hand only);
- it brings no code of its own: a Linux or Mac map changes no file at all, and a Windows map changes
  exactly what Cinder's patcher does, as often as it does, with only the addresses free (mapshape.py,
  the same check as for signing by hand).

What it can't see is whether an address is the right one. A wrong one makes Cinder call the wrong function
of Discord's, which can crash Discord. Somebody who took the job over chooses the addresses on purpose, and
with enough work may do worse than a crash, to everybody with a signed map. That is what switching this on
accepts.

It signs what it has checked, from memory, into TO, and changes nothing in FROM. It doesn't publish.
Exit codes: 0 all signed already or now; 1 a map was refused; 2 the key can't be used; 3 another run is
going on; 5 it is switched off.
"""
import argparse
import base64
import json
import os
import re
import stat
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [HERE, os.path.join(os.path.dirname(HERE), "patcher")]
import discord_manifests as dm  # noqa: E402
import ed25519  # noqa: E402
import mapapply  # noqa: E402
import mapkey  # noqa: E402
import mapneeds  # noqa: E402
import mapshape  # noqa: E402
from mapshape import No, need  # noqa: E402
from ownfolder import Lock, Locked, a_person_is_here, is_link, read_json, write_whole  # noqa: E402

MAX_MAP = 256 << 10              # bytes; the largest is 23 KB
MAX_MAPS = 200                   # files looked at in FROM
SWITCH = "signing-is-on.json"    # next to where the key is kept: only the signer's user can write there
PHRASE = "sign maps without me"
SYSTEMS = [["win", "x64"], ["linux", "x64"], ["osx", "arm64"]]    # what the job makes and Discord's feed has


# --- reading

def _once(pairs):
    out = dict(pairs)
    need(len(out) == len(pairs), "the same name twice in one object")
    return out


def read_map(path):
    """The JSON object in a plain file of a sensible size, read once."""
    need(not is_link(path), "a link, not a file")
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
    with os.fdopen(fd, "rb") as f:
        need(stat.S_ISREG(os.fstat(fd).st_mode), "not a plain file")
        text = f.read(MAX_MAP + 1)
    need(len(text) <= MAX_MAP, f"more than {MAX_MAP >> 10} KB")
    try:
        m = json.loads(text.decode("ascii"), object_pairs_hook=_once)
        mapapply.check_plain(m)
    except (ValueError, RecursionError) as e:
        raise No(f"not a map: {type(e).__name__}") from None
    need(isinstance(m, dict), "not a map")
    return m


def check(name, m):
    """Raise No unless m, from the file `name`, is a map the signer may sign."""
    d = m.get("discord")
    need(not isinstance(d, dict) or [d.get("platform"), d.get("arch")] in SYSTEMS, "not a system it signs for: the maintainer does that by hand")
    why = mapshape.why_not(name, m)                    # everything else: also when d is something odd
    need(why is None, why)
    why = mapneeds.why_not(m)
    need(why is None, f"{mapneeds.PREFIX}{why}")


# --- signing

def newest(channel, platform, arch, poll):
    """The build Discord's feed offers now."""
    try:
        builds, _ = poll((channel,), (platform,), (arch,))
    except OSError as e:
        raise No(f"Discord's feed can't be asked: {type(e).__name__}") from None
    need(builds, "Discord's feed has no build for it")
    return builds[0]["build"]


def look(source, own, poll=dm.poll):
    """[(name, map, None) or (name, None, why not)] of the JSON files in source; maps that own has
    signed already are left out."""
    need(os.path.isdir(source) and not is_link(source), f"{source} isn't a folder")
    with os.scandir(source) as it:
        names = sorted(e.name for e in it if e.name.endswith(".json") and e.name != "index.json")
    out = [(names[MAX_MAPS], None, f"more than {MAX_MAPS} files: the rest isn't looked at")] if len(names) > MAX_MAPS else []
    for name in names[:MAX_MAPS]:
        shown = name if re.fullmatch(r"[\w.-]{1,80}", name, re.A) else ascii(name)[:80]
        try:
            m = read_map(os.path.join(source, name))
            check(name, m)
            before = read_json(os.path.join(own, name))
            if before:
                need({**before, "signature": None} == m, "another map of this build is signed already: the maintainer signs a new one by hand")
                continue
            d = m["discord"]
            now = newest(d["channel"], d["platform"], d["arch"], poll)
            need(now == d["build"], f"Discord offers {now} now, not this build: the maintainer signs it by hand")
            out.append((shown, m, None))
        except No as e:
            out.append((shown, None, str(e)))
        except OSError as e:
            out.append((shown, None, f"it can't be read: {type(e).__name__}"))
        except Exception as e:                         # noqa: BLE001  (one bad file never stops the others)
            out.append((shown, None, f"it has a form maps don't have ({type(e).__name__})"))
    return out


def signed(m, seed, pubkey):
    """m with its signature, checked."""
    text = "ed25519:" + base64.b64encode(ed25519.sign(seed, mapapply.signing_bytes(m))).decode()
    m = {**m, "signature": text}
    if not mapapply.check_signature(m, pubkey):
        raise mapkey.KeyStoreError("the new signature doesn't check: nothing was written")
    return m


def switch_path():
    return os.path.join(os.path.dirname(mapkey.default_path()), SWITCH)


def is_on(own):
    """Whether this user switched signing into the folder own on. What lies in own or FROM doesn't count:
    others may be able to write there."""
    path = switch_path()
    try:
        mapkey.check_private(path)
    except (OSError, mapkey.KeyStoreError):            # not there, or somebody else could have written it
        return False
    said = read_json(path)
    return not is_link(path) and said.get("on") == PHRASE and said.get("to") == os.path.realpath(own)


def switch(own, on, ask=input, terminal=None):
    """Turn signing on (after the phrase, typed by somebody at a terminal) or off."""
    if on:
        if not (a_person_is_here() if terminal is None else terminal):
            print("Only a person at a terminal can switch this on.", file=sys.stderr)
            return 1
        print("From then on, maps the scheduled job made get signed without anybody looking at them. The signer\n"
              "refuses maps with foreign code, but it can't see a wrong address. That can crash Discord for\n"
              "everybody who uses Cinder, and somebody who chooses the addresses on purpose may do worse.\n"
              "Signing by hand is safer.")
        if ask(f'This is the maintainer\'s decision. To switch it on, type "{PHRASE}": ').strip() != PHRASE:
            print("It stays off.")
            return 1
        os.makedirs(own, mode=0o700, exist_ok=True)
    try:
        mapkey.write_private(switch_path(), json.dumps({"on": PHRASE if on else None, "to": os.path.realpath(own),
                                                        "since": time.strftime("%Y-%m-%d %H:%M")}).encode("ascii") + b"\n")
    except (OSError, mapkey.KeyStoreError) as e:
        print(f"That didn't work: {e}", file=sys.stderr)
        return 2
    print("Signing is on." if on else "Signing is off.")
    return 0


def run(source, own, sign, key_store=None, poll=dm.poll, load_key=mapkey.load, log=print, pubkey=None):
    """check (sign False) or sign. Returns the exit code."""
    pubkey = pubkey or mapapply.default_pubkey()
    try:
        found = look(source, own, poll)
    except No as e:
        log(str(e))
        return 1
    good = [(name, m) for name, m, why in found if m]
    for name, m, why in found:
        log(f"{name}: {'would be signed' if m else 'not signed: ' + why}")
    code = 1 if len(good) < len(found) else 0
    if not found:
        log("Nothing to sign.")
    if not is_on(own):
        log(f"Signing is switched off, so nothing is signed here. That is how it should be, until the maintainer decides otherwise.\n"
            f"  By hand:       python tools/mappipeline.py sign --all \"{source}\"\n"
            f"  Switch it on:  python tools/mapsign.py on --to \"{own}\"   (maintainer only)")
        return 5 if sign else code
    if not sign or not good:
        return code
    try:
        seed = load_key(key_store or None)
        done = [(name, signed(m, seed, pubkey)) for name, m in good]
        del seed
    except mapkey.KeyStoreError as e:
        log(f"The key can't be used: {e}")
        return 2
    for name, m in done:
        write_whole(os.path.join(own, name), json.dumps(m, indent=1) + "\n")
        log(f"{name}: signed")
    log(f"Not published. To do that: python tools/mappipeline.py publish \"{own}\" --help")
    return code


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0], epilog="It is switched off until the maintainer switches it on.")
    sub = ap.add_subparsers(dest="cmd", required=True)
    for cmd, what in (("check", "which maps it would sign, and why not the others"), ("sign", "sign them, when it is on"),
                      ("on", "switch it on (the maintainer, at a terminal)"), ("off", "switch it off")):
        p = sub.add_parser(cmd, help=what)
        p.add_argument("--to", required=True, metavar="FOLDER", help="the signer's own folder")
        if cmd in ("check", "sign"):
            p.add_argument("--from", dest="source", required=True, metavar="FOLDER", help="the job's maps folder")
        if cmd == "sign":
            p.add_argument("--key-store", metavar="PATH", help="the key `mappipeline.py key-setup` stored (default: its usual place)")
    a = ap.parse_args(argv)
    if a.cmd in ("on", "off"):
        return switch(a.to, a.cmd == "on")
    if a.cmd == "check" or not is_on(a.to):
        return run(a.source, a.to, a.cmd == "sign")
    try:
        with Lock(os.path.join(a.to, "sign.lock")):
            return run(a.source, a.to, True, a.key_store)
    except Locked as e:
        print(e, file=sys.stderr)
        return 3


if __name__ == "__main__":
    sys.exit(main())
