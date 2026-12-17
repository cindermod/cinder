"""macOS launcher decision logic (launcher/cinder_mac.py): which Phoenix, is a rebuild needed,
what `open` gets. Only temp dirs and fake files; nothing is built or started. Runs anywhere:
`python -m pytest launcher/tests/test_cinder_mac.py`.
"""
import hashlib, json, os, plistlib, sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import cinder_mac as cm  # noqa: E402

PHASH = "p" * 64
BIN = os.path.join("Discord.app", "Contents", "MacOS", "Discord")


def write(path, data=b""):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(data if isinstance(data, bytes) else data.encode())
    return path


def sha(data):
    return hashlib.sha256(data).hexdigest()


def make_install(source, *versions, state=None):
    for v in versions:
        write(os.path.join(source, f"phoenix-{v}", BIN), f"bin {v}")
    if state:
        write(os.path.join(source, "install-state", "phoenix.toml"), f'next = "{state}"\n')


def make_standalone(path, version):
    write(os.path.join(path, "Contents", "MacOS", "Discord"), "bin")
    write(os.path.join(path, "Contents", "Info.plist"), plistlib.dumps({"CFBundleShortVersionString": version}))


def test_source_newest_and_install_state(tmp_path):
    src = str(tmp_path)
    make_install(src, "2.0.9", "2.0.101321", "2.0.10")
    assert cm.find_source(src, ())[0] == "phoenix-2.0.101321"
    make_install(src, state="2.0.10")
    name, app = cm.find_source(src, ())
    assert name == "phoenix-2.0.10" and app == os.path.join(src, "phoenix-2.0.10", "Discord.app")


def test_source_ignores_incomplete_and_host(tmp_path):
    src = str(tmp_path / "discord")
    make_install(src, "2.0.5")
    os.makedirs(os.path.join(src, "phoenix-2.0.9", "Discord.app"))   # still being installed
    write(os.path.join(src, "app-0.0.427", BIN))                      # the Electron host
    host = str(tmp_path / "Discord.app")
    make_standalone(host, "0.0.427")
    assert cm.find_source(src, (host,))[0] == "phoenix-2.0.5"


def test_source_standalone_fallback(tmp_path):
    host, phx = str(tmp_path / "host" / "Discord.app"), str(tmp_path / "phx" / "Discord.app")
    make_standalone(host, "0.0.427")
    assert cm.find_source(str(tmp_path / "none"), (host,)) == (None, None)
    make_standalone(phx, "2.0.101652")
    assert cm.find_source(str(tmp_path / "none"), (host, phx)) == ("phoenix-2.0.101652", phx)


def test_source_blocked_is_not_missing(tmp_path):
    from unittest import mock
    src = str(tmp_path)
    make_install(src, "2.0.5")
    with mock.patch.object(cm.os, "listdir", side_effect=PermissionError(1, "Operation not permitted")):
        try:
            cm.find_source(src, ())
            assert False, "expected Blocked"
        except cm.Blocked:
            pass


def _setup(tmp_path):
    src = str(tmp_path / "discord")
    make_install(src, "2.0.7")
    app = os.path.join(src, "phoenix-2.0.7", "Discord.app")
    runtime = write(str(tmp_path / "rt" / "libcinder.dylib"), "runtime v1")
    build = str(tmp_path / "builds" / "phoenix-2.0.7")
    info = {"version": "phoenix-2.0.7", "status": "ok", "source": app,
            "source_sha256": sha(b"bin 2.0.7"), "runtime_sha256": sha(b"runtime v1"), "patcher_sha256": PHASH}
    write(os.path.join(build, "build.json"), json.dumps(info))
    for f in (BIN, "libcinder.dylib", "vp-symbols.json"):
        write(os.path.join(build, f), "x")
    return app, runtime, build


def check(build, app, runtime, phash=PHASH):
    return cm.check_build(build, app, runtime=runtime, patcher_hash=phash)


def test_check_current_and_stale(tmp_path):
    app, runtime, build = _setup(tmp_path)
    assert check(build, app, runtime) is None
    assert check(build, app, runtime, phash="q" * 64) == "symbol finders changed"
    write(runtime, "runtime v2")
    assert check(build, app, runtime) == "libcinder.dylib changed"
    write(runtime, "runtime v1")
    write(os.path.join(app, "Contents", "MacOS", "Discord"), "bin 2.0.7 hotfix")
    assert check(build, app, runtime) == "official Discord binary changed"


def test_check_missing_failed_and_partial(tmp_path):
    app, runtime, build = _setup(tmp_path)
    os.remove(os.path.join(build, "vp-symbols.json"))
    assert check(build, app, runtime) == "vp-symbols.json missing from build"
    write(os.path.join(build, "build.json"), json.dumps({"status": "failed"}))
    assert "failed" in check(build, app, runtime)
    assert check(build + "x", app, runtime) == "not built yet"


def test_prune(tmp_path):
    out = str(tmp_path)
    for v in ("2.0.1", "2.0.10", "2.0.9"):
        write(os.path.join(out, f"phoenix-{v}", "build.json"), "{}")
    write(os.path.join(out, "phoenix-2.0.10.partial", "x"))
    os.makedirs(os.path.join(out, "phoenix-2.0.3"))   # not ours: kept
    got = sorted(os.path.basename(p) for p in cm.builds_to_prune(out, 2, protect=("phoenix-2.0.1",)))
    assert got == ["phoenix-2.0.10.partial", "phoenix-2.0.9"]


def test_required_symbols():
    assert cm.missing_required({n: {} for n in cm.REQUIRED}) == []
    assert cm.missing_required({"gateway_peek": {}}) == ["crash_reports_gate_branch", "gateway_parse_a", "gateway_parse_b"]


def test_launch_command_passes_only_cinder_env():
    cmd = cm.launch_command("/b/Discord.app", "/b/lib cinder.dylib",
                            {"CINDER_REST_GET_ONLY": "1", "HOME": "/h", "DYLD_FOO": "x"}, ["--x"])
    assert cmd == ["/usr/bin/open", "-n", "--env", "DYLD_INSERT_LIBRARIES=/b/lib cinder.dylib",
                   "--env", "CINDER_REST_GET_ONLY=1", "/b/Discord.app", "--args", "-ApplePersistenceIgnoreState", "YES", "--x"]
    assert "CINDER_REST_GET_ONLY=1" not in " ".join(cm.launch_command("/a", "/d", {"HOME": "/h"}))


if __name__ == "__main__":   # without pytest
    import inspect, pathlib, tempfile
    tests = [(n, f) for n, f in sorted(globals().items()) if n.startswith("test_")]
    for n, f in tests:
        f(*([pathlib.Path(tempfile.mkdtemp())] if inspect.signature(f).parameters else []))
    print(f"{len(tests)} passed")
