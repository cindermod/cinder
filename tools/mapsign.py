"""The map signer (docs/map-schedule.md): signs the maps the scheduled job made. It is SWITCHED OFF until
Inimi switches it on, and he may never do that: signing by hand (`mappipeline.py sign --all DIR`) is the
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
- the job's static check passed (`verified-static`; a `verified` map is Inimi's, by hand);
- it brings no code of its own: a Linux or Mac map changes no file at all, and a Windows map changes
  exactly what Cinder's patcher does, byte for byte, with only the addresses free (check_windows).

What it can't see is whether an address is the right one. A wrong one makes Cinder call the wrong function
of Discord's, which usually crashes Discord. Somebody who took the job over could do that to everybody
with a signed map. That is what switching this on accepts.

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
import struct
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [HERE, os.path.join(os.path.dirname(HERE), "patcher")]
import cinder_symbols  # noqa: E402
import discord_manifests as dm  # noqa: E402
import ed25519  # noqa: E402
import mapapply  # noqa: E402
import mapkey  # noqa: E402
from ownfolder import Lock, Locked, is_link, read_json, write_whole  # noqa: E402

MAX_MAP = 256 << 10              # bytes; the largest is 23 KB
MAX_MAPS = 200                   # files looked at in FROM
SWITCH = "signing-is-on.json"    # in TO
PHRASE = "sign maps without me"
KEYS = {"format", "status", "discord", "cinder_min", "files", "edits", "symbols", "fields", "missing", "checks", "signature"}
EXE = {"stable": "Discord", "ptb": "DiscordPTB", "canary": "DiscordCanary"}
APP = {"stable": "Discord", "ptb": "Discord PTB", "canary": "Discord Canary"}
MEDIA, CLIPS = "discord_media_core.dll", r"modules/discord_clips-[0-9]{1,4}/discord_clips/discord_clips\.exe"
HELPERS = r"ui_aux_[0-9a-f]{1,8}|(?:context_menu_open|modal_open|modal_close)_fn|modal_opts_user"    # names Windows' finders add
LETTER = {("win", "x64"): "w", ("linux", "x64"): "l", ("osx", "arm64"): "m"}      # the systems it has rules for


class No(Exception):
    """The map isn't signed; str(e) says why."""


def need(ok, why):
    if not ok:
        raise No(why)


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


# --- the shape of a map

def _text(v, pattern, what):
    need(isinstance(v, str) and re.fullmatch(pattern, v), f"{what} has a strange form")
    return v


def _number(v, what, most=1 << 32):
    """An address or offset: "0x1f" """
    v = int(_text(v, r"0x[0-9a-f]{1,9}", what), 16)
    need(v < most, f"{what} is too large")
    return v


def _hex(v, size, what):
    return bytes.fromhex(_text(v, r"(?:[0-9a-f]{2}){%d}" % size if size else r"(?:[0-9a-f]{2}){1,64}", what))


def _object(v, keys, what):
    need(isinstance(v, dict) and set(v) == set(keys), f"{what} has other parts than it should")
    return v


def check(name, m):
    """Raise No unless m, from the file `name`, is a map the signer may sign."""
    need(set(m) - {"made"} == KEYS, "it has other parts than a map")
    need(m["format"] == mapapply.FORMAT and type(m["format"]) is int, "another format")
    d = _object(m["discord"], ("build", "platform", "arch", "channel"), "discord")
    _text(d["build"], r"[0-9]{1,9}(?:\.[0-9]{1,9}){1,3}", "the build number")
    need(d["channel"] in EXE, "a channel Cinder doesn't have")
    system = (d["platform"], d["arch"])
    need(system in LETTER, "no rules for this system: Inimi signs it by hand")
    need(name == mapapply.map_name(d), "the file name doesn't fit the build")
    need(m["status"] == "verified-static", f"status {str(m['status'])[:20]!r}: only verified-static is signed here")
    need(m["signature"] is None, "it has a signature already")
    _text(m["cinder_min"], r"[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}", "cinder_min")
    need("made" not in m or type(m["made"]) is int and 0 < m["made"] <= time.time() + 86400, "it was made in the future")
    need(isinstance(m["checks"], dict) and set(m["checks"]) <= {"static", "scanner"} and "static" in m["checks"], "checks has other parts than it should")
    for v in m["checks"].values():
        _text(v, r"[ -~]{0,400}", "checks")
    need(m["checks"]["static"].startswith("static gate passed: "), "the static check didn't pass")

    declared = set(cinder_symbols.declared(LETTER[system]))

    def known(sym):
        return isinstance(sym, str) and (sym in declared or d["platform"] == "win" and re.fullmatch(HELPERS, sym) is not None)
    need(isinstance(m["symbols"], dict) and m["symbols"], "no symbols")
    for sym, at in m["symbols"].items():
        need(known(_text(sym, r"[a-z0-9_]{1,64}", "a symbol's name")), f"this Cinder doesn't know the symbol {sym}")
        _object(at, ("rva", "head"), "a symbol")
        _number(at["rva"], "a symbol's address")
        _hex(at["head"], 16, "a symbol's first bytes")
    need(isinstance(m["missing"], list) and all(map(known, m["missing"])), "missing has strange names")
    need(isinstance(m["fields"], dict) and len(m["fields"]) <= 300, "fields has a strange form")
    for field, v in m["fields"].items():
        _text(field, r"[a-z0-9_]{1,64}", "a field's name")
        need(type(v) is int and abs(v) < 1 << 40, "a field's value is strange")

    need(isinstance(m["files"], dict) and isinstance(m["edits"], list) and len(m["edits"]) <= 40, "files or edits have a strange form")
    for hashes in m["files"].values():
        _object(hashes, ("stock_sha256", "patched_sha256"), "a file")
        for h in hashes.values():
            _hex(h, 32, "a file's hash")
    if d["platform"] == "win":
        check_windows(m, EXE[d["channel"]] + ".exe")
        return
    app = "bin/discord-phoenix" if d["platform"] == "linux" else f"{APP[d['channel']]}.app/Contents/MacOS/{APP[d['channel']]}"
    need(list(m["files"]) == [app], "it names other files than Discord's program")
    need(not m["edits"] and m["files"][app]["stock_sha256"] == m["files"][app]["patched_sha256"], "it changes a file on a system where maps don't")


# --- Windows: what the patcher does, and nothing else

# phxpatch.add_entry_loader's stub: LoadLibraryExW(L"vpcore.dll", 0, 0x200), then on to where Discord starts
STUB = (bytes.fromhex("4883ec28 488d0d25000000 31d2 41b800020000 ff15"), None, bytes.fromhex("4883c428 e9"), None,
        b"\xcc" * 14 + "vpcore.dll\0".encode("utf-16-le"))                        # None: 4 bytes, a distance
# patch_crash_reports_off: `mov rcx, <crash report address>` becomes a jump over the sending
CRASH = {(b"\x48\xb9" + bytes(7) + b"\x80", b"\xe9\x22\0\0\0" + b"\x90" * 5), (b"\x48\xb9\x01" + bytes(6) + b"\x80", b"\xe9\x07\0\0\0" + b"\x90" * 5)}


def _rel(data):
    return struct.unpack("<i", data)[0]


def check_windows(m, exe):
    """Raise No unless the map's edits are what phxpatch.py makes: the crash reports and the Krisp check
    off, and the loader for vpcore.dll. Everything is worked out again from the addresses."""
    files = set(m["files"])
    need(exe in files and all(f in (exe, MEDIA) or re.fullmatch(CLIPS, f) for f in files) and len(files) <= 3, "it names other files than it should")
    loader, special = [], {}
    for e in m["edits"]:
        need(isinstance(e, dict) and isinstance(e.get("file"), str) and e["file"] in files, "an edit of another file")
        file, patch = e["file"], e.get("patch")
        if "kind" in e:
            need(patch == "entry-loader" and file == exe and e["kind"] in ("strip_cert", "append_section") and e["kind"] not in special, "a strange edit")
            special[e["kind"]] = e
            continue
        _object(e, ("file", "patch", "rva", "offset", "old", "new"), "an edit")
        old, new = _hex(e["old"], 0, "an edit's bytes"), _hex(e["new"], 0, "an edit's bytes")
        rva = _number(e["rva"], "an edit's address")
        need(len(old) == len(new) and _number(e["offset"], "an edit's offset") <= rva, "a strange edit")
        if patch == "crash-reports-off":
            need(file != MEDIA and (old, new) in CRASH, "crash-reports-off isn't what the patcher does")
        elif patch == "krisp-host-check":
            need(file == MEDIA and len(old) == 6 and old[:2] == b"\x0f\x84" and new == b"\xe9" + struct.pack("<i", _rel(old[2:]) + 1) + b"\x90",
                 "krisp-host-check isn't what the patcher does")
        else:
            need(patch == "entry-loader" and file == exe, "a patch this Cinder doesn't know")
            loader.append((rva, _number(e["offset"], "an edit's offset"), old, new))
    need(set(special) == {"strip_cert", "append_section"}, "the loader isn't whole")
    cert = _object(special["strip_cert"], ("file", "patch", "kind", "offset", "size", "file_size", "blob_sha256"), "strip_cert")
    sec = _object(special["append_section"], ("file", "patch", "kind", "name", "rva", "offset", "raw_size", "characteristics", "body"), "append_section")
    _hex(cert["blob_sha256"], 32, "strip_cert")
    need(all(type(cert[k]) is int and 0 < cert[k] < 1 << 32 for k in ("size", "file_size")), "strip_cert has strange sizes")
    va, at, body = _number(sec["rva"], "the section"), _number(sec["offset"], "the section"), _hex(sec["body"], 70, "the loader's code")
    need((sec["name"], sec["characteristics"], sec["raw_size"]) == (".vpload", "0x60000060", 512) and type(sec["raw_size"]) is int, "a strange section")
    need(_number(cert["offset"], "strip_cert") <= at and va % 0x1000 == at % 0x200 == 0, "a strange section")
    far, i = [], 0
    for part in STUB:
        size = 4 if part is None else len(part)
        need(part is None or body[i:i + size] == part, "the loader's code isn't the patcher's")
        if part is None:
            far.append(i + 4 + _rel(body[i:i + 4]))
        i += size
    need(i == len(body) and 0x1000 <= va + far[0] < va, "the loader calls outside Discord")

    header, jumps = [x for x in loader if x[0] < 0x1000], [x for x in loader if x[0] >= 0x1000]
    need(len(jumps) == 1 and header, "the loader isn't whole")
    rva, _, old, new = jumps[0]
    need(len(old) == 5 and old[:1] == new[:1] == b"\xe9" and rva + 5 + _rel(new[1:]) == va, "Discord's start doesn't go to the loader")
    need(va + far[1] == rva + 5 + _rel(old[1:]), "the loader doesn't go on to Discord's start")
    # The file header: one section more (the first changed byte is its number of sections), and what follows from it
    count_at, _, old, new = min(header)
    first, n = count_at + 18, old[0]                                     # the optional header (PE32+), the sections there were
    need(count_at == 0x7E and 3 <= n <= 40, "the file header isn't where Discord's is")    # 0x7e in every one so far
    row = first + 240 + 40 * n
    want = {count_at: bytes([(n + 1) & 0xff]), first + 56: struct.pack("<I", va + 0x1000), first + 64: bytes(4), first + 144: bytes(8),
            row: struct.pack("<8sIIIIIIHHI", b".vpload\0", len(body), va, 512, at, 0, 0, 0, 0, 0x60000060)}
    want = {where + i: b for where, data in want.items() for i, b in enumerate(data)}
    for rva, offset, old, new in header:
        need(rva == offset, "a strange change of the file header")
        for i, (a, b) in enumerate(zip(old, new)):
            need(a == b or want.get(rva + i) == b, "a change of the file header that isn't the patcher's")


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
                need({**before, "signature": None} == m, "another map of this build is signed already: Inimi signs a new one by hand")
                continue
            d = m["discord"]
            now = newest(d["channel"], d["platform"], d["arch"], poll)
            need(now == d["build"], f"Discord offers {now} now, not this build: Inimi signs it by hand")
            out.append((shown, m, None))
        except No as e:
            out.append((shown, None, str(e)))
        except OSError as e:
            out.append((shown, None, f"it can't be read: {type(e).__name__}"))
    return out


def signed(m, seed, pubkey):
    """m with its signature, checked."""
    text = "ed25519:" + base64.b64encode(ed25519.sign(seed, mapapply.signing_bytes(m))).decode()
    m = {**m, "signature": text}
    if not mapapply.check_signature(m, pubkey):
        raise mapkey.KeyStoreError("the new signature doesn't check: nothing was written")
    return m


def is_on(own):
    return read_json(os.path.join(own, SWITCH)).get("on") == PHRASE


def switch(own, on, ask=input, terminal=None):
    """Turn signing on (after the phrase, typed by somebody at a terminal) or off."""
    path = os.path.join(own, SWITCH)
    if on:
        if not (sys.stdin and sys.stdin.isatty() if terminal is None else terminal):
            print("Only a person at a terminal can switch this on.", file=sys.stderr)
            return 1
        print("From then on, maps the scheduled job made get signed without anybody looking at them. The signer\n"
              "refuses maps with foreign code, but it can't see a wrong address, and that can crash Discord for\n"
              "everybody who uses Cinder. Signing by hand is safer.")
        if ask(f'This is Inimi\'s decision. To switch it on, type "{PHRASE}": ').strip() != PHRASE:
            print("It stays off.")
            return 1
    os.makedirs(own, mode=0o700, exist_ok=True)
    write_whole(path, json.dumps({"on": PHRASE if on else None, "since": time.strftime("%Y-%m-%d %H:%M")}) + "\n")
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
        log(f"Signing is switched off, so nothing is signed here. That is how it should be, until Inimi decides otherwise.\n"
            f"  By hand:       python tools/mappipeline.py sign --all \"{source}\"\n"
            f"  Switch it on:  python tools/mapsign.py on --to \"{own}\"   (Inimi only)")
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
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0], epilog="It is switched off until Inimi switches it on.")
    sub = ap.add_subparsers(dest="cmd", required=True)
    for cmd, what in (("check", "which maps it would sign, and why not the others"), ("sign", "sign them, when it is on"),
                      ("on", "switch it on (Inimi, at a terminal)"), ("off", "switch it off")):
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
