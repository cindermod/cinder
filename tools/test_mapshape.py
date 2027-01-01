"""tools/mapshape.py: which maps may be signed. Made-up maps in memory: no Discord files, no network, no key,
and nothing is written.  python -m pytest tools/test_mapshape.py"""
import copy
import os
import struct
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mapshape as s  # noqa: E402

LINUX, MAC, WIN = ("linux", "x64"), ("osx", "arm64"), ("win", "x64")
OTHERS = {("osx", "x64"): "2.0.100", ("android", "arm64"): "359020", ("ios", "arm64"): "359.0"}
CLIPS = "modules/discord_clips-0/discord_clips/discord_clips.exe"
JUMP = bytes.fromhex("0f84c7000000"), bytes.fromhex("e9c800000090")


def edit(file, patch, rva, old, new, offset=None):
    offset = rva - (s.CODE if rva >= 0x1000 else 0) if offset is None else offset
    return {"file": file, "patch": patch, "rva": hex(rva), "offset": hex(offset), "old": old.hex(), "new": new.hex()}


def windows_edits(exe="Discord.exe"):
    """What the patcher does to a made-up Discord.exe: 10 sections, its start at 0x5000000."""
    va, at, start, goes_on, first = 0x9000000, 0x8FF0600, 0x5000000, 0x4FFFE00, 0x90
    rel = lambda frm, to: struct.pack("<i", to - frm)                                                # noqa: E731
    body = (bytes.fromhex("4883ec28488d0d2500000031d241b800020000ff15") + rel(va + 25, 0x3000100) + bytes.fromhex("4883c428e9")
            + rel(va + 34, goes_on) + b"\xcc" * 14 + "cindercore.dll\0".encode("utf-16-le"))
    row = struct.pack("<8sIIIIIIHHI", b".vpload\0", 78, va, 512, at, 0, 0, 0, 0, 0x60000060)
    return [edit(f, "crash-reports-off", a, *s.CRASH[i]) for f in (exe, CLIPS) for i, a in enumerate((0x2000100, 0x200011B))] + [
        edit(s.MEDIA, "krisp-host-check", 0x1300D71, *JUMP),
        {"file": exe, "patch": "entry-loader", "kind": "strip_cert", "offset": hex(at), "size": 10680, "file_size": at + 10680, "blob_sha256": "ab" * 32},
        edit(exe, "entry-loader", 0x7E, b"\x0a", b"\x0b"),
        # SizeOfImage and, 4 unchanged bytes on, the checksum, as one edit
        edit(exe, "entry-loader", first + 56, struct.pack("<II", va, 0x400) + b"\x5a\x2b\x22\0", struct.pack("<II", va + 0x1000, 0x400) + bytes(4)),
        edit(exe, "entry-loader", first + 144, struct.pack("<II", at, 10680), bytes(8)),
        edit(exe, "entry-loader", first + 240 + 400, bytes(40), row),
        edit(exe, "entry-loader", start, b"\xe9" + rel(start + 5, goes_on), b"\xe9" + rel(start + 5, va)),
        {"file": exe, "patch": "entry-loader", "kind": "append_section", "name": ".vpload", "rva": hex(va), "offset": hex(at), "raw_size": 512,
         "characteristics": "0x60000060", "body": body.hex()}]


def a_map(system=LINUX, channel="stable", build="2.0.100", status="verified-static"):
    names = s.cinder_symbols.declared(s.mapapply.FINDERS[system[0]])
    app = s.CHANNELS[channel]
    exe = app.replace(" ", "") + ".exe"
    files = [exe, s.MEDIA, CLIPS] if system == WIN else [s.APPS[system].format(app=app)]
    return {"format": 1, "status": status, "discord": {"build": build, "platform": system[0], "arch": system[1], "channel": channel},
            "cinder_min": "0.39.0", "files": {f: {"stock_sha256": "ab" * 32, "patched_sha256": ("cd" if system == WIN else "ab") * 32} for f in files},
            "edits": windows_edits(exe) if system == WIN else [], "symbols": {n: {"rva": "0x1f00", "head": "90" * 16} for n in names[:5]},
            "fields": {"menu_ctx_message": 64}, "missing": names[5:], "made": 1790000000, "signature": None,
            "checks": {"static": "static gate passed: 1 stock hashes and 5 symbol heads match"}}


def why(m, **k):
    return s.why_not(s.mapapply.map_name(m["discord"]), m, **k)


def test_good_maps_of_each_system():
    for system in (LINUX, MAC, WIN):
        for channel in s.CHANNELS:
            assert why(a_map(system, channel)) is None, (system, channel)
    for system, build in OTHERS.items():
        assert why(a_map(system, build=build)) is None, system
    m = a_map(("ios", "arm64"), build="359.0")
    m["discord"]["app_build"] = "110123"
    assert why(m) is None


def test_a_linux_map_without_pictures_can_be_signed():
    reason = s.map_notes.EXTRAS["render_image_shift"]
    def without(system=LINUX, **over):
        m = a_map(system)
        m["fields"] = {k: v for k, v in m["fields"].items() if k != "render_image_shift"}
        return {**m, "not_in_this_build": {"render_image_shift": reason}, **over}
    assert why(without()) is None
    assert "isn't what this Cinder does" in refusal(without(not_in_this_build={"render_image_shift": "other words"}))
    assert "doesn't know" in refusal(without(WIN)) and "doesn't know" in refusal(without(not_in_this_build={"rail_list": reason}))
    assert "somewhere else, too" in refusal({**without(), "fields": {"render_image_shift": 8}})


def refusal(m):
    return why(m) or ""


def explained(**over):
    """A Windows map with what stands in for the message menu's old functions, and its words for them."""
    m = a_map(WIN)
    for n in ("message_menu_entry_item", "message_menu_collect"):
        m["symbols"][n] = {"rva": "0x1f00", "head": "90" * 16}
    m["missing"] = [n for n in m["missing"] if n not in m["symbols"]] + ["ui_aux_1f"]
    return {**s.map_notes.explain(m), **over}


def test_the_reasons_are_signed_only_when_they_are_true():
    m = explained()
    said = m["not_in_this_build"]
    assert why(m) is None and {"message_menu_item", "message_menu_next", "ui_aux_1f"} <= set(said) and not set(said) & set(m["missing"])
    for odd in (None, [], {}, "x", list(said), {"message_menu_item": 5}, {"message_menu_item": None}, {"message_menu_item": ""},
                {"message_menu_item": ["x"]}, {"message_menu_item": "x" * 201}, {"message_menu_item": "a\nb"}, {"../x": "x"}, {"": "x"}):
        assert "not_in_this_build" in refusal(explained(not_in_this_build=odd)), odd
    for untrue in ({"message_menu_item": "not used"}, {"toast_show": said["message_menu_item"]}, {"display_name_paint": "Cinder uses display_name_paint_40 instead"}):
        m = explained(not_in_this_build=untrue)
        m["missing"] = [n for n in m["missing"] if n not in untrue]
        m["symbols"].pop("toast_show", None)
        assert "isn't what this Cinder does" in refusal(m), untrue
    assert "doesn't know" in refusal(explained(not_in_this_build={"not_a_symbol": "x"}))
    for place in ("missing", "symbols"):
        m = explained()
        m[place] = [*m[place], "message_menu_item"] if place == "missing" else {**m[place], "message_menu_item": {"rva": "0x1f00", "head": "90" * 16}}
        assert "somewhere else, too" in refusal(m), place
    m = explained()                            # what stands in for it is gone again
    del m["symbols"]["message_menu_collect"]
    assert "message_menu_" in refusal(m)


def test_a_verified_map_only_where_that_is_allowed():
    m = a_map(status="verified")
    m["checks"]["live"] = {"result": "pass", "by": "somebody"}
    assert "status 'verified'" in why(m)
    assert why(m, statuses=("verified-static", "verified")) is None
    m["checks"]["live"]["more"] = {"x": 1}
    assert why(m, statuses=("verified-static", "verified"))


BAD = [("status", "verified"), ("status", "supported"), ("status", "experimental"), ("format", 2), ("format", True), ("cinder_min", "9"),
       ("signature", "ed25519:x"), ("made", 1 << 40), ("made", "now"), ("checks", {}), ("checks", {"static": "failed"}), ("checks", {"static": 1}),
       ("checks", {"static": "static gate passed: 1", "live": {}}), ("symbols", {}), ("symbols", []), ("fields", {"menu_ctx_message": True}),
       ("fields", {"menu_ctx_message": 1 << 50}), ("fields", {"not_a_field": 1}), ("fields", {"../x": 1}), ("missing", ["not_a_symbol"]), ("missing", "x"),
       ("missing", [[]]), ("edits", {}), ("files", {}), ("files", {"bin/discord-phoenix": None}), ("extra", 1), ("url", "https://x")]


@pytest.mark.parametrize("key,value", BAD, ids=lambda v: str(v)[:30])
def test_every_part_has_its_form(key, value):
    for system in (LINUX, WIN):
        assert why({**a_map(system), key: value}), (system, key, value)


def test_every_part_must_be_there():
    for key in s.KEYS:
        m = a_map()
        del m[key]
        assert s.why_not("stable-linux-x64-2.0.100.json", m)


def test_no_value_anywhere_makes_it_fail():
    """Any value in the place of any other: an answer, never an exception. So one bad map can't stop the rest."""
    odd = [None, [], {}, "", "x", 0, -1, True, 1.5, float("nan"), [[]], {"a": []}, "\u00e9", 1 << 70, ["stable"], {"stable": 1}]

    def places(v, at=()):
        yield at
        for k in v if isinstance(v, dict) else range(len(v)) if isinstance(v, list) else ():
            yield from places(v[k], at + (k,))
    for system in (LINUX, WIN):
        base = a_map(system)
        base["missing"] = base["missing"][:2]
        name = s.mapapply.map_name(base["discord"])
        for at in places(base):
            for v in odd:
                m = copy.deepcopy(base)
                if at:
                    into = m
                    for k in at[:-1]:
                        into = into[k]
                    into[at[-1]] = v
                else:
                    m = v
                answer = s.why_not(name, m)
                assert answer is None or isinstance(answer, str)
                fine = (at == ("signature",) and v is None or at == ("missing",) and v == [] or at == ("fields",) and v == {}
                        or at == ("edits",) and v == [] and system == LINUX or len(at) == 2 and at[0] == "fields" and type(v) is int and abs(v) < 2)
                assert (answer is None) == bool(fine), (at, v, answer)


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
    m = a_map()
    m["missing"].append(next(iter(m["symbols"])))
    assert "missing" in why(m)


def test_what_a_map_takes_away():
    need = s.cinder_symbols.required("w")
    m = a_map(WIN)
    gone = next(n for n in m["missing"] if n not in need)
    for good in ([gone], [gone, "row_message_id"]):
        assert why({**m, "removed": good}) is None, good
    for bad in ([], [gone, gone], gone, [[]], None, ["not_a_symbol"], ["../x"], ["menu_ctx_message"],
                [next(n for n in m["symbols"] if n not in need)] if set(m["symbols"]) - set(need) else ["x"], [need[0]]):
        assert why({**m, "removed": bad}), bad
    assert "can't do without" in why({**m, "removed": [need[0]]})


def test_a_linux_mac_or_phone_map_changes_no_file():
    for system, build in {LINUX: "2.0.1", MAC: "2.0.1", **OTHERS}.items():
        m = a_map(system, build=build)
        app = next(iter(m["files"]))
        m["edits"] = [edit(app, "crash-reports-off", 0x2000, b"\x90", b"\xcc")]
        assert "changes a file" in why(m)
        m = a_map(system, build=build)
        m["files"][app]["patched_sha256"] = "cd" * 32
        assert "changes a file" in why(m)
        m = a_map(system, build=build)
        m["files"]["lib/other.so"] = m["files"][app]
        assert "other files" in why(m)
        m = a_map(system, build=build)
        m["files"] = {"../../x": m["files"][app]}
        assert "other files" in why(m)


# --- Windows

def _changed(change):
    m = a_map(WIN)
    change(m, {e.get("kind") or f"{e['patch']} {i}": e for i, e in enumerate(m["edits"])})
    return why(m)


def test_every_byte_of_the_edits():
    """Every byte the map would write or expects: changed alone, the map is refused, but for the few places nobody can know."""
    base, free = a_map(WIN), set()
    for i, e in enumerate(base["edits"]):
        for key in ("old", "new", "body"):
            for k in range(0, len(e.get(key, "")), 2):
                m = copy.deepcopy(base)
                m["edits"][i][key] = e[key][:k] + f"{int(e[key][k:k + 2], 16) ^ 0x11:02x}" + e[key][k + 2:]
                if why(m) is None:
                    free.add((e["patch"], i, key, k // 2))
    assert free == {("entry-loader", 11, "body", n) for n in (21, 22, 23)} | {("entry-loader", 7, "old", n) for n in (8, 9, 10, 11)}
    # 21 to 24: which import the loader calls (24 would lead out of Discord). 8 to 11: the checksum there was


def test_every_number_of_the_edits():
    """Addresses, offsets and sizes: each one changed alone."""
    base, free = a_map(WIN), set()
    for i, e in enumerate(base["edits"]):
        for key in ("rva", "offset", "size", "file_size", "raw_size"):
            for by in (-0x1000, -0x200, -1, 1, 5, 0x200, 0x1000, 0x10000000):
                if key in e:
                    m = copy.deepcopy(base)
                    v = int(e[key], 16) if isinstance(e[key], str) else e[key]
                    m["edits"][i][key] = hex(v + by) if isinstance(e[key], str) else v + by
                    if why(m) is None:
                        free.add((i, key, by))
    assert free == set()


@pytest.mark.parametrize("gone", range(12))
def test_every_edit_must_be_there_once(gone):
    assert len(a_map(WIN)["edits"]) == 12
    assert _changed(lambda m, e: m["edits"].pop(gone))
    assert _changed(lambda m, e: m["edits"].append(copy.deepcopy(m["edits"][gone])))


def moved(e, by):
    e.update(rva=hex(int(e["rva"], 16) + by), offset=hex(int(e["offset"], 16) + by))


def test_the_same_patch_in_more_places():
    for n in (1, 5, 30):
        assert "krisp" in _changed(lambda m, e: m["edits"].extend(edit(s.MEDIA, "krisp-host-check", 0x3000 + 0x100 * i, *JUMP) for i in range(n)))
    for file in ("Discord.exe", CLIPS):
        assert "crash" in _changed(lambda m, e: m["edits"].append(edit(file, "crash-reports-off", 0x3000, *s.CRASH[0])))
        assert "crash" in _changed(lambda m, e: m["edits"].extend(edit(file, "crash-reports-off", 0x3000 + i * s.CRASH_APART, *s.CRASH[i]) for i in (0, 1)))
    assert "crash" in _changed(lambda m, e: moved(e["crash-reports-off 1"], 5))                     # the two aren't one place any more
    assert "crash" in _changed(lambda m, e: e["crash-reports-off 0"].update(file=CLIPS))
    for i in (0, 1):                                                                              # one kind twice
        old, new = s.CRASH[i]
        assert "crash" in _changed(lambda m, e: e[f"crash-reports-off {1 - i}"].update(old=old.hex(), new=new.hex()))


def test_an_address_belongs_to_its_place_in_the_file():
    for key in ("crash-reports-off 0", "crash-reports-off 2", "krisp-host-check 4", "entry-loader 10"):
        for by in (-0x400, 0x10, 0x100000):
            assert "place in the file" in _changed(lambda m, e: e[key].update(offset=hex(int(e[key]["offset"], 16) + by)))
            assert _changed(lambda m, e: e[key].update(rva=hex(int(e[key]["rva"], 16) + by)))
    # both moved together, where nothing can tell: still one edit, of the patcher's kind
    assert _changed(lambda m, e: moved(e["krisp-host-check 4"], 0x100)) is None
    assert "header" in _changed(lambda m, e: e["krisp-host-check 4"].update(rva="0x100", offset="0x100"))
    assert _changed(lambda m, e: [moved(e[f"crash-reports-off {i}"], 0x4000000 - 0x2000100 + 0x1000000) for i in (0, 1)])           # over Discord's start
    into_the_end = lambda by: _changed(lambda m, e: [moved(e[f"crash-reports-off {i}"], by - 0x2000100) for i in (0, 1)])           # noqa: E731
    assert into_the_end(0x8FF11DB) is None and "behind the end" in into_the_end(0x8FF11DC)          # the second one ends where the file does


def test_the_whole_header_change_or_none():
    for i in (6, 7, 8, 9):
        assert _changed(lambda m, e: m["edits"].remove(e[f"entry-loader {i}"])), i
    # the checksum left as it was, or SizeOfImage
    assert "missing" in _changed(lambda m, e: e["entry-loader 7"].update(old=e["entry-loader 7"]["old"][:16], new=e["entry-loader 7"]["new"][:16]))
    assert _changed(lambda m, e: [e["entry-loader 7"].update(rva="0xcc", offset="0xcc"), e["entry-loader 7"].update(old=e["entry-loader 7"]["old"][8:], new=e["entry-loader 7"]["new"][8:])])


def test_only_the_signature_is_cut_off():
    cut = lambda at, size, whole=0x8FF0600 + 10680: _changed(lambda m, e: e["strip_cert"].update(offset=hex(at), size=size, file_size=whole))     # noqa: E731
    assert cut(0x8FF0600, 10680) is None
    assert cut(0x400, 10680) and cut(0x400, 0x8FF0600 + 10680 - 0x400) and cut(0x8FF0600, 10680, 0x9FF0600) and cut(0x8FF0400, 10680 + 0x200)


def test_more_ways_to_bring_code():
    code = "cc" * 70
    for change in (lambda m, e: e["append_section"].update(body=code),
                   lambda m, e: e["append_section"].update(body=e["append_section"]["body"] + "cc"),
                   lambda m, e: e["append_section"].update(name=".evil"),
                   lambda m, e: e["append_section"].update(characteristics="0xe0000060"),        # writable and executable
                   lambda m, e: e["append_section"].update(file=s.MEDIA),
                   lambda m, e: e["append_section"].update(more="x"),
                   lambda m, e: e["append_section"].update(kind="replace_file"),
                   lambda m, e: e["append_section"].update(kind=["append_section"]),
                   lambda m, e: m["edits"].append(edit("Discord.exe", "entry-loader", 0x3000000, b"\x90" * 5, b"\xe9" + bytes(4))),
                   lambda m, e: m["edits"].append(edit("Discord.exe", "entry-loader", 0xA0, bytes(4), b"\x01\0\0\0")),           # the entry point
                   lambda m, e: m["edits"].append(edit("Discord.exe", "entry-loader", 0x10, b"\x90", b"\xcc", 0x3000)),          # a header address, code's offset
                   lambda m, e: m["edits"].append(edit("Discord.exe", "entry-loader", 0x3E, b"\x0a", b"\x0b")),                   # another start of the header
                   lambda m, e: [moved(x, 0x10) for x in m["edits"] if "old" in x and int(x["rva"], 16) < 0x1000],               # all of it moved
                   lambda m, e: m["edits"].append(edit("Discord.exe", "new-patch", 0x3000, b"\x90", b"\xcc")),
                   lambda m, e: m["edits"].append(edit("Discord.exe", "krisp-host-check", 0x3000, *JUMP)),
                   lambda m, e: m["edits"].append(edit("version.dll", "crash-reports-off", 0x3000, b"\x90", b"\xcc")),
                   lambda m, e: m["files"].update({"version.dll": m["files"]["Discord.exe"]}),
                   lambda m, e: m["files"].update({"modules/x/../../version.dll": m["files"]["Discord.exe"]}),
                   lambda m, e: m["files"].update({CLIPS.replace("-0", "-1"): m["files"][CLIPS]}),
                   lambda m, e: m["files"].pop(s.MEDIA)):
        assert _changed(change)
    assert _changed(lambda m, e: None) is None


def test_what_a_terminal_gets():
    assert s.shown("a\x1b[2Jb\r\n\x07\x9b\u202ec d\u00e9") == "a?[2Jb?????c d\u00e9"
    assert s.shown("a\n\tb\x1b", keep="\n\t") == "a\n\tb?" and s.shown(None) == "None"


def test_systems_without_rules_wait_for_a_person():
    m = a_map(WIN)
    m["discord"]["arch"] = "arm64"
    assert "a person has to look at it" in why(m)
