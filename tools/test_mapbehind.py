"""tools/mapbehind.py: a release stops when the published patch maps are behind its finders. Made-up maps and a
throwaway key; no network, no Discord files.  python -m pytest tools/test_mapbehind.py"""
import base64
import hashlib
import io
import json
import os
import subprocess
import sys
import types

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mapbehind as mb  # noqa: E402
import mappipeline as mp  # noqa: E402
import mappublish  # noqa: E402
import release  # noqa: E402
import cinder_symbols  # noqa: E402
import ed25519  # noqa: E402
import mapapply  # noqa: E402

SEED = hashlib.sha256(b"map check test key").digest()
PUB = base64.b64encode(ed25519.public_key(SEED)).decode()
WIN = ["cinder-windows-x86_64.zip", "SHA256SUMS"]
ALL = WIN + ["cinder-linux-x86_64.tar.gz", "CinderInstaller-macos-arm64.zip"]
STABLE = "stable-win-x64-2.0.101989.json"
FOUND = ("text_paint", "rust_alloc")            # what the made-up finders found; everything else is missing


def a_map(build="2.0.101989", platform="win", arch="x64", channel="stable", found=FOUND, fields=(), status="verified-static"):
    known = [n for n in cinder_symbols.declared(mapapply.FINDERS[platform])]
    at = {n: {"rva": hex(0x1000 + i * 16), "head": "90" * 16} for i, n in enumerate(sorted(found))}
    return {"format": 1, "status": status, "discord": {"build": build, "platform": platform, "arch": arch, "channel": channel},
            "cinder_min": "0.39.0", "files": {"Discord.exe": {"stock_sha256": "ab" * 32, "patched_sha256": "cd" * 32}},
            "edits": [], "symbols": at, "fields": dict(fields), "missing": sorted(set(known) - set(found)),
            "checks": {"static": "ok"}, "signature": None}


def signed(m):
    return {**m, "signature": "ed25519:" + base64.b64encode(ed25519.sign(SEED, mapapply.signing_bytes(m))).decode()}


def tree(folder, *maps):
    """A published tree with these maps, signed."""
    src = str(folder) + "-src"
    os.makedirs(src)
    for m in maps:
        with open(os.path.join(src, mapapply.map_name(m["discord"])), "w", encoding="utf-8") as f:
            json.dump(signed(m), f)
    done, refused = mappublish.publish([src], str(folder), pubkey=PUB)
    assert len(done) == len(maps) and not refused
    return str(folder)


def made(folder, *maps, by=None):
    """A folder with these maps as make_map leaves them, made by this checkout's finders."""
    os.makedirs(folder, exist_ok=True)
    for m in maps:
        path = mp.write_map(m, str(folder))
        mb.record(str(folder), os.path.basename(path), m, by or mb.finders(m["discord"]["platform"]))
    return [str(folder)]


def check(where, new=(), assets=WIN, version="0.60.0"):
    return mb.check(where, new, assets, version, PUB)


def test_the_same_map_again_keeps_the_published_one(tmp_path):
    new = {**a_map(), "made": 1797900000}                    # another time and no signature: it says the same
    assert check(tree(tmp_path / "t", a_map()), made(tmp_path / "n", new)) == []


def test_a_symbol_nobody_looked_for(tmp_path):
    old = a_map()
    old["missing"].remove("idle_timer_poll")
    where = tree(tmp_path / "t", old)
    for new in ([], made(tmp_path / "n", a_map())):          # the map alone shows it
        [(level, name, why)] = check(where, new)
        assert (level, name) == (mb.MUST, STABLE) and "never looked for idle_timer_poll" in why


def test_a_better_finder_for_something_missing(tmp_path):
    where = tree(tmp_path / "t", a_map())
    assert not mapapply.not_looked_for(signed(a_map()))      # what the check for stale maps can't see
    [(level, _, why)] = check(where, made(tmp_path / "n", a_map(found=FOUND + ("icon_names",), fields={"window_modifiers": 8})))
    assert level == mb.MUST and "lacks the symbols icon_names" in why and "lacks the fields window_modifiers" in why


def test_another_address_and_a_function_gone(tmp_path):
    other = a_map()
    other["symbols"]["text_paint"]["rva"] = "0x9990"
    where = tree(tmp_path / "t", a_map())
    assert "other values for the symbols text_paint" in check(where, made(tmp_path / "n", other))[0][2]
    assert "don't find its symbols text_paint any more" in check(where, made(tmp_path / "o", a_map(found=("rust_alloc",))))[0][2]


def test_without_a_new_scan_nobody_knows(tmp_path):
    [(level, name, why)] = check(tree(tmp_path / "t", a_map()))
    assert (level, name) == (mb.MUST, STABLE) and "isn't known" in why


@pytest.mark.parametrize("change", ["other finders", "no note", "changed later", "failed"])
def test_only_maps_of_these_finders_count_as_new(tmp_path, change):
    new = a_map(status="experimental" if change == "failed" else "verified-static")
    folders = made(tmp_path / "n", new, by="0" * 64 if change == "other finders" else None)
    if change == "no note":
        os.remove(tmp_path / "n" / mb.FINDERS)
    if change == "changed later":
        mp.write_map(a_map(found=("rust_alloc",)), folders[0])
    rows = check(tree(tmp_path / "t", a_map()), folders)
    assert [r[0] for r in rows] == [mb.MUST, mb.NOTE] and "isn't known" in rows[0][2] and "not used as a new map" in rows[1][2]


def test_a_signed_new_map_still_counts(tmp_path):
    folders = made(tmp_path / "n", a_map())
    with open(os.path.join(folders[0], STABLE), "w", encoding="utf-8") as f:
        json.dump(signed(a_map()), f)
    assert check(tree(tmp_path / "t", a_map()), folders) == []


def test_which_maps_count(tmp_path):
    maps = [a_map(), a_map("2.0.101652"), a_map("2.0.102075", channel="ptb"), a_map("2.0.102113", channel="canary"),
            a_map("359.0", "ios", "arm64")]
    rows = check(tree(tmp_path / "t", *maps))
    assert {n: level for level, n, _ in rows} == {STABLE: mb.MUST, "ptb-win-x64-2.0.102075.json": mb.PTB,
                                                  "canary-win-x64-2.0.102113.json": mb.NOTE, "stable-ios-arm64-359.0.json": mb.NOTE}


def test_linux_stable_uses_the_ptb_map_of_the_same_program(tmp_path):
    lin = [a_map(b, "linux", channel="ptb", found=("icon_names",)) for b in ("2.0.101900", "2.0.101966", "2.0.102075")]
    levels = {n: level for level, n, _ in check(tree(tmp_path / "t", a_map(), *lin), assets=ALL[:-1])}
    assert levels == {STABLE: mb.MUST, "ptb-linux-x64-2.0.101966.json": mb.MUST, "ptb-linux-x64-2.0.102075.json": mb.PTB}
    levels = {n: level for level, n, _ in check(tree(tmp_path / "u", *lin), assets=ALL[2:3])}    # no stable build known
    assert levels == {"ptb-linux-x64-2.0.102075.json": mb.MUST}
    own = a_map("2.0.101989", "linux", found=("icon_names",))
    levels = {n: level for level, n, _ in check(tree(tmp_path / "v", own, *lin), assets=ALL[2:3])}
    assert levels == {"stable-linux-x64-2.0.101989.json": mb.MUST, "ptb-linux-x64-2.0.102075.json": mb.PTB}


def test_a_map_for_stable_has_to_be_there(tmp_path):
    where = tree(tmp_path / "t", a_map(channel="ptb"))
    rows = check(where, made(tmp_path / "n", a_map(channel="ptb")), ALL)
    assert [(level, n) for level, n, _ in rows] == [(mb.MUST, "Linux x64"), (mb.MUST, "Mac arm64"), (mb.MUST, "Windows x64")]
    [row] = check(tree(tmp_path / "u", a_map("2.0.101652")), made(tmp_path / "m", a_map()))      # a newer build is waiting
    assert row == (mb.MUST, STABLE, "it isn't published")


def test_a_map_for_a_later_cinder(tmp_path):
    where = tree(tmp_path / "t", {**a_map(), "cinder_min": "0.61.0"})
    [row] = check(where, made(tmp_path / "n", a_map()))
    assert row[0] == mb.MUST and "for Cinder 0.61.0 and later" in row[2]


def test_a_published_map_cinder_would_not_take(tmp_path, monkeypatch):
    where = tree(tmp_path / "t", a_map(), a_map("2.0.101652"))
    new = made(tmp_path / "n", a_map())
    monkeypatch.setattr(mapapply, "REVOKED_MAPS", frozenset({mb.says(a_map("2.0.101652"))}))
    assert [r[2] for r in check(where, new)] == ["published, but Cinder wouldn't take it: it was revoked"]
    assert all("doesn't verify" in r[2] for r in mb.check(where, new, WIN, "0.60.0") if "wouldn't take" in r[2])   # not Cinder's key
    with open(os.path.join(where, STABLE), "a", encoding="utf-8") as f:
        f.write(" ")
    assert any("sha256" in r[2] and r[0] == mb.MUST for r in check(where, new))


def test_no_answer_is_no_release(tmp_path):
    def get(url, limit, deadline):
        raise OSError("no route")
    [row] = mb.check("https://maps.example", [], WIN, "0.60.0", PUB, get)
    assert row[0] == mb.MUST and "could not be read" in row[2]
    assert check(str(tmp_path))[0][0] == mb.MUST             # a folder that isn't a published tree
    assert check(tree(tmp_path / "t", a_map()), [str(tmp_path / "nowhere")])[0][1] == "the new maps"


def test_read_over_https(tmp_path):
    where = tree(tmp_path / "t", a_map())
    asked = []

    def get(url, limit, deadline):
        asked.append(url)
        return mb._read(os.path.join(where, url.rsplit("/", 1)[1]))
    assert mb.check("https://maps.example/maps/", made(tmp_path / "n", a_map()), WIN, "0.60.0", PUB, get) == []
    assert asked == ["https://maps.example/maps/index.json", f"https://maps.example/maps/{STABLE}"]


def test_the_finders_checksum(tmp_path):
    for rel, text in (("patcher/phxpatch.py", "a\nb\n"), ("patcher/progress_text.py", "x"), ("tools/mapplatforms.py", "y"),
                      ("scanner/src/main.rs", "z"), ("scanner/Cargo.lock", "v1")):
        os.makedirs(os.path.dirname(tmp_path / rel), exist_ok=True)
        (tmp_path / rel).write_bytes(text.encode())
    both = lambda: (mb.finders("win", str(tmp_path)), mb.finders("linux", str(tmp_path)))  # noqa: E731
    win, linux = both()
    assert win and linux and win != linux
    (tmp_path / "patcher/phxpatch.py").write_bytes(b"a\r\nb\r\n")            # a checkout on Windows
    (tmp_path / "patcher/progress_text.py").write_bytes(b"another text")     # finds nothing
    assert both() == (win, linux)
    (tmp_path / "scanner/src/main.rs").write_bytes(b"new")                  # cinder-scan is for Linux
    assert both()[0] == win and both()[1] != linux
    (tmp_path / "patcher/new_finder.py").write_bytes(b"")
    assert both()[0] != win
    (tmp_path / "scanner/src").rename(tmp_path / "scanner/elsewhere")
    assert both()[1] is None
    assert mb.finders("win") and mb.finders("linux")                         # this checkout
    assert all(os.path.isfile(os.path.join(mb.REPO, "patcher", n)) for n in mb.NOT_FINDERS)


def test_the_note_about_the_finders(tmp_path):
    folder = str(tmp_path)
    mb.record(folder, "b.json", a_map(), "1" * 64)
    mb.record(folder, "a.json", a_map(), "2" * 64)
    assert list(mb.records(folder)) == ["a.json", "b.json"] and mb.records(folder)["b.json"][0] == "1" * 64
    mb.record(folder, "b.json", a_map(), None)                               # made again, by nobody knows which
    assert list(mb.records(folder)) == ["a.json"]


def test_what_stops_a_draft(monkeypatch):
    rows = [(mb.MUST, "stable.json", "x"), (mb.PTB, "ptb.json", "y"), (mb.NOTE, "canary.json", "z")]
    args = types.SimpleNamespace(maps=None, new_maps=["new"], allow_ptb_behind=False, draft=True)
    assert release.map_problems(rows, args) == ["patch map stable.json: x", "patch map ptb.json: y (or --allow-ptb-behind)"]
    out = io.StringIO()
    release.print_maps(rows, args, out)
    assert out.getvalue().count("STOPS A DRAFT") == 2 and "only a note" in out.getvalue()
    args.allow_ptb_behind = True
    assert release.map_problems(rows, args) == ["patch map stable.json: x"]
    asked = []
    monkeypatch.setattr(mb, "check", lambda *a: asked.append(a) or [])
    plan = {"assets": [{"name": n} for n in WIN], "version": "0.60.0"}
    assert release.map_report(plan, args) == [] and asked == [(mapapply.DEFAULT_MAP_BASE, ["new"], WIN, "0.60.0")]
    args.maps = "https://staging.example/maps"                               # not even if it got through
    release.map_report(plan, args)
    args.draft = False
    release.map_report(plan, args)
    assert [a[0] for a in asked] == [mapapply.DEFAULT_MAP_BASE] * 2 + ["https://staging.example/maps"]


@pytest.mark.parametrize("where", ["https://staging.example/maps", "http://127.0.0.1/maps", "a folder", ""])
def test_a_draft_only_looks_at_what_users_get(tmp_path, capsys, monkeypatch, where):
    monkeypatch.setattr(mb, "check", lambda *a: pytest.fail("it was read"))
    with pytest.raises(SystemExit) as e:
        release.main(["--dist", str(tmp_path), "--draft", "--maps", str(tmp_path) if where == "a folder" else where])
    err = capsys.readouterr().err
    assert e.value.code == 2 and "--maps is for a dry run" in err and mapapply.DEFAULT_MAP_BASE in err


def run_main(monkeypatch, tmp_path, rows, *more, signed=lambda *a: None):
    """release.main with everything but the map check stood in for. Returns (exit code, whether a draft was made)."""
    drafts, plan = [], {"assets": [{"name": n} for n in WIN], "version": "0.60.0", "tag": "v0.60.0", "base": "made-up", "linux": False}
    monkeypatch.setenv("GITHUB_TOKEN", "made_up")
    for name, stand_in in (("fetch_release_branch", lambda *a: "main"), ("build", lambda a: plan), ("print_plan", lambda *a: None),
                           ("override_problems", lambda a: []), ("use_signed_options", lambda a: None), ("add_signed", signed), ("local_problems", lambda *a: []), ("remote_problems", lambda *a: []),
                           ("online_problems", lambda *a: []),
                           ("make_draft", lambda *a: drafts.append(1) or ({"html_url": "made-up"}, []))):
        monkeypatch.setattr(release, name, stand_in)
    monkeypatch.setattr(mb, "check", lambda *a: rows)
    if "--draft" in more:
        more += ("--signed", "made-up", "--tested", "made-up")
    return release.main(["--dist", str(tmp_path), *more]), bool(drafts)


@pytest.mark.parametrize("error", release.SIGNED_ERRORS)
def test_no_draft_when_the_signed_folder_fails_its_second_check(monkeypatch, tmp_path, capsys, error):
    def signed(*a):
        raise subprocess.CalledProcessError(1, "git") if error is subprocess.SubprocessError else error("made up")
    assert run_main(monkeypatch, tmp_path, [], "--draft", signed=signed) == (1, False)
    assert capsys.readouterr().err.startswith("error: ")


def test_the_draft_itself(monkeypatch, tmp_path, capsys):
    must, ptb = [(mb.MUST, STABLE, "x")], [(mb.PTB, "ptb.json", "y"), (mb.NOTE, "canary.json", "z")]
    assert run_main(monkeypatch, tmp_path, must, "--draft") == (1, False)
    assert f"patch map {STABLE}: x" in capsys.readouterr().err
    assert run_main(monkeypatch, tmp_path, must, "--draft", "--allow-ptb-behind") == (1, False)
    assert run_main(monkeypatch, tmp_path, ptb, "--draft") == (1, False)
    assert run_main(monkeypatch, tmp_path, ptb, "--draft", "--allow-ptb-behind") == (0, True)
    assert run_main(monkeypatch, tmp_path, [], "--draft") == (0, True)
    capsys.readouterr()
    assert run_main(monkeypatch, tmp_path, must) == (0, False)               # a dry run stays off the network
    assert "not looked at" in capsys.readouterr().out
    for where in (str(tmp_path), "https://staging.example/maps"):
        assert run_main(monkeypatch, tmp_path, must, "--maps", where) == (0, False)
        out = capsys.readouterr().out
        assert "STOPS A DRAFT" in out and "exit code 0 all the same" in out


def test_a_mac_map_from_other_finders_is_behind():
    """Two maps that differ only in the finders' hash: every Mac would pass over the published one and scan."""
    ours = mb.buildinfo.mac_finders_hash()
    by = lambda h: a_map(platform="osx", arch="arm64") | {"checks": {"static": "ok", "scanner": "python mac finders patcher:x" + h}}
    good, name = by(f" finders:{ours}"), "stable-osx-arm64-2.0.101989.json"
    shipped = {("osx", "arm64")}
    assert mb.judge({name: good}, {name: good}, shipped) == []
    for old in (by(f" finders:{'1' * 64}"), by("")):
        assert "Mac finders" in mb.difference(old, good)
        for new in ({name: good}, {}, {name: old}):
            rows = [r for r in mb.judge({name: old}, new, shipped) if "every Mac would scan" in r[2]]
            assert [(r[0], r[1]) for r in rows] == [(mb.MUST, name)]
    ios = lambda h: {**by(h), "discord": {**good["discord"], "platform": "ios"}}
    assert mb.difference(ios(""), ios(" finders:" + ours)) == ""
