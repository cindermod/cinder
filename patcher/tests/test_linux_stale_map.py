"""linux.py when the signed map for this Discord was made before Cinder looked for some functions
(docs/patch-maps.md, "Stale maps"): with a scanner that can run, Cinder scans instead; the map is what
is left when the scan fails. The stand-in scanner is test_linux_scan.py's, the signed maps are
test_linux_maps.py's.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import contextlib, io, json, os, sys, tempfile
from unittest import mock

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
sys.path.insert(0, HERE)
import cinder_symbols  # noqa: E402
import linux  # noqa: E402
import linux_maps  # noqa: E402
import mapapply  # noqa: E402
from test_hosted_maps import serve, tree  # noqa: E402
from test_linux_maps import LOOKED_FOR, MAP_SOURCE, SCAN_SOURCE, linux_map, put_map, source, start, status, world  # noqa: E402
from test_linux_scan import FAKE, fake_phoenix, runs  # noqa: E402

pytestmark = pytest.mark.skipif(os.name == "nt", reason="Linux only: the stand-in cinder-scan is a #! script")
LACKS = [n for n in LOOKED_FOR if n not in cinder_symbols.required("l") and not n.startswith("crash_reports")][:3]
OLDER = "its signed patch map is older than this Cinder"
MAP, SCAN = {"m1", "m2"}, {"a", "b"}   # the symbols in the map, and those the stand-in scanner finds


def stale_map(phoenix, **over):
    return linux_map(phoenix, **{"missing": [n for n in LOOKED_FOR if n not in LACKS], **over})


class Discord:
    """A made-up Discord with a stale signed map, and starts of Cinder on it."""
    def __init__(self, t, signed=None, **scanner):
        self.t, (self.phoenix, self.cache) = t, fake_phoenix(t, **scanner)
        self.root, self.err = os.path.dirname(self.cache), ""
        os.environ["CINDER_MAP_URL"] = "off"
        put_map(self.root, (signed or stale_map)(self.phoenix))

    def path(self, *names):
        return os.path.join(self.root, *names)

    def start(self):
        """What the launcher does at a start: nothing while the stamp fits, else prepare()."""
        so = os.path.join(self.t, "libcinder.so")
        if os.path.exists(self.path("runtime", "stamp")):
            with open(self.path("runtime", "stamp")) as f:
                if f.read() == linux.stamp(self.phoenix, so):
                    return self.symbols()
        _, self.err = start(self.t, self.phoenix, self.cache)
        return self.symbols()

    def symbols(self):
        with open(self.path("runtime", "vp-symbols.json")) as f:
            return set(json.load(f)["symbols"])

    def entry(self):
        with open(self.cache) as f:
            return json.load(f).get(linux.sha256_file(self.phoenix))

    def refresh(self):
        with contextlib.redirect_stderr(io.StringIO()), mock.patch.object(os, "nice", lambda n: None):
            return linux_maps.look(linux, self.phoenix, os.path.join(self.t, "libcinder.so"), self.root)

    def rescan(self):
        with contextlib.redirect_stderr(io.StringIO()):
            linux.prepare(self.phoenix, os.path.join(self.t, "libcinder.so"), self.root, rescan=True)

    def scanner(self, **how):
        """Another scanner in the old one's place; Discord's file stays as it is."""
        with tempfile.TemporaryDirectory(dir=self.t) as other:
            fake_phoenix(other, **how)
            with open(os.path.join(other, "cinder-scan")) as f:
                text = f.read().replace(other, self.t)
        os.environ["CINDER_SCAN"] = path = os.path.join(self.t, "cinder-scan")
        with open(path, "w") as f:
            f.write(text)
        os.chmod(path, 0o755)

    def status(self):
        return status(self.root, self.phoenix)

    def doctor(self):
        with contextlib.redirect_stdout(io.StringIO()) as out:
            linux.doctor(self.root)
        return next(line for line in out.getvalue().splitlines() if "Discord's functions" in line)


@pytest.fixture
def folder():
    with world() as t:
        yield t


def test_a_scan_takes_the_place_of_a_stale_map(folder):
    d = Discord(folder)
    assert d.start() == SCAN and runs(folder) == 1, d.err
    assert "older than this Cinder: it lacks 3 functions" in d.err and "no scan" not in d.err
    assert source(d.root) == f"{SCAN_SOURCE} ({OLDER})"
    assert "patch_map" not in d.entry() and os.path.exists(d.path("runtime", linux.MAP_REFRESH))
    assert f"source     {source(d.root)}" in d.status() and ", scanned " in d.status()
    assert d.doctor().startswith("  ok ") and OLDER in d.doctor()
    # the same symbols from the cache, and the source still says why
    os.remove(d.path("runtime", "stamp"))
    assert d.start() == SCAN and runs(folder) == 1 and source(d.root) == f"{SCAN_SOURCE} ({OLDER}; saved earlier)"


def test_a_map_from_before_pictures_gives_way_to_a_scan(folder):
    def old(phoenix, **fields):
        return linux_map(phoenix, symbols={"paint_image": {"rva": "0x2000", "head": "55"}}, fields=fields,
                         missing=[n for n in LOOKED_FOR if n != "paint_image"])
    d = Discord(folder, old)
    assert d.start() == SCAN and runs(folder) == 1 and source(d.root) == f"{SCAN_SOURCE} ({OLDER})"


def test_a_map_from_before_pictures_is_used_without_a_scanner(folder):
    d = Discord(folder, lambda phoenix: linux_map(phoenix, symbols={"paint_image": {"rva": "0x2000", "head": "55"}},
                                                  missing=[n for n in LOOKED_FOR if n != "paint_image"]))
    os.chmod(os.environ["CINDER_SCAN"], 0o644)
    assert d.start() == {"paint_image"} and runs(folder) == 0 and "lacks 1 functions" in source(d.root)
    assert f"[render_image_shift] not found, feature off: {mapapply.NOT_LOOKED_FOR}" in d.err


def test_a_map_that_lacks_nothing_saves_the_scan(folder):
    d = Discord(folder, linux_map)
    assert d.start() == MAP and runs(folder) == 0 and source(d.root) == MAP_SOURCE + " (supported)"
    d.scanner(mode="another")
    os.remove(d.path("runtime", "stamp"))
    assert d.start() == MAP and runs(folder) == 0 and d.doctor().startswith("  ok ")


def test_without_a_scanner_the_stale_map_is_used_until_one_can_run(folder):
    d = Discord(folder)
    os.chmod(os.environ["CINDER_SCAN"], 0o644)
    assert d.start() == MAP and runs(folder) == 0
    want = f"{MAP_SOURCE} (supported). It is older than this Cinder and lacks 3 functions, so some features are off. " \
        "No scan was used instead: cinder-scan is missing or cannot run"
    assert source(d.root) == want and f"[{LACKS[0]}] not found, feature off: {mapapply.NOT_LOOKED_FOR}" in d.err
    assert os.path.exists(d.path("runtime", "stamp")) and "is to take its place" not in d.status()
    assert d.doctor().startswith("  warn")
    d.refresh()   # the launcher's look every few hours: still none
    assert d.symbols() == MAP and runs(folder) == 0
    os.chmod(os.environ["CINDER_SCAN"], 0o755)
    assert "older than this Cinder: a scan is to take its place" in d.status()
    d.refresh()
    assert d.symbols() == SCAN and runs(folder) == 1 and source(d.root) == f"{SCAN_SOURCE} ({OLDER})"
    d.refresh()
    assert runs(folder) == 1 and d.start() == SCAN and runs(folder) == 1


def test_a_start_scans_when_the_scanner_is_back(folder):
    d = Discord(folder)
    os.chmod(os.environ["CINDER_SCAN"], 0o644)
    d.start()
    os.chmod(os.environ["CINDER_SCAN"], 0o755)
    os.remove(d.path("runtime", "stamp"))   # (Cinder was installed again)
    assert d.start() == SCAN and runs(folder) == 1


FAILS = {
    "exits with an error": ({"fail": True}, "the scan failed (cinder-scan exited with 3)"),
    "is killed": ({"mode": "segv"}, "the scan failed (cinder-scan was killed by SIGSEGV)"),
    "hangs": ({"hang": 20}, "the scan took over 1 s and was stopped (cinder-scan hung)"),
    "writes half a map": ({"mode": "map-cut"}, "the scan's output is unreadable"),
}


@pytest.mark.parametrize("case", FAILS)
def test_a_failed_scan_leaves_the_map_and_is_tried_once_more(folder, monkeypatch, case):
    how, why = FAILS[case]
    monkeypatch.setattr(linux, "SCAN_TIMEOUT", 1 if case == "hangs" else 60)
    d = Discord(folder, **how)
    assert d.start() == MAP and runs(folder) == 1
    assert source(d.root).startswith(MAP_SOURCE + " (supported). It is older than this Cinder") and why in source(d.root)
    assert not os.path.exists(d.path("runtime", "stamp")) and "the next start scans once more" in d.err
    assert "Discord starts without Cinder" not in d.err + source(d.root)
    os.remove(d.path("maps", "stable-linux-x64-2.0.101989.json"))   # what the entry holds is enough for the next start
    assert d.start() == MAP and runs(folder) == 2 and os.path.exists(d.path("runtime", "stamp"))
    assert linux.load_state(d.root)["failed"] == {} and linux.read_stock(d.root) is None
    assert why in d.status() and why in d.doctor() and "is to take its place" not in d.status()
    # remembered: neither the launcher's fast path, nor a start without a stamp, nor the look in the background scans again
    d.start()
    os.remove(d.path("runtime", "stamp"))
    assert d.start() == MAP and runs(folder) == 2 and why in source(d.root) and "(saved earlier)" in source(d.root)
    d.refresh()
    assert runs(folder) == 2 and os.path.exists(d.path("runtime", linux.MAP_REFRESH))
    # until there is another scanner
    d.scanner()
    os.remove(d.path("runtime", "stamp"))
    assert d.start() == SCAN and runs(folder) == 3 and source(d.root) == f"{SCAN_SOURCE} ({OLDER})"


def test_the_second_try_can_work(folder):
    d = Discord(folder, fail=True)
    assert d.start() == MAP
    d.scanner()
    assert d.start() == SCAN and runs(folder) == 2 and os.path.exists(d.path("runtime", "stamp"))
    assert not os.path.exists(d.path("runtime", "stamp.retry")) and "patch_map" not in d.entry()


def test_rescan_tries_again_after_failures(folder):
    d = Discord(folder, fail=True)
    d.start()
    d.start()
    assert runs(folder) == 2
    d.rescan()
    assert runs(folder) == 3 and d.symbols() == MAP
    assert d.start() == MAP and runs(folder) == 4
    assert d.start() == MAP and runs(folder) == 4


def test_a_scanner_that_cannot_be_read_leaves_the_map(folder, monkeypatch):
    d, real, scanner = Discord(folder), linux.sha256_file, os.path.realpath(os.environ["CINDER_SCAN"])

    def sha256_file(path, *a, **k):
        if os.path.realpath(path) == scanner:
            raise PermissionError(13, "Permission denied", path)
        return real(path, *a, **k)
    monkeypatch.setattr(linux, "sha256_file", sha256_file)
    assert d.start() == MAP and runs(folder) == 0 and os.path.exists(d.path("runtime", "stamp"))


def test_the_map_stays_when_the_scan_misses_what_cinder_needs(folder, monkeypatch):
    """A required function that the map has and the scan doesn't find: the map is used whole, as before there was a scan."""
    monkeypatch.setattr(cinder_symbols, "required", lambda platform: ["m1", "a"])
    d = Discord(folder)
    assert d.start() == MAP and runs(folder) == 1
    assert "No scan was used instead: the scan did not find m1, which Cinder needs and the map has" in source(d.root)
    assert d.start() == MAP and d.start() == MAP and runs(folder) == 2


@pytest.mark.parametrize("needs", [["a"], ["neither has it"], ["a", "neither has it"]])
def test_the_scan_is_used_when_the_map_has_nothing_more_that_cinder_needs(folder, monkeypatch, needs):
    monkeypatch.setattr(cinder_symbols, "required", lambda platform: needs)
    d = Discord(folder)
    assert d.start() == SCAN and runs(folder) == 1


def test_what_the_map_takes_away_stays_away(folder):
    """"removed": what scans get wrong in this Discord build. Not in effect for what Cinder can't do without."""
    d = Discord(folder, lambda p: stale_map(p, removed=["b", "f", "not there"]))
    assert d.start() == {"a"} and d.entry()["map"]["fields"] == {}
    why = "the signed patch map says that a scan gets it wrong in this Discord build"
    assert f"[b] not found, feature off: {why}" in d.err and f"[fields] not found, feature off: f: {why}" in d.err
    with open(d.path("progress-detail.txt")) as f:
        assert f.read().splitlines()[-1].split("\t")[:3] == ["done", "1", "4"]
    with mock.patch.object(cinder_symbols, "required", lambda platform: ["b"]):
        d.rescan()
        assert d.symbols() == SCAN


def test_a_newer_map_takes_what_it_calls_wrong_out_of_a_saved_scan(folder):
    """The look every few hours, with a scan in use: of a map only "removed" counts, stale or not. Everything else
    stays the scan's, and nothing is scanned again."""
    with tempfile.TemporaryDirectory() as srv:
        d = Discord(folder)
        assert d.start() == SCAN and runs(folder) == 1
        with serve(srv) as (base, hits):
            os.environ["CINDER_MAP_URL"] = base
            tree(srv, [])
            assert d.refresh() == "" and hits == ["/maps/index.json"]                       # no map for this Discord
            tree(srv, [stale_map(d.phoenix, made=2000)])
            assert d.refresh() == "none newer" and d.symbols() == SCAN                       # one that says nothing about scans
            del hits[:]
            assert d.refresh() == "none newer" and hits == ["/maps/index.json"]              # read once
            with serve(srv, broken=["stable-linux"]) as (dropped, _):                         # the connection drops: asked again
                os.environ["CINDER_MAP_URL"] = dropped
                tree(srv, [stale_map(d.phoenix, made=3000, removed=["b"])])
                assert d.refresh() == "" and d.symbols() == SCAN
            os.environ["CINDER_MAP_URL"] = base
            for make, made, removed, left in ((stale_map, 3000, ["b"], {"a"}), (linux_map, 4000, ["b", "f"], {"a"})):
                tree(srv, [make(d.phoenix, made=made, removed=removed)])
                assert d.refresh() == "removed" and d.symbols() == left and runs(folder) == 1
                assert d.refresh() == "none newer"
            assert d.entry()["map"]["fields"] == {} and source(d.root) == f"{SCAN_SOURCE} ({OLDER}; saved earlier)"
            assert linux.load_state(d.root).get("trial") is None and "[b] not found" not in d.err
            del hits[:]
            assert d.start() == {"a"} and hits == []                                          # nothing to do at the start
            os.remove(d.path("runtime", "stamp"))
            assert d.start() == {"a"} and "[b] not found, feature off: the signed patch map says" in d.err
        with mock.patch.object(cinder_symbols, "required", lambda platform: ["a"]), serve(srv) as (base, hits):
            os.environ["CINDER_MAP_URL"] = base
            tree(srv, [linux_map(d.phoenix, made=5000, removed=["a", "b"])])
            assert d.refresh() == "none newer" and d.symbols() == {"a"}                       # Cinder can't do without it


def test_a_map_that_comes_after_the_scan_ends_the_word_that_there_is_none(folder):
    """The scan stays in use, with or without something that the map takes out of it."""
    for removed, left in ((["b"], {"a"}), ([], SCAN)):
        with tempfile.TemporaryDirectory(dir=folder) as t, tempfile.TemporaryDirectory() as srv:
            d = Discord(t)
            for name in os.listdir(d.path("maps")):
                os.remove(d.path("maps", name))
            assert d.start() == SCAN and linux.NO_MAP in d.status()
            with serve(srv) as (base, _):
                os.environ["CINDER_MAP_URL"] = base
                tree(srv, [linux_map(d.phoenix, made=2000, removed=removed)])
                assert d.refresh() == ("removed" if removed else "none newer") and d.symbols() == left
            assert linux.NO_MAP not in d.status() and f"{SCAN_SOURCE} ({linux.LATE_MAP}; saved earlier)" in d.status()
            os.remove(d.path("runtime", "stamp"))
            os.environ["CINDER_MAP_URL"] = "off"
            assert d.start() == left and linux.LATE_MAP in source(d.root)      # the same after the next start


def test_a_map_that_comes_in_stale_is_not_on_trial_when_a_scan_takes_its_place(folder):
    """The scan is what Discord starts with then, so a crash is not that map's doing."""
    with tempfile.TemporaryDirectory() as srv:
        d = Discord(folder, linux_map)
        assert d.start() == MAP
        more = {"symbols": {n: {"rva": "0x2020", "head": "55"} for n in ("m1", "m2", "m3")}}
        with mock.patch.object(mapapply, "supersedes", lambda *a: True), serve(srv) as (base, _):
            os.environ["CINDER_MAP_URL"] = base
            tree(srv, [stale_map(d.phoenix, made=2000, **more)])
            assert d.refresh() == "new" and d.symbols() == SCAN and runs(folder) == 1
        assert linux.load_state(d.root).get("trial") is None


def test_a_map_discord_crashes_with_is_no_fallback(folder):
    """Neither for the scan that is to replace it, nor from symbols-cache.json once it is refused."""
    d = Discord(folder, fail=True)
    assert d.start() == MAP and runs(folder) == 1
    with contextlib.redirect_stderr(io.StringIO()):
        linux.save_conf(d.root, {"phoenix": d.phoenix, "runtime": os.path.join(d.t, "libcinder.so")})
        assert linux_maps.drop(linux, d.root, d.entry()["id"]) is False   # the scan fails: nothing has changed
    assert d.entry()["patch_map"] and linux_maps.refused(d.root) == set()
    linux_maps.refuse(d.root, [d.entry()["id"]])
    with contextlib.suppress(FileNotFoundError):
        os.remove(d.path("runtime", "stamp"))
    with pytest.raises(linux.ScanFailed):
        d.start()
    d.scanner()
    assert d.start() == SCAN and linux.NO_MAP in source(d.root)


def test_a_revoked_map_is_no_fallback(folder, monkeypatch):
    d = Discord(folder)
    m = stale_map(d.phoenix)
    monkeypatch.setattr(mapapply, "REVOKED_MAPS", {mapapply.hashlib.sha256(mapapply.signing_bytes(m)).hexdigest()})
    assert d.start() == SCAN and "this map was revoked" in d.err and linux.NO_MAP in source(d.root)
    d.scanner(fail=True)
    os.remove(d.path("runtime", "stamp"))
    with pytest.raises(linux.ScanFailed):
        d.start()


def test_a_scan_gives_way_to_a_map_only_when_cinder_changes(folder, monkeypatch):
    """This Cinder's own scan of this very file lacks nothing that a map could have: neither a stale nor a complete
    map takes its place. After an update of Cinder the maps are looked at again."""
    d = Discord(folder)
    d.start()
    for signed in (stale_map(d.phoenix, made=2000), linux_map(d.phoenix, made=3000)):
        put_map(d.root, signed)
        os.remove(d.path("runtime", "stamp"))
        assert d.start() == SCAN and runs(folder) == 1
        d.refresh()
        assert d.symbols() == SCAN and runs(folder) == 1
    monkeypatch.setattr(linux, "modules_hash", lambda: "another Cinder")
    os.remove(d.path("runtime", "stamp"))
    assert d.start() == MAP and runs(folder) == 1 and source(d.root) == MAP_SOURCE + " (supported)"


def test_an_update_with_new_finders_makes_the_map_stale(folder, monkeypatch):
    d = Discord(folder, linux_map)
    assert d.start() == MAP and runs(folder) == 0
    monkeypatch.setattr(cinder_symbols, "DECLS", cinder_symbols.DECLS + [("brand_new", "l", "")])
    monkeypatch.setattr(linux, "modules_hash", lambda: "another Cinder")
    os.remove(d.path("runtime", "stamp"))
    assert d.start() == SCAN and runs(folder) == 1 and "it lacks 1 functions" in d.err


def test_a_map_the_user_names_is_used_as_it_is(folder):
    d = Discord(folder)
    os.environ["CINDER_MAP_URL"] = d.path("maps", "stable-linux-x64-2.0.101989.json")
    assert d.start() == MAP and runs(folder) == 0 and "CINDER_MAP_URL named the map to use" in source(d.root)
    os.environ["CINDER_MAP_URL"] = "off"
    os.remove(d.path("runtime", "stamp"))
    assert d.start() == MAP and runs(folder) == 0


def test_a_finder_that_failed_in_itself_does_not_bring_the_map_back(folder):
    """As without a map: this start uses what the scan found, the next one scans once more, then it is kept."""
    d = Discord(folder, mode="internal")
    assert d.start() == SCAN and d.entry() is None and not os.path.exists(d.path("runtime", "stamp"))
    assert source(d.root) == f"{SCAN_SOURCE} ({OLDER})"
    assert d.start() == SCAN and runs(folder) == 2 and os.path.exists(d.path("runtime", "stamp"))
    assert d.start() == SCAN and runs(folder) == 2


def test_the_server_is_asked_once(folder):
    """No server, or a slow one: a scan as ever. A stale map from it is kept: the second try asks nobody."""
    with tempfile.TemporaryDirectory() as srv:
        d = Discord(folder, fail=True)
        os.remove(d.path("maps", "stable-linux-x64-2.0.101989.json"))
        tree(srv, [stale_map(d.phoenix)])
        with serve(srv) as (base, hits):
            os.environ["CINDER_MAP_URL"] = base
            assert d.start() == MAP and runs(folder) == 1 and hits == ["/maps/index.json", "/maps/stable-linux-x64-2.0.101989.json"]
            del hits[:]
            assert d.start() == MAP and runs(folder) == 2 and hits == []
            # the look every few hours goes on, and takes a map that lacks nothing
            tree(srv, [linux_map(d.phoenix, made=2000)])
            d.refresh()
            assert d.symbols() == MAP and runs(folder) == 2 and source(d.root) == MAP_SOURCE + " (supported)"
            assert linux.load_state(d.root)["trial"]["map"] == d.entry()["id"]


def test_a_newer_map_that_is_stale_too_does_not_bring_the_failing_scan_back(folder):
    with tempfile.TemporaryDirectory() as srv:
        d = Discord(folder, fail=True)
        d.start()
        assert d.start() == MAP and runs(folder) == 2
        tree(srv, [stale_map(d.phoenix, made=2000, symbols={"m3": {"rva": "0x2020", "head": "55"}})])
        with serve(srv) as (base, _):
            os.environ["CINDER_MAP_URL"] = base
            d.refresh()
        assert d.symbols() == {"m3"} and runs(folder) == 2 and os.path.exists(d.path("runtime", "stamp"))
        assert d.entry()["scan_failed"]["count"] == 2 and "exited with 3" in source(d.root) and "is to take its place" not in d.status()
        d.scanner()   # another scanner does
        os.remove(d.path("runtime", "stamp"))
        assert d.start() == SCAN and runs(folder) == 3


@pytest.mark.parametrize("answer", ["none", "slow"])
def test_no_answer_from_the_server(folder, monkeypatch, answer):
    with tempfile.TemporaryDirectory() as srv:
        d = Discord(folder)
        tree(srv, [linux_map(d.phoenix, made=2000)])
        monkeypatch.setattr(mapapply, "HOSTED_DEADLINE", 0.3)
        with serve(srv, delay=2) as (base, _):
            os.environ["CINDER_MAP_URL"] = "http://127.0.0.1:9/maps" if answer == "none" else base
            assert d.start() == SCAN and runs(folder) == 1 and source(d.root) == f"{SCAN_SOURCE} ({OLDER})"   # the map from before


assert "MODE" in FAKE   # what scanner(mode="another") changes: the program's text alone
