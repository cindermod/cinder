"""macOS launcher decision logic (launcher/cinder_mac.py): which Phoenix, is a rebuild needed,
what `open` gets. Uses temporary folders and test files. Run with
`python -m pytest launcher/tests/test_cinder_mac.py`. One test needs a Mac: it compiles and signs a tiny made-up app.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import hashlib, json, os, plistlib, re, subprocess, sys, time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import cinder_mac as cm  # noqa: E402

PHASH = "p" * 64
BIN = os.path.join("Discord.app", "Contents", "MacOS", "Discord")


def write(path, data: "str | bytes" = b""):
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


class FakeClock:
    def __init__(self):
        self.t = 0.0
        self.sleeps = []

    def __call__(self):
        return self.t

    def sleep(self, s):
        self.sleeps.append(s)
        self.t += s


def test_wait_for_access_goes_on_once_allowed():
    answers = iter([False, False, True])
    clock = FakeClock()
    assert cm.wait_for_access(lambda: next(answers), sleep=clock.sleep, clock=clock) is True
    assert clock.sleeps == [2.0, 2.0]


def test_wait_for_access_stop_and_timeout():
    clock = FakeClock()
    assert cm.wait_for_access(lambda: False, stop=lambda: clock.t >= 6, sleep=clock.sleep, clock=clock) is False
    assert clock.t == 6
    clock = FakeClock()
    assert cm.wait_for_access(lambda: False, timeout=10, sleep=clock.sleep, clock=clock) is False
    assert clock.t == 10
    assert cm.wait_for_access(lambda: True, stop=lambda: True) is True   # allowed wins over stop


def test_can_read_uses_a_new_process():
    from types import SimpleNamespace
    seen = []
    def runner(cmd, **kw):
        seen.append(cmd)
        return SimpleNamespace(returncode=0 if cmd[-1] == "/ok" else 1)
    assert cm.can_read("/ok", runner) is True and cm.can_read("/no", runner) is False
    assert seen[0] == ["/bin/ls", "/ok"]
    def broken(cmd, **kw):
        raise OSError("no ls")
    assert cm.can_read("/ok", broken) is False


def test_relaunch_command():
    assert cm.relaunch_command(["--build-only"], frozen=True, exe="/A/Cinder") == ["/A/Cinder", "--build-only"]
    assert cm.relaunch_command(["-x"], frozen=False, exe="/py", script="/l.py") == ["/py", "/l.py", "-x"]


def _redirect(monkeypatch, tmp_path):
    for name in ("RESULT_PATH", "PROGRESS_PATH", "WAIT_CANCEL_PATH", "DETAIL_PATH"):
        monkeypatch.setattr(cm, name, str(tmp_path / name))
    monkeypatch.setattr(cm, "CINDER_HOME", str(tmp_path))


def test_blocked_reports_and_waits_then_starts_again(monkeypatch, tmp_path):
    _redirect(monkeypatch, tmp_path)
    monkeypatch.delenv("CINDERLAUNCH_RETRY", raising=False)
    a = cm.parse_args(["--build-only", "--source", str(tmp_path / "discord")])
    def blocked(_a):
        raise cm.Blocked("Operation not permitted")
    monkeypatch.setattr(cm, "launch_checked", blocked)
    assert cm.launch(a) == cm.BLOCKED_EXIT
    with open(cm.RESULT_PATH, encoding="utf-8") as f:
        assert f.read().startswith("blocked\t")
    # allowed on the third probe: the launcher runs again as a new process, marked as a retry
    answers = iter([False, False, True])
    monkeypatch.setattr(cm, "can_read", lambda path: next(answers))
    monkeypatch.setattr(cm.time, "sleep", lambda s: None)
    runs = []
    from types import SimpleNamespace
    monkeypatch.setattr(cm.subprocess, "run", lambda cmd, **kw: runs.append((cmd, kw["env"])) or SimpleNamespace(returncode=0))
    assert cm.wait_blocked(a, ["--build-only"]) == 0
    assert runs[0][0][-1] == "--build-only" and runs[0][1]["CINDERLAUNCH_RETRY"] == "1"
    assert not os.path.exists(cm.RESULT_PATH)   # the installer stops showing "blocked"


def test_blocked_wait_stops_when_the_installer_says_so(monkeypatch, tmp_path):
    _redirect(monkeypatch, tmp_path)
    a = cm.parse_args(["--build-only"])
    monkeypatch.setattr(cm, "can_read", lambda path: False)
    def sleep(s):   # the user closes the installer while it waits
        write(cm.WAIT_CANCEL_PATH, "")
    monkeypatch.setattr(cm.time, "sleep", sleep)
    monkeypatch.setattr(cm.subprocess, "run", lambda *x, **k: (_ for _ in ()).throw(AssertionError("relaunched")))
    write(cm.WAIT_CANCEL_PATH, "")   # an old one from a previous run is ignored
    assert cm.wait_blocked(a, ["--build-only"]) == cm.BLOCKED_EXIT


def test_main_waits_only_once(monkeypatch, tmp_path):
    if sys.platform == "win32":   # the launcher lock is fcntl
        return
    _redirect(monkeypatch, tmp_path)
    monkeypatch.setattr(cm, "setup_logging", lambda: None)
    monkeypatch.setattr(cm, "launch", lambda a: cm.BLOCKED_EXIT)
    waits = []
    monkeypatch.setattr(cm, "wait_blocked", lambda a, argv: waits.append(argv) or 0)
    monkeypatch.delenv("CINDERLAUNCH_RETRY", raising=False)
    assert cm.main(["--build-only"]) == 0 and waits == [["--build-only"]]
    monkeypatch.setenv("CINDERLAUNCH_RETRY", "1")
    assert cm.main(["--build-only"]) == cm.BLOCKED_EXIT and len(waits) == 1



def test_paused_names_one_discord_build(tmp_path):
    p = tmp_path / "paused"
    assert not cm.is_paused("phoenix-2.0.5", str(p))
    p.write_text("2.0.5\n")
    assert cm.is_paused("phoenix-2.0.5", str(p))
    assert not cm.is_paused("phoenix-2.0.6", str(p))
    # the file install.sh pause_for writes: the build, then a line for the binary (empty on macOS)
    p.write_text("2.0.5\n\n")
    assert cm.is_paused("phoenix-2.0.5", str(p))
    p.write_text("2.0.5\n1 2 3\n")
    assert cm.is_paused("phoenix-2.0.5", str(p))


def test_check_update_runs_the_saved_installer_once(tmp_path):
    script = tmp_path / "install.sh"
    calls = []

    class R:
        stdout, stderr = "", ""

    def runner(cmd, **kw):
        calls.append((cmd, kw["env"].get("CINDERLAUNCH_CHECKED")))
        return R()
    cm.check_update(str(tmp_path / "missing.sh"), runner)
    assert calls == []
    script.write_text("#")
    cm.check_update(str(script), runner)
    assert calls == [(["/bin/sh", str(script), "--check-update", "--gui"], "1")]


# ---------------------------------------------------------------- one Discord (takeover)

def test_launch_command_puts_urls_last():
    cmd = cm.launch_command("/b/Discord.app", "/b/libcinder.dylib", {}, ["--x"], ["discord://a"])
    assert cmd[-3:] == ["YES", "--x", "discord://a"]


def test_activate_command():
    assert cm.activate_command("/b/Discord.app") == ["/usr/bin/open", "-a", "/b/Discord.app"]
    assert cm.activate_command("/b/Discord.app", ["discord://a"])[-1] == "discord://a"


def test_copy_environment_adds_the_dylib():
    info = {"CFBundleIdentifier": "com.hnc.Discord", "LSEnvironment": {"MallocNanoZone": "0"}}
    new = cm.copy_environment(info, "/b/libcinder.dylib")
    assert new["LSEnvironment"] == {"MallocNanoZone": "0", "DYLD_INSERT_LIBRARIES": "/b/libcinder.dylib"}
    assert info["LSEnvironment"] == {"MallocNanoZone": "0"}   # not changed in place
    assert cm.copy_environment({}, "/x")["LSEnvironment"] == {"DYLD_INSERT_LIBRARIES": "/x"}


def test_app_of():
    assert cm.app_of("/b/phoenix-2.0.1/Discord.app/Contents/MacOS/Discord") == "/b/phoenix-2.0.1/Discord.app"
    assert cm.app_of("/b/other") is None


def test_parse_args_urls_and_takeover():
    a = cm.parse_args(["-psn_0_1", "discord://-/channels/@me", "--", "--start-minimized"])
    assert a.urls == ["discord://-/channels/@me"] and a.discord_args == ["--start-minimized"]
    assert not a.stock and a.takeover is None and not a.redirect_watch
    a = cm.parse_args(["--takeover", "on", "--app", "/x/Cinder.app"])
    assert a.takeover == "on" and a.app == "/x/Cinder.app"
    assert cm.parse_args(["--stock"]).stock and cm.parse_args(["--redirect-watch"]).redirect_watch


def test_login_item_and_redirect_keep_start_minimized():
    flag = "--start-minimized"
    host, app = "/Applications/Discord.app", "/Applications/Cinder.app"
    item = {"Label": "com.discord.launcher", "ProgramArguments": ["/usr/bin/open", "-a", host, "--args", flag]}
    rewritten = cm.takeover.login_item_rewrite(item, [host], app)
    assert rewritten is not None
    assert rewritten["ProgramArguments"] == ["/usr/bin/open", "-a", app, "--args", flag]
    url = "discord://-/channels/@me"
    for argv, urls in [(rewritten["ProgramArguments"][4:], []),
                       (cm.takeover.forward_args([flag, url, "--multi-instance"]), [url]),
                       (["-psn_0_1", flag, flag, url], [url]),
                       ([flag, "--", flag], [])]:
        a = cm.parse_args(argv)
        assert a.discord_args == [flag] and a.urls == urls
        cmd = cm.launch_command("/b/Discord.app", "/b/libcinder.dylib", {}, a.discord_args, a.urls)
        assert cmd[cmd.index("--args") + 1:] == ["-ApplePersistenceIgnoreState", "YES", flag, *urls]
    assert cm.parse_args([flag, "--", "--example"]).discord_args == [flag, "--example"]
    assert cm.parse_args(["--", "--example", flag]).discord_args == ["--example", flag]


def test_start_patched_brings_a_running_copy_forward(monkeypatch, tmp_path):
    ran = []
    monkeypatch.setattr(cm, "run", lambda cmd, **kw: ran.append(cmd) or type("R", (), {"returncode": 0})())
    build = str(tmp_path / "builds" / "phoenix-2.0.2")
    old = str(tmp_path / "builds" / "phoenix-2.0.1" / "Discord.app")
    monkeypatch.setattr(cm, "running_copy_list", lambda out: [(7, old + "/Contents/MacOS/Discord")])
    cm.start_patched(build, ["--start-minimized"])
    assert not ran                                           # the login item must not bring a running copy to the front
    cm.start_patched(build, ["--start-minimized"], ["discord://a"])
    assert ran == [["/usr/bin/open", "-a", old, "discord://a"]]
    ran.clear()
    cm.start_patched(build, ["--x"], ["discord://a"])
    assert ran == [["/usr/bin/open", "-a", old, "discord://a"]]   # no second instance, no new env

    ran.clear()
    monkeypatch.setattr(cm, "running_copy_list", lambda out: [])
    monkeypatch.setattr(cm, "SAVED_STATE", str(tmp_path / "saved"))
    cm.start_patched(build, [], ["discord://a"])
    assert ran[0][:2] == ["/usr/bin/open", "-n"] and ran[0][-1] == "discord://a"


def test_stock_start_lets_the_watcher_pass_it(monkeypatch, tmp_path):
    ran, allowed = [], []
    monkeypatch.setattr(cm, "run", lambda cmd, **kw: ran.append(cmd))
    monkeypatch.setattr(cm.takeover, "allow_stock", lambda *a: allowed.append(1))
    host = str(tmp_path / "Discord.app")
    os.makedirs(host)
    monkeypatch.setattr(cm, "STOCK_HOSTS", (host,))
    cm.start_stock(["discord://a"])
    assert allowed and ran == [["/usr/bin/open", "-a", host, "discord://a"]]


def test_paused_login_item_keeps_discord_minimized(monkeypatch, tmp_path):
    ran = []
    host = str(tmp_path / "Discord.app")
    os.makedirs(host)
    monkeypatch.setattr(cm, "STOCK_HOSTS", (host,))
    monkeypatch.setattr(cm, "run", lambda cmd, **kw: ran.append(cmd))
    monkeypatch.setattr(cm, "report_result", lambda *a: None)
    monkeypatch.setattr(cm, "find_source", lambda folder: ("phoenix-2.0.5", host))
    monkeypatch.setattr(cm, "is_paused", lambda name: True)
    monkeypatch.setattr(cm.takeover, "allow_stock", lambda: None)
    monkeypatch.setattr(cm.takeover, "option_key_held", lambda: False)

    for argv, expected in [(["--start-minimized"], ["-g", host, "--args", "--start-minimized"]),
                           (["--start-minimized", "discord://a"], ["-a", host, "discord://a"]),
                           (["--", "--example"], [host]), ([], [host])]:
        a = cm.parse_args(["--out", str(tmp_path), *argv])
        assert cm.launch_checked(a) == 0
        assert ran.pop() == ["/usr/bin/open", *expected]
    assert not ran


def test_symbol_map_progress_counts_over_both_finders(monkeypatch):
    import types
    core = types.ModuleType("mac_symbols")
    ui = types.ModuleType("mac_ui_symbols")
    ui.SYMBOLS = ["settings_sidebar", "ui_div", "paint_svg"]

    def core_map(app, progress=None):
        for i, name in enumerate(["gateway_peek", "rest_request"]):
            if progress:
                progress(i, 2, name)
        return {"symbols": {"gateway_peek": {"rva": 1, "head": "00"}}, "fields": {}}, []

    def ui_map(app, progress=None):
        for i, name in enumerate(ui.SYMBOLS):
            if progress:
                progress(i, len(ui.SYMBOLS), name)
        return {"symbols": {"ui_div": {"rva": 2, "head": "00"}}, "fields": {}}, []
    core.build_map, ui.build_map = core_map, ui_map
    monkeypatch.setitem(sys.modules, "mac_symbols", core)
    monkeypatch.setitem(sys.modules, "mac_ui_symbols", ui)
    seen = []
    m, problems = cm.build_symbol_map("Discord.app", lambda i, n, name: seen.append((i, n, name)))
    assert seen == [(0, 5, "gateway_peek"), (1, 5, "rest_request"), (2, 5, "settings_sidebar"),
                    (3, 5, "ui_div"), (4, 5, "paint_svg")]
    assert set(m["symbols"]) == {"gateway_peek", "ui_div"} and not problems
    i, n, name = seen[2]
    assert cm.progress_text.locating(name, i, n) == "Locating the settings sidebar (3 of 5)"
    # without a callback the finders are called as before
    m, _ = cm.build_symbol_map("Discord.app")
    assert set(m["symbols"]) == {"gateway_peek", "ui_div"}


def test_symbol_map_reports_each_function_found_and_missing(monkeypatch, tmp_path):
    import types
    core = types.ModuleType("mac_symbols")
    core.symbol_names = lambda: ["gateway_peek", "rest_request", "crash_reports_gate_branch_2"]
    ui = types.ModuleType("mac_ui_symbols")
    ui.SYMBOLS = ["settings_sidebar", "ui_div"]
    found_live = []

    def core_map(app, progress=None, on_found=None):
        progress(0, 2, "gateway_peek")
        on_found("gateway_peek", 0x10)
        found_live.append(len(open(path, encoding="utf-8").read().splitlines()))
        progress(1, 2, "rest_request")
        return {"symbols": {"gateway_peek": {"rva": 0x10, "head": "00"}}, "fields": {}}, ["rest_request: no unique match"]

    def ui_map(app, progress=None):
        return {"symbols": {"ui_div": {"rva": 0x20, "head": "00"}}, "fields": {}}, []
    core.build_map, ui.build_map = core_map, ui_map
    monkeypatch.setitem(sys.modules, "mac_symbols", core)
    monkeypatch.setitem(sys.modules, "mac_ui_symbols", ui)
    monkeypatch.setattr(cm, "REQUIRED", ("gateway_peek", "settings_sidebar"))
    path = str(tmp_path / "progress-detail.txt")
    report = cm.progress_text.ScanReport(path)
    report.start(cm.expected_symbol_names())
    m, problems = cm.build_symbol_map("Discord.app", report.look, on_found=report.hit)
    scan = cm.report_scan(report, m["symbols"], problems)
    assert found_live == [3], "scan, look, found: the found line is written while the scan runs"
    recs = [cm.progress_text.parse_record(l) for l in open(path, encoding="utf-8")]
    kinds = [r[0] for r in recs]
    assert kinds[0] == "scan" and recs[0][1] == "5" and kinds[-1] == "done"
    assert ["found", "gateway_peek", "0x10", "the reader for live Discord events"] in recs
    assert ["found", "ui_div", "0x20", "Discord's basic box widget"] in recs
    missing = {r[1]: r[2:] for r in recs if r[0] == "missing"}
    assert missing["rest_request"][0] == "optional" and missing["rest_request"][2] == "no unique match"
    assert missing["settings_sidebar"][0] == "required"
    assert "crash_reports_gate_branch_2" not in missing   # only some builds have it
    assert recs[-1] == ["done", "2", "4", "rest_request", "settings_sidebar"]
    assert scan["found"] == 2 and scan["at"] == {"gateway_peek": "0x10", "ui_div": "0x20"}


# ---------------------------------------------------------------- the same Discord gives the same copy

SIGN = ["/usr/bin/codesign", "--force", "--deep", "--sign", "-"]
AGAIN = ("macOS knows the copy by its hash: after this change everybody is asked again whether Discord may use its saved "
         "sign-in, for a Discord they allowed already. Change this only when it has to be.")


def tree(root):
    """{path: SHA-256 of the file} of everything in a folder."""
    return {os.path.relpath(os.path.join(d, f), root).replace(os.sep, "/"): sha(open(os.path.join(d, f), "rb").read())
            for d, _, files in os.walk(root) for f in files}


def signed_copy(monkeypatch, home, *, fmt=plistlib.FMT_XML, runtime="runtime v1", finders=PHASH, scan=None, program="bin 2.0.7"):
    """Builds Cinder's copy with made-up commands. ({file: SHA-256} of the app as codesign got it, the codesign commands)."""
    _redirect(monkeypatch, home)
    src = str(home / "discord" / "phoenix-2.0.7" / "Discord.app")
    write(os.path.join(src, "Contents", "MacOS", "Discord"), program)
    write(os.path.join(src, "Contents", "Resources", "x.txt"), "x")
    write(os.path.join(src, "Contents", "Info.plist"), plistlib.dumps(
        {"CFBundleShortVersionString": "2.0.7", "CFBundleIdentifier": "com.hnc.Discord", "Z": 1, "A": [2]}, fmt=fmt, sort_keys=False))
    out, signed = str(home / "builds"), []

    def run(cmd, **kw):
        if cmd[0] == "/usr/bin/codesign":
            signed.append((tree(cmd[-1]), cmd[:-1]))
        return type("R", (), {"returncode": 0, "stdout": "", "stderr": ""})()
    monkeypatch.setattr(cm, "run", run)
    monkeypatch.setattr(cm, "clone_tree", lambda a, b: cm.shutil.copytree(a, b) and "copy")
    monkeypatch.setattr(cm, "signed_map", lambda name, exe: (None, None, None))
    symbols = {n: {"rva": 1, "head": "00"} for n in cm.REQUIRED}
    monkeypatch.setattr(cm, "scan_symbols", lambda app: ({"symbols": symbols, "fields": {}, **(scan or {})}, [], None))
    lib = write(str(home / "new" / "libcinder.dylib"), runtime)
    assert cm.build("phoenix-2.0.7", src, out, lib, finders) == (True, "")
    assert len(signed) == 1
    build = os.path.join(out, "phoenix-2.0.7")
    assert tree(os.path.join(build, "Discord.app")) == signed[0][0], "changed after it was signed"
    assert open(os.path.join(build, "libcinder.dylib"), encoding="utf-8").read() == runtime
    return signed[0]


def test_the_same_discord_gives_the_same_copy(monkeypatch, tmp_path):
    """A repair, a new Cinder, other finders and another symbol map: codesign gets the same files and the same command."""
    monkeypatch.setattr(cm.time, "time", lambda: 1900000000)
    before = {fmt: signed_copy(monkeypatch, tmp_path / fmt.name, fmt=fmt) for fmt in (plistlib.FMT_XML, plistlib.FMT_BINARY)}
    monkeypatch.setattr(cm.time, "time", lambda: 2000000000)
    monkeypatch.setattr(cm, "BUILD_RECIPE", 99)
    changes: "list[dict]" = [{}, {"runtime": "runtime v2"}, {"finders": "q" * 64}, {"scan": {"fields": {"row_message_id": 1}}}]
    for fmt, first in before.items():
        assert first[1] == SIGN, AGAIN
        assert set(first[0]) == {"Contents/MacOS/Discord", "Contents/Resources/x.txt", "Contents/Info.plist"}, AGAIN
        for change in changes:
            assert signed_copy(monkeypatch, tmp_path / fmt.name, fmt=fmt, **change) == first, AGAIN
        # another Discord is another copy (so the comparison sees something)
        assert signed_copy(monkeypatch, tmp_path / fmt.name, fmt=fmt, program="bin 2.0.7 hotfix") != first


def test_only_the_path_in_info_plist_depends_on_the_home_folder(monkeypatch, tmp_path):
    a, b = (signed_copy(monkeypatch, tmp_path / name)[0] for name in ("alice", "bob"))
    assert [f for f in a if a[f] != b[f]] == ["Contents/Info.plist"]


def test_info_plist_is_written_as_it_always_was():
    """Byte for byte, also with the next Python."""
    info = {"CFBundleIdentifier": "com.hnc.Discord", "LSEnvironment": {"B": "1"}, "Z": [1, True, "\u00e9"], "A": {"y": 2.5, "x": b"12"}}
    for fmt, digest in ((plistlib.FMT_XML, "448b9f5ecf0af27c74da396c8de11f2cfb4c092c7825187726a2bac60a56679b"),
                        (plistlib.FMT_BINARY, "8cc62f1ba60ecd905102ea0756258deb0a26ceaee2d95e7e45b8ab19a9f863bb")):
        assert sha(plistlib.dumps(cm.copy_environment(info, "/Users/you/builds/libcinder.dylib"), fmt=fmt)) == digest, AGAIN


def test_install_sh_knows_the_permission_wait():
    """install.sh shows the wait for macOS's OK from progress.txt: same text, same time limit."""
    sh = open(os.path.join(os.path.dirname(__file__), "..", "..", "install", "install.sh"), encoding="utf-8").read()
    assert f'MAC_WAIT_TEXT="{cm.WAIT_TEXT}"' in sh
    assert f"MAC_WAIT_SECONDS={cm.WAIT_SECONDS}" in sh


def test_codesign_gives_the_same_app_the_same_hash(monkeypatch, tmp_path):
    """macOS knows Cinder's copy only by the CDHash of its signature. So build() makes and signs the same app twice, from two
    folders, and codesign signs it once more in a third one: one hash. With another Info.plist it is another hash.

    What this doesn't prove: that two versions of macOS give the same hash (an update of macOS can change how codesign hashes,
    and this only sees the one it runs on), and that it holds for the real Discord. The app here is a made-up one with one
    library in it. Nothing is started, no certificate or keychain is needed, and LaunchServices doesn't hear of the app."""
    if sys.platform != "darwin":
        import pytest
        pytest.skip("needs macOS's codesign")
    _redirect(monkeypatch, tmp_path)
    c = write(str(tmp_path / "made_up.c"), "int made_up(void) { return 7; }\nint main(void) { return made_up() - 7; }\n")
    program, library = str(tmp_path / "program"), str(tmp_path / "library")
    for more in (["-o", program], ["-dynamiclib", "-install_name", "@rpath/libmadeup.dylib", "-o", library]):
        subprocess.run(["clang", c, *more], check=True, capture_output=True, text=True)
    out, third, real_run = str(tmp_path / "builds"), str(tmp_path / "third" / "Discord.app"), cm.run

    def run(cmd, **kw):
        if cmd[0] == cm.takeover.LSREGISTER:
            return subprocess.CompletedProcess(cmd, 0, "", "")
        if cmd[0] == "/usr/bin/codesign" and not os.path.exists(third):     # the app as it is now, signed in another folder too
            cm.shutil.copytree(cmd[-1], third, symlinks=True)
            assert real_run([*cmd[:-1], third], **kw).returncode == 0
        return real_run(cmd, **kw)
    monkeypatch.setattr(cm, "run", run)
    monkeypatch.setattr(cm, "signed_map", lambda name, exe: (None, None, None))
    monkeypatch.setattr(cm, "scan_symbols", lambda app: ({"symbols": {n: {"rva": 1, "head": "00"} for n in cm.REQUIRED}, "fields": {}}, [], None))

    def hashes(app):
        """The CDHash of the app and of the library in it."""
        found = []
        for path in (app, os.path.join(app, "Contents", "Frameworks", "libmadeup.dylib")):
            said = subprocess.run(["/usr/bin/codesign", "-dvvv", path], check=True, capture_output=True, text=True).stderr
            assert "Signature=adhoc" in said and "linker-signed" not in said, "codesign didn't sign it"
            found += re.findall(r"^CDHash=([0-9a-f]{40})$", said, flags=re.M)
        assert len(found) == 2
        return found

    def built(source, **more):
        """Builds always at the same place, as a repair does: the place is part of Info.plist (copy_environment)."""
        app = str(tmp_path / source / "Discord.app")
        for name, made in (("MacOS/Discord", program), ("Frameworks/libmadeup.dylib", library)):
            with open(made, "rb") as f:
                path = write(os.path.join(app, "Contents", *name.split("/")), f.read())
            os.chmod(path, 0o755)
        write(os.path.join(app, "Contents", "Info.plist"), plistlib.dumps(
            {"CFBundleExecutable": "Discord", "CFBundleIdentifier": "com.example.made-up", "CFBundleShortVersionString": "2.0.7", **more}))
        assert cm.build("phoenix-2.0.7", app, out, library, PHASH) == (True, "")
        return hashes(os.path.join(out, "phoenix-2.0.7", "Discord.app"))

    first = built("one")
    time.sleep(1.1)     # a time in the signature would show
    assert built("two") == first, "the same app, signed again, has another hash"
    assert hashes(third) == first, "the same app has another hash in another folder"
    other = built("three", CFBundleVersion="8")
    assert other[0] != first[0], "another Info.plist, and still the same hash: this test sees nothing"
    assert other[1] == first[1], "the library in it is the same"


if __name__ == "__main__":   # without pytest
    import inspect, pathlib, tempfile
    tests = [(n, f) for n, f in sorted(globals().items()) if n.startswith("test_")
             and "monkeypatch" not in inspect.signature(f).parameters]   # those need pytest
    for n, f in tests:
        f(*([pathlib.Path(tempfile.mkdtemp())] if inspect.signature(f).parameters else []))
    print(f"{len(tests)} passed")
