"""linux.py's scan through cinder-scan, with a stand-in scanner (a small Python script that speaks
the same protocol): the progress lines reach the live list, the map and errors reach the cache, a
second start reuses the cache, a new scanner binary rescans, and a failed scan stops with an error.
Whether the real cinder-scan finds the same as the Python finders is scanner/tests/golden.sh's job.

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_linux_scan.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import json, os, sys, tempfile, time, unittest

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import linux  # noqa: E402

# For tests that run the stand-in scanner: a #! script, which Windows cannot start.
runs_scanner = unittest.skipIf(os.name == "nt", "Linux only: the stand-in cinder-scan is a #! script, which Windows cannot run")

_notify = linux.notify


def setup_module():
    linux.notify = lambda *a, **k: None   # no notify-send from these tests


def teardown_module():
    linux.notify = _notify


# Argv as linux.run_scanner passes it; finds a and b, misses c (an error) and d (absent).
FAKE = r'''#!PYTHON
import json, sys
a = sys.argv
assert a[1] == "scan", a
out, errs, sha = (a[a.index(k) + 1] for k in ("--out", "--errors", "--sha256"))
assert "--progress" in a and a[2] == PHOENIX, a
with open(COUNT, "a") as f:
    f.write("x")
if FAIL:
    sys.exit(3)
if MODE == "segv":
    import os, signal
    os.kill(os.getpid(), signal.SIGSEGV)
names = ["a", "b", "c", "d"]
print(json.dumps({"names": names}), flush=True)
if HANG:   # a hung scanner (bounded, so a launcher without a timeout only waits, not forever)
    import time
    time.sleep(HANG)
print("not json: ignored")
for i, n in enumerate(names):
    print(json.dumps({"look": [i, len(names), n]}))
    if n in ("a", "b"):
        print(json.dumps({"hit": [n, 0x1000 + i]}))
json.dump({"version": "linux-" + sha[:12], "symbols": {"a": {"rva": 4096, "head": "55"},
           "b": {"rva": 4097, "head": "41"}}, "fields": {"f": 8}}, open(out, "w"))
json.dump([["c", "no match"], ["fields", "g: no match"]], open(errs, "w"))
if MODE == "internal":   # a finder that panicked (cinder-scan's guard turns it into its error)
    json.dump([["c", "c: internal error in cinder-scan: index out of bounds"]], open(errs, "w"))
if MODE in BAD:   # cut short, or not the shape linux.py reads
    open(out if MODE.startswith("map") else errs, "w").write(BAD[MODE])
'''


BAD = {"map-cut": '{"version": "linux-', "map-list": "[]", "map-symbols": '{"version": "x", "symbols": [], "fields": {}}',
       "errors-cut": '[["c", ', "errors-shape": '[["c"]]'}


def fake_phoenix(t, fail=False, hang=0, mode=None):
    phoenix = os.path.join(t, "discord-phoenix")
    with open(phoenix, "wb") as f:
        f.write(b"\x7fELF" + b"\0" * 60)
    scanner = os.path.join(t, "cinder-scan")
    with open(scanner, "w") as f:
        f.write(FAKE.replace("PYTHON", sys.executable).replace("PHOENIX", repr(phoenix))
                .replace("COUNT", repr(os.path.join(t, "runs"))).replace("FAIL", repr(fail)).replace("HANG", repr(hang))
                .replace("MODE", repr(mode)).replace("BAD", repr(BAD)))
    os.chmod(scanner, 0o755)
    os.environ["CINDER_SCAN"] = scanner
    return phoenix, os.path.join(t, "data", "symbols-cache.json")


def runs(t):
    try:
        return len(open(os.path.join(t, "runs")).read())
    except OSError:
        return 0


@runs_scanner
def test_the_installers_scan_needs_no_notification():
    saved, notify, said = dict(os.environ), linux.notify, []
    linux.notify = lambda title, body: said.append(title)
    try:
        for installing in (False, True):
            with tempfile.TemporaryDirectory() as t:
                phoenix, cache = fake_phoenix(t)
                if installing:   # (install() sets it: the installer shows the step)
                    os.environ["CINDER_INSTALLING"] = "1"
                linux.symbol_map(phoenix, cache)
                assert said == ["Cinder is getting ready"], installing
    finally:
        linux.notify = notify
        os.environ.clear()
        os.environ.update(saved)


@runs_scanner
def test_scan_fills_the_cache_and_the_live_list():
    saved = dict(os.environ)
    try:
        with tempfile.TemporaryDirectory() as t:
            phoenix, cache = fake_phoenix(t)
            m, errors = linux.symbol_map(phoenix, cache)
            sha = linux.sha256_file(phoenix)
            assert m == {"version": "linux-" + sha[:12], "symbols": {"a": {"rva": 4096, "head": "55"},
                         "b": {"rva": 4097, "head": "41"}}, "fields": {"f": 8}}
            assert errors == [["c", "no match"], ["fields", "g: no match"]]
            entry = json.load(open(cache))[sha]
            assert entry["names"] == ["a", "b", "c", "d"] and entry["map"] == m
            assert entry["patcher"] == linux.patcher_hash()
            detail = open(os.path.join(t, "data", "progress-detail.txt")).read().splitlines()
            kinds = [line.split("\t")[0] for line in detail]
            assert kinds == ["scan", "look", "found", "look", "found", "look", "look", "missing", "missing", "done"]
            assert detail[-1].split("\t")[1:3] == ["2", "4"]
            assert "no match" in detail[-3] and "not in this Discord build" in detail[-2]
            assert runs(t) == 1
            # A second start reuses it; a different scanner binary rescans.
            assert linux.symbol_map(phoenix, cache) == (m, errors) and runs(t) == 1
            with open(os.environ["CINDER_SCAN"], "a") as f:
                f.write("# another build\n")
            linux.symbol_map(phoenix, cache)
            assert runs(t) == 2
    finally:
        os.environ.clear()
        os.environ.update(saved)


@runs_scanner
def test_a_failed_scan_stops_without_a_cache():
    saved = dict(os.environ)
    try:
        with tempfile.TemporaryDirectory() as t:
            phoenix, cache = fake_phoenix(t, fail=True)
            try:
                linux.symbol_map(phoenix, cache)
                raise AssertionError("no exit")
            except SystemExit as e:
                assert "scan failed" in str(e.code) and "exited with 3" in str(e.code)
            assert not os.path.exists(cache)
    finally:
        os.environ.clear()
        os.environ.update(saved)


def scan_exit(t, **kw):
    """symbol_map with a stand-in scanner set up by kw: the message it exits with (no traceback)."""
    phoenix, cache = fake_phoenix(t, **kw)
    try:
        linux.symbol_map(phoenix, cache)
    except SystemExit as e:
        assert not os.path.exists(cache)
        return str(e.code)
    raise AssertionError("no exit")


@runs_scanner
def test_a_scanner_killed_by_a_signal_says_which():
    saved = dict(os.environ)
    try:
        with tempfile.TemporaryDirectory() as t:
            msg = scan_exit(t, mode="segv")
            assert "killed by SIGSEGV" in msg and "without Cinder" in msg, msg
    finally:
        os.environ.clear()
        os.environ.update(saved)


@runs_scanner
def test_unreadable_scanner_output_stops_with_a_message():
    saved = dict(os.environ)
    try:
        for mode in BAD:
            with tempfile.TemporaryDirectory() as t:
                msg = scan_exit(t, mode=mode)
                assert "unreadable" in msg and "without Cinder" in msg, (mode, msg)
    finally:
        os.environ.clear()
        os.environ.update(saved)


def test_a_scanner_that_cannot_start_stops_with_a_message():
    """Executable, but not a program this system runs (ENOEXEC): no traceback."""
    saved = dict(os.environ)
    try:
        with tempfile.TemporaryDirectory() as t:
            phoenix, cache = fake_phoenix(t)
            with open(os.environ["CINDER_SCAN"], "wb") as f:
                f.write(b"\x7fELF" + b"\0" * 60)
            try:
                linux.symbol_map(phoenix, cache)
                raise AssertionError("no exit")
            except SystemExit as e:
                assert "could not run" in str(e.code) and "without Cinder" in str(e.code), e.code
    finally:
        os.environ.clear()
        os.environ.update(saved)


@runs_scanner
def test_a_hung_scan_is_stopped():
    """A scanner that hangs is killed after SCAN_TIMEOUT: the scan fails as any other (the launcher
    then starts Discord without Cinder, the reason in launcher.log), nothing is cached."""
    saved, timeout = dict(os.environ), getattr(linux, "SCAN_TIMEOUT", 120)
    try:
        with tempfile.TemporaryDirectory() as t:
            phoenix, cache = fake_phoenix(t, hang=20)
            linux.SCAN_TIMEOUT = 1
            t0 = time.time()
            try:
                linux.symbol_map(phoenix, cache)
                raise AssertionError("no exit")
            except SystemExit as e:
                assert "took over 1 s" in str(e.code) and "without Cinder" in str(e.code), e.code
            assert time.time() - t0 < 10
            assert not os.path.exists(cache)
    finally:
        linux.SCAN_TIMEOUT = timeout
        os.environ.clear()
        os.environ.update(saved)


@runs_scanner
def test_a_scan_with_an_internal_error_is_retried_once_and_never_cached():
    """A finder that panicked leaves a partial map: Cinder runs with it, but it is not cached, and
    not stamped the first time, so the next start scans again instead of keeping the partial map
    until Discord updates. A second scan that fails the same way is stamped (the launcher's fast path
    from then on: no scan at every start), still not cached; a clean scan drops the retry mark."""
    saved, repo = dict(os.environ), linux.REPO
    try:
        with tempfile.TemporaryDirectory() as t:
            linux.REPO = t
            phoenix, cache = fake_phoenix(t, mode="internal")
            root = os.path.dirname(cache)
            runtime = os.path.join(t, "libcinder.so")
            with open(runtime, "wb") as f:
                f.write(b"\x7fELF" + b"\0" * 60)
            linux.prepare(phoenix, runtime, root)
            assert runs(t) == 1
            assert json.load(open(os.path.join(root, "runtime", "vp-symbols.json")))["symbols"].keys() == {"a", "b"}
            assert not os.path.exists(cache) or linux.sha256_file(phoenix) not in json.load(open(cache)), "cached"
            assert not os.path.exists(os.path.join(root, "runtime", "stamp")), "stamped"
            linux.prepare(phoenix, runtime, root)
            assert runs(t) == 2, "not scanned again"
            with open(os.path.join(root, "runtime", "stamp")) as f:   # the launcher compares this
                assert f.read() == linux.stamp(phoenix, runtime), "not stamped after the retry"
            assert not os.path.exists(cache) or linux.sha256_file(phoenix) not in json.load(open(cache)), "cached"
    finally:
        linux.REPO = repo
        os.environ.clear()
        os.environ.update(saved)


@runs_scanner
def test_a_missing_scanner_keeps_the_cached_scan():
    """The scan of this Discord build is in the cache, then cinder-scan goes missing (or cannot run):
    the cached map is used, not thrown away with Cinder turned off. Without a cache it stops."""
    saved, repo = dict(os.environ), linux.REPO
    try:
        with tempfile.TemporaryDirectory() as t:
            linux.REPO = t
            phoenix, cache = fake_phoenix(t)
            m, errors = linux.symbol_map(phoenix, cache)
            scanner = os.environ["CINDER_SCAN"]
            os.chmod(scanner, 0o644)
            assert linux.symbol_map(phoenix, cache) == (m, errors) and runs(t) == 1
            os.remove(scanner)
            assert linux.symbol_map(phoenix, cache) == (m, errors) and runs(t) == 1
            os.remove(cache)
            try:
                linux.symbol_map(phoenix, cache)
                raise AssertionError("no exit")
            except SystemExit as e:
                assert "missing" in str(e.code), e.code
    finally:
        linux.REPO = repo
        os.environ.clear()
        os.environ.update(saved)


def test_without_a_scanner_it_says_how_to_get_one():
    """A checkout: build it with cargo. A release install (no install-linux.sh next to patcher/):
    reinstall, not cargo, which a release user may not have."""
    saved, repo = dict(os.environ), linux.REPO
    try:
        with tempfile.TemporaryDirectory() as t:
            os.environ.pop("CINDER_SCAN", None)
            linux.REPO = t
            assert linux.scanner_binary() is None
            for checkout, want, not_want in ((False, "reinstall Cinder", "cargo"), (True, "cargo build", "reinstall")):
                if checkout:
                    with open(os.path.join(t, "install-linux.sh"), "w") as f:
                        f.write("#!/bin/sh\n")
                try:
                    linux.require_scanner()
                    raise AssertionError("no exit")
                except SystemExit as e:
                    assert want in str(e.code) and not_want not in str(e.code), (checkout, e.code)
    finally:
        linux.REPO = repo
        os.environ.clear()
        os.environ.update(saved)


if __name__ == "__main__":
    setup_module()
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            try:
                fn()
            except unittest.SkipTest as e:
                print("skipped", name, "-", e)
    print("ok")
