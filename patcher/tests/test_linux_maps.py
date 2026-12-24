"""linux.py with signed patch maps and cinder-scan together (docs/patch-maps.md): a valid map for the
binary gives the symbols without the scanner (none need be there), a second start takes them from the
cache and says so in runtime/patch-source.txt and --status; a refused map falls back to cinder-scan,
whose timeout still stops a hung scan with nothing cached. The stand-in scanner is
test_linux_scan.py's.

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_linux_maps.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import base64, contextlib, hashlib, io, json, os, platform, subprocess, sys, tempfile, time, unittest, unittest.mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
sys.path.insert(0, HERE)
import ed25519  # noqa: E402
import linux  # noqa: E402
import map_pubkey  # noqa: E402
import mapapply  # noqa: E402
from test_linux_scan import fake_phoenix, runs, runs_scanner  # noqa: E402

SEED = hashlib.sha256(b"made-up test key, not Cinder's").digest()
PUB = base64.b64encode(ed25519.public_key(SEED)).decode()
MAP_SOURCE = "Cinder used the signed patch map for this Discord build"
SCAN_SOURCE = "Cinder found Discord's functions in this build itself"


def sign(m, seed=SEED):
    m = {k: v for k, v in m.items() if k != "signature"}
    sig = ed25519.sign(seed, mapapply.signing_bytes(m))
    return {**m, "signature": "ed25519:" + base64.b64encode(sig).decode()}


def linux_map(phoenix, **over):
    """A signed Linux map for phoenix's binary, with over applied before signing."""
    m = {"format": 1, "status": "supported",
         "discord": {"build": "2.0.101989", "platform": "linux", "arch": "x64", "channel": "stable"},
         "cinder_min": "0.36.0",
         "files": {os.path.basename(phoenix): {"stock_sha256": linux.sha256_file(phoenix),
                                               "patched_sha256": linux.sha256_file(phoenix)}},
         "edits": [], "symbols": {"m1": {"rva": "0x2000", "head": "55"}, "m2": {"rva": "0x2010", "head": "41"}},
         "fields": {"mf": 16}, "missing": [], "checks": {}, "signature": None}
    m.update(over)
    return sign(m)


@contextlib.contextmanager
def world():
    """A temp folder; the env, linux.REPO, the map key and the machine put back after."""
    saved, repo, key, machine = dict(os.environ), linux.REPO, map_pubkey.PUBLIC_KEY, platform.machine
    running = linux.discord_running
    try:
        linux.discord_running = lambda phoenix: False   # it reads /proc, which macOS and Windows lack
        with tempfile.TemporaryDirectory() as t:
            os.environ.pop("CINDER_MAP_URL", None)
            linux.REPO = t             # no checkout or bundle scanner beside the tests
            map_pubkey.PUBLIC_KEY = PUB
            platform.machine = lambda: "x86_64"
            linux.PATCH_SOURCE[:] = []
            yield t
    finally:
        linux.REPO, map_pubkey.PUBLIC_KEY, platform.machine = repo, key, machine
        linux.discord_running = running
        os.environ.clear()
        os.environ.update(saved)


def start(t, phoenix, cache):
    """prepare() as the launcher's --scan-only runs it: (root, its stderr)."""
    root = os.path.dirname(cache)
    runtime = os.path.join(t, "libcinder.so")
    if not os.path.exists(runtime):
        with open(runtime, "wb") as f:
            f.write(b"\x7fELF" + b"\0" * 60)
    err = io.StringIO()
    with contextlib.redirect_stderr(err):
        linux.prepare(phoenix, runtime, root)
    return root, err.getvalue()


@runs_scanner
def test_the_copy_is_on_the_disk_before_the_stamp_says_so():
    """A power cut right after an update must not leave a stamp beside a runtime that was never written out."""
    with world() as t:
        phoenix, cache = fake_phoenix(t)
        rt = os.path.join(os.path.dirname(cache), "runtime")
        real, synced = linux.sync, []
        linux.sync = lambda p: synced.append((os.path.relpath(p, rt), os.path.exists(os.path.join(rt, "stamp")))) or real(p)
        try:
            start(t, phoenix, cache)
        finally:
            linux.sync = real
        assert synced == [("libcinder.so.new", False), ("vp-symbols.json.new", False), (".", False)], synced
        assert os.path.exists(os.path.join(rt, "stamp"))


def test_what_the_launcher_waits_for_the_network_is_shared():
    """CINDERLAUNCH_NET_SECS is what install.sh's check left over: the look for a map takes that, and a second one the rest."""
    asked, saved = [], mapapply.find_map

    def find(expect, dirs, hosted=False, deadline=None, **kw):
        asked.append((hosted, deadline))
        time.sleep(0.2)
        return None, None, []
    mapapply.find_map = find
    try:
        for secs in ("1", "0", "60", None):
            linux.NET_LEFT[:] = []
            os.environ.pop("CINDERLAUNCH_NET_SECS", None)
            if secs:
                os.environ["CINDERLAUNCH_NET_SECS"] = secs
            for _ in range(2):
                linux._find_signed("/x/discord", "0" * 64, "/x", hosted=True)
        linux._find_signed("/x/discord", "0" * 64, "/x", hosted=True, deadline=60)      # the look in the background
    finally:
        mapapply.find_map = saved
        linux.NET_LEFT[:] = []
        os.environ.pop("CINDERLAUNCH_NET_SECS", None)
    first, second, none, still_none, much, _, alone, _, background = asked
    assert first == (True, 1.0) and second[0] and second[1] < 0.9
    assert not none[0] and not still_none[0]
    assert much == (True, mapapply.HOSTED_DEADLINE) and alone == (True, None) and background == (True, 60)


@runs_scanner
def test_a_start_with_everything_cached_loads_no_network_code_and_runs_ldd_once():
    with world() as t:
        phoenix, cache = fake_phoenix(t)
        root, _ = start(t, phoenix, cache)
        ldd = os.path.join(t, "bin", "ldd")
        os.makedirs(os.path.dirname(ldd))
        with open(ldd, "w") as f:
            f.write(f'#!/bin/sh\necho x >>"{t}/ldd-runs"\n')
        os.chmod(ldd, 0o755)
        code = ("import os, sys; sys.path.insert(0, sys.argv[1]); import linux; linux.prepare(*sys.argv[2:5]); "
                "print([m for m in ('urllib.request', 'ssl', 'http.client') if m in sys.modules])")
        r = subprocess.run([sys.executable, "-c", code, os.path.dirname(linux.__file__), phoenix, os.path.join(t, "libcinder.so"), root],
                           env={**os.environ, "PATH": os.path.dirname(ldd) + ":" + os.environ["PATH"]}, capture_output=True, text=True)
        assert r.returncode == 0 and r.stdout == "[]\n", r
        assert runs(t) == 1 and open(os.path.join(t, "ldd-runs")).read() == "x\n"


def put_map(root, m):
    os.makedirs(os.path.join(root, "maps"), exist_ok=True)
    with open(os.path.join(root, "maps", "stable-linux-x64-2.0.101989.json"), "w") as f:
        json.dump(m, f)


def source(root):
    with open(os.path.join(root, "runtime", "patch-source.txt")) as f:
        return f.read().strip()


def status(root, phoenix):
    # This fixture creates the maps directory before install would make its root private.
    if os.name == "posix":
        os.chmod(root, 0o700)
    linux.save_conf(root, {"phoenix": phoenix, "version": "test", "runtime": os.path.join(root, "runtime", "libcinder.so")})
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        linux.status(root)
    return out.getvalue()


def test_a_signed_map_starts_cinder_with_no_scanner():
    """Empty cache, a valid signed map in <data>/maps, no scanner that can run (gone, or no x bit):
    Cinder starts from the map and never reaches require_scanner. A second start (the map gone) takes
    it from the cache and reports the same source in patch-source.txt and --status."""
    for how in ("missing", "not executable"):
        with world() as t:
            phoenix, cache = fake_phoenix(t)
            scanner = os.environ["CINDER_SCAN"]
            if how == "missing":
                os.remove(scanner)
            else:
                os.chmod(scanner, 0o644)
            root = os.path.dirname(cache)
            put_map(root, linux_map(phoenix))
            root, err = start(t, phoenix, cache)
            assert runs(t) == 0, how
            assert "using the signed patch map" in err and "scanning" not in err, err
            vp = json.load(open(os.path.join(root, "runtime", "vp-symbols.json")))
            sha = linux.sha256_file(phoenix)
            assert vp == {"version": "linux-" + sha[:12], "symbols": {"m1": {"rva": 0x2000, "head": "55"},
                          "m2": {"rva": 0x2010, "head": "41"}}, "fields": {"mf": 16}}, vp
            assert open(os.path.join(root, "runtime", "stamp")).read() == linux.stamp(phoenix, os.path.join(t, "libcinder.so"))
            entry = json.load(open(cache))[sha]
            assert entry["patch_map"] is True and entry["modules"] == linux.modules_hash()
            first = source(root)
            assert first == MAP_SOURCE + " (supported)", first
            with unittest.mock.patch.object(linux, "build_name", lambda p: "2.0.5"):   # for the Updater page
                linux.prepare(phoenix, os.path.join(t, "libcinder.so"), root)
            assert json.load(open(os.path.join(root, "runtime", "vp-symbols.json"))) == {"name": "2.0.5", **vp}

            os.remove(os.path.join(root, "maps", "stable-linux-x64-2.0.101989.json"))
            os.remove(os.path.join(root, "runtime", "stamp"))
            root, err = start(t, phoenix, cache)
            assert runs(t) == 0 and "last scan" not in err, err
            assert json.load(open(os.path.join(root, "runtime", "vp-symbols.json"))) == vp
            second = source(root)
            assert second == MAP_SOURCE + " (saved earlier)", second
            st = status(root, phoenix)
            assert f"source     {second}" in st, st
            assert "2 symbols, 1 fields, from the signed patch map" in st and "rescans" not in st, st


def test_a_map_never_reads_the_scanner():
    """A scanner that is there but cannot be read (its hash read raises PermissionError, as a mode-000
    file does): a valid map is still taken, cached and reused, and --status shows it, without ever
    reading the scanner."""
    with world() as t:
        phoenix, cache = fake_phoenix(t)
        scanner = os.path.realpath(os.environ["CINDER_SCAN"])
        real = linux.sha256_file

        def sha256_file(path, *a, **k):
            if os.path.realpath(path) == scanner:
                raise PermissionError(13, "Permission denied", path)
            return real(path, *a, **k)
        linux.sha256_file = sha256_file
        try:
            root = os.path.dirname(cache)
            put_map(root, linux_map(phoenix))
            root, err = start(t, phoenix, cache)
            assert "using the signed patch map" in err and "Traceback" not in err, err
            entry = json.load(open(cache))[real(phoenix)]
            assert entry["patch_map"] is True and "patcher" not in entry, entry
            assert source(root) == MAP_SOURCE + " (supported)"
            os.remove(os.path.join(root, "maps", "stable-linux-x64-2.0.101989.json"))
            os.remove(os.path.join(root, "runtime", "stamp"))
            root, err = start(t, phoenix, cache)
            assert runs(t) == 0 and source(root) == MAP_SOURCE + " (saved earlier)", err
            st = status(root, phoenix)
            assert "from the signed patch map" in st and "rescans" not in st, st
        finally:
            linux.sha256_file = real


@runs_scanner
def test_a_cached_map_outlives_a_new_scanner():
    """A new cinder-scan changes the patcher hash (a cached scan rescans); a cached map does not
    depend on the scanner, so it stays, with no scan and no new map lookup."""
    with world() as t:
        phoenix, cache = fake_phoenix(t)
        root = os.path.dirname(cache)
        put_map(root, linux_map(phoenix))
        start(t, phoenix, cache)
        os.remove(os.path.join(root, "maps", "stable-linux-x64-2.0.101989.json"))
        with open(os.environ["CINDER_SCAN"], "a") as f:
            f.write("# another build\n")
        _, err = start(t, phoenix, cache)
        assert runs(t) == 0 and source(root) == MAP_SOURCE + " (saved earlier)", err
        # --rescan looks again: no map now, so cinder-scan runs
        linux.symbol_map(phoenix, cache, rescan=True)
        assert runs(t) == 1 and "patch_map" not in json.load(open(cache))[linux.sha256_file(phoenix)]


def refused_maps(phoenix):
    good = linux_map(phoenix)
    return {
        "bad signature": {**good, "status": "experimental"},                      # changed after signing
        "another binary": linux_map(phoenix, files={os.path.basename(phoenix): {"stock_sha256": "0" * 64,
                                                                                "patched_sha256": "0" * 64}}),
        "another platform": linux_map(phoenix, discord={**good["discord"], "platform": "win"}),
        "edits": linux_map(phoenix, edits=[{"file": os.path.basename(phoenix), "patch": "x", "offset": "0x0",
                                            "old": "00", "new": "01"}]),
        "signed by another key": sign(good, hashlib.sha256(b"someone else").digest()),
    }


@runs_scanner
def test_a_refused_map_falls_back_to_the_scan():
    """A map that fails its signature, names another binary or platform, or carries edits is refused
    with the reason logged; cinder-scan runs and the source says so (also from the cache)."""
    for case in ("bad signature", "another binary", "another platform", "edits", "signed by another key"):
        with world() as t:
            phoenix, cache = fake_phoenix(t)
            root = os.path.dirname(cache)
            put_map(root, refused_maps(phoenix)[case])
            root, err = start(t, phoenix, cache)
            assert "patch map not used" in err and "scanning" in err, (case, err)
            assert runs(t) == 1, case
            assert source(root).startswith(SCAN_SOURCE) and "saved earlier" not in source(root), (case, source(root))
            entry = json.load(open(cache))[linux.sha256_file(phoenix)]
            assert "patch_map" not in entry and entry["map"]["symbols"].keys() == {"a", "b"}, case
            os.remove(os.path.join(root, "runtime", "stamp"))
            start(t, phoenix, cache)
            assert runs(t) == 1 and source(root).startswith(SCAN_SOURCE) and "saved earlier" in source(root), case
            st = status(root, phoenix)
            assert f"source     {source(root)}" in st and ", scanned " in st, (case, st)


@runs_scanner
def test_a_refused_map_and_a_hung_scan_stop_without_cinder():
    """A refused map, then a scanner that hangs: the timeout stops it, the launcher gets the reason
    (Discord starts without Cinder), and nothing is cached or stamped; no map is claimed."""
    with world() as t:
        timeout = linux.SCAN_TIMEOUT
        try:
            phoenix, cache = fake_phoenix(t, hang=20)
            root = os.path.dirname(cache)
            put_map(root, refused_maps(phoenix)["bad signature"])
            os.makedirs(os.path.join(root, "runtime"))
            with open(os.path.join(root, "runtime", "patch-source.txt"), "w") as f:   # the last build's
                f.write(SCAN_SOURCE + " (an older Discord build)\n")
            linux.SCAN_TIMEOUT = 1
            t0 = time.time()
            try:
                start(t, phoenix, cache)
                raise AssertionError("no exit")
            except SystemExit as e:
                assert "took over 1 s" in str(e.code) and "Discord starts without Cinder" in str(e.code), e.code
            assert time.time() - t0 < 10
            assert not os.path.exists(cache)
            assert not os.path.exists(os.path.join(root, "runtime", "stamp"))
            assert source(root) == SCAN_SOURCE + " (an older Discord build)"   # no map claimed
            st = status(root, phoenix)
            assert "not yet for this Discord build" in st and "source " not in st, st
        finally:
            linux.SCAN_TIMEOUT = timeout


@runs_scanner
def test_a_map_after_an_internal_error_ends_the_retry():
    """A scan that failed in itself leaves stamp.retry and no stamp (the next start scans again).
    If a valid map has turned up by then, that start uses it: no scan, stamped, the retry mark gone,
    and the map cached."""
    with world() as t:
        phoenix, cache = fake_phoenix(t, mode="internal")
        root = os.path.dirname(cache)
        start(t, phoenix, cache)
        rt = os.path.join(root, "runtime")
        assert runs(t) == 1 and os.path.exists(os.path.join(rt, "stamp.retry"))
        assert not os.path.exists(os.path.join(rt, "stamp"))
        assert source(root).startswith(SCAN_SOURCE)
        put_map(root, linux_map(phoenix))
        start(t, phoenix, cache)
        assert runs(t) == 1, "scanned again"
        assert open(os.path.join(rt, "stamp")).read() == linux.stamp(phoenix, os.path.join(t, "libcinder.so"))
        assert not os.path.exists(os.path.join(rt, "stamp.retry"))
        assert json.load(open(cache))[linux.sha256_file(phoenix)]["patch_map"] is True
        assert source(root) == MAP_SOURCE + " (supported)"


WRONG = ("m2",)


def revoked_world(t, monkeypatch, wrong=WRONG):
    """A binary whose signed map, stored by an earlier Cinder, is revoked: m2 is at a wrong place in it."""
    import cinder_symbols
    phoenix, cache = fake_phoenix(t)
    known = cinder_symbols.declared("l")                       # its finders looked for everything: it isn't stale
    bad = linux_map(phoenix, missing=known)
    monkeypatch.setattr(mapapply, "REVOKED_MAPS", {hashlib.sha256(mapapply.signing_bytes(bad)).hexdigest(): wrong})
    put_map(os.path.dirname(cache), bad)
    os.environ["CINDER_MAP_URL"] = "off"
    return phoenix, cache, bad, linux_map(phoenix, made=1797942000, missing=known, symbols={**bad["symbols"], "m2": {"rva": "0x2020", "head": "41"}})


def symbols(root):
    with open(os.path.join(root, "runtime", "vp-symbols.json")) as f:
        return {n: s["rva"] for n, s in json.load(f)["symbols"].items()}


def test_a_revoked_map_is_replaced_by_the_newer_one(tmp_path, monkeypatch):
    from test_hosted_maps import serve, tree
    with world() as t:
        phoenix, cache, bad, good = revoked_world(t, monkeypatch)
        os.remove(os.environ["CINDER_SCAN"])
        tree(str(tmp_path), [good])
        with serve(str(tmp_path)) as (base, _):
            os.environ["CINDER_MAP_URL"] = base
            root, err = start(t, phoenix, cache)
        assert symbols(root) == {"m1": 0x2000, "m2": 0x2020}
        assert "this map was revoked: it has m2 at a wrong place" in err and "using the signed patch map" in err, err
        with open(os.path.join(root, "maps", "stable-linux-x64-2.0.101989.json")) as f:
            assert json.load(f) == good                                    # the stored one is gone
        assert not os.path.exists(os.path.join(root, "runtime", linux.MAP_REFRESH))


@runs_scanner
def test_a_revoked_map_and_no_newer_one_scans(monkeypatch):
    with world() as t:
        phoenix, cache, _, _ = revoked_world(t, monkeypatch)
        root, err = start(t, phoenix, cache)
        assert runs(t) == 1 and symbols(root) == {"a": 4096, "b": 4097} and "revoked" in err, err


def test_a_revoked_map_without_network_and_scanner_counts_but_for_what_is_wrong(tmp_path, monkeypatch):
    """Never worse than before: Cinder still starts, without the wrong function, and looks for a newer map
    by itself. Also when the revoked map is all the server has."""
    from test_hosted_maps import serve, tree
    for where in ("stored", "only on the server"):
        with world() as t:
            phoenix, cache, bad, good = revoked_world(t, monkeypatch)
            os.remove(os.environ["CINDER_SCAN"])
            srv = str(tmp_path / where)
            tree(srv, [bad])
            with serve(srv) as (base, _):
                if where != "stored":
                    os.remove(os.path.join(os.path.dirname(cache), "maps", "stable-linux-x64-2.0.101989.json"))
                    os.environ["CINDER_MAP_URL"] = base
                root, err = start(t, phoenix, cache)
            assert symbols(root) == {"m1": 0x2000}, where
            assert "without m2, which are wrong in it" in err and "[m2] not found, feature off: it is at a wrong place" in err, err
            assert source(root).startswith(MAP_SOURCE + ", without 1 function")
            assert os.path.exists(os.path.join(root, "runtime", "stamp"))
            mark = os.path.join(root, "runtime", linux.MAP_REFRESH)
            assert os.path.exists(mark)
            # the background look: nothing newer yet, then there is
            runtime = os.path.join(t, "libcinder.so")
            for maps, want in (([bad], {"m1": 0x2000}), ([good], {"m1": 0x2000, "m2": 0x2020})):
                tree(srv, maps)
                with serve(srv) as (base, _):
                    os.environ["CINDER_MAP_URL"] = base
                    linux.refresh_map(phoenix, runtime, root)
                assert symbols(root) == want, (where, want)
            assert not os.path.exists(mark) and source(root) == MAP_SOURCE + " (supported)"


def test_nothing_of_a_wholly_revoked_map_is_used(monkeypatch):
    with world() as t:
        phoenix, cache, _, _ = revoked_world(t, monkeypatch, wrong=())
        os.remove(os.environ["CINDER_SCAN"])
        try:
            start(t, phoenix, cache)
            raise AssertionError("no exit")
        except SystemExit as e:
            assert "reinstall Cinder" in str(e.code), e.code


def test_the_revoked_maps_are_named_whole():
    import cinder_symbols
    assert len(mapapply.REVOKED_MAPS) == 2
    for content, wrong in mapapply.REVOKED_MAPS.items():
        assert len(content) == 64 and int(content, 16) and wrong and set(wrong) <= set(cinder_symbols.declared("l"))


def test_no_map_and_no_scanner_stops():
    """Nothing applies (no map, no cache, no scanner): require_scanner's message, nothing cached."""
    with world() as t:
        phoenix, cache = fake_phoenix(t)
        os.remove(os.environ["CINDER_SCAN"])
        try:
            start(t, phoenix, cache)
            raise AssertionError("no exit")
        except SystemExit as e:
            assert "missing" in str(e.code) and "reinstall Cinder" in str(e.code), e.code
        assert not os.path.exists(cache)


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and not fn.__code__.co_argcount:      # the others need pytest's fixtures
            try:
                fn()
            except unittest.SkipTest as e:
                print("skipped", name, "-", e)
    print("ok")
