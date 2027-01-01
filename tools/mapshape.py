"""What a patch map may look like before it gets signed (docs/maintaining.md, "Signing a map").

why_not(name, m) says why a map isn't signed, or None. It works on the map alone, without Discord's files,
and expects that whoever made the map may have wanted harm:
- every part has its form, and only parts, symbols and fields that this Cinder knows are there;
- a map for Linux, Mac or a phone changes no file;
- a map for Windows x64 changes exactly what patcher/phxpatch.py does: the crash reports and the Krisp
  check off, the loader for cindercore.dll, and the file header that belongs to it. Everything is worked out
  again from the addresses, how often each edit is there included (check_windows).

What it can't see is whether an address is the right one. Whoever picks the addresses decides which of
Discord's own functions Cinder calls and hooks, and which of a few kinds of places in Discord get the
edits. That can crash Discord, and somebody who knows Discord's code well might do worse with it.
"""
import functools
import os
import re
import struct
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(REPO, "patcher"))
import buildinfo  # noqa: E402
import cinder_symbols  # noqa: E402
import map_notes  # noqa: E402
import mapapply  # noqa: E402

KEYS = {"format", "status", "discord", "cinder_min", "files", "edits", "symbols", "fields", "missing", "checks", "signature"}
CHANNELS = {"stable": "Discord", "ptb": "Discord PTB", "canary": "Discord Canary"}
MEDIA, CLIPS = "discord_media_core.dll", r"modules/discord_clips-[0-9]{1,4}/discord_clips/discord_clips\.exe"
HELPERS = r"ui_aux_[0-9a-f]{1,8}|(?:context_menu_open|modal_open|modal_close)_fn|modal_opts_user"    # names Windows' finders add
# The one file a map without edits names, for each system there are rules for
APPS = {("linux", "x64"): "bin/discord-phoenix", ("osx", "arm64"): "{app}.app/Contents/MacOS/{app}", ("osx", "x64"): "{app}.app/Contents/MacOS/{app}",
        ("android", "arm64"): "lib/arm64-v8a/libapp.so", ("ios", "arm64"): "Payload/Discord.app/Frameworks/PhoenixFatClient.framework/PhoenixFatClient"}
CODE = 0xC00                     # where code is in memory, less where it is in the file: in every Windows build so far


class No(Exception):
    """The map isn't signed; str(e) says why."""


def need(ok, why):
    if not ok:
        raise No(why)


def why_not(name, m, statuses=("verified-static",), ai=False):
    """Why the map m from the file `name` isn't signed, in one sentence, or None when it may be. It never
    raises, whatever m is, so that one bad map doesn't stop the others. ai: a map an AI helped with may have
    its word in checks (the caller asks mapverify.ai_ok what it says); the signer that runs by itself refuses it."""
    try:
        check(name, m, statuses, ai)
    except No as e:
        return str(e)
    except Exception as e:                             # noqa: BLE001  (a form nobody thought of)
        return f"it has a form maps don't have ({type(e).__name__})"
    return None


def shown(value, keep=""):
    """value as text for a terminal: what isn't a visible character, but for those in keep, is a "?". A map or a
    file name that somebody else made could otherwise move the cursor and hide or rewrite what was printed."""
    return "".join(c if c.isprintable() or c in keep else "?" for c in str(value))


# --- the shape of a map

def text(v, pattern, what):
    need(isinstance(v, str) and re.fullmatch(pattern, v), f"{what} has a strange form")
    return v


def number(v, what, most=1 << 32):
    """An address or offset: "0x1f"."""
    v = int(text(v, r"0x[0-9a-f]{1,9}", what), 16)
    need(v < most, f"{what} is too large")
    return v


def size(v, what, least=1, most=1 << 32):
    need(type(v) is int and least <= v < most, f"{what} has a strange size")
    return v


def data(v, length, what):
    """Bytes as hex: exactly `length` of them, or 1 to 64."""
    return bytes.fromhex(text(v, r"(?:[0-9a-f]{2}){%d}" % length if length else r"(?:[0-9a-f]{2}){1,64}", what))


def parts(v, keys, what):
    need(isinstance(v, dict) and set(v) == set(keys), f"{what} has other parts than it should")
    return v


@functools.lru_cache(maxsize=1)
def runtime_names():
    """Every plain name in quotes in Cinder's own code. A field nobody reads there has no business in a map."""
    out = set()
    for folder, folders, files in os.walk(os.path.join(REPO, "runtime")):
        folders[:] = [d for d in folders if d not in ("third_party", "node_modules", "test", "js") and not d.startswith(".")]
        for fn in files:
            if fn.endswith((".cpp", ".h", ".mm")):
                with open(os.path.join(folder, fn), encoding="utf-8", errors="replace") as f:
                    out.update(re.findall(r'"([a-z][a-z0-9_]{2,63})"', f.read()))
    return out


def check(name, m, statuses=("verified-static",), ai=False):
    """Raise No unless m may be signed as the file `name`."""
    need(isinstance(m, dict), "not a map")
    try:
        mapapply.check_plain(m)
    except (ValueError, RecursionError):
        raise No("it has something in it that maps don't have") from None
    need(set(m) - {"made", "removed", "not_in_this_build"} == KEYS, "it has other parts than a map")
    need(type(m["format"]) is int and m["format"] == mapapply.FORMAT, "another format")
    d = m["discord"]
    parts(d, ("build", "platform", "arch", "channel") + (("app_build",) if isinstance(d, dict) and "app_build" in d else ()), "discord")
    need(all(isinstance(v, str) for v in d.values()), "discord has a strange form")
    system = (d["platform"], d["arch"])
    phone = d["platform"] in ("ios", "android")
    text(d["build"], r"[0-9]{1,9}(?:\.[0-9]{1,9}){0,3}" if phone else r"[0-9]{1,9}(?:\.[0-9]{1,9}){1,3}", "the build number")
    if "app_build" in d:
        need(d["platform"] == "ios", "discord has other parts than it should")
        text(d["app_build"], r"[0-9.]{1,20}", "the app's build number")
    need(d["channel"] in CHANNELS, "a channel Cinder doesn't have")
    need(system in APPS or system == ("win", "x64"), "there are no rules for this system: a person has to look at it")
    need(name == mapapply.map_name(d), "the file name doesn't fit the build")
    need(isinstance(m["status"], str) and m["status"] in statuses, f"status {str(m['status'])[:20]!r}: only {', '.join(statuses)} is signed here")
    need(m["signature"] is None, "it has a signature already")
    text(m["cinder_min"], r"[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}", "cinder_min")
    need("made" not in m or type(m["made"]) is int and 0 < m["made"] <= time.time() + 86400, "it was made in the future")
    more = ({"live"} if m["status"] != "verified-static" else set()) | ({"ai"} if ai else set())
    need(isinstance(m["checks"], dict) and "static" in m["checks"] and set(m["checks"]) <= {"static", "scanner"} | more, "checks has other parts than it should")
    for key, v in m["checks"].items():
        if key in ("live", "ai"):
            need(isinstance(v, dict), "checks has a strange form")
        for t in v.values() if key in ("live", "ai") else [v]:
            text(t, r"[ -~]{0,%d}" % (4000 if key == "ai" else 400), "checks")
    need(m["checks"]["static"].startswith("static gate passed: "), "the static check didn't pass")

    declared = set(cinder_symbols.declared(mapapply.FINDERS[d["platform"]]))

    def known(sym):
        return isinstance(sym, str) and (sym in declared or d["platform"] == "win" and re.fullmatch(HELPERS, sym) is not None)
    need(isinstance(m["symbols"], dict) and m["symbols"], "no symbols")
    for sym, at in m["symbols"].items():
        need(known(text(sym, r"[a-z0-9_]{1,64}", "a symbol's name")), f"this Cinder doesn't know the symbol {sym}")
        parts(at, ("rva", "head"), "a symbol")
        number(at["rva"], "a symbol's address")
        data(at["head"], 16, "a symbol's first bytes")
    need(isinstance(m["missing"], list) and all(map(known, m["missing"])) and not set(m["missing"]) & set(m["symbols"]), "missing has strange names")
    need(isinstance(m["fields"], dict), "fields has a strange form")
    for field, v in m["fields"].items():
        need(text(field, r"[a-z0-9_]{1,64}", "a field's name") in runtime_names(), f"this Cinder doesn't use the field {field}")
        need(type(v) is int and abs(v) < 1 << 40, f"the field {field} has a strange value")
    need(not map_notes.odd(m), map_notes.odd(m))
    for sym, why in m.get("not_in_this_build", {}).items():
        need(known(sym) or d["platform"] == "linux" and sym in map_notes.EXTRAS, f"this Cinder doesn't know the symbol {sym}")
        need(why == map_notes.reason(sym, m), f"what it says about {sym} isn't what this Cinder does")
    if "removed" in m:                                 # wrong in an older map: builds that have it may lose it
        gone, must = m["removed"], cinder_symbols.required(mapapply.FINDERS[d["platform"]])
        need(isinstance(gone, list) and gone and all(isinstance(n, str) for n in gone) and len(set(gone)) == len(gone), "removed has a strange form")
        for n in gone:
            need(n not in must, f"Cinder can't do without {n}, so no map takes it away")
            need(n in m["missing"] or n in runtime_names() and not known(n) and n not in m["fields"], f"{n} is removed, but still there or not in missing")

    need(isinstance(m["files"], dict) and isinstance(m["edits"], list), "files or edits have a strange form")
    for hashes in m["files"].values():
        parts(hashes, ("stock_sha256", "patched_sha256"), "a file")
        for h in hashes.values():
            data(h, 32, "a file's hash")
    if system == ("win", "x64"):
        check_windows(m, CHANNELS[d["channel"]].replace(" ", "") + ".exe")
        return
    app = APPS[system].format(app=CHANNELS[d["channel"]])
    need(list(m["files"]) == [app], "it names other files than Discord's program")
    need(not m["edits"] and m["files"][app]["stock_sha256"] == m["files"][app]["patched_sha256"], "it changes a file on a system where maps don't")


# --- Windows x64: what the patcher does, and nothing else

# phxpatch.add_entry_loader's stub: LoadLibraryExW(L"cindercore.dll", 0, 0x200), then on to where Discord starts
STUB = (bytes.fromhex("4883ec28 488d0d25000000 31d2 41b800020000 ff15"), None, bytes.fromhex("4883c428 e9"), None,
        b"\xcc" * 14 + (buildinfo.RUNTIME_DLL + "\0").encode("utf-16-le"))        # None: 4 bytes, a distance
STUB_SIZE = sum(4 if part is None else len(part) for part in STUB)
# patch_crash_reports_off: two `mov rcx, <kind of crash report>`, 27 bytes apart, become jumps to the same place behind the sending
CRASH = ((b"\x48\xb9" + bytes(7) + b"\x80", b"\xe9\x22\0\0\0" + b"\x90" * 5), (b"\x48\xb9\x01" + bytes(6) + b"\x80", b"\xe9\x07\0\0\0" + b"\x90" * 5))
CRASH_APART = 27


def distance(raw):
    return struct.unpack("<i", raw)[0]


def check_windows(m, exe):
    """Raise No unless the map's edits are exactly the ones phxpatch.py makes, each as often as it makes it."""
    clips = [f for f in m["files"] if re.fullmatch(CLIPS, f)]
    need(len(clips) == 1 and set(m["files"]) == {exe, MEDIA, clips[0]}, "it names other files than it should")
    clips = clips[0]
    crash, krisp, loader, special = {exe: [], clips: []}, [], [], {}
    for e in m["edits"]:
        need(isinstance(e, dict) and isinstance(e.get("file"), str) and isinstance(e.get("patch"), str), "a strange edit")
        file, patch = e["file"], e["patch"]
        if "kind" in e:
            need(patch == "entry-loader" and file == exe and e["kind"] in ("strip_cert", "append_section") and e["kind"] not in special, "a strange edit")
            special[e["kind"]] = e
            continue
        parts(e, ("file", "patch", "rva", "offset", "old", "new"), "an edit")
        old, new = data(e["old"], 0, "an edit's bytes"), data(e["new"], 0, "an edit's bytes")
        rva, offset = number(e["rva"], "an edit's address"), number(e["offset"], "an edit's offset")
        need(len(old) == len(new), "an edit changes the length")
        # The address is what everything here is checked with, the offset is where the bytes get written
        need(rva == offset if rva < 0x1000 else rva - offset == CODE, "an edit's address and its place in the file don't fit")
        need(rva >= 0x1000 or patch == "entry-loader", "an edit of the file header that isn't the patcher's")
        if patch == "crash-reports-off" and file in crash:
            crash[file].append((rva, old, new))
        elif patch == "krisp-host-check" and file == MEDIA:
            krisp.append((rva, old, new))
        else:
            need(patch == "entry-loader" and file == exe, "a patch this Cinder doesn't have")
            loader.append((rva, old, new))
    need(set(special) == {"strip_cert", "append_section"}, "the loader isn't whole")
    cert = parts(special["strip_cert"], ("file", "patch", "kind", "offset", "size", "file_size", "blob_sha256"), "strip_cert")
    sec = parts(special["append_section"], ("file", "patch", "kind", "name", "rva", "offset", "raw_size", "characteristics", "body"), "append_section")

    # Discord's signature at the very end of the file is cut off, and the new section takes its place
    data(cert["blob_sha256"], 32, "strip_cert")
    at, cut = number(cert["offset"], "strip_cert"), size(cert["size"], "strip_cert", 8, 1 << 17)
    need(at + cut == size(cert["file_size"], "strip_cert"), "it cuts off more than the signature")
    va, body = number(sec["rva"], "the section"), data(sec["body"], STUB_SIZE, "the loader's code")
    need((sec["name"], sec["characteristics"]) == (".vpload", "0x60000060") and size(sec["raw_size"], "the section") == 512, "a strange section")
    need(number(sec["offset"], "the section") == at and at % 0x200 == va % 0x1000 == 0 and va > at, "the section isn't where the signature was")

    # The crash reports: both places, in both programs
    for file, edits in crash.items():
        edits.sort()
        need([(old, new) for _, old, new in edits] == list(CRASH) and edits[1][0] - edits[0][0] == CRASH_APART, "crash-reports-off isn't what the patcher does")
    # The Krisp check: one conditional jump that is always taken now
    need(len(krisp) == 1, "krisp-host-check isn't what the patcher does")
    _, old, new = krisp[0]
    need(len(old) == 6 and old[:2] == b"\x0f\x84" and new == b"\xe9" + struct.pack("<i", distance(old[2:]) + 1) + b"\x90", "krisp-host-check isn't what the patcher does")

    # The loader's code, and the way through it: Discord's start -> loader -> where the start went before
    far, i = [], 0
    for part in STUB:
        n = 4 if part is None else len(part)
        need(part is None or body[i:i + n] == part, "the loader's code isn't the patcher's")
        if part is None:
            far.append(i + 4 + distance(body[i:i + 4]))
        i += n
    need(i == len(body) and 0x1000 <= va + far[0] < va, "the loader calls outside Discord")
    header, jumps = sorted(x for x in loader if x[0] < 0x1000), [x for x in loader if x[0] >= 0x1000]
    need(len(jumps) == 1 and header, "the loader isn't whole")
    rva, old, new = jumps[0]
    need(rva < va and len(old) == 5 and old[:1] == new[:1] == b"\xe9" and rva + 5 + distance(new[1:]) == va, "Discord's start doesn't go to the loader")
    need(va + far[1] == rva + 5 + distance(old[1:]) and 0x1000 <= va + far[1] < va, "the loader doesn't go on to Discord's start")
    places = sorted([(r, len(o)) for r, o, _ in crash[exe]] + [(r, len(o)) for r, o, _ in loader])
    need(all(a + n <= b for (a, n), (b, _) in zip(places, places[1:])), "two edits change the same bytes")
    need(places[-1][0] + places[-1][1] - CODE <= at, "an edit is behind the end of the file")
    check_header(header, va, at, cut)


def check_header(edits, va, at, cut):
    """The file header: one section more, what follows from it, no checksum and no signature any more.
    edits: [(place, old bytes, new bytes)], sorted. Every byte is known but the old checksum, so nothing may be
    different, and nothing may be left out."""
    count_at, old, _ = edits[0]
    n, first = old[0], count_at + 18                                      # the sections there were; the optional header (PE32+)
    need(count_at == 0x7E and 3 <= n <= 40, "the file header isn't where Discord's is")    # in every build so far
    row = struct.pack("<8sIIIIIIHHI", b".vpload\0", STUB_SIZE, va, 512, at, 0, 0, 0, 0, 0x60000060)
    sections = first + 240 + 40 * n
    need(sections + 40 <= 0x400, "the file header has no room for the section")
    before, after = {}, {}
    for where, a, b in ((count_at, bytes([n]), bytes([n + 1])),
                        (first + 56, struct.pack("<I", va), struct.pack("<I", va + 0x1000)),       # SizeOfImage
                        (first + 144, struct.pack("<II", at, cut), bytes(8)),                       # where the signature was
                        (sections, bytes(40), row)):
        before.update((where + i, x) for i, x in enumerate(a))
        after.update((where + i, x) for i, x in enumerate(b))
    checksum = set(range(first + 64, first + 68))
    changed = {}
    for where, old, new in edits:
        for i, (a, b) in enumerate(zip(old, new)):
            p = where + i
            changed[p] = (a, b)
            if p in checksum:
                need(b == 0, "the file header isn't changed as the patcher does")
            elif p in after:
                need((a, b) == (before[p], after[p]), "the file header isn't changed as the patcher does")
            else:
                need(a == b, "the file header isn't changed as the patcher does")
    need(all(p in changed for p in after if before[p] != after[p]) and checksum & set(changed), "a change of the file header is missing")
