"""tools/mapsign.py: what the map signer signs, what it refuses, and that it is off. Made-up maps and a
made-up key; no Discord files, no network.  python -m pytest tools/test_mapsign.py"""
import copy
import json
import os
import struct
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mapsign as s  # noqa: E402

SEED = s.mapkey.seed_from_password("signer test password")
PUB = s.mapkey.public_key(SEED)
LINUX, MAC, WIN = ("linux", "x64"), ("osx", "arm64"), ("win", "x64")


def edit(file, patch, rva, offset, old, new):
    return {"file": file, "patch": patch, "rva": hex(rva), "offset": hex(offset), "old": old.hex(), "new": new.hex()}


def windows_edits(exe="Discord.exe"):
    """What the patcher does to a made-up Discord.exe: 10 sections, the header at 0x78, its start at 0x5000000."""
    va, at, start, goes_on = 0x9000000, 0x8FF0600, 0x5000000, 0x4FFFE00
    rel = lambda frm, to: struct.pack("<i", to - frm)                                                # noqa: E731
    body = (bytes.fromhex("4883ec28488d0d2500000031d241b800020000ff15") + rel(va + 25, 0x3000100) + bytes.fromhex("4883c428e9")
            + rel(va + 34, goes_on) + b"\xcc" * 14 + "vpcore.dll\0".encode("utf-16-le"))
    first = 0x90
    row = struct.pack("<8sIIIIIIHHI", b".vpload\0", 70, va, 512, at, 0, 0, 0, 0, 0x60000060)
    clips = "modules/discord_clips-0/discord_clips/discord_clips.exe"
    crash = [(b"\x48\xb9" + bytes(7) + b"\x80", b"\xe9\x22\0\0\0" + b"\x90" * 5), (b"\x48\xb9\x01" + bytes(6) + b"\x80", b"\xe9\x07\0\0\0" + b"\x90" * 5)]
    return [edit(f, "crash-reports-off", a, a - 0xC00, *c) for f in (exe, clips) for a, c in ((0x2000100, crash[0]), (0x2000120, crash[1]))] + [
        edit(s.MEDIA, "krisp-host-check", 0x1300D71, 0x1300171, bytes.fromhex("0f84c7000000"), bytes.fromhex("e9c800000090")),
        {"file": exe, "patch": "entry-loader", "kind": "strip_cert", "offset": hex(at), "size": 10680, "file_size": at + 10680, "blob_sha256": "ab" * 32},
        edit(exe, "entry-loader", 0x7E, 0x7E, b"\x0a", b"\x0b"),
        # SizeOfImage and, 4 unchanged bytes on, the checksum, as one edit
        edit(exe, "entry-loader", first + 56, first + 56, struct.pack("<II", 0x8FFA000, 0x400) + b"\x5a\x2b\x22\0",
             struct.pack("<II", va + 0x1000, 0x400) + bytes(4)),
        edit(exe, "entry-loader", first + 144, first + 144, struct.pack("<II", at, 10680), bytes(8)),
        edit(exe, "entry-loader", first + 240 + 400, first + 240 + 400, bytes(40), row),
        edit(exe, "entry-loader", start, start - 0xC00, b"\xe9" + rel(start + 5, goes_on), b"\xe9" + rel(start + 5, va)),
        {"file": exe, "patch": "entry-loader", "kind": "append_section", "name": ".vpload", "rva": hex(va), "offset": hex(at), "raw_size": 512,
         "characteristics": "0x60000060", "body": body.hex()}]


def a_map(system=LINUX, channel="stable", build="2.0.100"):
    names = s.cinder_symbols.declared(s.LETTER[system])
    apps = {LINUX: ["bin/discord-phoenix"], MAC: [f"{s.APP[channel]}.app/Contents/MacOS/{s.APP[channel]}"],
            WIN: [s.EXE[channel] + ".exe", s.MEDIA, "modules/discord_clips-0/discord_clips/discord_clips.exe"]}[system]
    return {"format": 1, "status": "verified-static", "discord": {"build": build, "platform": system[0], "arch": system[1], "channel": channel},
            "cinder_min": "0.39.0", "files": {f: {"stock_sha256": "ab" * 32, "patched_sha256": ("cd" if system == WIN else "ab") * 32} for f in apps},
            "edits": windows_edits(apps[0]) if system == WIN else [], "symbols": {n: {"rva": "0x1f00", "head": "90" * 16} for n in names[:5]},
            "fields": {"menu_ctx_message": 64}, "missing": names[5:], "made": 1797914919, "signature": None,
            "checks": {"static": "static gate passed: 1 stock hashes and 5 symbol heads match"}}


def why(m):
    """Why m isn't signed; None when it is."""
    try:
        s.check(s.mapapply.map_name(m["discord"]), m)
    except s.No as e:
        return str(e)


class World:
    def __init__(self, tmp_path, *maps):
        self.source, self.own, self.log = str(tmp_path / "maps"), str(tmp_path / "signed"), []
        os.makedirs(self.source)
        self.now = {(m["discord"]["channel"], m["discord"]["platform"]): m["discord"]["build"] for m in maps}
        for m in maps:
            self.put(m)

    def put(self, m, name=None):
        name = name or s.mapapply.map_name(m["discord"])
        with open(os.path.join(self.source, name), "w", encoding="ascii") as f:
            f.write(m if isinstance(m, str) else json.dumps(m))
        return name

    def poll(self, channels, platforms, arches):
        build = self.now.get((channels[0], platforms[0]))
        return ([{"build": build}] if build else []), []

    def run(self, sign=True, load_key=lambda path: SEED):
        self.log = []
        return s.run(self.source, self.own, sign, poll=self.poll, load_key=load_key, log=self.log.append, pubkey=PUB)

    def on(self):
        assert s.switch(self.own, True, ask=lambda text: s.PHRASE, terminal=True) == 0

    def signed(self):
        return sorted(f for f in os.listdir(self.own) if f != s.SWITCH) if os.path.isdir(self.own) else []


def test_good_maps_of_each_system():
    for system in (LINUX, MAC, WIN):
        for channel in s.EXE:
            assert why(a_map(system, channel)) is None, (system, channel)


def test_it_is_off_until_a_person_switches_it_on(tmp_path, capsys):
    w = World(tmp_path, a_map())
    no_key = lambda path: 1 / 0                                  # noqa: E731  (it isn't even opened)
    assert w.run(load_key=no_key) == 5 and w.signed() == [] and "switched off" in w.log[-1] and "Inimi only" in w.log[-1]
    assert w.run(sign=False, load_key=no_key) == 0 and "would be signed" in w.log[0]
    assert s.switch(w.own, True, ask=lambda text: s.PHRASE, terminal=False) == 1                 # a script
    assert s.switch(w.own, True, ask=lambda text: "yes", terminal=True) == 1                     # not the sentence
    assert not s.is_on(w.own) and w.run(load_key=no_key) == 5
    os.makedirs(w.own, exist_ok=True)
    for odd in ("", "[]", '{"on": true}', '{"on": "yes"}'):
        with open(os.path.join(w.own, s.SWITCH), "w") as f:
            f.write(odd)
        assert not s.is_on(w.own)
    w.on()
    assert w.run(sign=False, load_key=no_key) == 0 and w.signed() == []                          # check never signs
    assert w.run() == 0 and w.signed() == ["stable-linux-x64-2.0.100.json"]
    assert s.switch(w.own, False) == 0 and not s.is_on(w.own)
    assert s.main(["sign", "--from", w.source, "--to", w.own]) in (1, 5)


def test_it_signs_what_it_checked_into_its_own_folder(tmp_path):
    w = World(tmp_path, a_map(), a_map(WIN), a_map(MAC, "ptb"))
    w.on()
    before = {f: open(os.path.join(w.source, f), "rb").read() for f in os.listdir(w.source)}
    assert w.run() == 0 and len(w.signed()) == 3
    for name in w.signed():
        with open(os.path.join(w.own, name)) as f:
            m = json.load(f)
        assert s.mapapply.check_signature(m, PUB) and {**m, "signature": None} == json.loads(before[name])
    assert before == {f: open(os.path.join(w.source, f), "rb").read() for f in os.listdir(w.source)}
    assert w.run(load_key=lambda p: 1 / 0) == 0 and "Nothing to sign." in w.log                 # all done already
    changed = a_map()
    changed["fields"]["menu_ctx_message"] = 72
    w.put(changed)
    assert w.run(load_key=lambda p: 1 / 0) == 1 and "another map of this build is signed already" in w.log[0]


def test_a_key_that_does_not_work(tmp_path):
    w = World(tmp_path, a_map())
    w.on()

    def none(path):
        raise s.mapkey.KeyStoreError("no stored signing key")
    assert w.run(load_key=none) == 2 and w.signed() == []
    assert w.run(load_key=lambda p: s.mapkey.seed_from_password("another")) == 2 and w.signed() == []


def test_only_the_build_discord_offers_now(tmp_path):
    w = World(tmp_path, a_map())
    w.on()
    w.now = {("stable", "linux"): "2.0.101"}
    assert w.run() == 1 and "Discord offers 2.0.101 now" in w.log[0]
    w.now = {}
    assert w.run() == 1 and "no build for it" in w.log[0]

    def down(*a):
        raise OSError("no network")
    w.poll = down
    assert w.run() == 1 and "can't be asked" in w.log[0] and w.signed() == []


def test_files_that_are_not_maps(tmp_path):
    w = World(tmp_path, a_map(MAC))
    w.on()
    good = json.dumps(a_map())
    w.put("{" * 100000, "a.json")
    w.put("[" * 100000, "b.json")
    w.put("[]", "c.json")
    w.put(" " * (300 << 10), "d.json")
    w.put(good, "stable-linux-x64-2.0.101.json")                                                 # another build's name
    w.put(good[:-1] + ', "status": "verified-static"}', "stable-linux-x64-2.0.100.json")         # which one counts?
    w.put(good.replace("0x1f00", "0x1f00\\u00e9", 1), "e.json")
    w.put(good.replace(": 64", ": 64.5"), "f.json")
    w.put(good.replace(": 64", ": NaN"), "g.json")
    os.mkdir(os.path.join(w.source, "h.json"))
    os.mkdir(os.path.join(w.source, "sub"))
    n = 10
    try:
        os.symlink(os.path.join(w.source, "stable-osx-arm64-2.0.100.json"), os.path.join(w.source, "i.json"))
        n += 1
    except OSError:                                              # Windows without the right to make links
        pass
    if hasattr(os, "mkfifo"):
        os.mkfifo(os.path.join(w.source, "j.json"))              # reading it would wait forever
        n += 1
    assert w.run() == 1 and w.signed() == ["stable-osx-arm64-2.0.100.json"]
    assert len([x for x in w.log if ": not signed: " in x]) == n, w.log


BAD = [("status", "verified"), ("status", "supported"), ("status", "experimental"), ("format", 2), ("format", True), ("cinder_min", "9"),
       ("signature", "ed25519:x"), ("made", 1 << 40), ("made", "now"), ("checks", {}), ("checks", {"static": "failed"}),
       ("checks", {"static": "static gate passed: 1", "live": {}}), ("symbols", {}), ("symbols", []), ("fields", {"x": True}), ("fields", {"x": 1 << 50}),
       ("fields", {"../x": 1}), ("missing", ["not_a_symbol"]), ("missing", "x"), ("edits", {}), ("files", {}), ("extra", 1), ("url", "https://x")]


@pytest.mark.parametrize("key,value", BAD, ids=lambda v: str(v)[:30])
def test_every_part_has_its_form(key, value):
    for system in (LINUX, WIN):
        assert why({**a_map(system), key: value}), (system, key, value)


def test_every_part_must_be_there():
    for key in s.KEYS:
        m = a_map()
        del m[key]
        with pytest.raises(s.No):
            s.check("stable-linux-x64-2.0.100.json", m)


def test_symbols_are_ones_cinder_knows():
    for sym, at in (("system_exec", {"rva": "0x1", "head": "90" * 16}), ("theme_current", {"rva": "0x1"}), ("theme_current", {"rva": "-0x1", "head": "90" * 16}),
                    ("theme_current", {"rva": "0x1ffffffff", "head": "90" * 16}), ("theme_current", {"rva": "0x1", "head": "9"}),
                    ("theme_current", {"rva": "0x1", "head": "90" * 16, "code": "cc"}), ("ui_aux_12ab", {"rva": "0x1", "head": "90" * 16})):
        m = a_map()
        m["symbols"] = {sym: at}
        assert why(m), sym
    m = a_map(WIN)
    m["symbols"] = {"ui_aux_12ab": {"rva": "0x1", "head": "90" * 16}}                            # Windows' finders add these
    assert why(m) is None


def test_a_linux_or_mac_map_changes_no_file():
    for system in (LINUX, MAC):
        m = a_map(system)
        app = next(iter(m["files"]))
        m["edits"] = [edit(app, "crash-reports-off", 0x2000, 0x1000, b"\x90", b"\xcc")]
        assert "changes a file" in why(m)
        m = a_map(system)
        m["files"][app]["patched_sha256"] = "cd" * 32
        assert "changes a file" in why(m)
        m = a_map(system)
        m["files"]["lib/other.so"] = m["files"][app]
        assert "other files" in why(m)
        m = a_map(system)
        m["files"] = {"../../x": m["files"][app]}
        assert "other files" in why(m)


def _changed(change):
    m = a_map(WIN)
    change(m, {e.get("kind") or f"{e['patch']} {i}": e for i, e in enumerate(m["edits"])})
    return why(m)


def test_windows_edits_are_the_patchers_and_nothing_else():
    """Every byte the map would write: changed alone, the map is refused."""
    base = a_map(WIN)
    free = 0
    for i, e in enumerate(base["edits"]):
        for key in ("new", "body"):
            for k in range(0, len(e.get(key, "")), 2):
                m = copy.deepcopy(base)
                v = e[key]
                m["edits"][i][key] = v[:k] + f"{int(v[k:k + 2], 16) ^ 0x11:02x}" + v[k + 2:]
                if why(m) is None:
                    free += 1
                    assert key == "body" and 21 <= k // 2 < 25, (e["patch"], key, k // 2)        # which import the loader calls
    assert free > 0                                                                               # that one address can't be known


def test_more_ways_to_bring_code():
    code = "cc" * 70
    for change in (lambda m, e: e["append_section"].update(body=code),
                   lambda m, e: e["append_section"].update(body=e["append_section"]["body"] + "cc"),
                   lambda m, e: e["append_section"].update(raw_size=4096),
                   lambda m, e: e["append_section"].update(name=".evil"),
                   lambda m, e: e["append_section"].update(characteristics="0xe0000060"),        # writable and executable
                   lambda m, e: e["append_section"].update(file=s.MEDIA),
                   lambda m, e: e["append_section"].update(more="x"),
                   lambda m, e: e["append_section"].update(kind="replace_file"),
                   lambda m, e: m["edits"].append(dict(e["append_section"])),
                   lambda m, e: m["edits"].remove(e["append_section"]),
                   lambda m, e: m["edits"].append(edit("Discord.exe", "entry-loader", 0x3000000, 0x2FFF400, b"\x90" * 5, b"\xe9" + bytes(4))),
                   lambda m, e: m["edits"].append(edit("Discord.exe", "entry-loader", 0xA0, 0xA0, bytes(4), b"\x01\0\0\0")),      # the entry point
                   lambda m, e: m["edits"].append(edit("Discord.exe", "entry-loader", 0x10, 0x3000, b"\x90", b"\xcc")),           # a header address, code's offset
                   lambda m, e: m["edits"].append(edit("Discord.exe", "entry-loader", 0x3E, 0x3E, b"\x0a", b"\x0b")),              # another start of the header
                   lambda m, e: [x.update(rva=hex(int(x["rva"], 16) + 0x10), offset=hex(int(x["offset"], 16) + 0x10)) for x in m["edits"]
                                 if "old" in x and int(x["rva"], 16) < 0x1000],                                                   # all of it moved
                   lambda m, e: m["edits"].append(edit("Discord.exe", "new-patch", 0x3000, 0x2400, b"\x90", b"\xcc")),
                   lambda m, e: m["edits"].append(edit("Discord.exe", "crash-reports-off", 0x3000, 0x2400, b"\x90" * 10, b"\xcc" * 10)),
                   lambda m, e: m["edits"].append(edit("Discord.exe", "krisp-host-check", 0x3000, 0x2400, bytes.fromhex("0f84c7000000"), bytes.fromhex("e9c800000090"))),
                   lambda m, e: m["edits"].append(edit(s.MEDIA, "krisp-host-check", 0x3000, 0x2400, bytes.fromhex("0f84c7000000"), bytes.fromhex("e90001000090"))),
                   lambda m, e: m["edits"].append(edit("version.dll", "crash-reports-off", 0x3000, 0x2400, b"\x90", b"\xcc")),
                   lambda m, e: m["files"].update({"version.dll": m["files"]["Discord.exe"]}),
                   lambda m, e: m["files"].update({"modules/x/../../version.dll": m["files"]["Discord.exe"]}),
                   lambda m, e: m["edits"].extend(m["edits"] * 5)):
        assert _changed(change)
    assert _changed(lambda m, e: None) is None


def test_systems_without_rules_wait_for_a_person():
    m = a_map(WIN)
    m["discord"]["arch"] = "arm64"
    assert "by hand" in why(m)
