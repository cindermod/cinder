"""Signed maps made by finders that never looked for a symbol this Cinder knows (docs/patch-maps.md,
"Stale maps"): how one is told from a symbol that isn't in the build, that it is used at once and
refreshed later, and that an older map never takes a newer one's place. Made-up files, a made-up
key, a server on 127.0.0.1; no real Discord and no scan."""
import contextlib
import json
import os
import struct
import sys

import pytest

import buildinfo
import cinder_symbols
import map_notes
import map_pubkey
import mapapply
import update
from test_hosted_maps import env, serve, tree
from test_mapapply import BUILD, EXPECT, MISSING, PUB, edits, install, make_map, sha

NAME = mapapply.map_name(EXPECT)
FOUND = {"gateway_peek": {"rva": "0x1040", "head": "41574156"}, "brand_new": {"rva": "0x1050", "head": "50515253"}}


@pytest.fixture(autouse=True)
def newer_cinder(monkeypatch):
    """This Cinder's finders know one symbol more than the ones behind make_map()'s maps."""
    monkeypatch.setattr(cinder_symbols, "DECLS", cinder_symbols.DECLS + [("brand_new", "w", "")])
    monkeypatch.setattr(map_pubkey, "PUBLIC_KEY", PUB)
    monkeypatch.setattr(update, "map_dirs", lambda out: [os.path.join(out, "maps")])


def old_map(**over):
    return make_map(**over)[0]


def new_map(**over):
    return make_map(**{"symbols": FOUND, "made": 2000, **over})[0]


def put(folder, m):
    os.makedirs(folder, exist_ok=True)
    with open(os.path.join(folder, NAME), "w") as f:
        json.dump(m, f)


def lookup(base, cache):
    return mapapply.find_map(EXPECT, [str(cache)], env=env(base), hosted=True, cache_dir=str(cache))


def cached(cache):
    with open(os.path.join(cache, NAME)) as f:
        return json.load(f)


def test_only_a_symbol_nobody_looked_for_makes_a_map_stale():
    assert mapapply.not_looked_for(old_map()) == ["brand_new"]                      # neither found nor missing
    assert mapapply.not_looked_for(old_map(missing=MISSING + ["brand_new"])) == []  # looked for: not in this build
    assert mapapply.not_looked_for(new_map()) == []                                 # found
    # another platform's symbols don't count, nor crash gates, of which a build has as many as it has
    mac = {"discord": {"platform": "osx"}, "symbols": {}, "missing": [
        n for n in cinder_symbols.declared("m") if not n.startswith("crash_reports_gate_branch_")]}
    assert mapapply.not_looked_for(mac) == []
    assert mapapply.not_looked_for({"discord": {"platform": "beos"}}) == []



def test_a_linux_map_from_before_pictures_is_stale():
    """It has what paints a picture, but not how one lies in memory: its finders never looked for that."""
    def a_map(platform="linux", symbols=("paint_image",), **fields):
        rest = [n for n in cinder_symbols.declared(mapapply.FINDERS[platform]) if n not in symbols]
        return {"discord": {"platform": platform}, "symbols": dict.fromkeys(symbols, {}), "missing": rest, "fields": fields}
    old, new = a_map(rail_list=880), a_map(rail_list=880, render_image_shift=0)
    assert mapapply.not_looked_for(old) == ["render_image_shift"]
    assert mapapply.not_looked_for(new) == []                                      # (0 is a value, too)
    assert mapapply.not_looked_for(a_map(symbols=())) == []                        # nothing that paints one: nothing to know
    assert mapapply.not_looked_for(a_map("win")) == []                             # Windows has a way for maps without it
    assert mapapply.not_looked_for({**old, "not_in_this_build": {"render_image_shift": "why"}}) == []
    assert mapapply.supersedes({**new, "made": 2}, 2, mapapply.not_looked_for(old))
    assert not mapapply.supersedes({**old, "made": 3}, 2, mapapply.not_looked_for(new))


def test_supersedes():
    def sup(new, old):
        return mapapply.supersedes(new, mapapply.made(old), mapapply.not_looked_for(old))
    old, dated, new = old_map(), old_map(made=1000), new_map()
    assert sup(new, old) and sup(new, dated) and sup(dated, old)
    assert not sup(old, new) and not sup(dated, new) and not sup(old, dated)      # rollback
    assert not any(sup(m, m) for m in (old, dated, new))
    assert not sup(old_map(made=3000), new)          # newer, but by older finders: "brand_new" would go again
    assert sup(new_map(made=0), old)                 # neither says when: more was looked for
    assert sup(new_map(made=3000, symbols={"gateway_peek": FOUND["gateway_peek"]}, missing=MISSING + ["brand_new"]), new)
    assert [mapapply.made({"made": x}) for x in (None, "9", -1, True, 5)] == [0, 0, 0, 0, 5]


def test_a_refreshed_hosted_map_replaces_the_cached_one(tmp_path):
    cache = tmp_path / "maps"
    put(cache, old_map())
    tree(str(tmp_path / "srv"), [new_map()])
    with serve(str(tmp_path / "srv")) as (base, hits):
        found, where, why = lookup(base, cache)
        assert found == new_map() and where == f"{base}/{NAME}" and why == []
        assert cached(cache) == new_map()
        del hits[:]
        found, where, why = lookup(base, cache)      # the same map: only the index is read
        assert found == new_map() and where == str(cache / NAME) and why == [] and hits == ["/maps/index.json"]


@pytest.mark.parametrize("offered", ["older", "undated", "newer, by older finders", "forged"])
def test_a_server_cannot_roll_a_client_back(tmp_path, offered):
    """Old maps stay validly signed: whoever controls the server can offer them, with any index."""
    m = {"older": new_map(made=1000), "undated": old_map(), "newer, by older finders": old_map(made=3000),
         "forged": {**new_map(), "made": 3000}}[offered]
    cache = tmp_path / "maps"
    put(cache, new_map())
    tree(str(tmp_path / "srv"), [m])
    with serve(str(tmp_path / "srv")) as (base, _):
        found, where, why = lookup(base, cache)
    assert found == new_map() == cached(cache) and where == str(cache / NAME)
    assert len(why) == 1 and ("signed with the key" if offered == "forged" else "no newer than") in why[0]


def test_the_best_local_map_is_used(tmp_path):
    put(tmp_path / "release", old_map())
    put(tmp_path / "cache", new_map())
    dirs = [str(tmp_path / "release"), str(tmp_path / "cache")]
    assert mapapply.find_map(EXPECT, dirs, env={})[0] == new_map()
    assert mapapply.find_map(EXPECT, dirs[::-1], env={})[0] == new_map()
    # a map the user names is the one used
    named = {"CINDER_MAP_URL": str(tmp_path / "release" / NAME)}
    assert mapapply.find_map(EXPECT, dirs, env=named)[0] == old_map()


@pytest.fixture
def built(tmp_path, monkeypatch, capsys):
    """A build made from a stale map while the server had nothing better: (build folder, build again)."""
    source, out = tmp_path / "Discord", tmp_path / "builds"
    install(str(source / f"phoenix-{BUILD}"))
    (tmp_path / "cindercore.dll").write_bytes(b"runtime")
    put(out / "maps", old_map())
    monkeypatch.setenv("CINDER_MAP_URL", "off")
    build = lambda: update.build(source=str(source), out=str(out), version=BUILD, force=True,   # noqa: E731
                                 runtime=str(tmp_path / "cindercore.dll"))
    assert build() == 0
    return out / f"phoenix-{BUILD}", capsys.readouterr().out


def symbols(build):
    return json.loads((build / "vp-symbols.json").read_text())["symbols"]


def test_a_stale_map_is_used_at_once_and_said(built):
    build, log = built
    info = json.loads((build / "build.json").read_text())
    assert info["status"] == "ok" and "gateway_peek" in symbols(build)
    assert info["patch_map"]["not_looked_for"] == ["brand_new"]
    assert "made before Cinder looked for 1 Discord function" in log and "[brand_new] feature off until then" in log
    assert "scanning Discord locally" not in log


@pytest.mark.parametrize("instead, said", [("gateway_peek", False), ("not_there", True)])
def test_a_function_another_one_stands_in_for_is_not_called_off(instead, said, request, monkeypatch):
    """An older Discord has the older one of a pair: the newer one isn't missed."""
    monkeypatch.setitem(map_notes.INSTEAD["win", "x64"], "brand_new", [(instead,)])
    build, log = request.getfixturevalue("built")
    assert ("feature off until then" in log) == ("made before Cinder looked for" in log) == said
    assert json.loads((build / "build.json").read_text())["patch_map"]["not_looked_for"] == ["brand_new"]   # a newer map is still taken


def test_refresh_build(built, tmp_path, monkeypatch):
    build, _ = built
    cache, locked = str(build.parent / "maps"), []
    before = {p.name: p.read_bytes() for p in build.iterdir() if p.is_file()}

    @contextlib.contextmanager
    def lock():
        locked.append(1)
        yield
    tree(str(tmp_path / "srv"), [old_map()])
    with serve(str(tmp_path / "srv")) as (base, hits):
        monkeypatch.setenv("CINDER_MAP_URL", base)
        gained, why = mapapply.refresh_build(str(build), cache, lock)
        assert gained == [] and "no newer than the map in use" in why
        assert {p.name: p.read_bytes() for p in build.iterdir() if p.is_file()} == before and not locked
        tree(str(tmp_path / "srv"), [new_map()])
        assert mapapply.refresh_build(str(build), cache, lock) == (["brand_new"], "") and locked == [1]
        assert symbols(build)["brand_new"] == {"rva": 0x1050, "head": "50515253"}
        after = {p.name: p.read_bytes() for p in build.iterdir() if p.is_file()}
        assert {n for n in after if after[n] != before[n]} == {"vp-symbols.json", "build.json"}
        info = json.loads(after["build.json"])
        assert info["patch_map"]["not_looked_for"] == [] and info["patch_map"]["made"] == 2000
        assert info["edits"] == edits() and info["patch_map"]["files"] == json.loads(before["build.json"])["patch_map"]["files"]
        del hits[:]
        gained, why = mapapply.refresh_build(str(build), cache, lock)
        assert gained == [] and "no newer than" in why and hits == ["/maps/index.json"]     # the same map: not read again


def test_refresh_build_keeps_the_access_edits_of_a_build(built, tmp_path, monkeypatch):
    build, _ = built
    info = json.loads((build / "build.json").read_text())
    ours = {"file": "Discord.exe", "patch": "app-access", "rva": "0x1020", "offset": "0x20", "old": "00", "new": "01"}
    info.update(app_access="auto", gate_open=True, edits=info["edits"] + [ours])   # as update.py adds them to a map's
    (build / "build.json").write_text(json.dumps(info))
    tree(str(tmp_path / "srv"), [new_map()])
    with serve(str(tmp_path / "srv")) as (base, _):
        monkeypatch.setenv("CINDER_MAP_URL", base)
        assert mapapply.refresh_build(str(build), str(build.parent / "maps")) == (["brand_new"], "")
    after = json.loads((build / "build.json").read_text())
    assert after["app_access"] == "auto" and after["gate_open"] is True and after["edits"] == edits() + [ours]


def test_refresh_build_leaves_a_map_with_other_edits_for_the_next_build(built, tmp_path, monkeypatch):
    build, _ = built
    e = edits()
    e[1]["new"] = "b000c3"
    patched = mapapply.apply_file(bytes((tmp_path / "Discord" / build.name / "Discord.exe").read_bytes()), e)
    files = json.loads(json.dumps(new_map()["files"]))
    files["Discord.exe"]["patched_sha256"] = sha(patched)
    m = new_map(edits=e, files=files)
    tree(str(tmp_path / "srv"), [m])
    with serve(str(tmp_path / "srv")) as (base, _):
        monkeypatch.setenv("CINDER_MAP_URL", base)
        gained, why = mapapply.refresh_build(str(build), str(build.parent / "maps"))
    assert gained == [] and "the next build uses it" in why and "brand_new" not in symbols(build)
    assert cached(build.parent / "maps") == m


def files_of(build):
    return {p.name: p.read_bytes() for p in build.iterdir() if p.is_file()}


def as_scanned(build, symbols=("gateway_peek",), **over):
    """Turns the build into one that Cinder's own scan made: edits noted as the patcher notes them."""
    info = json.loads((build / "build.json").read_text())
    del info["patch_map"]
    info["edits"] = [{**{k: v for k, v in e.items() if k != "offset" or "kind" in e}, "why": "made up"} for e in info["edits"]]
    info["warnings"] = [{"patch": "Discord.exe:app-access", "error": "not ported"}, {"patch": "symbol:brand_new", "error": "gone"}]
    (build / "build.json").write_text(json.dumps({**info, "scan": {"found": 1}, "built": "1970-01-03T00:00:00", **over}))
    vp = {"version": build.name, "symbols": {n: {"rva": 1, "head": "00"} for n in symbols}, "fields": {"row_message_id": 1}}
    (build / "vp-symbols.json").write_text(json.dumps(vp))


def refresh(build, tmp_path, monkeypatch, m, expect=EXPECT):
    tree(str(tmp_path / "srv"), [m])
    with serve(str(tmp_path / "srv")) as (base, _):
        monkeypatch.setenv("CINDER_MAP_URL", base)
        return mapapply.refresh_build(str(build), str(build.parent / "maps"), expect=expect)


@pytest.mark.parametrize("app_access", [False, "auto"])
def test_a_scanned_build_takes_its_first_map(built, tmp_path, monkeypatch, app_access):
    build, _ = built
    as_scanned(build, app_access=app_access)
    if app_access:                       # the user's own setting is no reason against the map
        info = json.loads((build / "build.json").read_text())
        info["edits"].insert(1, {"file": "Discord.exe", "patch": "app-access", "rva": "0x1", "old": "00", "new": "01"})
        (build / "build.json").write_text(json.dumps(info))
    before = json.loads((build / "build.json").read_text())
    assert refresh(build, tmp_path, monkeypatch, new_map()) == (["brand_new"], "")
    info = json.loads((build / "build.json").read_text())
    assert symbols(build)["gateway_peek"] == {"rva": 0x1040, "head": "41574156"}
    assert info["patch_map"]["made"] == 2000 and info["scan"] is None and info["app_access"] == app_access
    assert info["edits"] == before["edits"] and info["sources"] == before["sources"]
    assert info["warnings"][-1] == {"patch": "Discord.exe:app-access", "error": "not ported"}
    assert not any(w["patch"] == "symbol:brand_new" for w in info["warnings"])


REFUSED = {
    "a symbol less": (dict(symbols=("gateway_peek", "scan_only")), lambda: new_map(), "it lacks scan_only"),
    "a field less": ({}, lambda: new_map(fields={}), "it lacks row_message_id"),
    "not signed": ({}, lambda: {**new_map(), "made": 3000}, "signed with the key"),
    "other files": (dict(sources={"Discord.exe": "ab" * 32}), lambda: new_map(), "for other files"),
    "other edits": (dict(edits=[]), lambda: new_map(), "the next build uses it"),
    "needs a newer Cinder": ({}, lambda: new_map(cinder_min="99.0.0"), "newer Cinder"),
    "much older than the scan": (dict(built="1970-01-10T00:00:00"), lambda: new_map(), "much older than"),
    "nobody knows when it was scanned": (dict(built=None), lambda: new_map(), "much older than"),
}


def test_a_map_from_the_release_is_not_downloaded_again(built, tmp_path, monkeypatch):
    """The server has the same file as Cinder's own maps folder, which the build is from."""
    build, _ = built
    (build.parent / "maps" / NAME).unlink()
    tree(str(tmp_path / "srv"), [new_map()])
    info = json.loads((build / "build.json").read_text())
    with serve(str(tmp_path / "srv")) as (base, hits):
        monkeypatch.setenv("CINDER_MAP_URL", base)
        own = next(p for p in (tmp_path / "srv").rglob(NAME))
        info["patch_map"].update({"from": str(own), "made": 2000, "not_looked_for": []})
        (build / "build.json").write_text(json.dumps(info))
        assert mapapply.refresh_build(str(build), str(build.parent / "maps"))[0] == []
        assert hits == ["/maps/index.json"]


@pytest.mark.parametrize("case", REFUSED)
def test_a_scanned_build_keeps_what_it_has(built, tmp_path, monkeypatch, case):
    over, m, why = REFUSED[case]
    build, _ = built
    (build.parent / "maps" / NAME).unlink()
    as_scanned(build, **over)
    before = files_of(build)
    gained, said = refresh(build, tmp_path, monkeypatch, m())
    assert gained == [] and why in said and files_of(build) == before


@pytest.mark.parametrize("over", [{"own_map": "ab" * 32}, {"status": "failed"}, {"runtime": False}])
def test_builds_that_take_no_other_map(built, tmp_path, monkeypatch, over):
    """Above all the one from a map the user chose: Cinder never puts another in its place."""
    build, _ = built
    for scanned in (False, True):
        info = json.loads((build / "build.json").read_text())
        (build / "build.json").write_text(json.dumps({**info, **over}))
        if scanned:
            as_scanned(build, **over)
        before = files_of(build)
        assert refresh(build, tmp_path, monkeypatch, new_map(made=9000)) == (None, "") and files_of(build) == before


@pytest.mark.parametrize("offered,why", [
    (lambda: new_map(made=1000), "no newer than"), (lambda: new_map(made=0), "no newer than"),
    (lambda: new_map(made=3000, symbols={"gateway_peek": FOUND["gateway_peek"]}, missing=MISSING + ["brand_new"]), "it lacks brand_new"),
    (lambda: old_map(made=3000), "it lacks brand_new")], ids=["older", "undated", "newer but a symbol less", "newer by older finders"])
def test_a_newer_map_never_takes_anything_away(built, tmp_path, monkeypatch, offered, why):
    build, _ = built
    assert refresh(build, tmp_path, monkeypatch, new_map())[0] == ["brand_new"]
    before, kept = files_of(build), cached(build.parent / "maps")
    gained, said = refresh(build, tmp_path, monkeypatch, offered())
    assert gained == [] and why in said and files_of(build) == before and cached(build.parent / "maps") == kept


def test_a_map_takes_away_what_it_names(built, tmp_path, monkeypatch):
    """A symbol or field that was wrong, whether an older map or a scan put it in; never one Cinder can't do without."""
    build, _ = built
    less = {"symbols": {"gateway_peek": FOUND["gateway_peek"]}, "missing": MISSING + ["brand_new"], "fields": {}}
    assert refresh(build, tmp_path, monkeypatch, new_map())[0] == ["brand_new"]
    for made, removed, lacks in ((3000, ["brand_new"], "row_message_id"), (3001, ["row_message_id"], "brand_new")):
        before = files_of(build)
        gained, said = refresh(build, tmp_path, monkeypatch, new_map(made=made, removed=removed, **less))
        assert gained == [] and said.endswith(f"it lacks {lacks}, which this build has") and files_of(build) == before
    gone = new_map(made=3002, removed=["brand_new", "row_message_id"], **less)
    assert refresh(build, tmp_path, monkeypatch, gone) == ([], "")
    vp = json.loads((build / "vp-symbols.json").read_text())
    assert list(vp["symbols"]) == ["gateway_peek"] and vp["fields"] == {}
    assert "no newer than" in refresh(build, tmp_path, monkeypatch, new_map())[1]        # the old one doesn't bring it back

    (build.parent / "maps" / NAME).unlink()
    as_scanned(build, symbols=("gateway_peek", "brand_new"))
    assert refresh(build, tmp_path, monkeypatch, gone) == ([], "") and list(symbols(build)) == ["gateway_peek"]

    (build.parent / "maps" / NAME).unlink()
    as_scanned(build, symbols=("gateway_peek", "brand_new"))
    monkeypatch.setattr(cinder_symbols, "required", lambda platform: ["brand_new"])
    assert "it lacks brand_new" in refresh(build, tmp_path, monkeypatch, gone)[1]


@pytest.mark.parametrize("removed", ["brand_new", [1], {}, None])
def test_removals_have_their_form(removed):
    with pytest.raises(mapapply.MapError, match="removals"):
        mapapply.check_map(new_map(removed=removed), EXPECT)


def test_a_build_that_changed_while_the_server_was_asked_stays(built, tmp_path, monkeypatch):
    build, _ = built

    @contextlib.contextmanager
    def lock():                          # another start of Cinder made it anew meanwhile
        (build / "vp-symbols.json").write_text("{}")
        yield
    tree(str(tmp_path / "srv"), [new_map()])
    with serve(str(tmp_path / "srv")) as (base, _):
        monkeypatch.setenv("CINDER_MAP_URL", base)
        assert mapapply.refresh_build(str(build), str(build.parent / "maps"), lock) == ([], "the build changed meanwhile")
    assert (build / "vp-symbols.json").read_text() == "{}"


# --- a signed map that fits exactly is the permission (update.map_fits)

def program(code=b"\x41\x57\x41\x56"):
    """A made-up 64-bit PE program: .text at rva 0x1000, file offset 0x400, with `code` at rva 0x1040."""
    pe = b"PE\0\0" + struct.pack("<HHIIIHH", 0x8664, 1, 0, 0, 0, 16, 0) + b"\0" * 16
    pe += struct.pack("<8sIIII16x", b".text", 0x200, 0x1000, 0x200, 0x400)
    head = b"MZ" + b"\0" * 58 + struct.pack("<I", 0x80) + b"\0" * 64 + pe
    return head.ljust(0x400, b"\0") + (b"\xcc" * 0x40 + code).ljust(0x200, b"\xcc")


def fitting(data=None, **over):
    data = data or program()
    known = [n for n in cinder_symbols.declared("w") if n != "gateway_peek"]
    return make_map(**{"files": {"Discord.exe": {"stock_sha256": sha(data), "patched_sha256": sha(data)}}, "edits": [],
                       "missing": known, "symbols": {"gateway_peek": {"rva": "0x1040", "head": "41574156"}}, **over})[0]


FITS = {
    "it fits": (fitting, None),
    "no map": (None, None),
    "changed after signing": (lambda: {**fitting(), "fields": {}}, "signed with the key"),
    "another file": (lambda: fitting(program(b"\x90" * 4)), "not the file the map is for"),
    "a file that isn't there": (lambda: fitting(files={**fitting()["files"], "x.dll": {"stock_sha256": "ab" * 32}}), "x.dll"),
    "not for the program": (lambda: fitting(files={}), "it isn't for Discord.exe"),
    "other first bytes": (lambda: fitting(symbols={"gateway_peek": {"rva": "0x1041", "head": "41574156"}}), "other bytes"),
    "outside the program": (lambda: fitting(symbols={"gateway_peek": {"rva": "0x9000", "head": "41574156"}}), "other bytes"),
    "no first bytes": (lambda: fitting(symbols={"gateway_peek": {"rva": "0x1040", "head": ""}}), "other bytes"),
    "no place": (lambda: fitting(symbols={"gateway_peek": {"head": "41574156"}}), "can't be read"),
    "a must-have missing": (lambda: fitting(symbols={}, missing=cinder_symbols.declared("w")), "it lacks gateway_peek"),
    "needs a newer Cinder": (lambda: fitting(cinder_min="99.0.0"), "newer Cinder"),
    "experimental": (lambda: fitting(status="experimental"), "unapproved"),
    "another version": (lambda: fitting(discord={**EXPECT, "build": "2.0.1"}), "the map is for build"),
    "PTB": (lambda: fitting(discord={**EXPECT, "channel": "ptb"}), "the map is for channel"),
}


@pytest.mark.parametrize("case", FITS)
def test_only_a_map_that_fits_exactly_is_a_permission(tmp_path, monkeypatch, capsys, case):
    make, why = FITS[case]
    monkeypatch.setattr(cinder_symbols, "DECLS", [("gateway_peek", "w", "w"), ("other", "w", "")])
    monkeypatch.setenv("CINDER_MAP_URL", "off")
    source, name = tmp_path / "Discord", f"phoenix-{BUILD}"
    (source / name).mkdir(parents=True)
    (source / name / "Discord.exe").write_bytes(program())
    if make:
        put(tmp_path / "out" / "maps", make())
    assert update.map_fits(str(source), str(tmp_path / "out"), name) is (case == "it fits")
    assert (why or "") in capsys.readouterr().out


def test_a_program_that_is_none_and_a_discord_not_there_yet(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(cinder_symbols, "DECLS", [("gateway_peek", "w", "w")])
    monkeypatch.setenv("CINDER_MAP_URL", "off")
    source, name = tmp_path / "Discord", f"phoenix-{BUILD}"
    put(tmp_path / "out" / "maps", fitting(b"no program"))
    source.mkdir()
    (source / ".cinder-phoenix").write_text("2.0.1\nstable\n")
    assert update.map_fits(str(source), str(tmp_path / "out"), name)          # to be downloaded: checked again then
    (source / name).mkdir()
    for data in (b"no program", b"MZ" + b"\0" * 58 + b"\xff" * 4):
        put(tmp_path / "out" / "maps", fitting(data))
        (source / name / "Discord.exe").write_bytes(data)
        assert not update.map_fits(str(source), str(tmp_path / "out"), name)
        assert "can't be read" in capsys.readouterr().out


def test_a_required_symbol_nobody_looked_for_refuses_the_map(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(cinder_symbols, "DECLS", cinder_symbols.DECLS[:-1] + [("brand_new", "w", "w")])
    put(tmp_path / "maps", old_map())
    monkeypatch.setenv("CINDER_MAP_URL", "off")
    (tmp_path / "Discord").mkdir()
    (tmp_path / "Discord" / ".cinder-phoenix").write_text("2.0.1\nstable\n")
    source = str(tmp_path / "Discord")
    assert update.try_map(source, str(tmp_path), f"phoenix-{BUILD}", "") == (None, None)
    assert "made before Cinder needed brand_new" in capsys.readouterr().out
    put(tmp_path / "maps", new_map())
    assert update.try_map(source, str(tmp_path), f"phoenix-{BUILD}", "")[0] == new_map()


def test_the_launcher_refreshes_a_stale_build_now_and_then(built, tmp_path, monkeypatch):
    sys.path.insert(0, os.path.join(buildinfo.REPO, "launcher"))
    try:
        import cinder
    except Exception as e:   # the launcher's GUI parts may not import everywhere
        pytest.skip(f"launcher not importable here: {e}")
    build, _ = built
    monkeypatch.setattr(cinder, "CINDER_HOME", str(tmp_path))
    monkeypatch.setattr(cinder, "STATE_PATH", str(tmp_path / "launcher-state.json"))
    monkeypatch.setattr(cinder, "single_instance", lambda *a, **k: contextlib.nullcontext())
    a = type("A", (), {"out": str(build.parent), "source": str(tmp_path / "Discord")})
    tree(str(tmp_path / "srv"), [old_map()])
    with serve(str(tmp_path / "srv")) as (base, hits):
        monkeypatch.setenv("CINDER_MAP_URL", base)
        cinder.refresh_map(a, build.name, now=1e9)
        assert hits == ["/maps/index.json"]
        tree(str(tmp_path / "srv"), [new_map()])
        cinder.refresh_map(a, build.name, now=1e9 + 60)                               # too soon
        assert hits == ["/maps/index.json"] and "brand_new" not in symbols(build)
        cinder.refresh_map(a, build.name, now=1e9 + mapapply.REFRESH_EVERY)
        assert "brand_new" in symbols(build)
        n = len(hits)
        cinder.refresh_map(a, "phoenix-2.0.1", now=2e9)                               # no such build
        assert len(hits) == n
        tree(str(tmp_path / "srv"), [new_map(made=3000, symbols={**FOUND, "gateway_peek": {"rva": "0x1048", "head": "55"}})])
        cinder.refresh_map(a, build.name, now=2e9)                                    # not stale, and yet a newer map counts
        assert symbols(build)["gateway_peek"] == {"rva": 0x1048, "head": "55"}


def test_linux_refreshes_in_the_background(tmp_path, monkeypatch):
    """prepare() takes a stale map and says what is off; linux_maps.look takes the refreshed one for the next
    start, without the scanner. runtime/map-refresh stays: every signed map may be replaced."""
    import platform
    import linux
    import linux_maps
    monkeypatch.setattr(cinder_symbols, "DECLS", [("m1", "l", ""), ("m2", "l", "")])
    monkeypatch.setattr(platform, "machine", lambda: "x86_64")
    monkeypatch.setattr(linux, "scanner_binary", lambda: None)   # with one it scans: test_linux_stale_map.py
    phoenix, runtime, root = tmp_path / "discord-phoenix", tmp_path / "libcinder.so", tmp_path / "data"
    phoenix.write_bytes(b"\x7fELF phoenix")
    runtime.write_bytes(b"\x7fELF" + b"\0" * 60)
    h = sha(phoenix.read_bytes())
    m1, m2 = {"rva": "0x2000", "head": "55"}, {"rva": "0x2010", "head": "41"}
    over = {"discord": {**EXPECT, "platform": "linux"}, "edits": [], "missing": [], "symbols": {"m1": m1},
            "files": {"bin/discord-phoenix": {"stock_sha256": h, "patched_sha256": h}}}
    old, new = make_map(**over)[0], make_map(**{**over, "symbols": {"m1": m1, "m2": m2}, "made": 2000})[0]
    mark, lines = root / "runtime" / linux.MAP_REFRESH, []
    monkeypatch.setattr(linux, "log", lines.append)
    vp = lambda: set(json.loads((root / "runtime" / "vp-symbols.json").read_text())["symbols"])   # noqa: E731
    tree(str(tmp_path / "srv"), [old])
    with serve(str(tmp_path / "srv")) as (base, hits):
        monkeypatch.setenv("CINDER_MAP_URL", base)
        linux.prepare(str(phoenix), str(runtime), str(root))
        assert vp() == {"m1"} and mark.exists()
        assert f"[m2] not found, feature off: {mapapply.NOT_LOOKED_FOR}" in lines
        os.utime(mark, (1, 1))
        assert linux_maps.look(linux, str(phoenix), str(runtime), str(root)) == "same"
        assert vp() == {"m1"} and mark.stat().st_mtime > 1
        tree(str(tmp_path / "srv"), [new])
        assert linux_maps.look(linux, str(phoenix), str(runtime), str(root)) == "new"
        assert vp() == {"m1", "m2"} and mark.exists()
        linux.save_state(str(root), {})                                                # a start with it has lasted
        del hits[:]
        assert linux_maps.look(linux, str(phoenix), str(runtime), str(root)) == "same"
        assert hits == ["/maps/index.json"]
    assert "map-refresh" in linux.LAUNCHER and "--refresh-map" in linux.LAUNCHER
