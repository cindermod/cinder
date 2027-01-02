"""Launcher decision logic: which Phoenix version, is a rebuild needed, what gets started.

Only temp dirs and fake files; the real patcher is never run (run_patcher is
replaced). Run with `python -m pytest launcher/tests` or, without pytest,
`python launcher/tests/test_launcher.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import ast, contextlib, gc, hashlib, inspect, io, json, os, re, sys, threading, time, unittest
from typing import Optional, Union
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import cinder  # noqa: E402
import buildinfo  # noqa: E402

PHASH = "p" * 64
cinder.updater.set_run_once = lambda name, command: None   # never the real RunOnce key


# cinder.py takes its single-instance locks (launcher, watcher, state file) with msvcrt. Off Windows
# the tests run with a stand-in that always gets the lock: what they check is what happens under it.
if sys.platform != "win32":
    import types
    sys.modules.setdefault("msvcrt", types.SimpleNamespace(LK_NBLCK=2, LK_UNLCK=0, locking=lambda fd, mode, n: None))


def windows_only(why):
    """Skips the calling test off Windows (pytest and the runner below both honour SkipTest)."""
    if sys.platform != "win32":
        raise unittest.SkipTest(f"Windows only: {why}")


def write(path, data: Union[bytes, str] = b""):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(data if isinstance(data, bytes) else data.encode())
    return path


def sha(data):
    return hashlib.sha256(data).hexdigest()


def make_install(source, *versions, state=None):
    for v in versions:
        write(os.path.join(source, f"phoenix-{v}", "Discord.exe"), f"exe {v}")
    if state:
        write(os.path.join(source, "install-state", "phoenix.toml"), f'next = "{state}"\n')


def make_build(build_dir, src_dir, runtime_dll, *, status="ok", app_access=False, phash=PHASH, **override):
    exe = open(os.path.join(src_dir, "Discord.exe"), "rb").read()
    info = {
        "version": os.path.basename(src_dir), "status": status, "runtime": True, "app_access": app_access,
        "sources": {"Discord.exe": sha(exe)}, "runtime_sha256": sha(open(runtime_dll, "rb").read()),
        "patcher_sha256": phash,
    }
    info.update(override)
    for k in [k for k, v in info.items() if v is ...]:
        del info[k]
    write(os.path.join(build_dir, "build.json"), json.dumps(info))
    for f in ("Discord.exe", "cindercore.dll", "vp-symbols.json"):
        write(os.path.join(build_dir, f), "patched")
    return info


# ---------------------------------------------------------------- pick_version

def test_pick_newest_numerically(tmp_path):
    src = str(tmp_path)
    make_install(src, "2.0.9", "2.0.101321", "2.0.10")
    assert cinder.buildinfo.pick_version(src) == "phoenix-2.0.101321"


def test_pick_ignores_incomplete_and_foreign_folders(tmp_path):
    src = str(tmp_path)
    make_install(src, "2.0.5")
    os.makedirs(os.path.join(src, "phoenix-2.0.9"))          # being installed, no Discord.exe yet
    write(os.path.join(src, "app-1.0.9273", "Discord.exe"))  # Electron client
    write(os.path.join(src, "phoenix-old", "Discord.exe"))
    write(os.path.join(src, "Discord.exe"))                   # top-level stub
    assert buildinfo.pick_version(src) == "phoenix-2.0.5"


def test_pick_prefers_install_state(tmp_path):
    src = str(tmp_path)
    make_install(src, "2.0.5", "2.0.9", state="2.0.5")       # 2.0.9 unpacked but not committed yet
    assert buildinfo.pick_version(src) == "phoenix-2.0.5"


def test_pick_install_state_pointing_nowhere_falls_back(tmp_path):
    src = str(tmp_path)
    make_install(src, "2.0.5", "2.0.9", state="2.0.42")
    assert buildinfo.pick_version(src) == "phoenix-2.0.9"


def test_pick_nothing_installed(tmp_path):
    assert buildinfo.pick_version(str(tmp_path)) is None
    assert buildinfo.pick_version(str(tmp_path / "missing")) is None


def test_a_zero_in_front_is_a_build_too(tmp_path):
    """The installer shows the same one (installer/tests/phoenix_test.cpp has the same folders)."""
    src = str(tmp_path)
    for added, picked in (("2.0.7", "2.0.7"), ("02.0.9", "02.0.9"), ("2.0.9", "2.0.9"), ("2.0.10", "2.0.10")):
        make_install(src, added)
        assert buildinfo.pick_version(src) == "phoenix-" + picked


def test_the_exe_that_the_packaging_file_names_makes_a_build(tmp_path):
    """The installer shows the same one (installer/tests/phoenix_test.cpp has the same cases)."""
    cases = {'{"runtime_executable": "Next.exe"}': "2.0.9", '{"runtime_executable": "NEXT.EXE"}': "2.0.9", '{"runtime_executable": "gone.exe"}': "2.0.7",
             '{"runtime_executable": "..\\\\phoenix-2.0.7\\\\Discord.exe"}': "2.0.7", '{"runtime_executable": "Next.dll"}': "2.0.7",
             '{"runtime_executable": 1}': "2.0.7", '{"runtime_executable": "Next.exe"': "2.0.7", "": "2.0.7"}
    if os.name != "nt":
        del cases['{"runtime_executable": "NEXT.EXE"}']   # (names of files differ there)
    src = str(tmp_path)
    make_install(src, "2.0.7")
    for name in ("Next.exe", "Next.dll"):
        write(os.path.join(src, "phoenix-2.0.9", name), "x")
    for text, picked in cases.items():
        write(os.path.join(src, "phoenix-2.0.9", "discord-packaging.json"), text)
        assert buildinfo.pick_version(src) == "phoenix-" + picked, text


# ---------------------------------------------------------------- check_build

def _setup(tmp_path):
    src = str(tmp_path / "Discord")
    make_install(src, "2.0.7")
    src_dir = os.path.join(src, "phoenix-2.0.7")
    runtime = write(str(tmp_path / "runtime" / "cindercore.dll"), "runtime v1")
    build = str(tmp_path / "builds" / "phoenix-2.0.7")
    return src_dir, runtime, build


def check(build, src_dir, runtime, app_access=False, phash=PHASH):
    return cinder.check_build(build, src_dir, runtime=runtime, app_access=app_access, patcher_hash=phash)


def test_check_current_build_ok(tmp_path):
    src_dir, runtime, build = _setup(tmp_path)
    make_build(build, src_dir, runtime)
    assert check(build, src_dir, runtime) is None


def test_check_missing(tmp_path):
    src_dir, runtime, build = _setup(tmp_path)
    assert check(build, src_dir, runtime) == "not built yet"


def test_check_failed_build_is_rebuilt(tmp_path):
    src_dir, runtime, build = _setup(tmp_path)
    make_build(build, src_dir, runtime, status="failed")
    assert "failed" in check(build, src_dir, runtime)


def test_check_corrupt_manifest(tmp_path):
    src_dir, runtime, build = _setup(tmp_path)
    make_build(build, src_dir, runtime)
    write(os.path.join(build, "build.json"), "{not json")
    assert "unreadable" in check(build, src_dir, runtime)


def test_check_official_exe_changed(tmp_path):
    src_dir, runtime, build = _setup(tmp_path)
    make_build(build, src_dir, runtime)
    write(os.path.join(src_dir, "Discord.exe"), "exe 2.0.7 hotfix")
    assert check(build, src_dir, runtime) == "official Discord.exe changed"


def test_check_runtime_changed(tmp_path):
    src_dir, runtime, build = _setup(tmp_path)
    make_build(build, src_dir, runtime)
    write(runtime, "runtime v2")
    assert check(build, src_dir, runtime) == "cindercore.dll changed"


def test_check_runtime_source_missing_keeps_build(tmp_path):
    # e.g. runtime/out not built on this checkout: the build carries its own copy
    src_dir, runtime, build = _setup(tmp_path)
    make_build(build, src_dir, runtime)
    os.remove(runtime)
    assert check(build, src_dir, runtime) is None


def test_check_patcher_changed(tmp_path):
    src_dir, runtime, build = _setup(tmp_path)
    make_build(build, src_dir, runtime)
    assert check(build, src_dir, runtime, phash="q" * 64) == "patcher changed"


def test_check_old_manifest_without_hashes(tmp_path):
    src_dir, runtime, build = _setup(tmp_path)
    make_build(build, src_dir, runtime, runtime_sha256=..., patcher_sha256=...)
    assert check(build, src_dir, runtime) == "built by an older patcher"


def test_check_app_access_build_rebuilt_by_default(tmp_path):
    src_dir, runtime, build = _setup(tmp_path)
    make_build(build, src_dir, runtime, app_access=True)
    assert "app-access" in check(build, src_dir, runtime, app_access=False)
    assert check(build, src_dir, runtime, app_access=True) is None


def test_check_app_access_requested(tmp_path):
    src_dir, runtime, build = _setup(tmp_path)
    make_build(build, src_dir, runtime)
    assert "app-access" in check(build, src_dir, runtime, app_access=True)


def test_check_build_files_missing(tmp_path):
    src_dir, runtime, build = _setup(tmp_path)
    make_build(build, src_dir, runtime)
    os.remove(os.path.join(build, "cindercore.dll"))
    assert check(build, src_dir, runtime) == "cindercore.dll missing from build"


def test_check_without_runtime(tmp_path):
    src_dir, runtime, build = _setup(tmp_path)
    make_build(build, src_dir, runtime, runtime=False)
    assert "runtime" in check(build, src_dir, runtime)


def test_check_wrong_version(tmp_path):
    src_dir, runtime, build = _setup(tmp_path)
    make_build(build, src_dir, runtime, version="phoenix-2.0.6")
    assert "2.0.6" in check(build, src_dir, runtime)


# ---------------------------------------------------------------- pruning

def test_prune_keeps_newest_two(tmp_path):
    out = str(tmp_path)
    for v in ("2.0.1", "2.0.10", "2.0.9", "2.0.2"):
        write(os.path.join(out, f"phoenix-{v}", "build.json"), "{}")
    os.makedirs(os.path.join(out, "phoenix-2.0.3"))              # not ours (no build.json): leave it
    os.makedirs(os.path.join(out, "variants"))
    write(os.path.join(out, "phoenix-2.0.10.partial", "x"))
    write(os.path.join(out, "phoenix-2.0.9.old-123", "x"))
    got = sorted(os.path.basename(p) for p in cinder.builds_to_prune(out, keep=2, protect=("phoenix-2.0.10",)))
    assert got == ["phoenix-2.0.1", "phoenix-2.0.10.partial", "phoenix-2.0.2", "phoenix-2.0.9.old-123"]


def test_prune_removes_backups_under_both_names(tmp_path):
    """update.py's swap_in names a backup .old-<time>, or .old-<time>-<n> when that is taken. Both
    are leftovers the cleanup removes, or a full copy of Discord stays behind for good."""
    out = str(tmp_path)
    write(os.path.join(out, "phoenix-2.0.9", "build.json"), "{}")
    for name in ("phoenix-2.0.9.old-1700000000", "phoenix-2.0.9.old-1700000000-1", "phoenix-2.0.9.old-1700000000-12"):
        write(os.path.join(out, name, "build.json"), "{}")
    os.makedirs(os.path.join(out, "phoenix-2.0.9.old-x"))          # not a name update.py makes: left alone
    cinder.prune(out, keep=2, protect=())
    assert sorted(os.listdir(out)) == ["phoenix-2.0.9", "phoenix-2.0.9.old-x"]


def test_a_backup_swap_in_could_not_delete_is_cleaned_up(tmp_path):
    """The real swap: .old-<time> taken, the new backup can't be deleted (a file in it held), and the
    launcher's cleanup removes it."""
    try:
        import pefile  # noqa: F401  (update.py imports the scanner)
        import update
    except ImportError as e:
        raise unittest.SkipTest(f"patcher not importable: {e}")
    out = tmp_path / "builds"
    dst = out / "phoenix-2.0.9"
    write(os.path.join(dst, "build.json"), "{}")
    os.makedirs(out / "phoenix-2.0.9.old-1700000000")               # taken by an earlier swap
    tmp = out / "phoenix-2.0.9.partial"
    write(os.path.join(tmp, "build.json"), "{}")
    real = update.shutil.rmtree
    held = lambda p, *a, **k: None if ".old-" in str(p) else real(p, *a, **k)   # the backup stays
    with mock.patch.object(update.time, "time", lambda: 1700000000.0), mock.patch.object(update.shutil, "rmtree", held):
        assert update.swap_in(str(tmp), str(dst)) == 0
    assert sorted(p.name for p in out.iterdir()) == ["phoenix-2.0.9", "phoenix-2.0.9.old-1700000000",
                                                      "phoenix-2.0.9.old-1700000000-1"]
    cinder.prune(str(out), keep=2, protect=())
    assert sorted(p.name for p in out.iterdir()) == ["phoenix-2.0.9"]


def test_prune_leaves_a_build_alone_while_a_program_runs_from_it(tmp_path):
    windows_only("it deletes files under a running program")
    out = str(tmp_path)
    old = write(os.path.join(out, "phoenix-2.0.9.old-1700000000", "build.json"), "{}")
    exe = os.path.join(os.path.dirname(old), "Helper.exe")
    cinder.shutil.copyfile(os.path.join(os.environ["SystemRoot"], "System32", "cmd.exe"), exe)
    p = cinder.subprocess.Popen([exe, "/q", "/k", "echo here"], cwd=os.environ["SystemRoot"], stdin=cinder.subprocess.PIPE,
                                stdout=cinder.subprocess.PIPE, creationflags=0x08000000)
    try:
        assert b"here" in p.stdout.readline()
        cinder.prune(out, keep=2, protect=())
        assert os.path.isfile(old)
    finally:
        p.kill()
        p.communicate()
    cinder.prune(out, keep=2, protect=())
    assert os.listdir(out) == []


def test_prune_never_removes_protected(tmp_path):
    out = str(tmp_path)
    for v in ("2.0.1", "2.0.2", "2.0.3"):
        write(os.path.join(out, f"phoenix-{v}", "build.json"), "{}")
    got = sorted(os.path.basename(p) for p in cinder.builds_to_prune(out, keep=2, protect=("phoenix-2.0.1",)))
    assert got == ["phoenix-2.0.2"]


def test_no_build_with_discords_app_in_it_is_deleted(tmp_path, capsys):
    """Somebody put it into the folder of a build with install.ps1 -Dir."""
    import pytest
    pytest.importorskip("pefile")
    import update
    out = str(tmp_path / "builds")
    for n in ("phoenix-2.0.5", "phoenix-2.0.6", "phoenix-2.0.7", "phoenix-2.0.4.partial", "phoenix-2.0.8.partial"):
        write(os.path.join(out, n, "build.json"), "{}")
    for n in ("phoenix-2.0.5/mine/.cinder-phoenix", "phoenix-2.0.7/mine/install-state/phoenix.toml", "phoenix-2.0.4.partial/phoenix-2.0.4/Discord.exe"):
        write(os.path.join(out, *n.split("/")), "x")
    cinder.prune(out, keep=0, protect=("phoenix-2.0.7", "phoenix-2.0.8.partial"))
    assert sorted(os.listdir(out)) == ["phoenix-2.0.4.partial", "phoenix-2.0.5", "phoenix-2.0.7", "phoenix-2.0.8.partial"]
    said = update.clear_partial(os.path.join(out, "phoenix-2.0.4.partial"))
    assert "Discord's app is, or may be, in" in said and "a program has" not in said   # (one reason, not two)
    assert update.swap_in(os.path.join(out, "phoenix-2.0.8.partial"), os.path.join(out, "phoenix-2.0.7")) == update.SWAP_FAILED
    assert "FAILED: a copy of Discord's app is, or may be, in" in capsys.readouterr().out
    assert sorted(os.listdir(out)) == ["phoenix-2.0.4.partial", "phoenix-2.0.5", "phoenix-2.0.7"]


def test_nothing_is_built_or_pruned_where_discord_is(tmp_path, monkeypatch):
    import update
    discord, builds = tmp_path / "Discord", tmp_path / "builds"
    for v in ("2.0.5", "2.0.6", "2.0.7"):
        (discord / f"phoenix-{v}").mkdir(parents=True)
    assert not buildinfo.overlap(str(discord), str(builds)) and not buildinfo.overlap(str(discord), str(discord) + "2")
    for a, b in ((discord, discord), (discord, tmp_path), (tmp_path, discord), (discord, discord / "x" / "..")):
        assert buildinfo.overlap(str(a), str(b))
    cinder.prune(str(discord), keep=1, protect=(), source=str(discord))
    assert update.build(source=str(discord), out=str(discord), version="2.0.7", force=True) == 1
    monkeypatch.setattr(cinder, "report_progress", lambda *a: None)
    ok, why = cinder.run_patcher(str(discord), str(tmp_path), "phoenix-2.0.7", None, False)   # (what the window shows)
    assert not ok and f"Move the folder {discord} somewhere else" in why, why
    assert len(os.listdir(discord)) == 3


def test_prune_missing_dir(tmp_path):
    assert cinder.builds_to_prune(str(tmp_path / "nope")) == []


# ---------------------------------------------------------------- launch flow

class Env:
    def __init__(self, tmp_path):
        self.config = str(tmp_path / "launcher.json")
        self.state = str(tmp_path / "launcher-state.json")
        self.source = str(tmp_path / "Discord")
        self.out = str(tmp_path / "builds")
        self.runtime = write(str(tmp_path / "cindercore.dll"), "runtime v1")
        make_install(self.source, "2.0.7")
        self.src_dir = os.path.join(self.source, "phoenix-2.0.7")
        self.build = os.path.join(self.out, "phoenix-2.0.7")
        self.stock, self.cinder = os.path.join(self.src_dir, "Discord.exe"), os.path.join(self.build, "Discord.exe")
        self.started, self.boxes, self.patcher_calls = [], [], []
        self.answer = cinder.IDYES
        self.patch_result: "tuple[bool, str]" = (True, "")
        self.patch_record = True   # a failure the patcher itself reports (build.json status failed)

    def args(self, *extra):
        with mock.patch.object(cinder, "CONFIG_PATH", self.config):
            return cinder.parse_args(["--source", self.source, "--out", self.out, "--runtime", self.runtime, *extra])

    def configure(self, **cfg):
        write(self.config, json.dumps(cfg))

    def fake_patcher(self, source, out, name, runtime, app_access, no_runtime=False):
        self.patcher_calls.append((name, app_access) if not no_runtime else (name, app_access, "gate-only"))
        ok, why = self.patch_result
        build = os.path.join(out, name)
        if ok or self.patch_record:
            make_build(build, self.src_dir, runtime, app_access=app_access, phash=buildinfo.patcher_hash(),
                       runtime=not no_runtime, status="ok" if ok else "failed", built=time.strftime("%Y-%m-%dT%H:%M:%S"),
                       errors=[] if ok else [{"patch": "symbol:gateway_peek", "error": why}])
        return ok, why

    def run(self, *extra):
        with mock.patch.object(cinder, "run_patcher", self.fake_patcher), \
             mock.patch.object(cinder, "with_progress", lambda title, text, fn, **kw: fn()), \
             mock.patch.object(cinder, "start_detached", lambda exe, args=(): self.started.append(exe)), \
             mock.patch.object(cinder, "message_box", lambda text, flags: self.boxes.append(text) or self.answer), \
             mock.patch.object(cinder, "CONFIG_PATH", self.config), \
             mock.patch.object(cinder, "STATE_PATH", self.state):
            a = self.args(*extra)
            rc = cinder.launch(a)
            cinder.show_notes(a)   # main() does this after releasing launcher.lock
            self.last = a
            return rc

    def confirm(self, rc):
        """launch()'s Discord exits with rc (None: still running after the window)."""
        rcs = list(rc) if isinstance(rc, list) else [rc]

        class Proc:
            def wait(self, timeout):
                r = rcs.pop(0) if rcs else None
                if r is None:
                    raise cinder.subprocess.TimeoutExpired("Discord.exe", timeout)
                return r
        proc, key, src, exe = self.last.started

        def start(exe, args=()):
            self.started.append(exe)
            return Proc()
        with mock.patch.object(cinder, "start_detached", start), \
             mock.patch.object(cinder, "message_box", lambda text, flags: self.boxes.append(text) or self.answer), \
             mock.patch.object(cinder, "STATE_PATH", self.state):
            return cinder.confirm_start((Proc(), key, src, exe), self.last)

    def state_now(self):
        return cinder.load_state(self.state)


def test_only_the_main_thread_asks_and_patches(tmp_path):
    """The look at the build runs in a thread of its own, so that a window can say that Discord is starting."""
    main, looks, calls, real = threading.main_thread(), [], [], cinder.check_build

    def look(*a, **k):
        looks.append(threading.current_thread())
        return real(*a, **k)

    def noted(name, fn):
        def call(*a, **k):
            calls.append((name, threading.current_thread() is main))
            return fn(*a, **k)
        return call
    for n, (what, wants) in enumerate({"a patch": {"patch"}, "a failed patch": {"patch", "question"}, "crashes": {"question"}, "without Cinder": {"stock"}}.items()):
        (tmp_path / str(n)).mkdir()
        e = Env(tmp_path / str(n))
        if what in ("crashes", "without Cinder"):
            make_build(e.build, e.src_dir, e.runtime, phash=buildinfo.patcher_hash())
        if what == "a failed patch":
            e.patch_result = (False, "boom")
        if what == "crashes":
            cinder.save_state({"crashes": {cinder.run_key(e.build): {"count": cinder.CRASH_LIMIT}}}, e.state)
        e.fake_patcher = noted("patch", e.fake_patcher)
        e.boxes = mock.Mock(append=noted("question", lambda text: None))
        looks.clear()
        calls.clear()
        with mock.patch.object(cinder, "check_build", look), mock.patch.object(cinder, "stock_now", noted("stock", lambda src, a: True)), \
             mock.patch.object(cinder, "ask_crash_fallback", noted("question", lambda *a: False)), \
             mock.patch.object(cinder, "ask_previous", noted("question", lambda *a: cinder.IDYES)), \
             mock.patch.object(cinder, "who_opens", lambda a: "stock" if what == "without Cinder" and looks else "cinder"):
            e.run()
        assert looks and looks[0] is not main, what
        assert {c[0] for c in calls} == wants and all(c[1] for c in calls), (what, calls)


def test_an_error_of_the_check_arrives_as_it_is(tmp_path):
    e, error = Env(tmp_path), PermissionError(13, "made up")
    with mock.patch.object(cinder, "check_build", side_effect=error):
        try:
            e.run()
        except PermissionError as got:
            assert got is error
        else:
            raise AssertionError("no error")
    assert not e.started and not e.boxes


def test_launch_up_to_date_starts_patched_without_patching(tmp_path):
    e = Env(tmp_path)
    make_build(e.build, e.src_dir, e.runtime, phash=buildinfo.patcher_hash())
    assert e.run() == 0
    assert e.patcher_calls == []
    assert e.started == [os.path.join(e.build, "Discord.exe")]


def test_launch_builds_then_starts(tmp_path):
    e = Env(tmp_path)
    assert e.run() == 0
    assert e.patcher_calls == [("phoenix-2.0.7", False)]
    assert e.started == [os.path.join(e.build, "Discord.exe")]
    assert e.boxes == []


def test_launch_patch_failure_never_starts_patched(tmp_path):
    e = Env(tmp_path)
    e.patch_result = (False, "[symbol:gateway_peek] FAILED: expected 1 function")
    e.answer = 7  # IDNO
    assert e.run() == 1
    assert e.started == []
    assert len(e.boxes) == 1 and "gateway_peek" in e.boxes[0] and "stock" in e.boxes[0]


def test_launch_patch_failure_can_start_stock(tmp_path):
    e = Env(tmp_path)
    e.patch_result = (False, "boom")
    e.answer = cinder.IDYES
    assert e.run() == 1
    assert e.started == [os.path.join(e.src_dir, "Discord.exe")]


def test_launch_rejects_unusable_build_after_patching(tmp_path):
    e = Env(tmp_path)

    def bad_patcher(source, out, name, runtime, app_access):
        make_build(e.build, e.src_dir, runtime, status="failed")
        return True, ""
    e.fake_patcher = bad_patcher
    e.answer = 7
    assert e.run() == 1
    assert e.started == []


def test_launch_never_enables_app_access_by_default(tmp_path):
    e = Env(tmp_path)
    make_build(e.build, e.src_dir, e.runtime, app_access=True, phash=buildinfo.patcher_hash())
    assert e.run() == 0
    assert e.patcher_calls == [("phoenix-2.0.7", False)]
    assert json.load(open(os.path.join(e.build, "build.json")))["app_access"] is False


def test_launch_app_access_only_with_flag(tmp_path):
    e = Env(tmp_path)
    assert e.run("--app-access") == 0
    assert e.patcher_calls == [("phoenix-2.0.7", True)]


def test_launch_build_only_failure_is_silent(tmp_path):
    e = Env(tmp_path)
    e.patch_result = (False, "boom")
    assert e.run("--build-only") == 2      # the patcher's own record: the self-update gives the release up
    assert e.started == [] and e.boxes == []
    (tmp_path / "2").mkdir()
    e = Env(tmp_path / "2")
    e.patch_record = False
    e.patch_result = (False, "MemoryError")
    assert e.run("--build-only") == 1      # anything else: worth another try


def test_a_launcher_during_an_install_starts_stock_and_says_so(tmp_path):
    e = Env(tmp_path)
    started, boxes = [], []
    a = e.args()
    with mock.patch.object(cinder.updater, "lock_held", lambda p: True), \
         mock.patch.object(cinder, "STATE_PATH", e.state), \
         mock.patch.object(cinder.updater, "load_state", lambda p: {"state": "applying"}), \
         mock.patch.object(cinder, "start_detached", lambda exe, args=(): started.append(exe)), \
         mock.patch.object(cinder, "message_box", lambda text, flags, timeout=None: boxes.append((text, timeout))):
        assert cinder.installing_now(a)
    assert started == [os.path.join(e.src_dir, "Discord.exe")] and "installing an update" in boxes[0][0]
    assert boxes[0][1]                                         # closes by itself: it runs from app\
    with mock.patch.object(cinder.updater, "lock_held", lambda p: False):
        assert not cinder.installing_now(a)                      # nobody installing: a normal start
    with mock.patch.object(cinder.updater, "lock_held", lambda p: True), \
         mock.patch.object(cinder.updater, "load_state", lambda p: {"state": "idle"}):
        assert not cinder.installing_now(a)                      # a lock without an install under way
    for held in (True, False):                                   # an unreadable record: the lock alone says it
        with mock.patch.object(cinder.updater, "lock_held", lambda p: held), \
             mock.patch.object(cinder.updater, "load_state", side_effect=cinder.updater.StateUnreadable(13, "held")), \
             mock.patch.object(cinder, "start_detached", lambda *x, **k: None), \
             mock.patch.object(cinder, "message_box", lambda *x, **k: None):
            assert cinder.installing_now(a) == held


def test_watch_on_a_restart_runs_only_the_update_round(tmp_path):
    src_dir, runtime, build = _setup(tmp_path)
    rounds, wakes, full = [], ["restart"], []

    def fake_idle(_, closes=None):
        if not wakes:
            raise _Stop
        return wakes.pop(0)
    a = cinder.parse_args(["--watch", "--source", os.path.dirname(src_dir), "--out", os.path.dirname(build),
                           "--runtime", runtime])
    with mock.patch.object(cinder, "CINDER_HOME", str(tmp_path / "home")), \
            mock.patch.object(cinder, "CONFIG_PATH", str(tmp_path / "launcher.json")), \
            mock.patch.object(cinder, "STATE_PATH", str(tmp_path / "launcher-state.json")), \
            mock.patch.object(cinder.buildinfo, "FROZEN", True), \
            mock.patch.object(cinder.updater, "clean_stages", lambda p: None), \
            mock.patch.object(cinder, "idle", fake_idle), \
            mock.patch.object(cinder, "update_round", lambda a, cfg, name: rounds.append(name)), \
            mock.patch.object(cinder, "watched_discord", lambda a: True), \
            mock.patch.object(cinder, "refresh_map", lambda a, name: None), \
            mock.patch.object(cinder, "check_build", lambda *x, **k: full.append(1)), \
            mock.patch.object(cinder.subprocess, "call", lambda *x, **k: 0):
        try:
            cinder.watch(a)
        except _Stop:
            pass
    assert rounds == ["phoenix-2.0.7", "phoenix-2.0.7"] and full == [1]   # a full round, then the update round only


def test_idle_wakes_for_a_request_and_for_a_staged_restart_only(tmp_path):
    home = str(tmp_path / "home")
    paths = cinder.updater.Paths(home)
    with mock.patch.object(cinder, "CINDER_HOME", home), mock.patch.object(cinder.time, "sleep", lambda s: None):
        cinder.updater.write_json(paths.state, {"state": "idle", "restart": True})
        assert cinder.idle(0.3, step=0.1) is None                # a stale restart flag does not spin
        cinder.updater.write_json(paths.state, {"state": "staged", "restart": True, "latest": "0.15.0"})
        assert cinder.idle(0.3, step=0.1) is None                # the stage is gone: no busy wake-ups
        d = paths.stage("0.15.0")
        os.makedirs(os.path.join(d, "app"))
        open(os.path.join(d, "app", "Cinder.exe"), "w").close()
        stage = os.path.join(d, "staged.json")
        offer = {"version": "0.15.0", "build": "0.15.0"}
        cinder.updater.write_json(stage, offer)
        assert cinder.idle(0.3, step=0.1) is None                # predates verification
        cinder.updater.write_json(stage, dict(offer, trust="retired key"))
        assert cinder.idle(0.3, step=0.1) is None                # verified under a different key
        offer["trust"] = cinder.updater.RELEASE_KEY
        cinder.updater.write_json(stage, dict(offer, build="0.15.0+old"))
        assert cinder.idle(0.3, step=0.1) is None                # another build
        cinder.updater.write_json(stage, offer)
        assert cinder.idle(10, step=0.1) == "restart"
        cinder.updater.write_json(paths.request, {"action": "check"})
        assert cinder.idle(10, step=0.1) == "request"
        with mock.patch.object(cinder.updater, "load_state", side_effect=cinder.updater.StateUnreadable(13, "held")):
            assert cinder.idle(0.3, step=0.1) is None            # a round could do nothing now: the request waits
        assert os.path.exists(paths.request)


def test_launch_no_install(tmp_path):
    e = Env(tmp_path)
    e.source = str(tmp_path / "empty")
    assert e.run() == 1
    assert e.started == [] and len(e.boxes) == 1


def test_launch_prunes_old_builds(tmp_path):
    e = Env(tmp_path)
    for v in ("2.0.5", "2.0.6"):
        write(os.path.join(e.out, f"phoenix-{v}", "build.json"), "{}")
    assert e.run() == 0
    assert sorted(os.listdir(e.out)) == ["phoenix-2.0.6", "phoenix-2.0.7"]


def test_discord_args_pass_through(tmp_path):
    a = cinder.parse_args(["--build-only", "--", "--url", "discord://x"])
    assert a.build_only and a.discord_args == ["--url", "discord://x"] and a.app_access is False


def test_shortcut_never_has_app_access(tmp_path):
    windows_only("the Start Menu shortcut starts pythonw.exe")
    target, args, workdir = cinder.shortcut_spec()
    assert "--app-access" not in args and args.endswith('cinder.py"')
    assert target.lower().endswith(("pythonw.exe", "python.exe"))


# ---------------------------------------------------------------- when Cinder cannot run a build

def test_failed_build_is_not_patched_again_on_every_start(tmp_path):
    e = Env(tmp_path)
    e.patch_result = (False, "[symbol:gateway_peek] FAILED")
    e.answer = 7  # IDNO
    assert e.run() == 1 and e.run() == 1
    assert e.patcher_calls == [("phoenix-2.0.7", False)]      # the second start did not scan again
    assert len(e.boxes) == 2 and "gateway_peek" in e.boxes[1] and e.started == []


def test_links_of_other_starts_wait_for_a_discord_that_is_open(tmp_path):
    """A start that failed has nobody to give them to: they stay for the one that waits for its turn."""
    e = Env(tmp_path)
    links, sent, exe = [["discord://-/channels/1/2"], ["discord://-/channels/3/4"]], [], None
    write(e.state, json.dumps({"links": [[time.time(), x] for x in links]}))
    with mock.patch.object(cinder, "STATE_PATH", e.state), mock.patch.object(cinder, "discord_exe", lambda a: exe), \
            mock.patch.object(cinder, "start_detached", lambda exe, args=(): sent.append((exe, list(args)))):
        cinder.pass_on_links(e.args())
        assert sent == [] and [x for _, x in e.state_now()["links"]] == links
        exe = "Discord.exe"
        cinder.pass_on_links(e.args())
        cinder.pass_on_links(e.args())
    assert sent == [(exe, x) for x in links] and "links" not in e.state_now()    # each once


def test_a_second_start_checks_again_after_waiting_for_discord(tmp_path):
    """The first launch can fail or switch copies before the next click gets open.lock."""
    e = Env(tmp_path)
    for now in (None, e.stock, e.cinder):
        for args in ([], ["discord://-/channels/1/2"]):
            write(e.state, "{}")
            a, sent = e.args(), []
            a.discord_args = args
            seen = [e.stock]

            @contextlib.contextmanager
            def opening():
                seen.append(now)
                yield True

            with mock.patch.object(cinder, "STATE_PATH", e.state), \
                    mock.patch.object(cinder, "being_opened", return_value=False), \
                    mock.patch.object(cinder, "load_config", return_value={}), \
                    mock.patch.object(cinder, "pick_build", return_value=None), \
                    mock.patch.object(cinder, "opening", opening), \
                    mock.patch.object(cinder, "discord_exe", lambda a: seen.pop(0)), \
                    mock.patch.object(cinder, "start_detached", lambda exe, args=(): sent.append((exe, list(args)))):
                assert not cinder.wait_for_turn(a, lambda: False)
            assert not seen and sent == ([(now, args)] if now else [])
            assert [x for _, x in e.state_now().get("links", [])] == ([args] if args and not now else [])


def test_a_link_for_a_discord_that_crashed_meanwhile_is_kept(tmp_path):
    """send_links waits for a Discord that was only just opened. Gone by then: no second one, and the link stays."""
    e = Env(tmp_path)
    link = ["discord://-/channels/1/2"]
    for left in (None, "Discord.exe"):
        write(e.state, json.dumps({"opened_at": time.time()}))
        seen, started = ["Discord.exe", left], []
        with mock.patch.object(cinder, "STATE_PATH", e.state), mock.patch.object(cinder, "discord_exe", lambda a: seen.pop(0)), \
                mock.patch.object(cinder.time, "sleep"), \
                mock.patch.object(cinder, "start_detached", lambda exe, args=(): started.append(list(args))):
            cinder.send_links(e.args(), [link, []])
        assert started == ([link] if left else []) and not seen
        assert [x for _, x in e.state_now().get("links", [])] == ([] if left else [link])


def test_links_of_other_starts_reach_a_discord_that_opens_late(tmp_path):
    """After the Yes in the error box, and after a crash at the start that ended with another Discord."""
    for why in ("error", "crash"):
        os.mkdir(tmp_path / why)
        e = Env(tmp_path / why)
        stock, running, sent = os.path.join(e.src_dir, "Discord.exe"), [], []
        proc = mock.Mock(pid=4)
        proc.wait.side_effect = cinder.subprocess.TimeoutExpired("Discord.exe", 1)
        e.configure(source=e.source, pin="phoenix-2.0.7")
        write(e.state, json.dumps({"links": [[time.time(), ["discord://-/channels/1/2"]]]}))

        def start(exe, args=()):
            (sent if running else running).append((exe, list(args)))
            return proc

        def launch(a):
            if why == "error":
                raise RuntimeError("fixture error")
            a.started = (None, "key", e.src_dir, "Cinder's Discord.exe")     # it crashes
            return 0
        with mock.patch.object(cinder, "use_channel"), mock.patch.object(cinder, "setup_logging"), \
                mock.patch.object(cinder, "CINDER_HOME", str(tmp_path / why)), mock.patch.object(cinder, "CONFIG_PATH", e.config), \
                mock.patch.object(cinder, "STATE_PATH", e.state), mock.patch.object(cinder, "READY_SECS", 0), \
                mock.patch.object(cinder, "installing_now", return_value=False), mock.patch.object(cinder, "discord_procs", return_value={}), \
                mock.patch.object(cinder, "discord_exe", lambda a: running[0][0] if running else None), \
                mock.patch.object(cinder, "message_box", return_value=cinder.IDYES), mock.patch.object(cinder, "refresh_map"), \
                mock.patch.object(cinder, "launch", launch), mock.patch.object(cinder, "start_detached", start), \
                mock.patch.object(cinder, "confirm_start", lambda started, a: cinder.open_discord(a, stock)):
            assert cinder.main(["--source", e.source]) == (1 if why == "error" else 0), why
        assert running == [(stock, [])] and sent == [(stock, ["discord://-/channels/1/2"])], why
        assert "links" not in e.state_now(), why


def test_failure_without_a_patcher_record_is_retried(tmp_path):
    e = Env(tmp_path)
    e.patch_result = (False, "MemoryError: ")                  # or files in use, missing deps...
    e.patch_record = False
    e.answer = cinder.IDYES
    e.run()
    assert e.started == [os.path.join(e.src_dir, "Discord.exe")] and "next start" in e.boxes[0]
    e.patch_result = (True, "")
    assert e.run() == 0
    assert len(e.patcher_calls) == 2 and e.started[-1] == os.path.join(e.build, "Discord.exe")


def test_retry_patches_a_remembered_failure_again(tmp_path):
    e = Env(tmp_path)
    e.patch_result = (False, "boom")
    e.answer = cinder.IDYES
    e.run()
    e.patch_result = (True, "")
    assert e.run("--retry") == 0
    assert len(e.patcher_calls) == 2 and e.state_now()["failed"] == {}


def test_failed_build_is_patched_again_when_the_runtime_changes(tmp_path):
    e = Env(tmp_path)
    e.patch_result = (False, "boom")
    e.answer = 7
    e.run()
    write(e.runtime, "runtime v2")
    e.patch_result = (True, "")
    assert e.run() == 0
    assert len(e.patcher_calls) == 2 and e.started == [os.path.join(e.build, "Discord.exe")]
    assert e.state_now()["failed"] == {}


def test_failed_build_with_force_is_patched_again(tmp_path):
    e = Env(tmp_path)
    e.patch_result = (False, "boom")
    e.answer = 7
    e.run()
    e.run("--force")
    assert len(e.patcher_calls) == 2


def test_failed_build_after_yes_starts_stock_without_asking_again(tmp_path):
    e = Env(tmp_path)
    e.patch_result = (False, "boom")
    e.answer = cinder.IDYES
    e.run()
    e.run()
    e.run()
    stock = os.path.join(e.src_dir, "Discord.exe")
    assert e.started == [stock] * 3 and len(e.patcher_calls) == 1
    # the question once, then one short note that Discord started without Cinder (once a session)
    assert len(e.boxes) == 2 and "without Cinder" in e.boxes[1] and "try again" in e.boxes[1]
    assert all("No Access" in box and box.count("discord.com/app") == 1 for box in e.boxes)


def test_build_only_failure_is_remembered_for_the_next_start(tmp_path):
    e = Env(tmp_path)
    e.patch_result = (False, "boom")
    assert e.run("--build-only") == 2      # the watcher's child
    e.answer = 7
    e.run()
    assert len(e.patcher_calls) == 1 and len(e.boxes) == 1


# ---------------------------------------------------------------- the previous build (#312)

IDNO, IDCANCEL = 7, 2


def _updated(tmp_path, where=None, **build):
    """Cinder's runtime changed, Discord didn't, and the new build fails: the patcher leaves the build made
    before alone and writes build.failed.json next to it. where: that build is only in this backup."""
    e = Env(tmp_path)
    make_build(where and os.path.join(e.out, where) or e.build, e.src_dir, e.runtime, phash="old", **build)
    write(e.runtime, "runtime v2")
    e.patch_result = (False, "[symbol:gateway_peek] FAILED")

    def patcher(source, out, name, runtime, app_access, no_runtime=False):
        e.patcher_calls.append(name)
        if e.patch_result[0]:
            make_build(e.build, e.src_dir, runtime, phash=buildinfo.patcher_hash())
        elif e.patch_record:
            info = {"version": name, "status": "failed", "runtime": True, "app_access": app_access, "built": str(len(e.patcher_calls)),
                    "sources": {"Discord.exe": sha(b"exe 2.0.7")}, "runtime_sha256": sha(open(runtime, "rb").read()),
                    "patcher_sha256": buildinfo.patcher_hash(), "errors": [{"patch": "symbol:gateway_peek", "error": "not found"}]}
            good = os.path.isfile(buildinfo.runtime_in(e.build))
            write(os.path.join(e.build, "build.failed.json" if good else "build.json"), json.dumps(info))
        return e.patch_result
    e.fake_patcher = patcher
    return e


def test_the_previous_build_is_offered_and_the_choice_is_kept(tmp_path):
    e = _updated(tmp_path)
    assert e.run() == 1
    assert e.started == [e.cinder] and len(e.boxes) == 1 and "used before" in e.boxes[0]
    assert e.last.started and e.last.previous                     # watched like every start with Cinder
    e.run()
    e.run()
    assert e.started == [e.cinder] * 3 and len(e.boxes) == 1 and len(e.patcher_calls) == 1
    write(e.runtime, "runtime v3")                                # Cinder updates again: tried and asked again
    e.run()
    assert len(e.boxes) == 2 and len(e.patcher_calls) == 2
    e.patch_result = (True, "")
    e.run("--retry")
    assert e.state_now()["failed"] == {} and e.started[-1] == e.cinder and not e.last.previous


def test_a_previous_build_whose_runtime_has_its_old_name_is_whole(tmp_path):
    e = _updated(tmp_path)
    os.rename(os.path.join(e.build, "cindercore.dll"), os.path.join(e.build, buildinfo.OLD_RUNTIME_DLL))
    e.run()
    assert e.started == [e.cinder] and "used before" in e.boxes[0]


def test_no_to_the_previous_build_is_discord_without_cinder_and_cancel_is_nothing(tmp_path):
    e = _updated(tmp_path)
    e.answer = IDCANCEL
    e.run()
    assert e.started == [] and e.state_now()["failed"] == {}
    e.answer = IDNO
    e.run()
    e.run()
    assert e.started == [e.stock] * 2 and "used before" in e.boxes[1]
    assert len(e.boxes) == 3 and "started without Cinder" in e.boxes[2]    # not asked again, a note once
    assert all("No Access" in box and box.count("discord.com/app") == 1 for box in e.boxes)


def test_a_failure_without_a_record_offers_the_previous_build_each_time(tmp_path):
    e = _updated(tmp_path)
    e.patch_result, e.patch_record = (False, "OSError: [Errno 28] No space left on device"), False
    with mock.patch("tempfile.mkstemp", side_effect=OSError(28, "No space left on device")):    # nor for the state file
        e.run()
        e.run()
    assert e.started == [e.cinder] * 2 and len(e.boxes) == 2 and len(e.patcher_calls) == 2
    assert "No space left" in e.boxes[0] and "next start" in e.boxes[0]


def test_the_previous_build_is_not_offered_when_it_is_no_good(tmp_path):
    def other_discord(e):
        write(e.stock, "exe 2.0.7, repaired")

    def other_module(e):
        write(os.path.join(e.src_dir, "discord_media_core.dll"), "new")

    def no_runtime(e):
        os.remove(os.path.join(e.build, "cindercore.dll"))

    def access(e):
        e.configure(app_access=True)

    def broken_record(e):
        write(os.path.join(e.build, "build.json"), "{")

    def odd_record(e):
        write(os.path.join(e.build, "build.json"), json.dumps({"status": "ok", "version": "phoenix-2.0.7", "runtime": True, "sources": [1]}))

    def crashed(e):
        write(e.state, json.dumps({"crashes": {cinder.run_key(e.build): {"count": 2}}}))
    for i, spoil in enumerate((other_discord, other_module, no_runtime, access, broken_record, odd_record, crashed)):
        e = _updated(tmp_path / str(i), sources={"Discord.exe": sha(b"exe 2.0.7"), "discord_media_core.dll": sha(b"media")})
        write(os.path.join(e.src_dir, "discord_media_core.dll"), "media")
        assert cinder.previous_build(e.build, e.src_dir, app_access=False) == e.build
        spoil(e)
        e.patch_record = False
        e.run()
        assert e.started == [e.stock] and "used before" not in e.boxes[0], spoil.__name__   # Yes: without Cinder


def test_the_previous_build_in_a_backup_gets_its_name_back(tmp_path):
    """The swap failed, and so did putting the old build back: it is only in phoenix-<ver>.old-<time>."""
    e = _updated(tmp_path, where="phoenix-2.0.7.old-1700000000-2")
    broken = os.path.join(e.out, "phoenix-2.0.7.old-1700000009")      # newer, but its clean-up had begun
    make_build(broken, e.src_dir, e.runtime)
    os.remove(os.path.join(broken, "Discord.exe"))
    e.run()
    assert e.started == [e.cinder] and open(e.cinder).read() == "patched"
    assert sorted(os.listdir(e.out)) == ["phoenix-2.0.7", "phoenix-2.0.7.old-1700000009"]
    e.run()                                                             # the failure's record moved along
    assert e.started == [e.cinder] * 2 and len(e.patcher_calls) == 1 and len(e.boxes) == 1
    cinder.prune(e.out, keep=2, protect=())
    assert os.listdir(e.out) == ["phoenix-2.0.7"]


def test_a_backup_takes_the_place_of_nothing_but_a_failed_record(tmp_path):
    e = _updated(tmp_path, where="phoenix-2.0.7.old-1700000000")
    write(os.path.join(e.build, "somebody's file"), "x")
    e.run()
    assert e.started == [e.stock] and os.path.isfile(os.path.join(e.build, "somebody's file"))


def test_the_record_of_a_failed_build_stays_when_the_backup_cannot_move(tmp_path):
    e = _updated(tmp_path, where="phoenix-2.0.7.old-1700000000")
    backup, record = os.path.join(e.out, "phoenix-2.0.7.old-1700000000"), os.path.join(e.build, "build.json")
    text = json.dumps({"status": "failed"})
    for name in ("rename", "rmdir"):        # a scanner has the backup open, or the folder of the record
        write(record, text)
        with mock.patch.object(cinder.os, name, side_effect=PermissionError(13, "in use")), mock.patch.object(cinder.time, "sleep"):
            try:
                cinder.put_back(backup, e.build)
                raise AssertionError(f"{name}: no error")
            except PermissionError:
                pass
        assert os.listdir(e.build) == ["build.json"] and open(record).read() == text, name
        assert os.path.isfile(os.path.join(backup, "Discord.exe"))


def test_a_backup_that_crashed_is_not_offered_again(tmp_path):
    """Its crashes were counted under the name it had, and no folder has that name now."""
    e = _updated(tmp_path, where="phoenix-2.0.7.old-1700000000")
    e.patch_record = False
    backup = os.path.join(e.out, "phoenix-2.0.7.old-1700000000")
    key = "|".join((cinder.run_key(e.build).split("|", 1)[0], cinder.run_key(backup).split("|", 1)[1]))
    gone = cinder.run_key(os.path.join(e.out, "phoenix-2.0.6"))
    write(e.state, json.dumps({"crashes": {key: {"count": 2}, gone: {"count": 2}}}))
    assert not os.path.exists(e.build)
    e.run()
    assert e.started == [e.stock] and "used before" not in e.boxes[0]
    assert list(e.state_now()["crashes"]) == [key]         # a build without a backup is forgotten, as before


def test_a_backup_that_loses_files_of_discord_is_not_whole(tmp_path):
    e = _updated(tmp_path, where="phoenix-2.0.7.old-1700000000")
    write(os.path.join(e.src_dir, "modules", "voice.node"), "x")
    e.run()
    assert e.started == [e.stock]


def test_the_previous_build_says_nothing_about_the_new_cinder(tmp_path):
    e = _updated(tmp_path)
    e.run()
    with mock.patch.object(cinder.buildinfo, "FROZEN", True), mock.patch.object(cinder, "retry_shortcut") as entry, \
            mock.patch.object(cinder.updater, "confirmed") as confirmed:
        assert e.confirm(None) is None
    assert not confirmed.called and not entry.called       # app.prev and "Cinder (try again)" stay


def test_a_previous_build_that_crashes_is_not_offered_any_more(tmp_path):
    e = _updated(tmp_path)
    for _ in range(2):
        e.run()
        e.confirm(0xC0000005)
    assert e.started[-1] == e.stock
    e.run()
    assert e.started[-1] == e.stock and "used before" not in e.boxes[-1]


def test_a_new_build_the_check_rejects_is_not_the_previous_one(tmp_path):
    e = _updated(tmp_path)

    def patcher(source, out, name, runtime, app_access, no_runtime=False):
        make_build(e.build, e.src_dir, runtime, phash="another")
        return True, ""
    e.fake_patcher = patcher
    e.run()
    assert e.started == [e.stock] and "used before" not in e.boxes[0]


def _built(e):
    make_build(e.build, e.src_dir, e.runtime, phash=buildinfo.patcher_hash())


def test_crash_exit_codes():
    for rc in (0xC0000005, -1073741819, 0xC0000409, 0x80000003, 3, 101):
        assert cinder.is_crash_exit(rc), rc
    for rc in (0, 1, 2, None, 0xFFFFFFFF, -1, 0xC000013A):
        assert not cinder.is_crash_exit(rc), rc


def test_one_crash_at_start_only_counts(tmp_path):
    e = Env(tmp_path)
    _built(e)
    e.run()
    assert e.confirm(0xC0000005) == 0xC0000005
    assert e.boxes == [] and len(e.started) == 1
    assert [c["count"] for c in e.state_now()["crashes"].values()] == [1]
    e.run()
    assert e.started[-1] == os.path.join(e.build, "Discord.exe")   # still with Cinder


def test_two_crashes_at_start_fall_back_to_stock_and_stay_there(tmp_path):
    e = Env(tmp_path)
    _built(e)
    stock = os.path.join(e.src_dir, "Discord.exe")
    for _ in range(2):
        e.run()
        e.confirm([0xC0000409] + [None, 0xC0000409] * 3)    # (the first three of each are only opened again; None: open after SETTLE_SECS)
    assert len(e.boxes) == 2 and e.boxes[0].startswith(cinder.STAYS_CLOSED) and "closed 2 times" in e.boxes[1]     # (the first only says so)
    assert e.started[-1] == stock                                 # started right away
    assert e.state_now().get("stock_started")
    e.run()
    e.run()
    assert e.started[-1] == stock and e.last.started is None      # no question again
    assert len(e.boxes) == 3 and "without Cinder" in e.boxes[2]   # a note, once this session
    assert all("No Access" in box and box.count("discord.com/app") == 1 for box in e.boxes[1:])
    e.run("--retry")
    assert e.started[-1] == os.path.join(e.build, "Discord.exe") and e.state_now()["crashes"] == {}


def _counts(e):
    return [c["count"] for c in e.state_now()["crashes"].values()]


def test_discord_that_closes_right_after_its_start_is_opened_again(tmp_path):
    e = Env(tmp_path)
    _built(e)
    exe = os.path.join(e.build, "Discord.exe")
    e.run()
    with mock.patch.object(cinder.log, "warning") as said:
        assert e.confirm([0xC0000409, None]) is None
    assert e.started == [exe] * 2 and e.boxes == [] and _counts(e) == []
    assert any("opening it again" in str(c) for c in said.call_args_list)
    e.run()
    assert e.confirm([-1073740791, None, 0xC0000409, None, 0xC0000409, None]) is None    # the third one again works
    assert e.started == [exe] * 6 and e.boxes == [] and _counts(e) == []
    e.run()
    assert e.confirm([0xC0000409] + [None, 0xC0000409] * 3 + [None]) == 0xC0000409      # the fourth time counts, and nothing opens it then
    assert e.started == [exe] * 10 and len(e.boxes) == 1 and _counts(e) == [1]


def test_a_discord_that_stays_closed_is_said_once(tmp_path):
    e = Env(tmp_path)
    _built(e)
    exe, each_time = os.path.join(e.build, "Discord.exe"), [0xC0000409] + [None, 0xC0000409] * 3
    e.answer = 0
    e.run()
    with mock.patch.object(cinder.log, "warning") as said:
        assert e.confirm(each_time + [None]) == 0xC0000409
    assert e.started == [exe] * 4 and _counts(e) == [1]      # nothing opens it a fourth time
    assert len(e.boxes) == 1 and e.boxes[0].startswith(cinder.STAYS_CLOSED)
    assert any("stays closed" in str(c) for c in said.call_args_list)
    e.run()     # the next click ends like that too: only the question, as before
    e.answer = cinder.IDYES
    e.confirm(each_time)
    assert len(e.boxes) == 2 and "Start Discord without Cinder?" in e.boxes[1] and cinder.STAYS_CLOSED not in e.boxes[1]


def test_nothing_is_said_after_another_end_or_when_discord_is_open(tmp_path):
    for i, (last, there) in enumerate(((0xC0000005, 0), (101, 0), (0, 0), (0xFFFFFFFF, 0), (0xC0000409, 1))):
        os.mkdir(tmp_path / str(i))
        e = Env(tmp_path / str(i))
        _built(e)
        e.run()
        # (there: another click has opened one of this build after the last that closed)
        listed = lambda a, e=e, there=there: {7: os.path.join(e.build, "Discord.exe")} if there and len(e.started) == 4 else {}
        with mock.patch.object(cinder, "discord_procs", listed), mock.patch.object(cinder, "GONE_SECS", 0.3):
            assert e.confirm([0xC0000409] + [None, 0xC0000409] * 2 + [None, last]) == last
        assert e.boxes == [] and len(e.started) == 4, last
    e = Env(tmp_path)
    _built(e)
    e.run()
    e.confirm(0xC0000005)       # the first crash, never opened again
    assert e.boxes == [] and len(e.started) == 1


def test_the_last_one_that_closed_or_the_regular_discord_does_not_hide_the_words(tmp_path):
    e = Env(tmp_path)
    _built(e)
    e.run()
    looks = []

    def listed(a):      # after the last start: the one that closed stays listed for some looks, the regular Discord for good
        if len(e.started) < 4:
            return {}
        looks.append(1)
        return {5: e.stock, **({7: e.cinder} if len(looks) < 5 else {})}
    with mock.patch.object(cinder, "discord_procs", listed):
        e.confirm([0xC0000409] + [None, 0xC0000409] * 3)
    assert len(e.boxes) == 1 and e.boxes[0].startswith(cinder.STAYS_CLOSED) and len(looks) >= 5


def test_opening_it_again_leaves_the_count_as_it_is(tmp_path):
    e = Env(tmp_path)
    _built(e)
    e.run()
    e.confirm(0xC0000005)
    e.run()
    e.confirm([0xC0000409, None, 0xC000013A])      # opened again, and that one was ended from outside
    assert _counts(e) == [1] and e.boxes == []


def test_only_that_way_of_closing_opens_discord_again(tmp_path):
    for i, (rc, late, counts) in enumerate(((0xC0000005, 0, [1]), (101, 0, [1]), (0xC0000409, 91, [1]), (0xC0000005, 33, [1]),
                                            (0, 0, []), (1, 0, []), (0xFFFFFFFF, 0, []))):      # (0: closed by the user)
        os.mkdir(tmp_path / str(i))
        e = Env(tmp_path / str(i))
        _built(e)
        e.run()
        e.last.began -= late
        assert e.confirm([rc, None]) == rc
        assert len(e.started) == 1 and _counts(e) == counts, rc


def test_a_slow_first_start_that_closes_is_opened_again_too(tmp_path):
    assert cinder.AGAIN_SECS <= cinder.CONFIRM_SECS     # (confirm_start doesn't look any longer)
    for late in (22, 33):
        os.mkdir(tmp_path / str(late))
        e = Env(tmp_path / str(late))
        _built(e)
        e.run()
        e.last.began -= late
        assert e.confirm([0xC0000409, None]) is None
        assert e.started == [os.path.join(e.build, "Discord.exe")] * 2 and e.boxes == [] and _counts(e) == [], late


def test_no_second_discord_while_another_of_the_same_build_is_open(tmp_path):
    e = Env(tmp_path)
    _built(e)
    e.run()
    with mock.patch.object(cinder, "discord_procs", lambda a: {7: os.path.join(e.build, "Discord.exe")}), \
            mock.patch.object(cinder, "GONE_SECS", 0.3):
        e.confirm([0xC0000409, None])
    assert len(e.started) == 1 and _counts(e) == [1]


def test_the_discord_that_closed_may_be_listed_for_a_moment(tmp_path):
    e = Env(tmp_path)
    _built(e)
    e.run()
    exe, looks = os.path.join(e.build, "Discord.exe"), []

    def listed(a):
        looks.append(1)
        return {7: exe} if len(looks) < 3 else {}
    with mock.patch.object(cinder, "discord_procs", listed):
        assert e.confirm([0xC0000409, None]) is None
    assert e.started == [exe] * 2 and _counts(e) == [] and len(looks) >= 3


def test_the_discord_opened_again_gets_the_link(tmp_path):
    e = Env(tmp_path)
    _built(e)
    e.run()
    e.last.discord_args, seen = ["discord://-/channels/1/2"], []
    real = cinder._open_discord

    def opening(a, exe, *more):
        seen.append((a.link_sent, list(a.discord_args), exe))
        return real(a, exe, *more)
    with mock.patch.object(cinder, "_open_discord", opening):
        e.confirm([0xC0000409, None])
    assert seen == [(False, ["discord://-/channels/1/2"], os.path.join(e.build, "Discord.exe"))]


RECENT = json.dumps({"recent": ["mine.ts", "other.js"], "running": ""})


class Noted:
    """A Discord with two plugins of the user's that started a moment ago. closes(): it ends like that, and each start writes
    the note again, as the runtime does. seen: the note that each start found."""
    def __init__(self, tmp_path, note=RECENT, procs=None):
        self.note, self.e, self.procs, self.seen = note, Env(tmp_path), procs or {}, []
        self.path = str(tmp_path / "Cinder" / "user-plugins-running.json")
        os.mkdir(tmp_path / "Cinder")
        self.local = str(tmp_path)
        _built(self.e)
        self.e.run()
        self.put()

    def put(self):
        write(self.path, self.note)
        os.utime(self.path, (self.e.last.asked_at + 1,) * 2)    # (a file's time is coarser than the clock)

    def read(self):
        if not os.path.exists(self.path):
            return None
        with open(self.path, encoding="utf-8") as f:
            return f.read()

    def closes(self, rcs, **also):
        def start(a, exe, *more):
            got = opened(a, exe, *more)
            self.seen.append(self.read())
            self.put()
            return got
        opened = cinder._open_discord
        with mock.patch.object(cinder, "LOCAL", self.local), mock.patch.dict(os.environ), \
                mock.patch.object(cinder.updater, "process_paths", also.get("paths", lambda strict=False: self.procs)), \
                mock.patch.object(cinder, "_open_discord", start):
            os.environ.pop("CINDER_DATA_DIR", None)
            os.environ.update(also.get("env", {}))
            self.e.confirm(rcs)
        return self.seen


def test_an_end_that_is_not_counted_blames_no_plugin(tmp_path):
    n = Noted(tmp_path)
    assert n.closes([0xC0000409, None]) == [None]
    assert len(n.e.started) == 2 and _counts(n.e) == []


def test_after_the_last_try_the_plugins_are_suspects_again(tmp_path):
    n = Noted(tmp_path)
    assert n.closes([0xC0000409] + [None, 0xC0000409] * 3) == [None] * 3
    assert n.read() == RECENT and _counts(n.e) == [1] and len(n.e.started) == 4     # the next start finds it


def test_any_other_note_stays_when_discord_is_opened_again(tmp_path):
    for i, note in enumerate((json.dumps({"recent": ["mine.ts"], "running": "mine.ts"}), json.dumps({"recent": [], "running": ""}),
                              json.dumps({"recent": ["mine.ts"]}), json.dumps({"recent": "mine.ts", "running": ""}), "[]", "{", "")):
        os.mkdir(tmp_path / str(i))
        n = Noted(tmp_path / str(i), note)
        assert n.closes([0xC0000409, None]) == [note], note
        assert len(n.e.started) == 2, note


def test_the_note_stays_after_any_other_end(tmp_path):
    for i, (rc, late) in enumerate(((0xC0000005, 0), (0xC0000409, 91), (101, 0), (0, 0))):
        os.mkdir(tmp_path / str(i))
        n = Noted(tmp_path / str(i))
        n.e.last.began -= late
        assert n.closes([rc, None]) == [] and n.read() == RECENT, rc


def test_a_note_from_before_this_start_stays(tmp_path):
    n = Noted(tmp_path)
    os.utime(n.path, (n.e.last.asked_at - 5,) * 2)
    assert n.closes([0xC0000409, None]) == [RECENT]


def test_a_note_is_from_this_start_while_windows_still_holds_it(tmp_path):
    n = Noted(tmp_path)
    n.e.last.began += 60        # (the call came back only after the plugins had started)
    assert n.closes([0xC0000409, None]) == [None]


def test_the_note_of_another_open_discord_stays(tmp_path):
    ptb = str(tmp_path / "ptb" / "DiscordPTB.exe")
    os.mkdir(tmp_path / "ptb")
    n = Noted(tmp_path, procs={7: ptb})
    write(str(tmp_path / "ptb" / "cindercore.dll"), "")
    assert n.closes([0xC0000409, None]) == [RECENT]
    os.remove(tmp_path / "ptb" / "cindercore.dll")      # one without Cinder writes none
    n.e.run()
    n.put()
    assert n.closes([0xC0000409, None])[1:] == [None]


def test_a_note_that_cannot_be_looked_at_or_removed_does_not_stop_discord(tmp_path):
    def fails(*a, **k):
        raise PermissionError("in use")
    for i, broken in enumerate(("remove", "list", "folder")):
        os.mkdir(tmp_path / str(i))
        n = Noted(tmp_path / str(i))
        if broken == "folder":
            os.remove(n.path)
            os.mkdir(n.path)
            n.read, n.put = lambda p=n.path: os.path.isdir(p), lambda: None
            assert n.closes([0xC0000409, None]) == [True]
        elif broken == "remove":
            with mock.patch.object(cinder.os, "remove", fails), mock.patch.object(cinder.log, "warning") as said:
                assert n.closes([0xC0000409, None]) == [RECENT]
            assert any("stays" in str(c) for c in said.call_args_list)
        else:
            assert n.closes([0xC0000409, None], paths=fails) == [RECENT]
        assert len(n.e.started) == 2 and _counts(n.e) == [], broken


def test_the_note_is_looked_for_where_the_settings_are(tmp_path):
    n = Noted(tmp_path)
    own = str(tmp_path / "own")
    os.mkdir(own)
    write(os.path.join(own, "user-plugins-running.json"), RECENT)
    os.utime(os.path.join(own, "user-plugins-running.json"), (n.e.last.asked_at + 1,) * 2)
    assert n.closes([0xC0000409, None], env={"CINDER_DATA_DIR": own}) == [RECENT]
    assert not os.path.exists(os.path.join(own, "user-plugins-running.json"))


def test_crash_fallback_no_tries_cinder_again(tmp_path):
    e = Env(tmp_path)
    _built(e)
    e.answer = 7
    e.run()
    e.confirm(0xC0000005)
    e.run()
    assert e.confirm([0xC0000005, None]) is None   # No: Cinder again at once, and this time it lasts
    cinder_exe = os.path.join(e.build, "Discord.exe")
    assert e.started == [cinder_exe] * 3 and len(e.boxes) == 1
    assert e.state_now()["crashes"] == {}


def test_only_clearing_an_existing_crash_count_writes_the_state(tmp_path):
    path = str(tmp_path / "launcher-state.json")
    with mock.patch.object(cinder, "STATE_PATH", path), mock.patch.object(cinder, "save_state", wraps=cinder.save_state) as save:
        assert not cinder.clear_crash_count("current")
        save.assert_not_called()
        write(path, json.dumps({"crashes": {"other": {"count": 2}, "current": {"count": 1}}}))
        assert cinder.clear_crash_count("current")
        assert cinder.load_state()["crashes"] == {"other": {"count": 2}}
        assert not cinder.clear_crash_count("current")
        save.assert_called_once()


def test_a_good_start_clears_the_crash_count(tmp_path):
    e = Env(tmp_path)
    _built(e)
    e.run()
    e.confirm(0xC0000005)
    e.run()
    assert e.confirm(None) is None
    assert e.state_now()["crashes"] == {}


def test_an_ordinary_exit_is_not_a_crash_and_ends_the_run(tmp_path):
    e = Env(tmp_path)
    _built(e)
    e.run()
    e.confirm(0xC0000005)
    for rc in (0xFFFFFFFF, 0xC000013A):      # killed, Ctrl+C: not crashes, and not good runs either
        e.run()
        e.confirm(rc)
        assert [c["count"] for c in e.state_now()["crashes"].values()] == [1]
    e.run()
    e.confirm(0)                              # handed over / closed normally: the run of crashes ends
    assert e.state_now()["crashes"] == {} and e.boxes == []


def test_a_broken_state_file_never_stops_discord(tmp_path):
    e = Env(tmp_path)
    _built(e)
    for junk in ("[1, 2", '{"failed": 3, "crashes": {"x": 5, "y": {"count": "two"}}}', '"text"'):
        write(e.state, junk)
        assert e.run() == 0 and e.started[-1] == os.path.join(e.build, "Discord.exe")


def test_a_malformed_told_entry_is_dropped_or_coerced(tmp_path):
    p = str(tmp_path / "s.json")
    for told, want in (({"session": 5, "at": "soon"}, {"session": "5", "at": 0.0}), ("text", None), ({"at": "12.5"}, {"session": "", "at": 12.5})):
        write(p, json.dumps({"told": told}))
        assert cinder.load_state(p).get("told") == want


def test_start_stock_message_waits_for_the_lock(tmp_path):
    e = Env(tmp_path)
    e.patch_result = (False, "boom")
    e.answer = cinder.IDYES
    e.run()
    shown = []
    with mock.patch.object(cinder, "run_patcher", e.fake_patcher), \
         mock.patch.object(cinder, "start_detached", lambda exe, args=(): None), \
         mock.patch.object(cinder, "message_box", lambda text, flags: shown.append(text) or e.answer), \
         mock.patch.object(cinder, "CONFIG_PATH", e.config), mock.patch.object(cinder, "STATE_PATH", e.state):
        a = e.args()
        cinder.launch(a)
        assert shown == [] and "without Cinder" in a.notes[0]    # queued, not shown under the lock
        cinder.show_notes(a)
    assert "without Cinder" in shown[0]


def test_programs_dir_is_the_start_menu():
    windows_only("the Start Menu folder comes from SHGetKnownFolderPath")
    d = cinder.programs_dir()
    assert os.path.isabs(d) and d.lower().endswith("programs")


def test_state_of_builds_that_are_gone_is_dropped(tmp_path):
    e = Env(tmp_path)
    _built(e)
    write(e.state, json.dumps({"failed": {str(tmp_path / "builds" / "phoenix-2.0.1"): {"key": "k"}},
                               "crashes": {str(tmp_path / "gone") + "|a|b|c": {"count": 5}}}))
    e.run()
    st = e.state_now()
    assert st["failed"] == {} and st["crashes"] == {}


def test_launcher_error_offers_discord_without_cinder(tmp_path):
    e = Env(tmp_path)
    boxes, started = [], []
    with mock.patch.object(cinder, "CONFIG_PATH", e.config), mock.patch.object(cinder, "STATE_PATH", e.state), \
            mock.patch.object(cinder, "CINDER_HOME", str(tmp_path / "home")), \
            mock.patch.object(cinder, "use_channel"), \
            mock.patch.object(cinder, "setup_logging", lambda: None), \
            mock.patch.object(cinder, "launch", lambda a: 1 / 0), \
            mock.patch.object(cinder, "message_box", lambda text, flags: boxes.append(text) or cinder.IDYES), \
            mock.patch.object(cinder, "start_detached", lambda exe, args=(): started.append(exe)):
        assert cinder.main(["--source", e.source, "--out", e.out, "--runtime", e.runtime]) == 1
    assert "without Cinder" in boxes[0] and started == [os.path.join(e.src_dir, "Discord.exe")]
    assert "launcher.log" in boxes[0]


def test_a_yes_that_opens_no_discord_is_said(tmp_path):
    for why in ("denied", "none there"):
        os.mkdir(tmp_path / why)
        e = Env(tmp_path / why)
        boxes, source = [], e.source if why == "denied" else str(tmp_path / "nothing")
        with mock.patch.object(cinder, "CONFIG_PATH", e.config), mock.patch.object(cinder, "STATE_PATH", e.state), \
                mock.patch.object(cinder, "CINDER_HOME", str(tmp_path / "home")), mock.patch.object(cinder, "use_channel"), \
                mock.patch.object(cinder, "setup_logging", lambda: None), mock.patch.object(cinder, "launch", lambda a: 1 / 0), \
                mock.patch.object(cinder, "discord_exe", return_value=None), mock.patch.object(cinder, "installing_now", return_value=False), \
                mock.patch.object(cinder, "message_box", lambda text, flags: boxes.append(text) or cinder.IDYES), \
                mock.patch.object(cinder, "start_detached", side_effect=PermissionError("denied")):
            assert cinder.main(["--source", source, "--out", e.out, "--runtime", e.runtime]) == 1
        assert len(boxes) == 2 and boxes[1].startswith("Discord could not be started."), boxes
        assert ("denied" if why == "denied" else source) in boxes[1]


def _launch_without_log(e):
    """The launcher lock still works when just the log is unavailable."""
    home = os.path.dirname(e.state)
    args = ["discord://test", "--channel", "ptb"]
    with mock.patch.object(cinder, "use_channel"), mock.patch.object(cinder, "CONFIG_PATH", e.config), \
            mock.patch.object(cinder, "CINDER_HOME", home), mock.patch.object(cinder, "STATE_PATH", e.state), \
            mock.patch.object(cinder, "setup_logging", side_effect=PermissionError("log in use")), \
            mock.patch.object(cinder, "single_instance", wraps=cinder.single_instance) as lock, \
            mock.patch.object(cinder, "installing_now", return_value=False), \
            mock.patch.object(cinder, "run_patcher", e.fake_patcher), \
            mock.patch.object(cinder, "with_progress", lambda title, text, fn, **kw: fn()), \
            mock.patch.object(cinder, "retry_shortcut"), mock.patch.object(cinder, "refresh_map"), \
            mock.patch.object(cinder, "message_box", lambda text, flags: e.boxes.append(text) or e.answer), \
            mock.patch.object(cinder, "CONFIRM_SECS", 0), \
            mock.patch.object(cinder, "start_detached", return_value=None) as start:
        rc = cinder.main(["--source", e.source, "--out", e.out, "--runtime", e.runtime, "--", *args])
        assert os.path.join(home, "launcher.lock") in [c.args[0] for c in lock.call_args_list]
        if start.called:
            e.started.append(start.call_args.args[0])
            start.assert_called_once_with(e.started[-1], args)
        assert all("launcher.log" not in box and "Details:" not in box for box in e.boxes)
        return rc


def test_log_failure_alone_still_launches_cinder(tmp_path):
    e = Env(tmp_path)
    _built(e)
    assert _launch_without_log(e) == 0
    assert e.started == [os.path.join(e.build, "Discord.exe")]
    assert not e.patcher_calls and not e.boxes and not e.state_now().get("stock_started")


def test_a_log_that_is_really_refused_is_named_nowhere(tmp_path):
    """setup_logging as it is: something else is in the log's place, which it says and doesn't raise."""
    import io
    for args, rc, told in ((["--source", str(tmp_path / "none")], 1, 1), (["--stock"], 0, 0)):
        e = Env(tmp_path)
        home, before, starts = os.path.dirname(e.state), list(cinder.log.handlers), []
        path = os.path.join(home, "launcher.log")
        write(path, "my own letter\n")
        try:
            with mock.patch.object(cinder, "use_channel"), mock.patch.object(cinder, "CONFIG_PATH", e.config), \
                    mock.patch.object(cinder, "CINDER_HOME", home), mock.patch.object(cinder, "STATE_PATH", e.state), \
                    mock.patch.object(cinder, "LOG_PATH", path), mock.patch.object(cinder, "LOCAL", home), \
                    mock.patch.object(cinder, "installing_now", return_value=False), \
                    mock.patch.object(cinder, "CONFIRM_SECS", 0), mock.patch.object(cinder, "launch", wraps=cinder.launch) as launch, \
                    mock.patch.object(cinder, "message_box", lambda text, flags: e.boxes.append(text) or 7), \
                    mock.patch.object(cinder, "start_detached", lambda exe, args=(): starts.append(exe)), \
                    contextlib.redirect_stderr(io.StringIO()) as said:
                assert cinder.main(["--source", e.source, "--out", e.out, "--runtime", e.runtime, *args]) == rc
        finally:
            for h in [h for h in cinder.log.handlers if h not in before]:
                cinder.log.removeHandler(h)
                h.close()
        assert launch.call_args.args[0].log_details == "" and "launcher.log isn't written" in said.getvalue()
        assert len(e.boxes) == told and all("Details:" not in box for box in e.boxes)
        assert starts == ([] if told else [os.path.join(e.src_dir, "Discord.exe")])
        with open(path) as f:
            assert f.read() == "my own letter\n"


def test_log_failure_keeps_the_real_launch_error_and_offers_stock(tmp_path):
    e = Env(tmp_path)
    e.patch_result = (False, "fixture failed")
    assert _launch_without_log(e) == 1
    assert len(e.boxes) == 1 and "fixture failed" in e.boxes[0] and "stock" in e.boxes[0]
    assert e.started == [os.path.join(e.src_dir, "Discord.exe")]


def test_log_failure_omits_log_from_unexpected_errors(tmp_path):
    for started in (False, True):
        e = Env(tmp_path)

        def fail(a):
            a.started = started
            raise RuntimeError("fixture error")

        with mock.patch.object(cinder, "launch", fail):
            assert _launch_without_log(e) == 1
        assert len(e.boxes) == 1 and "fixture error" in e.boxes[0]
        if started:
            assert not e.started and "Start Discord" not in e.boxes[0]
        else:
            assert e.started == [os.path.join(e.src_dir, "Discord.exe")]


def test_log_failure_omits_log_from_crash_prompt_and_followup_note(tmp_path):
    e = Env(tmp_path)
    _built(e)
    write(e.state, json.dumps({"crashes": {cinder.run_key(e.build): {"count": cinder.CRASH_LIMIT}}}))
    assert _launch_without_log(e) == 0
    assert _launch_without_log(e) == 0
    assert len(e.boxes) == 2 and "closed" in e.boxes[0] and "without Cinder" in e.boxes[1]
    assert e.started == [os.path.join(e.src_dir, "Discord.exe")] * 2


def _storage_failure(e, failure, *args, start_error=None, runs=(None,)):
    """Run main with an inaccessible log or lock and a read-only fallback to the pinned build. runs: the Discord that is
    open each time somebody looks (the last one from then on). Returns (exit code, whether Discord was started)."""
    proc = mock.Mock(pid=4)
    proc.wait.side_effect = cinder.subprocess.TimeoutExpired("Discord.exe", 1)      # (it goes on running)
    seen = list(runs)
    make_install(e.source, "2.0.8")
    e.configure(source=e.source, pin="phoenix-2.0.7")
    log_error = OSError(28, "disk full") if failure in ("log", "both") else None
    with mock.patch.object(cinder, "use_channel"), mock.patch.object(cinder, "CONFIG_PATH", e.config), \
            mock.patch.object(cinder, "setup_logging", side_effect=log_error), \
            mock.patch.object(cinder, "single_instance") as lock, \
            mock.patch.object(cinder, "STATE_PATH", e.state), mock.patch.object(cinder, "discord_procs", return_value={}), \
            mock.patch.object(cinder, "discord_exe", lambda a: seen.pop(0) if len(seen) > 1 else seen[0]), \
            mock.patch.object(cinder, "save_state", side_effect=lambda *a: None), mock.patch.object(cinder, "launch") as launch, \
            mock.patch.object(cinder, "installing_now", return_value=False), \
            mock.patch.object(cinder, "message_box", lambda text, flags: e.boxes.append(text) or e.answer), \
            mock.patch.object(cinder, "start_detached", side_effect=start_error, return_value=proc) as start:
        lock.return_value.__enter__.side_effect = PermissionError("read only")
        rc = cinder.main([*args, "--", "discord://test", "--channel", "ptb"])
        launch.assert_not_called()
        asked = [os.path.basename(c.args[0]) for c in lock.call_args_list]
        assert ("launcher.lock" in asked) == (failure != "log")
        assert not start.called or "open.lock" in asked        # one start of Discord at a time, where that can be had
        if start.called:
            start.assert_called_once_with(os.path.join(e.src_dir, "Discord.exe"), ["discord://test", "--channel", "ptb"])
        assert all("launcher.log" not in box and "Details:" not in box for box in e.boxes)
        return rc, start.called


def test_stock_needs_no_writable_log_lock_or_state(tmp_path):
    for failure in ("log", "lock"):
        e = Env(tmp_path)
        assert _storage_failure(e, failure, "--stock") == (0, True)
        assert e.boxes == []


def test_launch_offers_stock_when_lock_is_unwritable_with_or_without_logging(tmp_path):
    for failure in ("both", "lock"):
        for answer in (cinder.IDYES, 7):
            e = Env(tmp_path)
            e.answer = answer
            assert _storage_failure(e, failure) == (1, answer == cinder.IDYES)
            assert len(e.boxes) == 1
            assert os.path.join(cinder.CINDER_HOME, "launcher.lock") in e.boxes[0]
            assert "read only" in e.boxes[0] and "settings and plugins" in e.boxes[0]
            assert "open Cinder again" in e.boxes[0] and "without Cinder this time?" in e.boxes[0]
            assert "discord.com/app" in e.boxes[0]


def test_a_storage_failure_opens_no_second_discord(tmp_path):
    """Another start opened Discord while this one asked: only the link goes there."""
    for failure in ("both", "lock"):
        e = Env(tmp_path)
        e.answer = cinder.IDYES
        there = os.path.join(e.src_dir, "Discord.exe")
        with mock.patch.object(cinder, "open_discord", wraps=cinder.open_discord) as opened, \
                mock.patch.object(cinder, "send_links") as sent:
            assert _storage_failure(e, failure, runs=(None, there)) == (1, False)
            assert opened.call_count == sent.call_count == 1 and len(e.boxes) == 1
            assert sent.call_args.args[1] == [["discord://test", "--channel", "ptb"]]


def test_locked_log_keeps_watcher_and_builds_running_without_prompts(tmp_path):
    e = Env(tmp_path)
    for mode, routine in [("--watch", "watch"), ("--build-only", "launch")]:
        with mock.patch.object(cinder, "use_channel"), mock.patch.object(cinder, "CONFIG_PATH", e.config), \
                mock.patch.object(cinder, "setup_logging", side_effect=PermissionError("log in use")), \
                mock.patch.object(cinder, "single_instance") as lock, \
                mock.patch.object(cinder, "message_box") as prompt, \
                mock.patch.object(cinder, routine, return_value=0) as run:
            def complete(a):
                a.started = None
                return 0
            run.side_effect = complete
            assert cinder.main([mode]) == 0
            run.assert_called_once()
            assert run.call_args.args[0].log_details == ""
            if mode == "--build-only":
                lock.assert_called_once()
            prompt.assert_not_called()


def _applier(tmp_path, apply, wait):
    """The copy that installs an update (--apply-update --restart) while launcher.log is locked. It
    runs in a thread and looks like a process to the watcher. Returns (it, what it starts, questions)."""
    e, starts, boxes = Env(tmp_path), [], []
    home = tmp_path / "Cinder"
    os.makedirs(home / "app", exist_ok=True)

    class Applier(threading.Thread):
        rc = None

        def run(self):
            self.rc = cinder.main(["--apply-update", "1.2.3", "--restart", "--wait-pid", "77"])

        def poll(self):
            return None if self.is_alive() else self.rc
    patches = [mock.patch.object(cinder, "use_channel"), mock.patch.object(cinder, "CONFIG_PATH", e.config),
               mock.patch.object(cinder, "CINDER_HOME", str(home)),
               mock.patch.object(cinder, "setup_logging", side_effect=PermissionError("log in use")),
               mock.patch.object(cinder, "message_box", lambda text, flags: boxes.append(text) or cinder.IDYES),
               # (a real window would come up for a moment, and in a thread it hangs on a Mac)
               mock.patch.object(cinder, "with_progress", lambda title, text, fn, **kw: fn()),
               mock.patch.object(cinder, "start_detached", lambda exe, args=(): starts.append((os.path.basename(exe), list(args)))),
               mock.patch.object(cinder.updater, "wait_pid", wait), mock.patch.object(cinder.updater, "_apply", apply)]
    return Applier(daemon=True), starts, boxes, patches


def test_a_locked_log_leaves_the_restart_after_an_update_to_the_applier(tmp_path):
    """The watcher only leaves when the applier is still there a moment later; the applier waits for
    that. So it must neither ask nor end early, or both of them start Discord."""
    for name, apply, rc in (("in", lambda *a: (0, False), 0),
                            ("fails", mock.Mock(side_effect=RuntimeError("fixture error")), 1)):
        os.mkdir(tmp_path / name)
        watcher_left = threading.Event()
        applier, starts, boxes, patches = _applier(tmp_path / name, apply, lambda pid: watcher_left.wait(20))
        with contextlib.ExitStack() as held:
            for p in patches:
                held.enter_context(p)
            applier.start()
            assert cinder.updater.handed_off(applier, 1) and not starts     # the watcher goes, and starts nothing
            watcher_left.set()
            applier.join(20)
        assert applier.rc == rc and not boxes, (name, boxes)
        assert starts == [("Cinder.exe", ["--watch"]), ("Cinder.exe", [])], name       # one start, by the applier


def test_storage_failure_is_silent_for_background_launches(tmp_path):
    e = Env(tmp_path)
    assert _storage_failure(e, "log", "--install-shortcut") == (1, False)
    assert not e.boxes
    e = Env(tmp_path)
    assert _storage_failure(e, "lock", "--build-only") == (1, False)
    assert not e.boxes


def test_storage_failure_reports_if_discord_cannot_start(tmp_path):
    e = Env(tmp_path)
    assert _storage_failure(e, "log", "--stock", start_error=PermissionError("denied")) == (1, True)
    assert len(e.boxes) == 1 and "could not start Discord" in e.boxes[0]
    e = Env(tmp_path)
    missing = str(tmp_path / "missing")
    assert _storage_failure(e, "log", "--stock", "--source", missing) == (1, False)
    assert len(e.boxes) == 1 and missing in e.boxes[0]


def test_crash_count_starts_over_for_a_new_runtime(tmp_path):
    e = Env(tmp_path)
    _built(e)
    for _ in range(2):
        e.run()
        e.confirm(0xC0000005)
    write(e.runtime, "runtime v2")             # a Cinder update: rebuilt, so a new key
    e.run()
    assert e.started[-1] == os.path.join(e.build, "Discord.exe") and len(e.patcher_calls) == 1


def test_stock_started_by_cinder_is_noted_and_cleared(tmp_path):
    e = Env(tmp_path)
    e.configure(paused="2.0.7")
    e.run()
    assert e.state_now().get("stock_started")
    e.configure()
    _built(e)
    e.run()
    assert "stock_started" not in e.state_now()


def test_the_waiting_window_speaks_of_another_window_only_when_there_is_one(tmp_path):
    e = Env(tmp_path)
    for n in (0, 1):
        said = []
        with mock.patch.object(cinder, "STATE_PATH", e.state), mock.patch.object(cinder, "show_window", lambda title: n), \
             mock.patch.object(cinder, "discord_procs", lambda a: {}), \
             mock.patch.object(cinder, "wait_window", lambda text, button, look: said.append(text) or "closed"):
            assert cinder.wait_here(e.args(), e.src_dir, lambda: False) == "closed"
        assert "already getting Discord ready" in said[0] and ("Another Cinder window" in said[0]) == bool(n)


def test_a_stock_start_that_fails_leaves_no_marker(tmp_path):
    for before in (None, {"at": "x", "pid": 4711}):     # nor does it take away what an earlier one left
        d = tmp_path / ("marked" if before else "none")
        os.mkdir(d)
        e = Env(d)
        a, tries = e.args("--stock"), []

        def denied(exe, args=()):
            tries.append(exe)
            raise PermissionError(13, "Access is denied", exe)
        with mock.patch.object(cinder, "STATE_PATH", e.state), mock.patch.object(cinder, "start_detached", denied):
            if before:
                cinder.update_state(lambda st: st.__setitem__("stock_started", before))
            try:
                cinder.launch(a)
                raise AssertionError("not told")
            except PermissionError:
                pass
        assert tries == [os.path.join(e.src_dir, "Discord.exe")] and e.state_now().get("stock_started") == before


def test_no_to_an_old_crash_question_leaves_the_other_launchers_marker(tmp_path):
    """While the question is open, another launcher opens stock Discord; then the answer is No."""
    e = Env(tmp_path)
    _built(e)
    e.run()
    e.confirm(0xC0000005)
    with mock.patch.object(cinder, "STATE_PATH", e.state):     # crashed twice, and that start ended before it asked
        cinder.update_state(lambda st: [c.__setitem__("count", 2) for c in st["crashes"].values()])
    n, running, marker = len(e.started), {}, {"at": "x", "pid": 4711}

    def asked(*a):
        running[4711] = os.path.join(e.src_dir, "Discord.exe")
        cinder.update_state(lambda st: st.__setitem__("stock_started", marker))
        return False
    with mock.patch.object(cinder, "ask_crash_fallback", asked), mock.patch.object(cinder, "discord_procs", lambda a: dict(running)):
        e.run()
    assert running and len(e.started) == n and e.state_now().get("stock_started") == marker


def test_the_stock_marker_goes_only_when_its_discord_is_gone(tmp_path):
    for now, stays in (("stock", True), ("build", False), ("gone", False)):    # what runs as its pid when Cinder opens one
        os.mkdir(tmp_path / now)
        e = Env(tmp_path / now)
        _built(e)
        with open(e.state, "w") as f:
            json.dump({"stock_started": {"at": "x", "pid": 4711, "born": 1}}, f)
        exe = {"stock": os.path.join(e.src_dir, "Discord.exe"), "build": os.path.join(e.build, "Discord.exe")}.get(now)
        with mock.patch.object(cinder, "discord_procs", lambda a: {4711: exe} if exe and e.started else {}), \
             mock.patch.object(cinder.updater, "process_born", lambda pid: 1):
            e.run()
        assert len(e.started) == 1 and ("stock_started" in e.state_now()) == stays, now


def test_links_are_taken_back_only_from_the_stock_discord_cinder_started(tmp_path):
    """stock_started names one process. Another stock Discord is the user's own and keeps discord://.
    (What reassert_url_handler does with the folder it gets has a test of its own.)"""
    good = {"at": "x", "pid": 4711, "born": 1}
    for name, mark, running, born, took, left in (
            ("runs", good, [4711], 1, True, True),
            ("runs beside another", good, [4711, 5], 1, True, True),
            ("ended", good, [], 1, True, False),                  # once more, or stock would keep it for good
            ("another later", good, [5], 1, False, False),
            ("its id again", good, [4711], 2, False, False),
            ("start time unknown now", good, [4711], None, False, False),
            ("start time never known", {"at": "x", "pid": 4711, "born": None}, [4711], None, False, False),
            ("no start time", {"at": "x", "pid": 4711}, [4711], None, False, False),
            ("a list for an id", {"at": "x", "pid": [4711], "born": 1}, [4711], 1, False, False),
            ("a text for an id", {"at": "x", "pid": "4711", "born": 1}, [4711], 1, False, False),
            ("an older Cinder's", "2026-12-22T11:49:39Z", [4711], 1, False, False),
            ("a list", [4711], [4711], 1, False, False)):
        d = tmp_path / name
        os.mkdir(d)
        e = Env(d)
        with open(e.state, "w") as f:
            json.dump({"stock_started": mark}, f)
        exe, a, asked = os.path.join(e.src_dir, "Discord.exe"), e.args(), []
        with mock.patch.object(cinder, "STATE_PATH", e.state), mock.patch.object(cinder, "discord_procs", lambda a: dict.fromkeys(running, exe)), \
             mock.patch.object(cinder.updater, "process_born", lambda pid: born), \
             mock.patch.object(cinder, "reassert_url_handler", lambda cfg, stock_dirs=(): asked.append(list(stock_dirs))):
            cinder.take_links_back(a, {})
            assert asked == [[e.source] if took else []], (name, asked)
            assert ("stock_started" in cinder.load_state()) == left, name
            if not left:        # later the user starts Discord without Cinder
                cinder.take_links_back(a, {})
                assert asked[1:] == [[]], name


def test_a_process_is_named_by_its_id_and_start_time(tmp_path):
    windows_only("process times")
    born = cinder.updater.process_born(os.getpid())
    assert born and born == cinder.updater.process_born(os.getpid())
    assert cinder.updater.process_born(0) is None and cinder.updater.process_born(None) is None


# ---------------------------------------------------------------- watch mode

class _Stop(Exception):
    pass


def _watch(tmp_path, rcs, rounds, cfg=None, bad: Union[OSError, set, list] = OSError("no network in a test"), passes=0):
    """Runs watch() for `rounds` looks at the folder; each child (a build, a check) exits with the next of rcs,
    or with what it returns when that is a function. rcs can also be one function, called with each command. bad: the versions the release's list calls bad.
    passes: seconds between two looks, while the PC's clock runs backwards."""
    src_dir, runtime, build = _setup(tmp_path)
    calls, left, passed = [], [rounds], [1000]

    def fake_call(cmd, **kw):
        calls.append(cmd)
        if callable(rcs):
            return rcs(cmd)
        rc = rcs[len(calls) - 1]
        return rc(config) if callable(rc) else rc

    def fake_list(*a):
        if isinstance(bad, Exception):
            raise type(bad)(*bad.args)     # a new one: a kept traceback would keep the watcher's lock too
        return bad

    def fake_sleep(_, closes=None):
        left[0] -= 1
        passed[0] += passes
        if left[0] <= 0:
            raise _Stop

    config = str(tmp_path / "launcher.json")
    if cfg is not None:
        write(config, json.dumps(cfg))
    with mock.patch.object(cinder, "CONFIG_PATH", config):
        a = cinder.parse_args(["--watch", "--source", os.path.dirname(src_dir), "--out", os.path.dirname(build),
                               "--runtime", runtime])
    with mock.patch.object(cinder, "CINDER_HOME", str(tmp_path / "home")), \
            mock.patch.object(cinder, "CONFIG_PATH", config), \
            mock.patch.object(cinder, "STATE_PATH", str(tmp_path / "launcher-state.json")), \
            mock.patch.object(cinder.subprocess, "call", fake_call), \
            mock.patch.object(cinder.updater, "known_bad", fake_list), \
            mock.patch.object(cinder, "idle", fake_sleep), \
            mock.patch.object(cinder.time, "monotonic", (lambda: passed[0]) if passes else time.monotonic), \
            mock.patch.object(cinder.time, "time", (lambda: 10**9 - passed[0]) if passes else time.time):
        try:
            cinder.watch(a)
        except _Stop:
            pass
    # A real watcher lets go of its lock when its process ends. Here a look at a folder that isn't there (running_from) leaves a
    # circle of references that in Python 3.12 holds watch()'s frame, and the lock with it, until the next collection.
    gc.collect()
    return calls


def test_watch_builds_a_new_discord_build_in_a_child(tmp_path):
    calls = _watch(tmp_path, [0], 1)
    assert len(calls) == 1 and "--build-only" in calls[0]


def test_watch_looks_for_a_refreshed_map_only_when_the_build_is_current(tmp_path):
    seen = []
    with mock.patch.object(cinder, "refresh_map", lambda a, name: seen.append(name)):
        assert len(_watch(tmp_path, [0], 1)) == 1 and seen == []               # a build to make: nothing else
        with mock.patch.object(cinder, "check_build", lambda *a, **k: None):
            assert _watch(tmp_path, [], 2) == [] and len(seen) == 2 and seen[0].startswith("phoenix-")


@contextlib.contextmanager
def _reads(during=lambda path: None):
    """The Discord.exe files that are read in full. during: called when one was read, before its hash is used."""
    read, real = [], buildinfo.sha256_file

    def counted(path):
        got = real(path)
        if os.path.basename(path) == "Discord.exe":
            read.append(path)
            during(path)
        return got
    with mock.patch.object(buildinfo, "sha256_file", counted):
        yield read


def _remembered(tmp_path):
    """A current build whose Discord.exe the watcher has read: (a look at it, what the watcher remembers, its path)"""
    src_dir, runtime, build = _setup(tmp_path)
    make_build(build, src_dir, runtime)
    look = lambda **kw: cinder.check_build(build, src_dir, runtime=runtime, app_access=False, patcher_hash=PHASH, **kw)
    seen = {}
    with _reads() as read:
        assert look(seen=seen) is None and look(seen=seen) is None
    assert len(read) == 1 and len(seen) == 1
    return look, seen, read[0]


def test_watch_reads_an_unchanged_discord_once(tmp_path):
    """Both looks of a round, with the installer's check on, and every round after it."""
    src_dir, runtime, build = _setup(tmp_path)
    make_build(build, src_dir, runtime, phash=buildinfo.patcher_hash())
    exe, rounds, script = os.path.join(src_dir, "Discord.exe"), [], write(str(tmp_path / "install.ps1"))

    def after(a, name):     # (each round with a current build ends with this)
        rounds.append(len(read))
        if len(rounds) == 3:
            os.utime(exe, ns=(10**18, 10**18))
        if len(rounds) == 5:
            write(exe, "exe 2.0.7 hotfix")
    with mock.patch.object(cinder, "refresh_map", after), _reads() as read:
        calls = _watch(tmp_path, [0, 0], 6, cfg={"check_update": script})
    assert rounds == [1, 1, 1, 2, 2], rounds
    assert len(calls) == 2 and "--build-only" in calls[1]      # the changed one: the installer's check, then a build


def test_a_changed_discord_is_read_again(tmp_path):
    look, seen, exe = _remembered(tmp_path)
    data, st = open(exe, "rb").read(), os.stat(exe)

    def later():
        os.utime(exe, ns=(st.st_atime_ns, st.st_mtime_ns + 1000))

    def replaced():         # the same bytes and times, but another file
        write(exe + ".new", data)
        os.utime(exe + ".new", ns=(st.st_atime_ns, st.st_mtime_ns + 1000))
        os.replace(exe + ".new", exe)

    def longer():           # with the time it had
        write(exe, data + b"!")
        os.utime(exe, ns=(st.st_atime_ns, st.st_mtime_ns + 1000))
    for change, why in ((later, None), (replaced, None), (longer, "official Discord.exe changed")):
        change()
        with _reads() as read:
            assert look(seen=seen) == why, change.__name__
        assert read == [exe], change.__name__


def test_a_discord_that_changes_while_it_is_read_is_not_remembered(tmp_path):
    look, _, exe = _remembered(tmp_path)
    seen = {}
    with _reads(during=lambda path: write(path, "half of the next one")) as read:
        look(seen=seen)
    assert read == [exe] and seen == {}
    assert look(seen=seen) == "official Discord.exe changed"


def test_a_discord_that_differs_from_the_build_is_not_remembered(tmp_path):
    look, _, exe = _remembered(tmp_path)
    write(exe, "exe 2.0.7 hotfix")
    seen = {}
    with _reads() as read:
        for _ in range(2):
            assert look(seen=seen) == "official Discord.exe changed" and seen == {}
    assert read == [exe, exe]


def test_a_remembered_discord_is_read_again_when_the_build_is_of_another(tmp_path):
    """The same Discord.exe, but build.json has another hash by now: what was remembered was about the build before."""
    look, seen, exe = _remembered(tmp_path)
    manifest = str(tmp_path / "builds" / "phoenix-2.0.7" / "build.json")
    with open(manifest, encoding="utf-8") as f:
        info = json.load(f)
    write(manifest, json.dumps({**info, "sources": {"Discord.exe": sha(b"another one")}}))
    with _reads() as read:
        assert look(seen=seen) == "official Discord.exe changed"
    assert read == [exe]


def test_a_discord_without_a_readable_id_is_read_every_time(tmp_path):
    look, _, exe = _remembered(tmp_path)
    real = os.stat

    def no_id(path, *a, **kw):
        st = real(path, *a, **kw)
        if path != exe:
            return st
        return mock.Mock(st_size=st.st_size, st_mtime_ns=st.st_mtime_ns, st_ctime_ns=st.st_ctime_ns, st_ino=0, st_dev=st.st_dev, st_mode=st.st_mode)

    def refused(path, *a, **kw):
        if path == exe:
            raise PermissionError(13, "refused")
        return real(path, *a, **kw)
    for stat in (no_id, refused):
        seen = {}
        with mock.patch.object(os, "stat", stat):
            assert cinder.file_key(exe) is None
            with _reads() as read:
                assert look(seen=seen) is None and look(seen=seen) is None
        assert read == [exe, exe] and seen == {}, stat.__name__


def test_only_the_watcher_remembers(tmp_path):
    """check_build without seen: what the watcher remembers doesn't count, and nothing is added to it."""
    look, seen, exe = _remembered(tmp_path)
    before = dict(seen)
    with _reads() as read:
        assert look() is None and look() is None
    assert read == [exe, exe] and seen == before


def test_a_change_that_the_watcher_cannot_see_is_found_without_its_memory(tmp_path):
    windows_only("elsewhere st_ctime is the time of the last change, which can't be put back, so the watcher sees this too")
    look, seen, exe = _remembered(tmp_path)
    before = dict(seen)
    st = os.stat(exe)
    write(exe, open(exe, "rb").read().upper())      # the same file and size
    os.utime(exe, ns=(st.st_atime_ns, st.st_mtime_ns))
    with _reads() as read:
        assert look(seen=seen) is None and read == []
        for _ in range(2):
            assert look() == "official Discord.exe changed"
    assert read == [exe, exe] and seen == before


def test_every_start_reads_discord_in_full(tmp_path):
    """Also right after the watcher has read it; --build-only is the same way in."""
    e = Env(tmp_path)
    make_build(e.build, e.src_dir, e.runtime, phash=buildinfo.patcher_hash())
    exe = os.path.join(e.src_dir, "Discord.exe")
    seen = {}
    assert cinder.check_build(e.build, e.src_dir, runtime=e.runtime, app_access=False, patcher_hash=buildinfo.patcher_hash(), seen=seen) is None and seen
    for more in ((), (), ("--build-only",), ("--build-only",)):
        with _reads() as read:
            assert e.run(*more) == 0
        assert read == [exe], more
    assert e.patcher_calls == []


def test_watch_does_not_retry_a_failed_build_until_something_changes(tmp_path):
    calls = _watch(tmp_path, [1, 1, 1], 3)
    assert len(calls) == 1


# ---------------------------------------------------------------- launcher.json (install.ps1)

def test_watch_waits_for_discord_and_then_builds(tmp_path):
    """Discord runs from the build that is out of date: that isn't a failure to remember."""
    answers = ["Discord.exe", "Discord.exe", None]
    with mock.patch.object(cinder.buildinfo, "running_from", lambda d, unsure=False: answers.pop(0)), mock.patch.object(cinder.log, "info") as info:
        calls = _watch(tmp_path, [0], 3)
    assert len(calls) == 1 and "--build-only" in calls[0] and answers == []
    assert len([c for c in info.call_args_list if "waiting until it is closed" in c.args[0]]) == 1      # not every two minutes


def test_watch_builds_again_when_discord_was_started_meanwhile(tmp_path):
    """Discord starts after the look and before the swap: the child ends with 1, and that isn't remembered either. A failure of
    the build itself is, also when Discord runs by then."""
    reported = cinder.updater.EXIT_REPORTED
    for n, (answers, exits, builds) in enumerate((([None, "Discord.exe", "Discord.exe", None], [1, 0], 2),
                                                  ([None, None], [1], 1), ([None], [reported], 1))):
        folder = tmp_path / str(n)
        folder.mkdir()
        with mock.patch.object(cinder.buildinfo, "running_from", lambda d, unsure=False: answers.pop(0)):
            assert len(_watch(folder, exits, 3)) == builds and answers == [], n


def test_watch_builds_again_when_discord_came_and_went_during_the_build(tmp_path):
    """Discord blocks the swap but is closed again before the watcher looks: only the child knows it. The next round builds with
    the same inputs. The child here is the real launch() and run_patcher(); the process list is made up."""
    looks = [None, None, "Discord.exe", None, None, None]     # the watcher, the build's two looks; then nobody
    rcs = []

    def build(source, out, version, runtime, **k):
        dst = os.path.join(out, version)
        for _ in range(2):      # as update.build: before the work and right before the swap
            running = buildinfo.running_from(dst)
            if running:
                print(f"[swap] FAILED: the previous build {dst} could not be moved aside, {running} runs from it: close Discord first")
                return buildinfo.IN_USE
        make_build(dst, os.path.join(source, version), runtime, phash=buildinfo.patcher_hash())
        return 0

    def child(cmd):
        rcs.append(cinder.launch(cinder.parse_args(cmd[cmd.index("--build-only"):])))
        return rcs[-1]

    with mock.patch.dict(sys.modules, {"update": mock.Mock(build=build)}), mock.patch.object(cinder, "report_progress", lambda *a: None), \
            mock.patch.object(cinder.buildinfo, "running_from", lambda d, unsure=False: looks.pop(0)), \
            mock.patch.object(cinder, "refresh_map", lambda a, name: None):
        assert len(_watch(tmp_path, child, 3)) == 2
    assert rcs == [cinder.updater.EXIT_IN_USE, 0] and looks == []


def test_a_build_that_discord_stopped_has_an_exit_code_of_its_own(tmp_path):
    """Also when the old build's own record says it failed: that isn't what stopped this one."""
    e = Env(tmp_path)
    for e.patch_record in (False, True):
        e.patch_result = (False, cinder.InUse("Discord.exe runs from it"))
        assert e.run("--build-only", "--force") == cinder.updater.EXIT_IN_USE
    assert cinder.updater.EXIT_IN_USE not in (0, 1, cinder.updater.EXIT_REPORTED)


def test_every_result_has_a_number_of_its_own():
    """A build's result, --build-only's exit code and that of install.ps1 -CheckUpdate are read in the same few places. "Discord
    is running" was once the same number as "no signed map fits", which pauses Cinder. (patcher/linux.py and patcher/check.py
    are programs of their own: nothing here reads their exit codes.)"""
    found = {}
    for folder, name in (("launcher", "cinder.py"), ("launcher", "updater.py"), ("patcher", "update.py"), ("patcher", "buildinfo.py")):
        with open(os.path.join(REPO, folder, name), encoding="utf-8") as f:
            tree = ast.parse(f.read())
        for node in tree.body:
            if isinstance(node, ast.Assign) and isinstance(node.value, ast.Constant) and type(node.value.value) is int:
                for x in node.targets:
                    if re.fullmatch(r"EXIT_\w+|SWAP_\w+|NO_MAP|IN_USE|CHECK_ASKED|CHECK_FAILED|CHECK_STOPPED", x.id):
                        found[f"{name} {x.id}"] = node.value.value
    # one meaning, on both sides of the process: the launcher turns the first into the second
    assert found.pop("updater.py EXIT_IN_USE") == found["buildinfo.py IN_USE"] == cinder.updater.EXIT_IN_USE == buildinfo.IN_USE
    assert set(found) == {"cinder.py EXIT_PAUSED", "cinder.py CHECK_ASKED", "cinder.py CHECK_FAILED", "cinder.py CHECK_STOPPED", "updater.py EXIT_REPORTED",
                          "update.py NO_MAP", "update.py SWAP_IN_USE", "update.py SWAP_FAILED", "buildinfo.py IN_USE"}
    assert len({0, 1, *found.values()}) == len(found) + 2, found      # (0: it worked, 1: anything else)
    # and what the installers read, in their own languages
    with open(os.path.join(REPO, "install", "install.ps1"), encoding="utf-8") as f:
        text = f.read()
        assert f"if ($p.ExitCode -eq {cinder.EXIT_PAUSED}) {{ $script:MapGone = $true }}   # (launcher/cinder.py EXIT_PAUSED)" in text
        assert f"if ($p.ExitCode -eq {buildinfo.IN_USE}) {{   # (launcher/updater.py EXIT_IN_USE)" in text
        assert f"if ($p.ExitCode -notin 0, {cinder.EXIT_PAUSED}, {buildinfo.IN_USE}) {{ throw " in text
    with open(os.path.join(REPO, "installer", "installer.cpp"), encoding="utf-8") as f:
        text = f.read()
        assert f"if (code == {cinder.EXIT_PAUSED})   // launcher/cinder.py EXIT_PAUSED" in text
        assert f"if (code == {buildinfo.IN_USE})   // launcher/updater.py EXIT_IN_USE" in text
        assert f"(code == {buildinfo.IN_USE} || previous.watched) && start_watcher(exe, app, code == {buildinfo.IN_USE} ? 5000 : 0, &refused)" in text


def test_only_a_setup_that_has_ended_can_have_failed():
    """Both installers wait for --build-only. A process that still runs has an exit code too (259), so a limit on that wait must
    never lead to it. (How long, and what is said meanwhile: installer/wait.h and its own test.)"""
    with open(os.path.join(REPO, "installer", "installer.cpp"), encoding="utf-8") as f:
        cpp = f.read()
    does = cpp[cpp.index("std::wstring install_app(bool desktop) {"):]
    does = does[does.index("--build-only"):does.index("\n}\n")]
    assert re.findall(r"[^\n;]*GetExitCodeProcess\([^;]*", does) == ["        if (ended && !GetExitCodeProcess(pi.hProcess, &code)) code = 1"]
    assert "TerminateProcess" not in does and does.index("Now::kBackground") < does.index("start_watcher(")
    # --build-only may wait that long for another Cinder without a word: it gets to end by itself first
    with open(os.path.join(REPO, "installer", "wait.h"), encoding="utf-8") as f:
        minutes = int(re.search(r"kSilence = (\d+) \* 60 \* 1000;", f.read())[1])
    assert minutes * 60 >= inspect.signature(cinder.single_instance).parameters["timeout"].default + 120
    with open(os.path.join(REPO, "install", "install.ps1"), encoding="utf-8") as f:
        text = f.read()
    does = text[text.index("function First-Build {"):]
    does = does[:does.index("\n}\n")]
    assert re.findall(r"while \((.*)\) \{", does) == ["-not $p.HasExited"] and does.index("$p.WaitForExit()") < does.index("$p.ExitCode")


def test_discord_in_the_way_never_pauses_cinder(tmp_path):
    """Also for a build that needs a signed map: update.build's two results mean different things there."""
    for rc, want in ((buildinfo.IN_USE, "in use"), (99, cinder.NO_MAP)):
        def build(**k):
            print("[swap] FAILED: in use")
            return rc
        with mock.patch.dict(sys.modules, {"update": mock.Mock(build=build, NO_MAP=99)}), mock.patch.object(cinder, "report_progress", lambda *a: None):
            ok, why = cinder.run_patcher("s", "o", "phoenix-2.0.7", "r", False, maps_only=True)
        assert not ok and want in why and isinstance(why, cinder.InUse) == (rc == buildinfo.IN_USE)
    e = Env(tmp_path)
    e.configure(check_update="install.ps1", allowed={"2.0.7": "map"})
    e.fake_patcher = lambda *a, **k: (False, cinder.InUse("Discord.exe runs from it"))
    assert e.run("--build-only") == cinder.updater.EXIT_IN_USE and "paused" not in _json(e.config)


def test_a_scan_of_the_launcher_ends_at_the_first_function_it_needs():
    """patcher/tests/test_scan_stops_early.py has what that means. The map tools don't ask for it."""
    got = {}
    with mock.patch.dict(sys.modules, {"update": mock.Mock(build=lambda **k: got.update(k) or 0)}), mock.patch.object(cinder, "report_progress", lambda *a: None):
        assert cinder.run_patcher("s", "o", "phoenix-2.0.7", "r", False) == (True, "")
    assert got["stop_early"] is True


def test_the_reason_of_a_failed_build_is_the_real_one():
    no_map = "no signed patch map applies to phoenix-2.0.7: scanning Discord locally (experimental)"
    held = "[swap] FAILED: the previous build X could not be moved aside, Discord.exe runs from it: close Discord first"
    for lines, want in (([no_map, "[scan] found a", held], held), ([held], held), ([no_map, "[a] FAILED: 1", "[b] FAILED: 2"], "[a] FAILED: 1\n[b] FAILED: 2"),
                        (["no phoenix-* install under Y"], "no phoenix-* install under Y"), ([no_map], "patcher exited with 1")):
        def build(**k):
            print("\n".join(lines))
            return 1
        with mock.patch.dict(sys.modules, {"update": mock.Mock(build=build)}), mock.patch.object(cinder, "report_progress", lambda *a: None):
            assert cinder.run_patcher("s", "o", "phoenix-2.0.7", "r", False) == (False, want)


def test_config_missing_means_old_behaviour(tmp_path):
    e = Env(tmp_path)
    a = e.args()
    assert a.app_access is False and a.source == e.source


def test_config_source_is_the_default_source(tmp_path):
    e = Env(tmp_path)
    e.configure(source=str(tmp_path / "Owned"))
    with mock.patch.object(cinder, "CONFIG_PATH", e.config):
        a = cinder.parse_args(["--out", e.out])
    assert a.source == str(tmp_path / "Owned")


def test_config_app_access_is_soft(tmp_path):
    e = Env(tmp_path)
    e.configure(app_access=True)
    assert e.run() == 0
    assert e.patcher_calls == [("phoenix-2.0.7", "auto")]
    assert e.run() == 0 and len(e.patcher_calls) == 1   # the auto build counts as current


def access_choice(e, tmp_path, on):
    """save_app_access with both files in tmp_path; (launcher.json, install.json or None) after it."""
    record = str(tmp_path / "install.json")
    with mock.patch.object(cinder, "CONFIG_PATH", e.config), mock.patch.object(cinder, "RECORD_PATH", record):
        cinder.save_app_access(on)
    return tuple(json.load(open(p, encoding="utf-8")) if os.path.exists(p) else None for p in (e.config, record))


def test_set_app_access_keeps_every_other_setting(tmp_path):
    e = Env(tmp_path)
    assert access_choice(e, tmp_path, True) == ({"app_access": True}, None)   # no files yet: no install.json made up
    e.configure(source="X:\\Phoenix", pin="phoenix-2.0.7", app_access=True)
    write(str(tmp_path / "install.json"), json.dumps({"mode": "Replace", "gate": "Open"}))
    assert access_choice(e, tmp_path, False) == (
        {"source": "X:\\Phoenix", "pin": "phoenix-2.0.7", "app_access": False}, {"mode": "Replace", "gate": "Leave"})
    assert access_choice(e, tmp_path, True)[1]["gate"] == "Open"


def test_set_app_access_keeps_the_settings_of_a_file_with_a_byte_order_mark(tmp_path):
    """Notepad and PowerShell 5.1 can write one; load_config reads such a file as well."""
    e = Env(tmp_path)
    record = str(tmp_path / "install.json")
    for path, cfg in ((e.config, {"updates": "off", "source": "X:\\Phoenix"}), (record, {"mode": "Replace", "gate": "Open"})):
        with open(path, "w", encoding="utf-8-sig") as f:
            json.dump(cfg, f)
    assert access_choice(e, tmp_path, False) == (
        {"updates": "off", "source": "X:\\Phoenix", "app_access": False}, {"mode": "Replace", "gate": "Leave"})
    assert not os.path.exists(e.config + ".broken")


def test_set_app_access_and_files_it_cannot_read(tmp_path):
    e = Env(tmp_path)
    write(e.config, '{"source": "X:')
    write(str(tmp_path / "install.json"), "{broken")
    with mock.patch.object(cinder, "CONFIG_PATH", e.config), \
         mock.patch.object(cinder, "RECORD_PATH", str(tmp_path / "install.json")):
        cinder.save_app_access(False)
        assert json.load(open(e.config)) == {"updates": "notify", "app_access": False}   # (it may have said that, or "off")
        assert open(e.config + ".broken").read() == '{"source": "X:'
        assert open(tmp_path / "install.json").read() == "{broken"
        # there, but it can't be opened: never written over
        try:
            with mock.patch("builtins.open", side_effect=PermissionError(13, "in use")):
                cinder.save_app_access(True)
        except PermissionError:
            pass
        else:
            raise AssertionError("no error for a file it could not open")
        assert json.load(open(e.config)) == {"updates": "notify", "app_access": False}


def test_set_app_access_counts_for_the_same_run(tmp_path):
    e = Env(tmp_path)
    e.configure(app_access=False)
    seen = []
    with mock.patch.object(cinder, "use_channel"), mock.patch.object(cinder, "setup_logging"), \
         mock.patch.object(cinder, "CINDER_HOME", str(tmp_path)), mock.patch.object(cinder, "CONFIG_PATH", e.config), \
         mock.patch.object(cinder, "RECORD_PATH", str(tmp_path / "install.json")), \
         mock.patch.object(cinder, "show_notes"), \
         mock.patch.object(cinder, "launch", lambda a: seen.append(a.app_access) or setattr(a, "started", None) or 0):
        assert cinder.main(["--build-only", "--set-app-access", "on"]) == 0
        assert json.load(open(e.config))["app_access"] is True
        assert cinder.main(["--build-only", "--set-app-access", "off"]) == 0
        assert json.load(open(e.config))["app_access"] is False
    assert seen == ["auto", False]


def test_config_app_access_change_rebuilds(tmp_path):
    e = Env(tmp_path)
    make_build(e.build, e.src_dir, e.runtime, app_access=True, phash=buildinfo.patcher_hash())
    e.configure(app_access=True)
    e.run()
    assert e.patcher_calls == [("phoenix-2.0.7", "auto")]


def test_a_config_with_a_byte_order_mark_is_read(tmp_path):
    source = str(tmp_path / "Cinder" / "phoenix")
    make_install(source, "2.0.8")
    cfg = {"source": source, "updates": "auto"}
    path = write(str(tmp_path / "launcher.json"), json.dumps(cfg).encode("utf-8-sig"))
    with mock.patch.object(cinder, "CONFIG_PATH", path):
        assert cinder.load_config() == cfg and cinder.parse_args([]).source == source


def test_pin_keeps_the_older_build(tmp_path):
    e = Env(tmp_path)
    make_install(e.source, "2.0.8", state="2.0.8")
    e.configure(pin="phoenix-2.0.7")
    e.run()
    assert e.patcher_calls == [("phoenix-2.0.7", False)]


def test_pin_to_a_removed_build_is_ignored(tmp_path):
    e = Env(tmp_path)
    make_install(e.source, "2.0.8", state="2.0.8")
    e.configure(pin="phoenix-2.0.6")
    assert cinder.pick_build(e.source, cinder.load_config(e.config)) == "phoenix-2.0.8"


def test_paused_build_starts_stock_without_patching(tmp_path):
    e = Env(tmp_path)
    e.configure(paused="2.0.7")
    assert e.run() == 0
    assert e.patcher_calls == [] and e.started == [os.path.join(e.src_dir, "Discord.exe")]
    assert len(e.boxes) == 1 and "discord.com/app" in e.boxes[0]


def test_pause_for_another_build_does_not_apply(tmp_path):
    e = Env(tmp_path)
    e.configure(paused="2.0.6")
    e.run()
    assert e.patcher_calls == [("phoenix-2.0.7", False)]


def test_gate_only_builds_without_runtime_in_its_own_folder(tmp_path):
    e = Env(tmp_path)
    assert e.run("--gate-only") == 0
    assert e.patcher_calls == [("phoenix-2.0.7", True, "gate-only")]
    assert e.started == [os.path.join(e.out, "gate", "phoenix-2.0.7", "Discord.exe")]
    assert not os.path.exists(os.path.join(e.build, "build.json"))   # the Cinder build is untouched


def test_check_gate_only_build(tmp_path):
    src_dir, runtime, build = _setup(tmp_path)
    make_build(build, src_dir, runtime, app_access=True, runtime=False)
    assert cinder.check_build(build, src_dir, runtime=runtime, app_access=True, patcher_hash=PHASH,
                              with_runtime=False) is None
    assert check(build, src_dir, runtime, app_access=True) == "built without the Cinder runtime"


def test_stock_flag(tmp_path):
    e = Env(tmp_path)
    assert e.run("--stock") == 0
    assert e.patcher_calls == [] and e.started == [os.path.join(e.src_dir, "Discord.exe")]
    assert e.state_now().get("stock_started")


def _json(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def allows(why, version="2.0.7"):
    """install.ps1 -CheckUpdate that says yes: it notes that in launcher.json and exits with 0."""
    def check(config):
        cfg = _json(config)
        cfg.pop("paused", None)
        write(config, json.dumps({**cfg, "allowed": {version: why}}))
        return 0
    return check


def kinds(calls):
    return ["check" if "-CheckUpdate" in c else "map" if "--map-check" in c else "build" for c in calls]


def test_nothing_is_built_before_a_check_that_worked(tmp_path):
    """Without a connection install.ps1 -CheckUpdate ends with an error: every round tries again, and builds nothing."""
    script = write(str(tmp_path / "install.ps1"), "#")
    calls = _watch(tmp_path, [1, 1, allows("list"), 0], 3, cfg={"check_update": script})
    assert kinds(calls) == ["check", "check", "check", "build"]
    calls = _watch(tmp_path, [0] * 9, 3, cfg={"check_update": script})      # it worked, but allowed nothing: not asked again
    assert kinds(calls) == ["check"]
    write(str(tmp_path / "builds" / "phoenix-2.0.7" / "build.json"), json.dumps({"status": "ok"}))
    assert kinds(_watch(tmp_path, [1, 0], 1, cfg={"check_update": script})) == ["check", "build"]     # Cinder ran on it before


def test_after_a_failed_download_the_question_waits_an_hour(tmp_path):
    """The user chose, the download failed: not the same question every 2 minutes. Discord paused or not."""
    script = write(str(tmp_path / "install.ps1"), "#")
    for more in ({}, {"paused": "2.0.7"}):
        for rounds, checks in ((1, 1), (3, 1), (4, 2), (6, 2), (7, 3)):       # one every 20 minutes
            calls = _watch(tmp_path, [cinder.CHECK_ASKED] * 9, rounds, cfg={"check_update": script, **more}, passes=1200)
            assert kinds(calls) == ["check"] * checks, (more, rounds)
    with open(os.path.join(REPO, "install", "install.ps1"), encoding="utf-8") as f:
        script = f.read()
    assert f"$CheckUpdate -and $script:Asked) {{ $rc = {cinder.CHECK_ASKED} }}" in script
    assert f"$CheckUpdate -and $script:Began) {{ $rc = {cinder.CHECK_FAILED} }}" in script


def test_a_download_that_fails_is_tried_less_and_less_often(tmp_path):
    """After 5 minutes, 15, then every hour. Without a connection it never began: every round, as before."""
    script = write(str(tmp_path / "install.ps1"), "#")
    bad = cinder.CHECK_FAILED

    def looks(rcs, rounds, **more):
        return len(_watch(tmp_path, rcs, rounds, cfg={"check_update": script, **more}, passes=300))      # one every 5 minutes
    for more in ({}, {"paused": "2.0.7"}):
        for rounds, checks in ((1, 1), (2, 2), (4, 2), (5, 3), (16, 3), (17, 4), (28, 4), (29, 5)):
            assert looks([bad] * 9, rounds, **more) == checks, (more, rounds)
    for rounds, checks in ((2, 2), (4, 4), (6, 4), (7, 5)):       # offline from the second to the third look, then it fails again
        assert looks([bad, 1, 1, bad, bad], rounds) == checks, rounds
    for error, rc in ((cinder.subprocess.TimeoutExpired("powershell", 3600), bad), (OSError("no powershell"), None)):
        with mock.patch.object(cinder.subprocess, "call", mock.Mock(side_effect=error)):
            assert cinder.check_update(script) == rc              # stopped after an hour: a download too slow to end

    def another(config):                                          # Discord 2.0.8 is there: the waits start again
        make_install(str(tmp_path / "Discord"), "2.0.8")
        return bad
    assert looks([bad, bad, another] + [bad] * 9, 7) == 5         # 0, 5 and 20 minutes; 2.0.8 at 25 and 30


def test_a_discord_that_came_with_the_check_is_checked_too(tmp_path):
    script = write(str(tmp_path / "install.ps1"), "#")

    def download(config):
        make_install(str(tmp_path / "Discord"), "2.0.8")
        return allows("list")(config)                    # 2.0.7 may run; nobody has looked at 2.0.8's files
    calls = _watch(tmp_path, [download], 1, cfg={"check_update": script})
    assert kinds(calls) == ["check"]
    calls = _watch(tmp_path, [allows("map", "2.0.8"), 0], 1, cfg={"check_update": script})
    assert kinds(calls) == ["check", "build"]


def test_a_discord_that_turns_out_bad_is_paused(tmp_path):
    """Also one that is built and current. And never with an answer that is missing."""
    script, said = write(str(tmp_path / "install.ps1"), "#"), []
    cfg = {"check_update": script, "allowed": {"2.0.7": "map"}, "pin": "phoenix-2.0.7"}
    read = lambda: json.loads((tmp_path / "launcher.json").read_text())   # noqa: E731
    with mock.patch.object(cinder, "check_build", lambda *a, **k: None), \
            mock.patch.object(cinder, "refresh_map", lambda a, name: said.append("refresh")), \
            mock.patch.object(cinder, "message_box", lambda text, *a, **k: said.append(text)):
        for good in (OSError("offline"), [], ["2.0.8"]):
            _watch(tmp_path, [1] * 9, 2, cfg=cfg, bad=good)
            assert read() == cfg and said == ["refresh"] * 2
            del said[:]
            (tmp_path / "launcher-state.json").unlink()
        _watch(tmp_path, [1] * 9, 2, cfg=cfg, bad=["2.0.7"])
        for t in cinder.threading.enumerate():
            if t.name == "bad-version":
                t.join(5)
    assert read() == {"check_update": script, "allowed": {}, "paused": "2.0.7"}
    assert len(said) == 1 and "2.0.7 does not work with Cinder yet" in said[0]
    assert "discord.com/app" in said[0]


def test_the_list_is_read_every_few_hours(tmp_path):
    a = cinder.parse_args(["--watch"])
    asked = []
    with mock.patch.object(cinder, "STATE_PATH", str(tmp_path / "state.json")), \
            mock.patch.object(cinder, "CONFIG_PATH", str(tmp_path / "launcher.json")), \
            mock.patch.object(cinder, "message_box", lambda *a, **k: None), \
            mock.patch.object(cinder.updater, "known_bad", lambda *a: asked.append(1) or answers.pop(0)):
        answers = [[], [], [], []]
        for at, name, count in ((1000, "phoenix-2.0.7", 1), (1000 + 5 * 3600, "phoenix-2.0.7", 1), (1000 + 7 * 3600, "phoenix-2.0.7", 2),
                                (1001 + 7 * 3600, "phoenix-2.0.8", 3), (500, "phoenix-2.0.8", 4)):       # the clock was set back
            cinder.stop_when_bad(a, {}, name, now=at)
            assert len(asked) == count, at


def test_opening_discord_before_the_check(tmp_path):
    """Discord starts without Cinder, and nothing is patched, until a check has allowed this version."""
    stock = lambda e: [os.path.join(e.src_dir, "Discord.exe")]   # noqa: E731
    script = write(str(tmp_path / "install.ps1"), "#")
    e = Env(tmp_path)
    e.configure(check_update=script)
    assert e.run() == 0 and e.patcher_calls == [] and e.started == stock(e) and "has not checked yet" in e.boxes[0]
    assert "discord.com/app" in e.boxes[0]
    assert e.run("--build-only") == 0 and e.patcher_calls == [] and len(e.started) == 1
    checks = []
    for watcher, args, count in ((True, (), 0), (False, ("--stock",), 0), (False, ("--build-only",), 0), (False, (), 1)):
        with mock.patch.object(cinder, "check_update", lambda path, opens: checks.append((path, opens))), mock.patch.object(cinder, "CINDER_HOME", str(tmp_path)), \
                mock.patch.object(cinder, "CONFIG_PATH", e.config), mock.patch.object(cinder, "STATE_PATH", e.state), \
                mock.patch.object(cinder, "with_progress", lambda title, text, fn, **kw: fn()), \
                mock.patch.object(cinder.updater, "lock_held", lambda p: watcher and p.endswith("watch.lock")):
            assert cinder.check_before_start(e.args(*args)) is False     # the watcher does it, when there is one
            if count:                                                    # a click while Discord is open is for that one
                a = e.args(*args)
                a.was_open = True
                assert cinder.check_before_start(a) is False
        assert checks == [(script, True)] * count
    assert e.run("--build-only", "--allow-build") == 0 and len(e.patcher_calls) == 1                 # an installer
    assert _json(e.config)["allowed"] == {"2.0.7": "install"}


def test_a_build_allowed_by_a_map_never_scans(tmp_path):
    """The launcher asks the patcher for a build from a map alone, and pauses when none fits any more."""
    e = Env(tmp_path)
    e.configure(check_update="x", allowed={"2.0.7": "map"})
    asked = []

    def patcher(*a, **k):
        asked.append(k)
        return False, cinder.NO_MAP
    e.fake_patcher = patcher
    assert e.run() == 0
    assert asked == [{"maps_only": True}] and e.started == [os.path.join(e.src_dir, "Discord.exe")]
    assert _json(e.config) == {"check_update": "x", "allowed": {}, "paused": "2.0.7"}
    e.configure(check_update="x", allowed={"2.0.7": "map"})
    assert e.run("--build-only") == 0 and _json(e.config)["paused"] == "2.0.7"       # the watcher reads the pause
    e.configure(check_update="x", allowed={"2.0.7": "map"})
    assert e.run("--build-only", "--allow-build") == cinder.EXIT_PAUSED == 3         # an installer has to say it
    assert asked == [{"maps_only": True}] * 3 and _json(e.config)["paused"] == "2.0.7"


def test_the_order_of_a_start(tmp_path):
    """An update that goes in is looked for before the check and again after it, as the check can take minutes. And the
    check never has launcher.lock: the watcher's builds and an update would wait for it."""
    e, did = Env(tmp_path), []

    @cinder.contextlib.contextmanager
    def lock(path, timeout=900):
        did.append(os.path.basename(path))
        yield
        did.append("free")

    def start(installs=(), over=False):
        del did[:]
        looks = list(installs)
        with mock.patch.object(cinder, "installing_now", lambda a: did.append("look") or bool(looks and looks.pop(0))), \
                mock.patch.object(cinder, "check_before_start", lambda a: did.append("check") or over), \
                mock.patch.object(cinder, "launch", lambda a: did.append("launch") or setattr(a, "started", None) or 0), \
                mock.patch.object(cinder, "message_box", lambda text, *flags, **k: did.append(text)), \
                mock.patch.object(cinder, "single_instance", lock), mock.patch.object(cinder, "setup_logging", lambda: None), \
                mock.patch.object(cinder, "pass_on_links", lambda a: did.append("links")), mock.patch.object(cinder, "discord_exe", lambda a: None), \
                mock.patch.object(cinder, "CONFIG_PATH", e.config), mock.patch.object(cinder, "STATE_PATH", e.state):
            assert cinder.main(["--source", e.source, "--out", e.out, "--runtime", e.runtime]) == 0
        return did
    assert start() == ["look", "check", "look", "launcher.lock", "launch", "free", "links"]
    assert start(installs=[True]) == ["look"]
    assert start(installs=[False, True]) == ["look", "check", "look", "links"]      # those that others left during the check
    assert start(over=True) == ["look", "check"]                   # Discord was opened meanwhile


def test_the_check_windows_timer_sends_no_link(tmp_path):
    """Sending one can wait for seconds: the window would stand still, and an error would end its timer."""
    script = write(str(tmp_path / "install.ps1"), "#")
    e, did = Env(tmp_path), []
    e.configure(check_update=script)

    def window(title, text, fn, stock, opened, quiet, then):
        did.append(opened())
        did.append(opened())
        did.append("closed")
        return fn()
    with mock.patch.object(cinder, "with_progress", window), mock.patch.object(cinder, "opened_meanwhile", lambda a: True), \
            mock.patch.object(cinder, "send_own_link", lambda a: did.append("own link")), \
            mock.patch.object(cinder, "pass_on_links", lambda a: did.append("links")), \
            mock.patch.object(cinder, "check_update", lambda path, opens: 0), mock.patch.object(cinder, "CINDER_HOME", str(tmp_path)), \
            mock.patch.object(cinder, "CONFIG_PATH", e.config), mock.patch.object(cinder, "STATE_PATH", e.state), \
            mock.patch.object(cinder.updater, "lock_held", lambda p: False):
        assert cinder.check_before_start(e.args()) is True
    assert did == [True, True, "closed", "own link", "links"]


def test_the_script_opens_discord_only_for_a_click(tmp_path):
    """An uninstall chosen in its question ends the start that waits. The watcher's check opens nothing."""
    script, envs = write(str(tmp_path / "install.ps1"), "#"), []
    with mock.patch.object(cinder.subprocess, "call", lambda cmd, env=None, **k: envs.append(env) or 0):
        assert cinder.check_update(script) == 0 and cinder.check_update(script, opens=True) == 0
    assert envs[0] is None and envs[1] == {**os.environ, "CINDER_OPENS_DISCORD": "1"}
    with mock.patch.object(cinder, "patient_call", lambda cmd, env: envs.append(env) or 0):     # (an expired Discord, at a start)
        assert cinder.check_update(script, look="late") == 0 and cinder.check_update(script, opens=True, look="late") == 0
    assert "CINDER_OPENS_DISCORD" not in envs[2] and envs[3]["CINDER_OPENS_DISCORD"] == "1" and envs[3]["CINDER_NEWER_DISCORD"] == "late"
    with open(os.path.join(REPO, "install", "install.ps1"), encoding="utf-8") as f:
        assert "if (-not $env:CINDER_OPENS_DISCORD " in f.read()


def test_two_quick_starts_check_once(tmp_path):
    """The second one waits for the first one's answer, whatever it is, and never asks the user again."""
    windows_only("the lock is Windows' own")
    for answer in ("map", None):
        _two_starts(tmp_path, answer)


def test_a_lock_that_cannot_be_opened_stops_no_check(tmp_path):
    windows_only("the lock is Windows' own")
    script = write(str(tmp_path / "install.ps1"), "#")
    (tmp_path / "check.lock").mkdir()
    asked = []
    with mock.patch.object(cinder, "CINDER_HOME", str(tmp_path)):
        with mock.patch.object(cinder, "check_update", lambda path: asked.append(path) or 0):
            assert cinder.run_check_update(script) == 0 and asked == [script]
            assert cinder.run_check_update(lambda: script, busy="busy") == 0 and asked == [script] * 2

        def broken(path):                                  # the check's own errors are not taken for the lock's
            asked.append(path)
            raise error("from the check")
        with mock.patch.object(cinder, "check_update", broken):
            for error in (OSError, TimeoutError):
                for _ in range(2):                         # without the lock, then with it
                    del asked[:]
                    try:
                        cinder.run_check_update(script)
                        assert False, "the error is lost"
                    except error as e:
                        assert str(e) == "from the check" and asked == [script]
                    if (tmp_path / "check.lock").is_dir():
                        (tmp_path / "check.lock").rmdir()
    # and the watcher goes on to its other work: it asks, then builds
    (tmp_path / "home").mkdir()
    (tmp_path / "home" / "check.lock").mkdir()
    assert kinds(_watch(tmp_path, [allows("list"), 0], 1, cfg={"check_update": script})) == ["check", "build"]


def _two_starts(tmp_path, answer):
    script = write(str(tmp_path / "install.ps1"), "#")
    e = Env(tmp_path)
    e.configure(check_update=script)
    asked, waited = [], []

    def second():
        assert cinder.check_before_start(e.args()) is False
        waited.append(len(asked))

    def window(text, button, look):      # the waiting window, with the way out
        windows.append(button)
        while not look():
            time.sleep(0.02)
        return "turn"

    def check(path, opens):
        asked.append(path)
        assert cinder.run_check_update(script) is None          # the watcher doesn't wait: it comes back next round
        t = cinder.threading.Thread(target=second)
        t.start()
        t.join(1)
        assert t.is_alive() and not waited and windows == [True]
        if answer:
            e.configure(check_update=script, allowed={"2.0.7": answer})
        threads.append(t)
        return 0
    threads, windows = [], []
    with mock.patch.object(cinder, "check_update", check), mock.patch.object(cinder, "CONFIG_PATH", e.config), \
            mock.patch.object(cinder, "STATE_PATH", e.state), mock.patch.object(cinder, "with_progress", lambda title, text, fn, **kw: fn()), \
            mock.patch.object(cinder, "wait_window", window), mock.patch.object(cinder, "show_window", lambda title: 1), \
            mock.patch.object(cinder, "CINDER_HOME", str(tmp_path)), mock.patch.object(cinder.updater, "lock_held", lambda p: False):
        assert cinder.check_before_start(e.args()) is False
        threads[0].join(10)
        assert asked == [script] and waited == [1]
        assert cinder.run_check_update(lambda: None) is None and asked == [script]     # nothing to check any more


def test_watch_runs_the_update_check_once_per_new_build(tmp_path):
    script = write(str(tmp_path / "install.ps1"), "#")
    calls = _watch(tmp_path, [allows("list")] + [0] * 9, 3, cfg={"check_update": script})
    checks = [c for c in calls if "-CheckUpdate" in c]
    assert len(checks) == 1 and checks[0][checks[0].index("-File") + 1] == script
    assert any("--build-only" in c for c in calls)


DAY = 86400


def _newer(tmp_path, out: Union[tuple, Exception] = (2, 0, 9), age: float = 1, rc: Union[int, BaseException, None] = 0, rounds=1, up=1000,
           state=None, own=False, cfg=None, record=None, paused=False, signed: Optional[float] = None):
    """The watcher with a current build of Discord 2.0.7, while Discord's server says out. age: days since the download, signed:
    days since Discord signed it (None: can't be told), own: it is Discord's own app. Returns (the looks install.ps1 was asked for, the notes, "newer_discord" afterwards)."""
    src_dir, runtime, build = _setup(tmp_path)
    source, script, looks, notes = os.path.dirname(src_dir), write(str(tmp_path / "install.ps1"), "#"), [], []
    if not own:
        marker = write(os.path.join(source, ".cinder-phoenix"), "2.0.7\npinned\n")
        at = time.time() - age * DAY
        os.utime(marker, (at, at))
        if signed is not None:
            write(os.path.join(src_dir, "Discord.exe"), _signed(_when(signed)))
    statefile = str(tmp_path / "launcher-state.json")
    write(statefile, json.dumps({"newer_discord": {"have": "phoenix-2.0.7", **state}} if state else {}))
    write(str(tmp_path / "install.json"), json.dumps(record or {}))
    asked = []

    def server(channel, arm):
        asked.append(channel)
        if isinstance(out, Exception):
            raise out
        return out

    def check(path, look=None, **kw):
        looks.append(look)
        if isinstance(rc, BaseException):
            raise rc
        return rc
    with mock.patch.object(cinder, "discord_out", server), mock.patch.object(cinder, "check_update", check), \
            mock.patch.object(cinder, "DISCORD_FIRST", 0 if up else 300), mock.patch.object(cinder, "refresh_map", lambda *a: None), \
            mock.patch.object(cinder, "check_build", lambda *a, **kw: None), \
            mock.patch.object(cinder, "DISCORD_SOURCE", source if own else str(tmp_path / "other")), \
            mock.patch.dict(globals(), _setup=lambda path: (src_dir, runtime, build)), \
            mock.patch.object(cinder, "RECORD_PATH", str(tmp_path / "install.json")), \
            mock.patch.object(cinder, "message_box", lambda text, flags: notes.append(text)):
        _watch(tmp_path, lambda cmd: 1, rounds, bad=set(),
               cfg={"check_update": script, **({"paused": "2.0.7"} if paused else {}), **(cfg or {})})
    return looks, notes, _json(statefile).get("newer_discord"), asked


def test_the_watcher_gets_a_newer_discord_for_a_downloaded_one(tmp_path):
    looks, notes, st, _ = _newer(tmp_path, rounds=3)
    assert looks == ["quiet"] and not notes            # once, then not for 6 hours
    assert 0 < st["next"] - time.time() <= 6 * 3600 and "told" not in st
    st["next"] = int(time.time()) - 1
    assert _newer(tmp_path, state=st)[0] == ["quiet"]


def test_no_check_without_a_newer_discord(tmp_path):
    looks, _, st, asked = _newer(tmp_path, out=(2, 0, 7), rounds=3)
    assert looks == [] and len(asked) == 1 and "since" not in st
    st["next"] = 0
    looks, _, st, _ = _newer(tmp_path, out=OSError("offline"), state=st)
    assert looks == [] and 0 < st["next"] - time.time() <= cinder.LIST_RETRY


def test_the_first_look_leaves_discords_start_alone_but_an_expired_one_does_not_wait(tmp_path):
    assert _newer(tmp_path, up=0)[3] == []
    assert _newer(tmp_path, up=0, age=20)[0] == ["late"]       # the PC was off for weeks


def test_the_user_is_asked_before_a_downloaded_discord_ends_but_once_a_day(tmp_path):
    ago = lambda days: int(time.time() - days * DAY)
    assert _newer(tmp_path, age=8, state={"since": ago(1)})[0] == ["quiet"]    # that one is only just out
    assert _newer(tmp_path, age=6, state={"since": ago(5)})[0] == ["quiet"]    # there is time
    looks, _, st, _ = _newer(tmp_path, age=8, state={"since": ago(4)})
    assert looks == ["ask"] and time.time() - st["told"] < 60
    st["next"] = 0
    assert _newer(tmp_path, age=8, state=st)[0] == ["quiet"]
    assert _newer(tmp_path, age=15, state=st)[0] == ["quiet"]
    assert _newer(tmp_path, age=15, state={**st, "told": ago(1.1)})[0] == ["late"]
    assert _newer(tmp_path, age=8, paused=True, state={"since": ago(4)})[0] == ["ask"]     # it ends without Cinder too


def _when(days):
    return time.strftime("%y%m%d%H%M%S", time.gmtime(time.time() - days * DAY)).encode()


def _signed(*times, size=None, magic=b"\x0b\x02"):
    """A made-up Discord.exe whose certificate table holds these signing times."""
    table = b"\x30\x82" + b"".join(b"\x06\x09\x2a\x86\x48\x86\xf7\x0d\x01\x09\x05\x31\x0f\x17\x0d" + t + b"Z" for t in times) + b"\0" * 9
    exe = bytearray(5000)
    exe[:2], exe[0x3c:0x40], exe[0x80:0x84], exe[0x98:0x9a] = b"MZ", b"\x80\0\0\0", b"PE\0\0", magic
    exe[0x80 + 168:0x80 + 176] = (5000).to_bytes(4, "little") + (len(table) if size is None else size).to_bytes(4, "little")
    return bytes(exe) + table


def test_when_discord_was_signed(tmp_path):
    now = time.time()
    at = lambda data, downloaded=now: cinder.signed_at(write(str(tmp_path / "Discord.exe"), data), downloaded)
    assert abs(at(_signed(_when(3))) - (now - 3 * DAY)) < 5
    assert abs(at(_signed(_when(3), _when(2))) - (now - 3 * DAY)) < 5     # the timestamp's own: the first one counts
    good = _signed(_when(3))
    for bad in (b"", b"MZ", b"x" * 6000, _signed(), _signed(_when(3), size=0), _signed(_when(3), size=99999), _signed(_when(3), size=2 << 20),
                _signed(_when(3), magic=b"\x0b\x01"), good[:-30], good[:0x3c] + b"\xff" * 4 + good[0x40:], _signed(b"269999999999"),
                _signed(_when(-2)), _signed(_when(3), _when(-2)), _signed(_when(90))):
        assert at(bad) == 0, bad[-60:]
    assert at(good, now - 5 * DAY) == 0         # signed after it was downloaded
    assert cinder.signed_at(str(tmp_path / "gone.exe"), now) == 0


def test_the_signing_date_says_when_a_downloaded_discord_ends(tmp_path):
    known = {"since": int(time.time() - 4 * DAY)}
    looks, _, st, _ = _newer(tmp_path, signed=7.5, state=known)
    assert looks == ["quiet"] and abs(time.time() - 7.5 * DAY - st["signed"]) < 5      # its end is counted as day 13
    assert _newer(tmp_path, signed=8.5, state=known)[0] == ["ask"]         # though it was downloaded only yesterday
    assert _newer(tmp_path, signed=8.5, age=8, state=known)[0] == ["ask"]
    assert _newer(tmp_path, signed=12.5, age=12, state=known)[0] == ["ask"]
    assert _newer(tmp_path, signed=13.5, up=0)[0] == ["late"]
    assert _newer(tmp_path, signed=-3, age=8, state=known)[0] == ["ask"]   # no real date: the download counts
    with mock.patch.object(cinder, "signed_at", side_effect=AssertionError("read again")):
        st["next"] = 0
        assert _newer(tmp_path, state=st)[0] == ["quiet"]
        assert _newer(tmp_path, state={**known, "signed": 0}, age=8)[0] == ["ask"]


def test_a_failed_download_of_a_newer_discord_waits_for_hours(tmp_path):
    """230 MB each time, while the Discord here works: every 6 hours, after the third time once a day."""
    st = {}
    for hours in (6, 6, 24, 24):
        looks, _, st, _ = _newer(tmp_path, rc=cinder.CHECK_FAILED, rounds=3, state={**st, "next": 0})
        assert looks == ["quiet"] and hours * 3600 - 60 < st["next"] - time.time() <= hours * 3600, (hours, st)
    assert _newer(tmp_path, state=st)[0] == []              # the day counts after a restart too
    looks, _, st, _ = _newer(tmp_path, rc=1, state={**st, "next": 0})       # offline: nothing was downloaded
    assert looks == ["quiet"] and st["fails"] == 4 and st["next"] - time.time() <= cinder.LIST_RETRY
    assert "fails" not in _newer(tmp_path, state={**st, "next": 0})[2]


def test_a_discord_that_has_ended_waits_an_hour_at_most(tmp_path):
    """Also when the user was asked today, which makes the look "quiet"."""
    asked = {"told": int(time.time()) - 60}
    for rc in (0, cinder.CHECK_ASKED, cinder.CHECK_FAILED, cinder.CHECK_STOPPED):
        for state, look in (({}, "late"), (asked, "quiet")):
            looks, _, st, _ = _newer(tmp_path, rc=rc, age=15, rounds=3, state={**state, "fails": 5})
            assert looks == [look] and 3500 < st["next"] - time.time() <= 3600, (rc, st)
    assert _newer(tmp_path, rc=1, age=15)[2]["next"] - time.time() <= cinder.LIST_RETRY
    assert 3500 < _newer(tmp_path, out=(2, 0, 7), age=15)[2]["next"] - time.time() <= 3600     # nothing newer yet
    st = {**asked, "next": int(time.time()) + 80000}       # after the third failure, and then it ended
    assert _newer(tmp_path, age=13, state=st)[0] == [] and _newer(tmp_path, age=15, state=st)[0] == ["quiet"]


def test_a_question_counts_as_asked_even_when_nobody_answers(tmp_path):
    for rc, asked in ((0, True), (cinder.CHECK_ASKED, True), (cinder.CHECK_STOPPED, True), (cinder.CHECK_FAILED, False), (1, False), (None, False)):
        looks, _, st, _ = _newer(tmp_path, rc=rc, age=15)
        assert looks == ["late"] and ("told" in st) == asked, (rc, st)
        assert _newer(tmp_path, age=15, state={**st, "next": 0})[0] == ["quiet" if asked else "late"], rc
    with contextlib.suppress(SystemExit):
        _newer(tmp_path, rc=SystemExit("the PC goes off"), age=15)
        raise AssertionError("no check ran")
    assert time.time() - _json(str(tmp_path / "launcher-state.json"))["newer_discord"]["told"] < 60     # saved before the question


def test_a_look_that_cannot_read_or_do_anything(tmp_path):
    assert _newer(tmp_path, cfg={"check_update": str(tmp_path / "gone.ps1")})[3] == []         # Discord's server isn't asked either
    assert _newer(tmp_path, own=True, cfg={"check_update": None})[3] == []
    real = os.path.getmtime

    def getmtime(path):
        if str(path).endswith(".cinder-phoenix"):
            raise PermissionError(13, "Access is denied")
        return real(path)
    with mock.patch.object(cinder.os.path, "getmtime", getmtime):
        assert _newer(tmp_path)[::3] == ([], [])


def _patient(steps):
    """patient_call with a made-up script. steps: per 30 seconds what it writes as its news (None: nothing), or its exit code.
    Returns (the result, whether it was stopped, the minutes it took)."""
    now, steps, news, killed = [0.0], iter(steps), [], []

    class Script:
        def __init__(self, cmd, env, **kw):
            news.append(env["CINDER_CHECK_NEWS"])

        def wait(self, timeout: float = 0):
            if killed:
                return 1
            step = next(steps)
            if isinstance(step, int):
                return step
            now[0] += timeout
            if step:
                write(news[0], step)
                os.utime(news[0], (now[0], now[0]))
            raise cinder.subprocess.TimeoutExpired("powershell", timeout)

        def kill(self):
            killed.append(True)
    with mock.patch.object(cinder.subprocess, "Popen", Script), mock.patch.object(cinder.time, "monotonic", lambda: now[0]):
        rc = cinder.patient_call(["powershell"], {})
    assert not os.path.exists(news[0])
    return rc, bool(killed), now[0] / 60


def test_a_slow_download_goes_on_while_something_arrives():
    assert _patient(["download"] * 600 + [0]) == (0, False, 300)            # five hours
    assert _patient([None] * 60 + [5]) == (5, False, 30)
    assert _patient(["download"] * 200 + [None] * 99) == (cinder.CHECK_FAILED, True, 120)     # 100 minutes, then 20 without news
    assert _patient([None] * 999) == (cinder.CHECK_FAILED, True, 60)
    assert _patient(["asked"] + [None] * 999) == (cinder.CHECK_STOPPED, True, 60)       # nobody answers
    assert _patient(["asked"] * 300 + [0]) == (0, False, 150)               # answered, and then the download
    assert _patient(["asked"] * 9 + [5]) == (cinder.CHECK_ASKED, False, 4.5)    # which failed: the user was asked all the same
    assert _patient(["download"] * 9999) == (cinder.CHECK_FAILED, True, 12 * 60)        # not for ever
    assert _patient(["asked"] * 9999) == (cinder.CHECK_STOPPED, True, 12 * 60)


def test_the_script_and_the_launcher_agree_on_the_news():
    with open(os.path.join(REPO, "install", "install.ps1"), encoding="utf-8") as f:
        text = f.read()
    assert "WriteAllText($env:CINDER_CHECK_NEWS, $(if ($script:Asked) { 'asked' } else { 'download' }))" in text
    assert "$script:Asked = $true; Send-News; $choice = Gui-Choice $q $try $skip; Send-News }" in text


def test_what_discords_server_says(tmp_path):
    def answer(text):
        with mock.patch.object(cinder.updater, "open_url", lambda url, timeout: (urls.append(url), (io.BytesIO(text), url))[1]):
            return cinder.discord_out("stable", False)
    urls = []
    assert answer(b'{"full": {"host_version": [2, 0, 102999]}}') == (2, 0, 102999)
    assert "channel=stable&platform=win&arch=x64" in urls[0]
    for bad in (b"", b"[]", b"{}", b'{"full": {"host_version": "2.0"}}', b'{"full": {"host_version": ["..", 0, 1]}}'):
        try:
            got = answer(bad)
        except Exception:
            continue
        raise AssertionError(f"{bad} gave {got}")


def test_the_check_is_told_that_it_is_about_a_newer_discord(tmp_path):
    script, seen = write(str(tmp_path / "install.ps1"), "#"), []
    with mock.patch.object(cinder.subprocess, "call", lambda cmd, **kw: seen.append(kw["env"]) or 0), \
            mock.patch.object(cinder, "patient_call", lambda cmd, env: seen.append(env) or cinder.CHECK_STOPPED):
        assert cinder.check_update(script) == 0
        assert cinder.check_update(script, look="quiet") == cinder.CHECK_STOPPED
    assert seen[0] is None and seen[1]["CINDER_NEWER_DISCORD"] == "quiet" and "CINDER_OPENS_DISCORD" not in seen[1]


def test_watch_skips_a_paused_build(tmp_path):
    calls = _watch(tmp_path, [0], 2, cfg={"paused": "2.0.7"})
    assert calls == []


def test_watch_asks_again_for_a_paused_build_once_a_map_fits(tmp_path):
    script = write(str(tmp_path / "install.ps1"), "#")
    cfg = {"paused": "2.0.7", "check_update": script}
    # the check for a build it hasn't seen, then the look for a map, which finds none: nothing more for 6 hours
    calls = _watch(tmp_path, [0, 1], 3, cfg=cfg)
    assert ["-CheckUpdate" in c for c in calls] == [True, False]
    look = calls[1]
    assert look[look.index("--map-check") + 1] == "2.0.7" and "--source" in look and "--out" in look
    with mock.patch.object(cinder, "STATE_PATH", str(tmp_path / "launcher-state.json")):
        cinder.update_state(lambda st: st["paused_checked"].update(at=st["paused_checked"]["at"] - 7 * 3600))
    calls = _watch(tmp_path, [0, 0, 0], 3, cfg=cfg)     # a map fits: install.ps1 decides, as the list may say no
    assert ["-CheckUpdate" in c for c in calls] == [True, False, True]


def test_map_check_says_yes_only_when_a_map_fits(tmp_path):
    import types
    asked = []

    def fake(answer):
        def map_fits(source, out, name):
            asked.append((source, out, name))
            if isinstance(answer, Exception):
                raise answer
            return answer
        return mock.patch.dict(sys.modules, {"update": types.SimpleNamespace(map_fits=map_fits)})
    for answer, rc in ((True, 0), (False, 1), (OSError("gone"), 1)):
        with fake(answer):
            assert cinder.map_check("S", "O", "2.0.7") == rc
    assert asked == [("S", "O", "phoenix-2.0.7")] * 3
    with fake(True):
        assert cinder.map_check("S", "O", "..\\x") == 1 and len(asked) == 3   # not a version


# ---------------------------------------------------------------- discord:// (Replace mode)

def _url(cfg, reg, home=r"C:\Users\u\AppData\Local\Cinder"):
    writes = []
    done = cinder.reassert_url_handler(cfg, read=reg.get, write=lambda k, v: (writes.append((k, v)), reg.__setitem__(k, v)),
                                       home=home)
    return done, writes


CMD = r'"C:\Users\u\AppData\Local\Cinder\app\Cinder.exe" -- --url -- "%1"'
ICON = r'"C:\Users\u\AppData\Local\Cinder\app\Cinder.exe",0'
BUILD = r'C:\Users\u\AppData\Local\Cinder\builds\phoenix-2.0.7\Discord.exe'


def test_url_handler_taken_back_from_a_cinder_build():
    windows_only("the registry's C:\\ paths are matched with Windows' os.path")
    reg = {"shell\\open\\command": f'"{BUILD}" --url -- "%1"', "DefaultIcon": f'"{BUILD}",-1'}
    done, writes = _url({"url_handler": CMD, "url_icon": ICON}, reg)
    assert done == ["shell\\open\\command", "DefaultIcon"]
    assert reg == {"shell\\open\\command": CMD, "DefaultIcon": ICON}


def test_url_handler_leaves_discords_own_install_and_alongside_alone():
    stock = r'"C:\Users\u\AppData\Local\Discord\Discord.exe" --url -- "%1"'
    reg = {"shell\\open\\command": stock}
    assert _url({"url_handler": CMD}, reg) == ([], []) and reg["shell\\open\\command"] == stock
    reg = {"shell\\open\\command": f'"{BUILD}" --url -- "%1"'}
    assert _url({}, reg) == ([], [])                       # Alongside: no url_handler in launcher.json
    assert _url({"url_handler": CMD}, {"shell\\open\\command": CMD}) == ([], [])


def test_url_handler_of_another_channels_cinder_stays():
    """Cinder for PTB and for Canary live in folders inside stable's. Each takes the links back only from its own build."""
    windows_only("the registry's C:\\ paths are matched with Windows' os.path")
    home = r"C:\Users\u\AppData\Local\Cinder"
    channels = {"stable": (home, "Discord.exe"), "ptb": (home + r"\ptb", "DiscordPTB.exe"), "canary": (home + r"\canary", "DiscordCanary.exe")}
    for mine, (own, _) in channels.items():
        want = {"url_handler": f'"{own}\\app\\Cinder.exe" -- --url -- "%1"', "url_icon": f'"{own}\\app\\Cinder.exe",0'}
        for theirs, (folder, name) in channels.items():
            for exe in (f"{folder}\\builds\\phoenix-2.0.7\\{name}", f"{folder}\\app\\Cinder.exe"):
                for path in (exe, exe.upper()):
                    before = {"shell\\open\\command": f'"{path}" --url -- "%1"', "DefaultIcon": f'"{path}",-1'}
                    reg = dict(before)
                    done, _ = _url(want, reg, home=own)
                    assert done == (list(before) if mine == theirs else []), (mine, path)
                    assert reg == (dict(zip(before, want.values())) if mine == theirs else before), (mine, path)


def test_url_handler_that_is_not_text_stays():
    """The registry can hold a number, bytes or a list there. The watcher's round goes on."""
    for value in (5, 0, BUILD.encode(), [BUILD], "", None):
        reg = {"shell\\open\\command": value, "DefaultIcon": value}
        assert _url({"url_handler": CMD, "url_icon": ICON}, reg) == ([], []), value


def test_url_handler_taken_back_from_stock_discord_cinder_started():
    windows_only("the registry's C:\\ paths are matched with Windows' os.path")
    stock = r'"C:\Users\u\AppData\Local\Discord\phoenix-2.0.7\Discord.exe" --url -- "%1"'
    reg = {"shell\\open\\command": stock}
    done, _ = _url({"url_handler": CMD}, reg)
    assert done == [] and reg["shell\\open\\command"] == stock           # the user's own stock start
    done = cinder.reassert_url_handler({"url_handler": CMD}, read=reg.get, write=reg.__setitem__,
                                       home=r"C:\Users\u\AppData\Local\Cinder",
                                       stock_dirs=[r"C:\Users\u\AppData\Local\Discord"])
    assert done == ["shell\\open\\command"] and reg["shell\\open\\command"] == CMD
    ptb = r'"C:\Users\u\AppData\Local\DiscordPTB\phoenix-2.0.7\Discord.exe" --url -- "%1"'
    reg = {"shell\\open\\command": ptb}
    done = cinder.reassert_url_handler({"url_handler": CMD}, read=reg.get, write=reg.__setitem__,
                                       home=r"C:\Users\u\AppData\Local\Cinder",
                                       stock_dirs=[r"C:\Users\u\AppData\Local\Discord"])
    assert done == [] and reg["shell\\open\\command"] == ptb            # Discord PTB's own stays


# ---------------------------------------------------------------- --expand-brotli (install.ps1 on PS 5.1)

def _brotli():
    try:
        import brotli
        return brotli
    except ImportError:   # the pip module is a build dependency of Cinder.exe, not of these tests
        return None


def test_expand_brotli_round_trip(tmp_path):
    brotli = _brotli()
    if brotli is None:
        return
    raw = os.urandom(3 << 20) + b"files/Discord.exe" * 50000   # several 1 MiB reads
    src = write(str(tmp_path / "p.distro"), brotli.compress(raw, quality=1))
    dst = str(tmp_path / "p.tar")
    assert cinder.main(["--expand-brotli", src, dst]) == 0
    assert open(dst, "rb").read() == raw


def test_expand_brotli_truncated_fails_without_output(tmp_path):
    brotli = _brotli()
    if brotli is None:
        return
    packed = brotli.compress(os.urandom(200000), quality=1)
    src = write(str(tmp_path / "p.distro"), packed[:len(packed) // 2])
    dst = str(tmp_path / "p.tar")
    assert cinder.main(["--expand-brotli", src, dst]) == 1
    assert not os.path.exists(dst)
    src = write(str(tmp_path / "junk.distro"), b"not brotli at all" * 100)
    assert cinder.main(["--expand-brotli", src, dst]) == 1
    assert not os.path.exists(dst)


def test_expand_brotli_bad_args_never_launch(tmp_path):
    with mock.patch.object(cinder, "launch") as launch, mock.patch.object(cinder, "setup_logging") as logs:
        assert cinder.main(["--expand-brotli", "only-one"]) == 2
        assert cinder.main(["--expand-brotli", str(tmp_path / "missing"), str(tmp_path / "out")]) == 1
    launch.assert_not_called()
    logs.assert_not_called()
    assert not os.path.exists(tmp_path / "out")


REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def _decoder(tmp_path, programs, then, extra_path=""):
    """Runs install.ps1's choice of a brotli decoder in Windows PowerShell 5.1 with only these programs on the PATH.
    Gives what `then` prints, and what went into the log."""
    import re
    import subprocess as sp
    folder = tmp_path / "programs"
    folder.mkdir()
    for name, text in programs.items():
        (folder / name).write_text(text)
    source = open(os.path.join(REPO, "install", "install.ps1"), encoding="utf-8").read()
    parts = [re.search(rf"^function {n}\b.*?^\}}\n", source, re.S | re.M)[0]
             for n in ("Brotli-Decoder", "Find-Decoder", "Pwsh-Starts", "Invoke-Decoder", "Expand-Brotli", "Wait-Process-Ticking")]
    script = tmp_path / "decoder.ps1"
    script.write_text("Set-StrictMode -Version 2; $ErrorActionPreference = 'Stop'\n$script:Decoder = $null; $DryRun = $false\nfunction Log($t) { [Console]::Out.WriteLine(\"log: $t\") }\nfunction Tick($t) { }\n"
                      "function Human($n) { \"$n\" }\n" + "".join(parts) + then, encoding="utf-8-sig")
    system = os.path.join(os.environ["SystemRoot"], "System32")
    path = os.pathsep.join(p for p in (str(folder), extra_path, system) if p)
    r = sp.run([os.path.join(system, "WindowsPowerShell", "v1.0", "powershell.exe"), "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script)],
               env={**os.environ, "PATH": path}, stdin=sp.DEVNULL, capture_output=True, timeout=120)
    out = r.stdout.decode(errors="replace").splitlines()
    assert r.returncode == 0 and not r.stderr.strip(), (out, r.stderr)
    return [x for x in out if not x.startswith("log: ")], [x[5:] for x in out if x.startswith("log: ")]


def _windows_only():
    if os.name != "nt":
        raise unittest.SkipTest("install.ps1 is for Windows")


def test_the_installer_unpacks_only_with_a_pwsh_that_starts(tmp_path):
    _windows_only()
    node = {"node.cmd": "@exit /b 0\n"}
    for i, (programs, how, said) in enumerate((
            ({"pwsh.cmd": "@exit 7\n", **node}, "pwsh", 0),              # the control: this one starts
            ({"pwsh.exe": "not a program", **node}, "node", 1),          # can't be started at all, as when it is refused
            ({"pwsh.cmd": "@exit 5\n", **node}, "node", 1),              # starts and fails
            ({"pwsh.exe": "not a program"}, "cinder", 1),                # nothing else there: the release's Cinder.exe
            (node, "node", 0))):
        home = tmp_path / str(i)
        home.mkdir()
        # asked twice, as an install does: tried once
        out, log = _decoder(home, programs, "(Brotli-Decoder).how; (Brotli-Decoder).how\n")
        assert out == [how, how] and len(log) == said, (i, out, log)


def test_the_installer_has_the_answer_of_a_pwsh_that_has_already_ended(tmp_path):
    """On a busy computer it can end before the installer looks at it again."""
    _windows_only()
    late = "function Start-Process { $p = Microsoft.PowerShell.Management\\Start-Process @args; Start-Sleep -Milliseconds 500; $p }\n"
    out, log = _decoder(tmp_path, {"pwsh.cmd": "@exit 7\n"}, late + "Pwsh-Starts (Get-Command pwsh).Source\n")
    assert out == ["True"] and not log, (out, log)


def test_the_installer_does_not_wait_for_a_pwsh_that_hangs(tmp_path):
    _windows_only()
    busy = "@for /l %%i in (1,1,30000000) do @rem\n@exit 7\n"          # (minutes; stopped after one second)
    out, log = _decoder(tmp_path, {"pwsh.cmd": busy}, "Pwsh-Starts (Get-Command pwsh).Source 1000\n")
    assert out == ["False"] and len(log) == 1 and "no answer in 1 seconds" in log[0], (out, log)


def test_the_installer_unpacks_although_pwsh_does_not_start(tmp_path):
    """The whole way with a real decoder: node, which packs the file here too."""
    import shutil
    import subprocess as sp
    _windows_only()
    node = shutil.which("node")
    if not node:
        raise unittest.SkipTest("no node here")
    raw = os.urandom(100000) + b"files/Discord.exe" * 5000
    packed = sp.run([node, "-e", "process.stdout.write(require('zlib').brotliCompressSync(require('fs').readFileSync(0)))"],
                    input=raw, capture_output=True, check=True, timeout=120).stdout
    (tmp_path / "input file.distro").write_bytes(packed)
    late = ("$wait = ${function:Wait-Process-Ticking}\n"
            "function Wait-Process-Ticking { Start-Sleep -Milliseconds 500; & $wait @args }\n")
    out, log = _decoder(tmp_path, {"pwsh.exe": "not a program"},
                        late + f"Expand-Brotli '{tmp_path / 'input file.distro'}' '{tmp_path / 'output file.tar'}'\n", os.path.dirname(node))
    assert (tmp_path / "output file.tar").read_bytes() == raw and len(log) == 2, (out, log)
    assert "does not start" in log[0] and "with pwsh" not in log[1], log


def test_pwsh_unpacks_paths_with_spaces_and_apostrophes(tmp_path):
    import shutil
    _windows_only()
    pwsh, brotli = shutil.which("pwsh"), _brotli()
    if not pwsh or brotli is None:
        raise unittest.SkipTest("needs pwsh and the brotli module")
    source, target = tmp_path / "today's input.distro", tmp_path / "today's output.tar"
    raw = b"round trip" * 100
    source.write_bytes(brotli.compress(raw, quality=1))
    first, last = (str(p).replace("'", "''") for p in (source, target))
    out, log = _decoder(tmp_path, {}, f"Expand-Brotli '{first}' '{last}'\n", os.path.dirname(pwsh))
    assert target.read_bytes() == raw and log == [f"unpack {source} with pwsh"], (out, log)


def test_an_external_decoder_keeps_a_quick_failure_code(tmp_path):
    _windows_only()
    script = r"""
$wait = ${function:Wait-Process-Ticking}
function Wait-Process-Ticking { Start-Sleep -Milliseconds 500; & $wait @args }
try { Invoke-Decoder "$env:SystemRoot\System32\cmd.exe" @('/d', '/c', 'exit', '23') 'unpacking (test)' '' }
catch { $_.Exception.Message }
"""
    out, log = _decoder(tmp_path, {}, script)
    assert out == ["unpacking (test) failed (exit 23)"] and not log, (out, log)


def log_cases():
    with open(os.path.join(REPO, "runtime", "test", "log_cases.json"), encoding="utf-8") as f:
        return json.load(f)


def test_the_log_has_nothing_that_nobody_should_share(tmp_path):
    """launcher.log is shared when somebody asks for help (buildinfo.clean_log)."""
    cases = log_cases()
    assert len(cases) > 30
    for c in cases:
        assert buildinfo.clean_log(c["in"]) == c["out"]
    path = str(tmp_path / "launcher.log")
    before = list(cinder.log.handlers)
    try:
        cinder.setup_logging(path)
        try:
            open("/home/SECRET/nothing/here")  # private-check: ok, made up
        except OSError:
            cinder.log.error("failed: %s", cinder.traceback.format_exc())
        cinder.log.info("building %s for %s", r"C:\Users\SECRET\x", "https://site.example/SECRET?a=SECRET")  # private-check: ok, made up
        cinder.log.info("cinder launcher: %s", " ".join(["--runtime", "C:/users/SECRET-lane/x", "HTTPS://me:SECRET@site.example/x"]))
        for h in cinder.log.handlers:
            if isinstance(h, buildinfo.LogFile):
                h.doRollover()
        cinder.log.info("a new file")
    finally:
        for h in [h for h in cinder.log.handlers if h not in before]:
            cinder.log.removeHandler(h)
            if isinstance(h, buildinfo.LogFile):
                h.close()
    old, new = open(path + ".1", encoding="utf-8").read(), open(path, encoding="utf-8").read()
    assert "SECRET" not in old and "/home/~/nothing/here" in old and r"C:\Users\~\x for https://site.example" in old  # private-check: ok, made up
    assert old.startswith(buildinfo.LOG_FIRST) and new.startswith(buildinfo.LOG_FIRST) and new.count("\n") == 2


# How each log of Cinder's began before it had its first line.
OLD = {"vpcore": "12:00:01.250 SECRET\nmore SECRET\n", "launcher": "2026-12-22 12:00:01,250 INFO SECRET\nmore SECRET\n",
       "install": "\n===== 2026-12-22T12:00:01  install.sh SECRET  (ok)\nmore SECRET\n"}
OLD["cindercore"], OLD["cinder"], OLD["redirect"] = OLD["vpcore"], OLD["vpcore"], OLD["launcher"]


def test_what_a_log_begins_with(tmp_path):
    """And what isn't Cinder's stays: it isn't emptied, not written to, and not replaced by an older half."""
    with open(os.path.join(REPO, "runtime", "test", "log_starts.json"), encoding="utf-8") as f:
        cases = json.load(f)
    assert len(cases) > 25
    for i, c in enumerate(cases):
        assert buildinfo.log_start(c["log"], c["text"].encode()) == c["is"], c
        home = tmp_path / str(i)
        path = home / c["log"]
        path.parent.mkdir(parents=True)
        path.write_bytes(c["text"].encode())
        refused = buildinfo.restart_old_logs(str(home))
        kept = path.read_bytes() == c["text"].encode()
        assert (kept, refused) == {"older": (False, []), "foreign": (True, [c["log"]])}.get(c["is"], (True, [])), c
        if c["is"] == "foreign" and not c["log"].endswith(".1"):
            try:
                buildinfo.LogFile(str(home), c["log"]).close()
                assert False, c
            except buildinfo.NotALog:
                pass
            assert path.read_bytes() == c["text"].encode(), c
    home = tmp_path / "older half"
    home.mkdir()
    (home / "launcher.log.1").write_text("my rocket\n")
    h = buildinfo.LogFile(str(home), "launcher.log")
    h.stream.write("x\n")
    h.doRollover()
    h.close()
    assert (home / "launcher.log.1").read_text() == "my rocket\n" and (home / "launcher.log").read_text() == buildinfo.LOG_FIRST


def test_every_log_from_before_is_started_again(tmp_path):
    """Once, whichever of Cinder's programs starts first: cindercore.log, vpcore.log and cinder.log too, the older halves, all channels."""
    logs = [os.path.join(folder, name + end) for folder in ("", "ptb", "canary")
            for name in ("cindercore", "vpcore", "cinder", "launcher", "redirect", "install") for end in (".log", ".log.1")]
    for d in ("ptb", "canary"):
        os.makedirs(tmp_path / d)
    for p in logs:
        (tmp_path / p).write_text(OLD[os.path.basename(p).split(".")[0]])
    (tmp_path / "settings.json").write_text("{}")
    os.remove(tmp_path / "vpcore.log.1")
    buildinfo.restart_old_logs(str(tmp_path))
    assert not os.path.exists(tmp_path / "vpcore.log.1") and (tmp_path / "settings.json").read_text() == "{}"
    logs.remove("vpcore.log.1")
    for p in logs:
        assert (tmp_path / p).read_bytes() == buildinfo.LOG_FIRST.encode()
        with open(tmp_path / p, "a") as f:
            f.write("new\n")
    ids = tmp_path / "vpcore.log"   # with log-ids.txt
    ids.write_text(buildinfo.LOG_NOTE + "DON'T SHARE IT\n1\n")
    (tmp_path / "install.log").write_text("Cinder's log. No names, texts, links or ids\nSECRET\n")   # the first of its kind
    buildinfo.restart_old_logs(str(tmp_path))
    assert ids.read_text().endswith("\n1\n") and (tmp_path / "install.log").read_text() == buildinfo.LOG_FIRST
    assert all((tmp_path / p).read_text() == buildinfo.LOG_FIRST + "new\n" for p in logs if p not in ("vpcore.log", "install.log"))
    buildinfo.restart_old_logs(str(tmp_path / "nothing"))


def not_logs(folder):
    """Puts something else where logs should be: {name: a check that it is untouched}. All of it in this folder, which the
    test has just made, and so is what the links point to."""
    letter, made = os.path.join(folder, "letter.txt"), {}
    with open(letter, "w") as f:
        f.write("12:00 my own letter\n")
    same = lambda: open(letter).read() == "12:00 my own letter\n"
    os.link(letter, os.path.join(folder, "launcher.log"))
    os.link(letter, os.path.join(folder, "cindercore.log"))
    made["launcher.log"] = made["cindercore.log"] = lambda: same() and os.stat(letter).st_nlink == 3
    os.mkdir(os.path.join(folder, "redirect.log"))
    made["redirect.log"] = lambda: os.path.isdir(os.path.join(folder, "redirect.log")) and not os.listdir(os.path.join(folder, "redirect.log"))
    try:        # needs a privilege on Windows
        os.symlink("letter.txt", os.path.join(folder, "install.log"))
        os.symlink("nothing", os.path.join(folder, "cinder.log"))
        made["install.log"] = lambda: same() and os.path.islink(os.path.join(folder, "install.log"))
        made["cinder.log"] = lambda: os.path.islink(os.path.join(folder, "cinder.log")) and not os.path.exists(os.path.join(folder, "nothing"))
    except OSError:
        pass
    if os.name == "nt" or os.geteuid() != 0:        # root can write anything
        path = os.path.join(folder, "vpcore.log")
        with open(path, "w") as f:
            f.write("12:00 read only\n")
        os.chmod(path, 0o400)
        made["vpcore.log"] = lambda: open(path).read() == "12:00 read only\n"
    return made


def folder_link(target, link):
    if os.name == "nt":
        import _winapi
        _winapi.CreateJunction(target, link)     # needs no privilege
    else:
        os.symlink(target, link)


def test_only_a_plain_file_with_one_name_is_a_log(tmp_path):
    """Writing through a link would change somebody's own file."""
    home = str(tmp_path)
    made = not_logs(home)
    assert sorted(buildinfo.restart_old_logs(home)) == sorted(made)
    for name, untouched in made.items():
        for create in (True, False):
            try:
                os.close(buildinfo.open_log(home, name, create))
                assert False, name
            except buildinfo.NotALog:
                pass
        try:
            buildinfo.LogFile(home, name).close()
            assert False, name
        except buildinfo.NotALog:
            pass
        assert untouched(), name
        assert not buildinfo._is_plain(home if os.name == "nt" else None, name if os.name == "nt" else os.path.join(home, name)) or name == "vpcore.log", name


def test_a_launcher_without_a_log_says_so_once_and_goes_on(tmp_path):
    import contextlib as cl, io, logging
    home = str(tmp_path)
    made = not_logs(home)
    log, said = logging.getLogger("cinder-test-no-log"), io.StringIO()
    log.propagate = False
    with cl.redirect_stderr(said):
        buildinfo.log_to(log, home, "launcher.log")
        for i in range(3):
            log.warning("line %d", i)
    log.handlers.clear()
    assert said.getvalue().count("launcher.log isn't written") == 1 and "line" not in said.getvalue(), said.getvalue()
    assert all(untouched() for untouched in made.values())
    # In a folder where only the others are odd, this one has the log, and says it about them.
    other = tmp_path / "other"
    other.mkdir()
    (other / "letter.txt").write_text("my own letter\n")
    os.link(other / "letter.txt", other / "vpcore.log")
    buildinfo.log_to(log, str(other), "launcher.log")
    for h in log.handlers:
        h.close()
    log.handlers.clear()
    text = (other / "launcher.log").read_text()
    assert text.count("vpcore.log isn't a plain file or folder of Cinder's") == 1 and (other / "letter.txt").read_text() == "my own letter\n"


def test_cinders_folder_may_be_a_link_to_another_disk(tmp_path):
    disk, link = tmp_path / "disk", tmp_path / "Cinder"
    disk.mkdir()
    (disk / "vpcore.log").write_text(OLD["vpcore"])
    folder_link(str(disk), str(link))
    assert buildinfo.restart_old_logs(str(link)) == []
    assert (disk / "vpcore.log").read_text() == buildinfo.LOG_FIRST
    h = buildinfo.LogFile(str(link), "launcher.log")
    h.doRollover()
    h.close()
    assert sorted(os.listdir(disk)) == ["launcher.log", "launcher.log.1", "vpcore.log"]


def linked_channel(home, projects):
    """Makes the folder home with a link ptb in it to projects, where files are that only have the names of logs."""
    home.mkdir(parents=True)
    projects.mkdir()
    mine = {"install.log": "12:00 my own build\n", "launcher.log": "my rocket\n", "launcher.log.1": "", "vpcore.log.1": "x" * 2_000_000}
    for name, text in mine.items():
        (projects / name).write_text(text)
    folder_link(str(projects), str(home / "ptb"))
    return lambda: sorted(os.listdir(projects)) == sorted(mine) and all((projects / n).read_text() == t for n, t in mine.items())


def test_a_channels_folder_may_not_be_a_link(tmp_path):
    """Behind one can be any folder, and names like install.log exist in many. It is named once, and not each file."""
    import contextlib as cl, io, logging
    home = tmp_path / "Cinder"
    untouched = linked_channel(home, tmp_path / "projects")
    (home / "canary").write_text("a file\n")
    assert buildinfo.restart_old_logs(str(home)) == ["ptb", "canary"]
    for name in ("ptb/install.log", "ptb/launcher.log", "ptb/new.log", "canary/launcher.log"):
        for create in (True, False):
            try:
                os.close(buildinfo.open_log(str(home), name, create))
                assert False, name
            except buildinfo.NotAFolder:
                pass
    assert untouched() and (home / "canary").read_text() == "a file\n"
    log, said = logging.getLogger("cinder-test-channel"), io.StringIO()
    log.propagate = False
    try:
        # Discord's stable version: its own log says it once.
        buildinfo.log_to(log, str(home), "launcher.log")
        for h in log.handlers:
            h.close()
        log.handlers.clear()
        text = (home / "launcher.log").read_text()
        assert text.count("ptb") == 1 and text.count("canary") == 1, text
        # PTB: there is no log.
        with cl.redirect_stderr(said):
            buildinfo.log_to(log, str(home), "ptb/launcher.log")
            log.warning("a line")
        assert said.getvalue().count("ptb/launcher.log isn't written") == 1 and "a line" not in said.getvalue(), said.getvalue()
    finally:
        log.handlers.clear()
    assert untouched()
    # The same through a link to the whole folder, and a plain channel's folder works.
    folder_link(str(home), str(tmp_path / "Cinder link"))
    assert buildinfo.restart_old_logs(str(tmp_path / "Cinder link")) == ["ptb", "canary"] and untouched()
    os.remove(home / "canary")
    os.mkdir(home / "canary")
    h = buildinfo.LogFile(str(home), "canary/launcher.log")
    h.doRollover()
    h.close()
    assert sorted(os.listdir(home / "canary")) == ["launcher.log", "launcher.log.1"]


def test_the_launcher_of_a_channel_checks_its_folder(tmp_path):
    """Its own home is the folder that may not be a link."""
    import contextlib as cl, io
    untouched = linked_channel(tmp_path / "Cinder", tmp_path / "projects")
    said, before = io.StringIO(), list(cinder.log.handlers)
    try:
        with mock.patch.object(cinder, "LOCAL", str(tmp_path)), mock.patch.object(cinder, "LOG_PATH", os.path.join(str(tmp_path), "Cinder", "ptb", "launcher.log")), \
                cl.redirect_stderr(said):
            cinder.setup_logging()
            cinder.log.info("a line")
    finally:
        for h in [h for h in cinder.log.handlers if h not in before]:
            cinder.log.removeHandler(h)
            h.close()
    assert untouched() and said.getvalue().count("ptb/launcher.log isn't written") == 1, said.getvalue()


def powershells(found=[]):
    """The PowerShells here that really start: Windows PowerShell 5.1, which Windows brings and install.ps1 has to work in, and
    pwsh when there is one. A pwsh from the Store can be on the PATH and still be refused (access denied) or hang. Tried once
    for all tests. Without 5.1 they fail: skipped, nobody would notice."""
    import shutil
    import subprocess as sp
    import warnings
    if os.name == "nt" and not found:
        for exe in ("powershell", "pwsh"):
            if not shutil.which(exe):
                continue
            try:
                why = sp.run([exe, "-NoProfile", "-Command", "exit 7"], stdin=sp.DEVNULL, stdout=sp.DEVNULL, stderr=sp.DEVNULL, timeout=60).returncode
            except (OSError, sp.TimeoutExpired) as e:
                why = e
            if why == 7:
                found.append(exe)
            else:
                warnings.warn(f"{exe} is on the PATH but doesn't start ({why}): the installer's tests run without it")
        assert "powershell" in found, "Windows PowerShell doesn't start here"
    return found


def test_a_pwsh_that_does_not_start_is_left_out():
    import subprocess as sp
    import types, warnings
    for bad in (PermissionError(13, "Access is denied"), sp.TimeoutExpired("pwsh", 60), 1):
        tried = []

        def run(argv, **kw):
            assert kw["timeout"]
            tried.append(argv[0])
            if argv[0] == "pwsh" and isinstance(bad, Exception):
                raise bad
            return types.SimpleNamespace(returncode=bad if argv[0] == "pwsh" else 7)
        found = []
        with mock.patch.object(os, "name", "nt"), mock.patch("shutil.which", lambda exe: exe), mock.patch.object(sp, "run", run), \
                warnings.catch_warnings(record=True) as said:
            warnings.simplefilter("always")
            assert powershells(found) == ["powershell"] == powershells(found)
        assert tried == ["powershell", "pwsh"] and len(said) == 1 and "pwsh is on the PATH" in str(said[0].message)


def test_the_installers_leave_a_linked_channel_alone(tmp_path):
    import shutil
    import subprocess as sp
    shells = ([shutil.which("sh")] if shutil.which("sh") else []) + powershells()
    if not shells:
        raise unittest.SkipTest("neither sh nor PowerShell")
    for shell in shells:
        root = tmp_path / os.path.splitext(os.path.basename(shell))[0]
        home = root / "Cinder"
        untouched = linked_channel(home, root / "projects")
        (root / "said.txt").write_text("a line\n")
        if shell == shells[0] and shutil.which("sh"):       # one folder for all channels: it never looks into that one
            source = open(os.path.join(REPO, "install", "install.sh"), encoding="utf-8").read()
            (root / "run.sh").write_bytes((source[source.index("clean_log() {"):source.index("say() { printf")] +
                                           'log=said.txt action=install state_dir="$PWD/Cinder"; keep_run_log 0\n').encode())
            r = sp.run([shell, "run.sh"], cwd=root, stdin=sp.DEVNULL, capture_output=True, text=True)
            named = 0
        else:
            source = open(os.path.join(REPO, "install", "install.ps1"), encoding="utf-8").read()
            (root / "run.ps1").write_text("function W { Write-Output ($args -join ' ') }\n" + source[source.index("function Log-Keep-Path"):source.index("function Banner")] + """
$script:LogPath = Join-Path $PWD 'said.txt'; $script:LocalAppData = "$PWD"
$script:CinderHome = Join-Path $script:LocalAppData 'Cinder'; Keep-Log 'ok'; Write-Output 'NOW PTB'
$script:CinderHome = Join-Path $script:CinderHome 'ptb'; Keep-Log 'ok'
""", encoding="utf-8-sig")
            r = sp.run([shell, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "run.ps1"], cwd=root, stdin=sp.DEVNULL, capture_output=True, text=True)
            named = 1
        said = r.stdout + r.stderr
        assert untouched(), (shell, said)
        stable, _, ptb = said.partition("NOW PTB")
        assert stable.count("isn't a plain folder") == named and ptb.count("This run isn't logged") == named and ptb.count("isn't a plain folder") == named, (shell, said)
        assert (home / "install.log").read_text(encoding="utf-8").count("a line") == 1, (shell, said)


def test_a_full_log_never_moves_over_something_else(tmp_path):
    letter, path = tmp_path / "letter.txt", tmp_path / "launcher.log"
    letter.write_text("my own letter\n")
    os.link(letter, str(path) + ".1")
    import logging
    h = buildinfo.LogFile(str(tmp_path), "launcher.log")
    for i in range(3):
        h.emit(logging.LogRecord("x", logging.INFO, "", 0, "old %d", (i,), None))
    h.doRollover()
    h.emit(logging.LogRecord("x", logging.INFO, "", 0, "new", (), None))
    h.close()
    text = path.read_text()
    assert text.startswith(buildinfo.LOG_FIRST) and "new" in text and "old" not in text
    assert letter.read_text() == "my own letter\n" and os.stat(letter).st_nlink == 2


def test_two_helpers_in_a_row_both_stay_in_the_log(tmp_path):
    """Linux: buildinfo.py FOLDER <what a helper said, the first time into no log or an empty one."""
    import subprocess as sp
    tool = os.path.join(REPO, "patcher", "buildinfo.py")
    for case in ("none", "empty"):
        home = tmp_path / case
        home.mkdir()
        if case == "empty":
            (home / "launcher.log").write_text("")
        for said in ("first /home/SECRET/x\n", "second https://site.example/SECRET\n"):  # private-check: ok, made up
            r = sp.run([sys.executable, tool, str(home)], input=said.encode(), capture_output=True)
            assert r.returncode == 0, r.stderr
        assert (home / "launcher.log").read_text() == buildinfo.LOG_FIRST + "first /home/~/x\nsecond https://site.example\n"  # private-check: ok, made up
    home = tmp_path / "link"
    home.mkdir()
    (home / "letter.txt").write_text("my own letter\n")
    os.link(home / "letter.txt", home / "launcher.log")
    r = sp.run([sys.executable, tool, str(home)], input=b"x\n", capture_output=True, text=False)
    assert r.returncode == 1 and b"launcher.log isn't written" in r.stderr and (home / "letter.txt").read_text() == "my own letter\n"


def test_the_installers_never_write_through_a_link(tmp_path):
    import re, shutil
    import subprocess as sp
    ran = 0
    run_sh, run_ps = shutil.which("sh"), powershells()
    for shell in ([run_sh] if run_sh else []) + run_ps:
        root = tmp_path / os.path.splitext(os.path.basename(shell))[0]
        odd, fine = root / "a" / "Cinder", root / "disk"
        (root / "b").mkdir(parents=True)
        odd.mkdir(parents=True)
        fine.mkdir()
        made = not_logs(str(odd))
        (fine / "install.log").write_text(OLD["install"])
        (fine / "launcher.log").write_text(OLD["launcher"])
        (fine / "vpcore.log").write_text("12:00 my own letter\n")
        (fine / "cindercore.log").write_text("12:00 my own letter\n")
        folder_link(str(fine), str(root / "b" / "Cinder"))
        (root / "said.txt").write_text("a line from /home/SECRET/x\n")  # private-check: ok, made up
        if shell == run_sh:
            source = open(os.path.join(REPO, "install", "install.sh"), encoding="utf-8").read()
            part = source[source.index("clean_log() {"):source.index("say() { printf")] + source[source.index("folded() {"):source.index("# asked ")]
            script = part + 'log=said.txt action=install\nfor state_dir in "$PWD/a/Cinder" "$PWD/b/Cinder" "$PWD/b/Cinder"; do keep_run_log 0; done\n' \
                'mkdir dry; ln said.txt dry/log; dry_run=1 CINDER_TEST_LOG="$PWD/dry/log"; keep_run_log 0; CINDER_TEST_LOG="$PWD/dry/new"; keep_run_log 0\n'
            (root / "run.sh").write_bytes(script.encode())
            r = sp.run([shell, "run.sh"], cwd=root, stdin=sp.DEVNULL, capture_output=True, text=True)
        else:
            source = open(os.path.join(REPO, "install", "install.ps1"), encoding="utf-8").read()
            part = source[source.index("function Log-Keep-Path"):source.index("function Banner")]
            script = "function W { Write-Output ($args -join ' ') }\n" + part + """
$script:LogPath = Join-Path $PWD 'said.txt'
foreach ($h in 'a', 'b', 'b') { $script:LocalAppData = Join-Path $PWD $h; $script:CinderHome = Join-Path $script:LocalAppData 'Cinder'; Keep-Log 'ok' }
New-Item -ItemType Directory dry | Out-Null; New-Item -ItemType HardLink -Path dry/log -Target said.txt | Out-Null
$DryRun = $true; $env:CINDER_TEST_LOG = Join-Path $PWD 'dry/log'; Keep-Log 'ok'; $env:CINDER_TEST_LOG = Join-Path $PWD 'dry/new'; Keep-Log 'ok'
"""
            (root / "run.ps1").write_text(script, encoding="utf-8-sig")
            r = sp.run([shell, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "run.ps1"], cwd=root, stdin=sp.DEVNULL, capture_output=True, text=True)
        said = r.stdout + r.stderr
        for name, untouched in made.items():
            assert untouched(), (shell, name, said)
        if "install.log" in made:
            assert "not logged" in said or "isn't logged" in said, (shell, said)
        assert (fine / "vpcore.log").read_text() == (fine / "cindercore.log").read_text() == "12:00 my own letter\n", (shell, said)
        text = (fine / "install.log").read_text(encoding="utf-8")
        assert text.startswith(buildinfo.LOG_FIRST) and text.count("a line from /home/~/x") == 2 and "SECRET" not in text, (shell, text, said)  # private-check: ok, made up
        assert (root / "said.txt").read_text() == "a line from /home/SECRET/x\n" and (root / "dry" / "new").read_text(encoding="utf-8").startswith(buildinfo.LOG_FIRST), (shell, said)  # private-check: ok, made up
        assert not [n for d in (odd, fine, root / "dry") for n in os.listdir(d) if n.startswith(".log")], shell
        ran += 1
    if not ran:
        raise unittest.SkipTest("neither sh nor PowerShell")


def test_the_installers_know_their_own_logs(tmp_path):
    """What a log begins with, and that somebody's own install.log is left alone."""
    import shutil
    import subprocess as sp
    with open(os.path.join(REPO, "runtime", "test", "log_starts.json"), encoding="utf-8") as f:
        cases = json.load(f)
    for i, c in enumerate(cases):
        p = tmp_path / "starts" / str(i) / os.path.basename(c["log"])
        p.parent.mkdir(parents=True)
        p.write_bytes(c["text"].encode())
    names = [f"starts/{i}/{os.path.basename(c['log'])}" for i, c in enumerate(cases)]
    ran, sh = 0, shutil.which("sh")
    for shell in ([sh] if sh else []) + powershells():
        home = tmp_path / f"home{ran}" / "Cinder"
        home.mkdir(parents=True)
        (home / "install.log").write_text("my own build of a kitchen\n")
        (tmp_path / "said.txt").write_text("a line\n")
        if shell == sh:
            source = open(os.path.join(REPO, "install", "install.sh"), encoding="utf-8").read()
            (tmp_path / "run.sh").write_bytes((source[source.index("clean_log() {"):source.index("say() { printf")] + source[source.index("folded() {"):source.index("# asked ")] + "for f in " + " ".join(names) +
                f'; do log_start "$f"; done\necho NOW\nlog=said.txt action=install state_dir="$PWD/home{ran}/Cinder"; keep_run_log 0\n').encode())
            r = sp.run([shell, "run.sh"], cwd=tmp_path, stdin=sp.DEVNULL, capture_output=True, text=True)
        else:
            source = open(os.path.join(REPO, "install", "install.ps1"), encoding="utf-8").read()
            (tmp_path / "run.ps1").write_text("function W { Write-Output ($args -join ' ') }\n" + source[source.index("function Log-Keep-Path"):source.index("function Banner")] +
                "\nforeach ($f in '" + "', '".join(names) + f"') {{ Get-LogStart (Join-Path $PWD $f) }}\nWrite-Output NOW\n$script:LogPath = Join-Path $PWD 'said.txt'\n"
                f"$script:LocalAppData = Join-Path $PWD 'home{ran}'; $script:CinderHome = Join-Path $script:LocalAppData 'Cinder'; Keep-Log 'ok'\n", encoding="utf-8-sig")
            r = sp.run([shell, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "run.ps1"], cwd=tmp_path, stdin=sp.DEVNULL, capture_output=True, text=True)
        starts, _, rest = (r.stdout + r.stderr).partition("NOW")
        assert starts.split() == [c["is"] for c in cases], (shell, [(c, g) for c, g in zip(cases, starts.split()) if g != c["is"]], r.stderr)
        assert (home / "install.log").read_text() == "my own build of a kitchen\n" and "a log of Cinder" in rest, (shell, rest)
        ran += 1
    if not ran:
        raise unittest.SkipTest("neither sh nor PowerShell")


def test_the_first_line_is_the_same_everywhere():
    """Else one program would empty the logs of another at every start."""
    for path in ("runtime/core/log_clean.h", "install/install.sh", "install/install.ps1"):
        text = open(os.path.join(REPO, path), encoding="utf-8").read()
        assert '"' + buildinfo.LOG_NOTE + '"' in text and "No names, texts, links or ids" in text, path


def test_the_installers_clean_their_logs_the_same_way(tmp_path):
    import re, shutil
    import subprocess as sp   # the real one
    cases = log_cases()
    lines = "".join(c["in"] + "\n" for c in cases)
    (tmp_path / "in.txt").write_bytes(lines.encode())
    ran = 0
    sh = shutil.which("sh")
    if sh:
        source = open(os.path.join(REPO, "install", "install.sh"), encoding="utf-8").read()
        (tmp_path / "clean.sh").write_bytes((re.search(r"^clean_log\(\) \{\n.*?^\}\n", source, re.S | re.M)[0] + "clean_log <in.txt\n").encode())
        got = sp.run([sh, "clean.sh"], cwd=tmp_path, stdin=sp.DEVNULL, capture_output=True).stdout.decode().splitlines()
        assert got == [c["out"] for c in cases]
        ran += 1
    for exe in powershells():
        source = open(os.path.join(REPO, "install", "install.ps1"), encoding="utf-8").read()
        (tmp_path / "clean.ps1").write_text(re.search(r"^function Clean-Log.*?^\}\n", source, re.S | re.M)[0] +
                                            "Get-Content -LiteralPath in.txt -Encoding UTF8 | ForEach-Object { Clean-Log $_ }\n", encoding="utf-8-sig")
        got = sp.run([exe, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "clean.ps1"], cwd=tmp_path, stdin=sp.DEVNULL, capture_output=True).stdout.decode().splitlines()
        assert got == [c["out"] for c in cases], exe
        ran += 1
    if not ran:
        raise unittest.SkipTest("neither sh nor PowerShell")


def test_the_own_home_folder_is_never_in_a_log(tmp_path, monkeypatch):
    """Whatever its name is: with a space, somewhere else, or with characters that sed and re give a meaning."""
    if not sys.platform.startswith("linux"):
        raise unittest.SkipTest("Linux only")
    import re
    import subprocess as sp   # the real one
    source = open(os.path.join(REPO, "install", "install.sh"), encoding="utf-8").read()
    (tmp_path / "clean.sh").write_text(re.search(r"^clean_log\(\) \{\n.*?^\}\n", source, re.S | re.M)[0] + "HOME=$1\nclean_log\n")
    env = dict(os.environ)
    link, real = tmp_path / "link me", tmp_path / "far away" / "some one"
    real.mkdir(parents=True)
    link.symlink_to(real)
    homes = {"/home/some one": "/home/~", "/home/one": "/home/~", "/var/home/some one": "/var/home/~", "/srv/people/some one": "~", "/root": "~",  # private-check: ok, made up
             "/home/some one/": "/home/~", "/srv/s\u00f6me \u00f6ne": "~",  # private-check: ok, made up
             r"/srv/a!b&c [x] (y)+*?.^${1,2}|\z\1": "~", "/home/a!&\\1 b]": "/home/~", str(link): "~"}  # private-check: ok, made up
    for home, short in homes.items():
        monkeypatch.setenv("HOME", home)
        at = home.rstrip("/")
        lines = {f"saved {at}/.local/share/cinder/install.log": f"saved {short}/.local/share/cinder/install.log",
                 f'open("{at}"): no such folder': f'open("{short}"): no such folder', f"in {at}": f"in {short}",
                 f"PATH={at}/bin:{at}/b:/usr/bin": f"PATH={short}/bin:{short}/b:/usr/bin", f"{at}{at}/x": f"{short}{short}/x",
                 f"file://{at}/x": "file://", "nothing of it": "nothing of it"}
        if home == str(link):
            lines[f"in {real}/x"] = "in ~/x"
        assert [buildinfo.clean_log(line) for line in lines] == list(lines.values()), home
        ran = sp.run(["sh", str(tmp_path / "clean.sh"), home], env=env, input="".join(line + "\n" for line in lines).encode(), capture_output=True)
        assert ran.stdout.decode().splitlines() == list(lines.values()) and not ran.stderr, (home, ran.stderr)
    for home, line in (("/root", "/rootfs/x"), ("/", "/usr/bin/x"), ("", "/usr/bin/x"), ("some", "some thing"), ("/a\nb", "/a and b")):
        monkeypatch.setenv("HOME", home)
        ran = sp.run(["sh", str(tmp_path / "clean.sh"), home], env=env, input=line.encode() + b"\n", capture_output=True)
        assert buildinfo.clean_log(line) == line == ran.stdout.decode().rstrip("\n") and not ran.stderr, (home, ran)
    monkeypatch.delenv("HOME")
    assert buildinfo.clean_log("/usr/bin/x") == "/usr/bin/x"


# ---------------------------------------------------------------- PTB and canary

def test_check_build_of_a_ptb_install(tmp_path):
    src_dir = str(tmp_path / "DiscordPTB" / "phoenix-2.0.101966")
    write(os.path.join(src_dir, "DiscordPTB.exe"), "ptb exe")
    write(os.path.join(src_dir, "DiscordHookHelper.exe"), "helper")
    runtime = write(str(tmp_path / "runtime" / "cindercore.dll"), "runtime v1")
    build = str(tmp_path / "builds" / "phoenix-2.0.101966")
    info = {"version": "phoenix-2.0.101966", "status": "ok", "runtime": True, "app_access": False,
            "sources": {"DiscordPTB.exe": sha(b"ptb exe")}, "runtime_sha256": sha(b"runtime v1"),
            "patcher_sha256": PHASH}
    write(os.path.join(build, "build.json"), json.dumps(info))
    for f in ("DiscordPTB.exe", "cindercore.dll", "vp-symbols.json"):
        write(os.path.join(build, f), "patched")
    assert buildinfo.pick_version(os.path.dirname(src_dir)) == "phoenix-2.0.101966"
    assert check(build, src_dir, runtime) is None
    assert cinder.app_exe_path(build) == os.path.join(build, "DiscordPTB.exe")
    write(os.path.join(src_dir, "DiscordPTB.exe"), "ptb exe 2")
    assert check(build, src_dir, runtime) == "official DiscordPTB.exe changed"


def test_channel_from_args_and_install_folder():
    local = cinder.LOCAL
    assert cinder.channel_from(["--channel", "PTB"]) == "ptb"
    assert cinder.channel_from(["--channel=canary", "--watch"]) == "canary"
    assert cinder.channel_from(["--", "--channel", "ptb"]) == "stable"         # Discord's arguments
    assert cinder.channel_from([], os.path.join(local, "Cinder", "ptb", "app", "Cinder.exe")) == "ptb"
    assert cinder.channel_from([], os.path.join(local, "Cinder", "canary", "updates", "1.0", "Cinder.exe")) == "canary"
    assert cinder.channel_from([], os.path.join(local, "Cinder", "app", "Cinder.exe")) == "stable"
    assert cinder.channel_from([], os.path.join(local, "Other", "ptb", "Cinder.exe")) == "stable"


def test_use_channel_moves_the_launcher_files():
    try:
        cinder.use_channel("ptb")
        home = os.path.join(cinder.LOCAL, "Cinder", "ptb")
        assert cinder.CINDER_HOME == home and cinder.DEFAULT_OUT == os.path.join(home, "builds")
        assert {os.path.dirname(p) for p in (cinder.LOG_PATH, cinder.CONFIG_PATH, cinder.STATE_PATH,
                                             cinder.RECORD_PATH, cinder.PROGRESS_PATH, cinder.DETAIL_PATH)} == {home}
        assert cinder.DISCORD_SOURCE.endswith("DiscordPTB") and cinder.LNK_NAME == "Cinder PTB"
        assert "--channel" in cinder.self_command("--build-only") or buildinfo.FROZEN
    finally:
        cinder.use_channel("stable")
    assert cinder.CINDER_HOME == os.path.join(cinder.LOCAL, "Cinder") and cinder.LNK_NAME == "Cinder"
    assert cinder.DISCORD_SOURCE == buildinfo.DEFAULT_SOURCE


def test_the_paused_update_question_writes_an_install_request_only_on_yes(tmp_path):
    # updater.tick's ask() while Cinder is paused: a window on its own thread; Yes is an "install"
    # request naming the release and Discord build shown, No writes nothing.
    home = str(tmp_path / "home")
    os.makedirs(home)
    request = os.path.join(home, "update-request.json")
    for answer, want in ((cinder.IDYES, "install"), (7, None)):   # 7: IDNO
        boxes = []
        with mock.patch.object(cinder, "CINDER_HOME", home), \
                mock.patch.object(cinder, "message_box", lambda text, flags: boxes.append((text, flags)) or answer), \
                mock.patch.object(cinder.threading, "Thread", lambda target, **k: mock.Mock(start=target)):
            cinder.ask_paused_update({"version": "0.15.0", "build": "0.15.0+def", "discord": "2.0.7"})
        assert len(boxes) == 1 and "0.15.0 (build 0.15.0+def)" in boxes[0][0] and "2.0.7" in boxes[0][0]
        assert boxes[0][1] & cinder.MB_YESNO and boxes[0][1] & cinder.MB_DEFBUTTON2   # No is the default
        got = json.load(open(request)) if os.path.exists(request) else {}
        assert got.get("action") == want
        if want:   # the yes names what was shown: tick counts it only for that release and build
            assert (got["version"], got["build"], got["discord"]) == ("0.15.0", "0.15.0+def", "2.0.7")
        if os.path.exists(request):
            os.remove(request)


def test_the_installer_window_knows_what_compat_says_about_access(tmp_path):
    """installer/build.py access_versions: every version with a gate flag, read by installer.cpp line by line."""
    import importlib.util
    repo = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    spec = importlib.util.spec_from_file_location("installer_build", os.path.join(repo, "installer", "build.py"))
    build = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(build)
    compat = tmp_path / "compat.json"
    compat.write_text(json.dumps({
        "windows-x86_64": {"builds": {"2.0.1": {"gate": True}, "2.0.2": {"gate": False}, "2.0.3": {}, "2.0.4": {"gate": True}}},
        "linux-x86_64": {"builds": {"2.0.5": {"gate": True}}}}))
    assert build.access_versions(str(compat)) == "2.0.1 yes\n2.0.2 no\n2.0.4 yes\n"
    build.access_versions()   # the repo's own list can be read


if __name__ == "__main__":  # minimal runner when pytest is not installed
    import inspect, pathlib, tempfile, traceback
    failed = skipped = 0
    tests = [(n, f) for n, f in sorted(globals().items()) if n.startswith("test_") and callable(f)]
    for n, f in tests:
        with tempfile.TemporaryDirectory() as d:
            try:
                f(*([pathlib.Path(d)] if inspect.signature(f).parameters else []))
                print(f"PASS {n}")
            except unittest.SkipTest as e:
                skipped += 1
                print(f"SKIP {n}: {e}")
            except Exception:
                failed += 1
                print(f"FAIL {n}")
                traceback.print_exc()
    print(f"{len(tests) - failed - skipped} passed, {failed} failed, {skipped} skipped")
    sys.exit(1 if failed else 0)
