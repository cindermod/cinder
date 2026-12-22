"""A failed rebuild keeps the working build (patcher/update.py record_failure).

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_update_failure.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import json, os, sys, tempfile

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import update  # noqa: E402


def _write(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f)


def _read(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def test_failure_without_a_build_writes_build_json():
    with tempfile.TemporaryDirectory() as d:
        dst = os.path.join(d, "phoenix-2.0.7")
        path = update.record_failure(dst, {"status": "failed", "errors": ["x"]})
        assert path == os.path.join(dst, "build.json") and _read(path)["status"] == "failed"
        assert not os.path.exists(update.failed_path(dst))


def test_failure_keeps_a_good_build():
    with tempfile.TemporaryDirectory() as d:
        dst = os.path.join(d, "phoenix-2.0.7")
        _write(os.path.join(dst, "build.json"), {"status": "ok", "runtime_sha256": "old"})
        path = update.record_failure(dst, {"status": "failed", "runtime_sha256": "new"})
        assert path == update.failed_path(dst) == os.path.join(dst, "build.failed.json")
        assert _read(os.path.join(dst, "build.json")) == {"status": "ok", "runtime_sha256": "old"}
        assert _read(path)["runtime_sha256"] == "new"


def test_failure_over_a_failed_build_replaces_it():
    with tempfile.TemporaryDirectory() as d:
        dst = os.path.join(d, "phoenix-2.0.7")
        _write(os.path.join(dst, "build.json"), {"status": "failed", "n": 1})
        update.record_failure(dst, {"status": "failed", "n": 2})
        assert _read(os.path.join(dst, "build.json"))["n"] == 2


def test_failure_over_an_unreadable_build_json_replaces_it():
    with tempfile.TemporaryDirectory() as d:
        dst = os.path.join(d, "phoenix-2.0.7")
        os.makedirs(dst)
        with open(os.path.join(dst, "build.json"), "w") as f:
            f.write("[not a dict")
        update.record_failure(dst, {"status": "failed"})
        assert _read(os.path.join(dst, "build.json"))["status"] == "failed"


def test_failure_record_leaves_no_temp_file():
    with tempfile.TemporaryDirectory() as d:
        dst = os.path.join(d, "phoenix-2.0.7")
        update.record_failure(dst, {"status": "failed"})
        assert sorted(os.listdir(dst)) == ["build.json"]
        update.record_failure(dst, {"status": "failed"})
        _write(os.path.join(dst, "build.json"), {"status": "ok"})
        update.record_failure(dst, {"status": "failed"})
        assert sorted(os.listdir(dst)) == ["build.failed.json", "build.json"]   # no .tmp left


def test_patcher_hash_covers_every_patcher_module_the_build_imports():
    import buildinfo
    for name in ("anchor_rules.py", "native_anchors.py", "phxpatch.py", "update.py"):
        assert name in buildinfo.PATCHER_FILES, name
        assert os.path.isfile(os.path.join(PATCHER, name)), name
    buildinfo.patcher_hash()   # every listed file exists and is read


if __name__ == "__main__":
    fails = 0
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print(f"PASS {name}")
            except Exception as e:   # noqa: BLE001
                fails += 1
                print(f"FAIL {name}: {e!r}")
    sys.exit(1 if fails else 0)
