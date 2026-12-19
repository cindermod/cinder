"""linux.py's scan through cinder-scan, with a stand-in scanner (a small Python script that speaks
the same protocol): the progress lines reach the live list, the map and errors reach the cache, a
second start reuses the cache, a new scanner binary rescans, and a failed scan stops with an error.
Whether the real cinder-scan finds the same as the Python finders is scanner/tests/golden.sh's job.

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_linux_scan.py`.
"""
import json, os, sys, tempfile, time

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import linux  # noqa: E402

linux.notify = lambda *a, **k: None   # no notify-send from the tests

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
'''


def setup(t, fail=False, hang=0):
    phoenix = os.path.join(t, "discord-phoenix")
    with open(phoenix, "wb") as f:
        f.write(b"\x7fELF" + b"\0" * 60)
    scanner = os.path.join(t, "cinder-scan")
    with open(scanner, "w") as f:
        f.write(FAKE.replace("PYTHON", sys.executable).replace("PHOENIX", repr(phoenix))
                .replace("COUNT", repr(os.path.join(t, "runs"))).replace("FAIL", repr(fail)).replace("HANG", repr(hang)))
    os.chmod(scanner, 0o755)
    os.environ["CINDER_SCAN"] = scanner
    return phoenix, os.path.join(t, "data", "symbols-cache.json")


def runs(t):
    try:
        return len(open(os.path.join(t, "runs")).read())
    except OSError:
        return 0


def test_scan_fills_the_cache_and_the_live_list():
    saved = dict(os.environ)
    try:
        with tempfile.TemporaryDirectory() as t:
            phoenix, cache = setup(t)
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


def test_a_failed_scan_stops_without_a_cache():
    saved = dict(os.environ)
    try:
        with tempfile.TemporaryDirectory() as t:
            phoenix, cache = setup(t, fail=True)
            try:
                linux.symbol_map(phoenix, cache)
                raise AssertionError("no exit")
            except SystemExit as e:
                assert "scan failed" in str(e.code) and "exited with 3" in str(e.code)
            assert not os.path.exists(cache)
    finally:
        os.environ.clear()
        os.environ.update(saved)


def test_a_hung_scan_is_stopped():
    """A scanner that hangs is killed after SCAN_TIMEOUT: the scan fails as any other (the launcher
    then starts Discord without Cinder, the reason in launcher.log), nothing is cached."""
    saved, timeout = dict(os.environ), getattr(linux, "SCAN_TIMEOUT", 120)
    try:
        with tempfile.TemporaryDirectory() as t:
            phoenix, cache = setup(t, hang=20)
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


def test_without_a_scanner_it_says_how_to_build_one():
    saved, repo = dict(os.environ), linux.REPO
    try:
        with tempfile.TemporaryDirectory() as t:
            os.environ.pop("CINDER_SCAN", None)
            linux.REPO = t
            assert linux.scanner_binary() is None
            try:
                linux.require_scanner()
                raise AssertionError("no exit")
            except SystemExit as e:
                assert "cargo build" in str(e.code)
    finally:
        linux.REPO = repo
        os.environ.clear()
        os.environ.update(saved)


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
    print("ok")
