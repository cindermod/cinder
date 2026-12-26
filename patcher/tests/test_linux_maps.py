"""linux.py with signed patch maps and cinder-scan together (docs/patch-maps.md): a valid map for the
binary gives the symbols without the scanner (none need be there), a second start takes them from the
cache and says so in runtime/patch-source.txt and --status; a refused map falls back to cinder-scan,
whose timeout still stops a hung scan with nothing cached. The stand-in scanner is
test_linux_scan.py's.

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_linux_maps.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import base64, contextlib, hashlib, io, json, os, platform, subprocess, sys, tempfile, time, types, unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
sys.path.insert(0, HERE)
import cinder_symbols  # noqa: E402
import ed25519  # noqa: E402
import linux  # noqa: E402
import map_pubkey  # noqa: E402
import mapapply  # noqa: E402
from test_linux_scan import fake_phoenix, runs, runs_scanner  # noqa: E402

SEED = hashlib.sha256(b"made-up test key, not Cinder's").digest()
PUB = base64.b64encode(ed25519.public_key(SEED)).decode()
MAP_SOURCE = "Cinder used the signed patch map for this Discord build"
SCAN_SOURCE = "Cinder scanned this Discord build itself"
LOOKED_FOR = cinder_symbols.declared("l")   # a map without these in "missing" is stale (test_linux_stale_map.py)


def sign(m, seed=SEED):
    m = {k: v for k, v in m.items() if k != "signature"}
    sig = ed25519.sign(seed, mapapply.signing_bytes(m))
    return {**m, "signature": "ed25519:" + base64.b64encode(sig).decode()}


def linux_map(phoenix, **over):
    """A signed Linux map for phoenix's binary that lacks nothing, with over applied before signing."""
    m = {"format": 1, "status": "supported",
         "discord": {"build": "2.0.101989", "platform": "linux", "arch": "x64", "channel": "stable"},
         "cinder_min": "0.36.0",
         "files": {os.path.basename(phoenix): {"stock_sha256": linux.sha256_file(phoenix),
                                               "patched_sha256": linux.sha256_file(phoenix)}},
         "edits": [], "symbols": {"m1": {"rva": "0x2000", "head": "55"}, "m2": {"rva": "0x2010", "head": "41"}},
         "fields": {"mf": 16}, "missing": LOOKED_FOR, "checks": {}, "signature": None}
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
            # What this Cinder looks for on Linux and the map lacks: the runtime tells it from what nobody looks for.
            lacks = vp.pop("not_found")
            assert lacks == sorted(cinder_symbols.declared("l")) and "gateway_on_message" in lacks, lacks
            sha = linux.sha256_file(phoenix)
            assert vp == {"version": "linux-" + sha[:12], "symbols": {"m1": {"rva": 0x2000, "head": "55"},
                          "m2": {"rva": 0x2010, "head": "41"}}, "fields": {"mf": 16}}, vp
            assert open(os.path.join(root, "runtime", "stamp")).read() == linux.stamp(phoenix, os.path.join(t, "libcinder.so"))
            entry = json.load(open(cache))[sha]
            assert entry["patch_map"] is True and entry["modules"] == linux.modules_hash()
            first = source(root)
            assert first == MAP_SOURCE + " (supported)", first

            os.remove(os.path.join(root, "maps", "stable-linux-x64-2.0.101989.json"))
            os.remove(os.path.join(root, "runtime", "stamp"))
            root, err = start(t, phoenix, cache)
            assert runs(t) == 0 and "last scan" not in err, err
            assert json.load(open(os.path.join(root, "runtime", "vp-symbols.json"))) == {**vp, "not_found": lacks}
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
            assert "patch map refused" in err and "scanning" in err, (case, err)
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


# ---- looking for a newer map (linux_maps.py), against a server on 127.0.0.1

M1, M2, M2_WRONG = {"rva": "0x2000", "head": "55"}, {"rva": "0x2010", "head": "41"}, {"rva": "0x2990", "head": "41"}


@contextlib.contextmanager
def served(published, installed=None):
    """A Discord whose signed map (installed, else the first one published) is in use, taken from a server that now
    offers published. Yields an object with root, look(), offer(maps, index), hits and symbols()."""
    import linux_maps
    from test_hosted_maps import serve, tree
    with world() as t, tempfile.TemporaryDirectory() as srv, mock.patch.object(cinder_symbols, "DECLS", [("m1", "l", ""), ("m2", "l", "")]):
        phoenix, cache = fake_phoenix(t)
        make = lambda maps: [linux_map(phoenix, **over) for over in maps]   # noqa: E731
        broken = []
        with serve(srv, broken=broken) as (base, hits):
            os.environ["CINDER_MAP_URL"] = base
            tree(srv, make([installed or published[0]]))
            root, _ = start(t, phoenix, cache)
            runtime = os.path.join(t, "libcinder.so")
            linux.save_conf(root, {"phoenix": phoenix, "runtime": runtime})
            w = types.SimpleNamespace(root=root, t=t, phoenix=phoenix, runtime=runtime, hits=hits, base=base, make=make, err="", broken=broken,
                                      mark=os.path.join(root, "runtime", linux.MAP_REFRESH), key=linux.stamp(phoenix, runtime))

            def look():
                del hits[:]
                with contextlib.redirect_stderr(io.StringIO()) as err:
                    got = linux_maps.look(linux, phoenix, runtime, root)
                w.err = err.getvalue()
                return got
            w.look, w.offer = look, lambda maps, index=None: tree(srv, make(maps), index)
            w.symbols = lambda: {n: v["rva"] for n, v in json.load(open(os.path.join(root, "runtime", "vp-symbols.json")))["symbols"].items()}
            w.offer(published)
            yield w


WRONG = {"symbols": {"m1": M1, "m2": M2_WRONG}, "made": 1000}   # looks complete, and one address is wrong
FIXED = {"symbols": {"m1": M1, "m2": M2}, "made": 2000}


def test_the_same_map_is_one_small_request():
    with served([WRONG]) as w:
        assert os.path.exists(w.mark)   # also for a map that lacks nothing
        os.utime(w.mark, (1, 1))
        assert w.look() == "same" and w.hits == ["/maps/index.json"] and os.path.getmtime(w.mark) > 1
        assert linux.load_state(w.root).get("trial") is None


def test_a_corrected_map_is_there_for_the_next_start():
    with served([FIXED], installed=WRONG) as w:
        assert w.symbols() == {"m1": 0x2000, "m2": 0x2990}
        assert w.look() == "new" and w.symbols() == {"m1": 0x2000, "m2": 0x2010}, w.err
        assert open(os.path.join(w.root, "runtime", "stamp")).read() == w.key   # Discord starts right away with it
        assert runs(w.t) == 0 and source(w.root) == MAP_SOURCE + " (supported)" and os.path.exists(w.mark)
        t = linux.load_state(w.root)["trial"]
        assert t["key"] == w.key and len(t["map"]) == 64 and abs(t["since"] - time.time()) < 60
        assert w.look() == "" and w.hits == []   # one new thing at a time
        linux.save_state(w.root, {})
        assert w.look() == "same"


def test_a_map_that_is_no_better_is_downloaded_once():
    for case, over in (("older", {**FIXED, "made": 500}), ("as old", {**FIXED, "made": 1000}),
                       ("lacks one", {"symbols": {"m1": M1}, "made": 2000}), ("for a newer Cinder", {**FIXED, "cinder_min": "99.0.0"})):
        with served([over], installed=WRONG) as w:
            assert w.look() == "none newer" and len(w.hits) == 3, (case, w.hits, w.err)   # the list, the list and the map
            assert w.look() == "none newer" and w.hits == ["/maps/index.json"], (case, w.hits)
            assert w.symbols()["m2"] == 0x2990 and linux.load_state(w.root).get("trial") is None, case


def test_a_download_that_fails_is_tried_again_at_the_next_look():
    name = "stable-linux-x64-2.0.101989.json"
    with served([FIXED], installed=WRONG) as w:
        for _ in range(2):
            w.broken[:] = [name]
            assert w.look() == "" and w.hits[-1] == "/maps/" + name, (w.hits, w.err)
            assert "the next look tries again" in w.err and w.symbols()["m2"] == 0x2990, w.err
        w.broken[:] = []
        assert w.look() == "new" and w.symbols()["m2"] == 0x2010, w.err
    with served([FIXED], installed=WRONG) as w:   # the list is read, and gone when the map is asked for
        real = mapapply.hosted_maps
        with mock.patch.object(mapapply, "hosted_maps", side_effect=OSError("no answer")):
            assert w.look() == "" and "the next look tries again" in w.err, w.err
        assert mapapply.hosted_maps is real and w.look() == "new", w.err
    with served([{**FIXED, "made": 500}], installed=WRONG) as w:   # read in the end, and no better: not again
        w.broken[:] = [name]
        assert w.look() == ""
        w.broken[:] = []
        assert w.look() == "none newer" and len(w.hits) == 3
        assert w.look() == "none newer" and w.hits == ["/maps/index.json"]


def test_a_revoked_or_foreign_map_is_not_taken():
    for case in ("revoked", "another key"):
        with served([FIXED], installed=WRONG) as w:
            m = w.make([FIXED])[0]
            import linux_maps
            with mock.patch.object(mapapply, "REVOKED_MAPS", {linux_maps.map_id(m): ()} if case == "revoked" else mapapply.REVOKED_MAPS), \
                    mock.patch.object(map_pubkey, "PUBLIC_KEY", PUB if case == "revoked" else base64.b64encode(ed25519.public_key(b"x" * 32)).decode()):
                assert w.look() == "none newer" and "patch map refused" in w.err, (case, w.err)
            assert w.symbols()["m2"] == 0x2990, case


def test_no_network_a_slow_server_or_a_broken_list_changes_nothing():
    with served([WRONG]) as w:
        before = open(os.path.join(w.root, "symbols-cache.json")).read()
        for index in ({}, {"format": 2, "maps": []}, {"format": 1, "maps": "x"}, {"format": 1, "maps": []}, []):
            w.offer([], index)
            assert w.look() == "" and w.hits == ["/maps/index.json"], index
        os.environ["CINDER_MAP_URL"] = "http://127.0.0.1:9/maps"
        assert w.look() == "" and "could not look for a newer patch map" in w.err
        from test_hosted_maps import serve
        with mock.patch.object(mapapply, "REFRESH_DEADLINE", 0.2), tempfile.TemporaryDirectory() as srv, serve(srv, delay=2) as (slow, _):
            os.environ["CINDER_MAP_URL"] = slow
            t0 = time.monotonic()
            assert w.look() == "" and time.monotonic() - t0 < 2
        assert open(os.path.join(w.root, "symbols-cache.json")).read() == before and w.symbols()["m2"] == 0x2990 and runs(w.t) == 0


def test_no_request_when_updates_are_off_or_the_map_is_the_users():
    with served([FIXED], installed=WRONG) as w:
        with open(os.path.join(w.root, "launcher.json"), "w") as f:
            f.write('{"updates": "off"}')
        assert w.look() == "" and w.hits == []
        os.remove(os.path.join(w.root, "launcher.json"))
        for where in ("off", os.path.join(w.root, "maps"), w.base + "/stable-linux-x64-2.0.101989.json"):
            os.environ["CINDER_MAP_URL"] = where
            assert w.look() == "" and w.hits == [], where
        assert w.symbols()["m2"] == 0x2990


@runs_scanner
def test_a_withdrawn_map_makes_cinder_scan():
    other = {"discord": {"build": "2.0.102000", "platform": "linux", "arch": "x64", "channel": "stable"},
             "files": {"discord-phoenix": {"stock_sha256": "1" * 64, "patched_sha256": "1" * 64}}}
    with served([other], installed=WRONG) as w:
        assert w.look() == "withdrawn" and runs(w.t) == 1 and w.symbols() == {"a": 4096, "b": 4097}, w.err
        assert open(os.path.join(w.root, "runtime", "stamp")).read() == w.key and source(w.root).startswith(SCAN_SOURCE)
        assert "not used any more" in source(w.root) and not os.listdir(os.path.join(w.root, "maps"))
        assert w.look() == "" and w.hits == ["/maps/index.json"] and runs(w.t) == 1
    with served([other], installed=WRONG) as w:   # no scan possible: better this map than no Cinder, and tried once
        os.remove(os.environ["CINDER_SCAN"])
        assert w.look() == "" and w.symbols()["m2"] == 0x2990 and os.listdir(os.path.join(w.root, "maps"))
        assert w.look() == "" and "withdrawn" not in w.err


def test_a_map_the_server_never_had_is_not_withdrawn():
    """From a release's own maps folder: that the server doesn't list it says nothing."""
    with served([WRONG]) as w:
        for n in os.listdir(os.path.join(w.root, "maps")):
            os.remove(os.path.join(w.root, "maps", n))
        w.offer([{"discord": {"build": "2.0.102000", "platform": "linux", "arch": "x64", "channel": "stable"},
                  "files": {"discord-phoenix": {"stock_sha256": "1" * 64, "patched_sha256": "1" * 64}}}])
        assert w.look() == "" and runs(w.t) == 0 and w.symbols()["m2"] == 0x2990


@runs_scanner
def test_a_map_discord_crashes_with_gives_way_to_the_scan_and_is_not_taken_again():
    with served([FIXED], installed=WRONG) as w:
        assert w.look() == "new"
        st = linux.load_state(w.root)
        st["trial"]["since"] -= 60   # (the start that crashes began after it came in)
        linux.save_state(w.root, st)
        with contextlib.redirect_stderr(io.StringIO()):
            assert linux.exited(w.root, w.key, 139, 2, lambda *a: None) == 0
            assert linux.exited(w.root, w.key, 139, 2, lambda *a: None) == linux.EXIT_RELAUNCH
        assert runs(w.t) == 1 and w.symbols() == {"a": 4096, "b": 4097} and source(w.root).startswith(SCAN_SOURCE)
        assert linux.load_state(w.root).get("trial") is None and linux.read_stock(w.root) is None
        # a new Cinder looks for a map again: not for this one
        os.remove(os.path.join(w.root, "symbols-cache.json"))
        with contextlib.redirect_stderr(io.StringIO()) as err:
            linux.prepare(w.phoenix, w.runtime, w.root)
        assert runs(w.t) == 2 and "Discord crashed right after starting with it" in err.getvalue(), err.getvalue()


@runs_scanner
def test_a_start_that_gets_ready_meanwhile_goes_first():
    import linux_maps
    if sys.platform != "linux":
        raise unittest.SkipTest("Linux: flock")
    import fcntl
    with served([FIXED], installed=WRONG) as w, open(os.path.join(w.root, "runtime", "start.lock"), "a") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        real = linux_maps._start_lock
        with mock.patch.object(linux_maps, "_start_lock", lambda root: real(root, wait=0.3)):
            assert w.look() == "" and w.symbols()["m2"] == 0x2990
        fcntl.flock(f, fcntl.LOCK_UN)
        assert w.look() == "new" and w.symbols()["m2"] == 0x2010


def test_the_launcher_looks_again_after_six_hours():
    if sys.platform != "linux":
        raise unittest.SkipTest("Linux: the shell launcher")
    line = next(x for x in linux.LAUNCHER.splitlines() if "map-refresh" in x and "find" in x)
    test = line + "\n echo look\nfi\n"
    with tempfile.TemporaryDirectory() as rt:
        mark = os.path.join(rt, linux.MAP_REFRESH)
        ask = lambda: subprocess.run(["sh", "-c", test], env={**os.environ, "rt": rt}, capture_output=True, text=True).stdout.strip()   # noqa: E731
        assert ask() == ""   # nothing in symbols-cache.json
        open(mark, "w").close()
        for age, want in ((1, ""), (5 * 3600, ""), (7 * 3600, "look"), (-86400, "look")):   # (last: the clock was set back)
            then = time.time() - age
            os.utime(mark, (then, then))
            assert ask() == want, age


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
        if name.startswith("test_"):
            try:
                fn()
            except unittest.SkipTest as e:
                print("skipped", name, "-", e)
    print("ok")
