"""Signed maps made by finders that never looked for a symbol this Cinder knows (docs/patch-maps.md,
"Stale maps"): how one is told from a symbol that isn't in the build, that it is used at once and
refreshed later, and that an older map never takes a newer one's place. Made-up files, a made-up
key, a server on 127.0.0.1; no real Discord and no scan."""
import contextlib
import json
import os
import sys

import pytest

import buildinfo
import cinder_symbols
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
    assert len(why) == 1 and ("signature" if offered == "forged" else "no newer than") in why[0]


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
    (tmp_path / "vpcore.dll").write_bytes(b"runtime")
    put(out / "maps", old_map())
    monkeypatch.setenv("CINDER_MAP_URL", "off")
    build = lambda: update.build(source=str(source), out=str(out), version=BUILD, force=True,   # noqa: E731
                                 runtime=str(tmp_path / "vpcore.dll"))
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
        assert mapapply.refresh_build(str(build), cache, lock) == ([], "no refreshed map yet")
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
        assert mapapply.refresh_build(str(build), cache, lock) == (None, "") and hits == []    # not stale: no request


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


def test_a_required_symbol_nobody_looked_for_refuses_the_map(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(cinder_symbols, "DECLS", cinder_symbols.DECLS[:-1] + [("brand_new", "w", "w")])
    put(tmp_path / "maps", old_map())
    monkeypatch.setenv("CINDER_MAP_URL", "off")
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
    a = type("A", (), {"out": str(build.parent)})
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
        cinder.refresh_map(a, build.name, now=2e9)                                    # not stale any more
        cinder.refresh_map(a, "phoenix-2.0.1", now=2e9)                               # no such build
        assert len(hits) == n


def test_linux_refreshes_in_the_background(tmp_path, monkeypatch):
    """prepare() takes a stale map, says what is off and leaves runtime/map-refresh; refresh_map takes
    the refreshed one for the next start, without the scanner."""
    import platform
    import linux
    monkeypatch.setattr(cinder_symbols, "DECLS", [("m1", "l", ""), ("m2", "l", "")])
    monkeypatch.setattr(platform, "machine", lambda: "x86_64")
    monkeypatch.setattr(linux, "require_scanner", lambda: pytest.fail("a scan"))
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
        linux.refresh_map(str(phoenix), str(runtime), str(root))
        assert vp() == {"m1"} and mark.stat().st_mtime > 1 and lines[-1] == "no refreshed patch map yet"
        tree(str(tmp_path / "srv"), [new])
        linux.refresh_map(str(phoenix), str(runtime), str(root))
        assert vp() == {"m1", "m2"} and not mark.exists()
        del hits[:]
        linux.refresh_map(str(phoenix), str(runtime), str(root))
        assert hits == []                                                              # not stale any more
    assert "map-refresh" in linux.LAUNCHER and "--refresh-map" in linux.LAUNCHER
