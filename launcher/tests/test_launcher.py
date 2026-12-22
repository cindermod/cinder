"""Launcher decision logic: which Phoenix version, is a rebuild needed, what gets started.

Only temp dirs and fake files; the real patcher is never run (run_patcher is
replaced). Run with `python -m pytest launcher/tests` or, without pytest,
`python launcher/tests/test_launcher.py`.
"""
import hashlib, json, os, sys, time, unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import cinder  # noqa: E402
import buildinfo  # noqa: E402

PHASH = "p" * 64


# cinder.py takes its single-instance locks (launcher, watcher, state file) with msvcrt. Off Windows
# the tests run with a stand-in that always gets the lock: what they check is what happens under it.
if sys.platform != "win32":
    import types
    sys.modules.setdefault("msvcrt", types.SimpleNamespace(LK_NBLCK=2, LK_UNLCK=0, locking=lambda fd, mode, n: None))


def windows_only(why):
    """Skips the calling test off Windows (pytest and the runner below both honour SkipTest)."""
    if sys.platform != "win32":
        raise unittest.SkipTest(f"Windows only: {why}")


def write(path, data=b""):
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
    for f in ("Discord.exe", "vpcore.dll", "vp-symbols.json"):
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


# ---------------------------------------------------------------- check_build

def _setup(tmp_path):
    src = str(tmp_path / "Discord")
    make_install(src, "2.0.7")
    src_dir = os.path.join(src, "phoenix-2.0.7")
    runtime = write(str(tmp_path / "runtime" / "vpcore.dll"), "runtime v1")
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
    assert check(build, src_dir, runtime) == "vpcore.dll changed"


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
    os.remove(os.path.join(build, "vpcore.dll"))
    assert check(build, src_dir, runtime) == "vpcore.dll missing from build"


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


def test_prune_never_removes_protected(tmp_path):
    out = str(tmp_path)
    for v in ("2.0.1", "2.0.2", "2.0.3"):
        write(os.path.join(out, f"phoenix-{v}", "build.json"), "{}")
    got = sorted(os.path.basename(p) for p in cinder.builds_to_prune(out, keep=2, protect=("phoenix-2.0.1",)))
    assert got == ["phoenix-2.0.2"]


def test_prune_missing_dir(tmp_path):
    assert cinder.builds_to_prune(str(tmp_path / "nope")) == []


# ---------------------------------------------------------------- launch flow

class Env:
    def __init__(self, tmp_path):
        self.config = str(tmp_path / "launcher.json")
        self.state = str(tmp_path / "launcher-state.json")
        self.source = str(tmp_path / "Discord")
        self.out = str(tmp_path / "builds")
        self.runtime = write(str(tmp_path / "vpcore.dll"), "runtime v1")
        make_install(self.source, "2.0.7")
        self.src_dir = os.path.join(self.source, "phoenix-2.0.7")
        self.build = os.path.join(self.out, "phoenix-2.0.7")
        self.started, self.boxes, self.patcher_calls = [], [], []
        self.answer = cinder.IDYES
        self.patch_result = (True, "")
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
             mock.patch.object(cinder, "DISCORD_SOURCE", self.source), \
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


def test_watch_on_a_restart_runs_only_the_update_round(tmp_path):
    src_dir, runtime, build = _setup(tmp_path)
    rounds, wakes, full = [], ["restart"], []

    def fake_idle(_):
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
            mock.patch.object(cinder, "reassert_url_handler", lambda *x, **k: full.append(1)), \
            mock.patch.object(cinder, "retake_shortcuts", lambda *x, **k: None), \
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
        cinder.updater.write_json(os.path.join(d, "staged.json"), {"version": "0.15.0", "build": "0.15.0+old"})
        assert cinder.idle(0.3, step=0.1) is None                # another build than update.json's: not that stage
        cinder.updater.write_json(os.path.join(d, "staged.json"), {"version": "0.15.0", "build": "0.15.0"})
        assert cinder.idle(10, step=0.1) == "restart"
        cinder.updater.write_json(paths.request, {"action": "check"})
        assert cinder.idle(10, step=0.1) == "request"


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


def test_build_only_failure_is_remembered_for_the_next_start(tmp_path):
    e = Env(tmp_path)
    e.patch_result = (False, "boom")
    assert e.run("--build-only") == 2      # the watcher's child
    e.answer = 7
    e.run()
    assert len(e.patcher_calls) == 1 and len(e.boxes) == 1


# ---------------------------------------------------------------- "No Access" without Cinder (#360)

def _classic(e, version="1.0.9273"):
    d = os.path.join(e.source, f"app-{version}")
    write(os.path.join(d, "resources", "app.asar"))
    return write(os.path.join(d, "Discord.exe"), "the classic app")


def _asked(e):
    return [b for b in e.boxes if b.startswith("Which Discord")]


def test_the_classic_app_is_the_newest_whole_one(tmp_path):
    e = Env(tmp_path)
    with mock.patch.object(cinder, "DISCORD_SOURCE", str(tmp_path / "elsewhere")):
        a = e.args()
        assert cinder.classic_exe(a) is None
        want = _classic(e, "1.0.10001")
        _classic(e)
        write(os.path.join(e.source, "app-1.0.10002", "Discord.exe"))         # being installed
        write(os.path.join(e.source, "app-1.0.x", "resources", "app.asar"))
        assert cinder.classic_exe(a) == want
        assert cinder.is_classic(a, want) and cinder.is_stock(a, want)
        assert not cinder.is_classic(a, os.path.join(e.src_dir, "Discord.exe"))
        assert not cinder.is_classic(a, str(tmp_path / "other" / "app-1.0.10001" / "Discord.exe"))
        elsewhere = write(str(tmp_path / "elsewhere" / "app-1.0.10009" / "Discord.exe"))
        os.makedirs(str(tmp_path / "elsewhere" / "app-1.0.10009" / "resources"))
        assert cinder.classic_exe(a) == elsewhere           # Cinder's Phoenix can be in a folder of its own


def test_what_cinder_knows_about_access(tmp_path):
    for i, (records, unknown) in enumerate((
            ([], True), ([{"gate_open": False}], False), ([{"gate_open": True}], True), ([{}], True),
            ([{"gate_open": False}, {"gate_open": True}], True), ([{"gate_open": False}, {"status": "failed"}], False),
            ([{"status": "failed"}], True), (["{broken"], True), ([{"gate_open": False}, "[]"], True))):
        e = Env(tmp_path / str(i))
        for n, r in enumerate(records):
            write(os.path.join(e.out, f"phoenix-2.0.{n}", "build.json"), r if isinstance(r, str) else json.dumps({"status": "ok", **r}))
        assert cinder.access_unknown(e.args()) is unknown, records
    os.makedirs(os.path.join(e.out, "gate"))
    assert cinder.access_unknown(e.args())


def test_without_cinder_offers_the_classic_app(tmp_path):
    e = Env(tmp_path)
    classic = _classic(e)
    e.patch_result = (False, "boom")
    e.run()
    e.run()
    assert e.started == [classic] * 2 and len(_asked(e)) == 1 and "No Access" in _asked(e)[0]
    assert e.state_now()["stock_started"]["classic"] is True and not any("discord.com/app" in b for b in e.boxes)
    e.patch_result = (True, "")
    e.run("--retry")                                        # Cinder is back: asked again the next time
    assert e.started[-1] == os.path.join(e.build, "Discord.exe") and "without" not in e.state_now()


def test_the_new_app_is_the_answer_for_this_session_only(tmp_path):
    e = Env(tmp_path)
    _classic(e)
    e.configure(paused="2.0.7")
    e.answer = 7                                            # IDNO: the new app
    stock = os.path.join(e.src_dir, "Discord.exe")
    with mock.patch.object(cinder, "session_id", lambda: "monday"):
        e.run()
        e.run()
    assert e.started == [stock] * 2 and len(_asked(e)) == 1
    with mock.patch.object(cinder, "session_id", lambda: "tuesday"):
        e.answer = 2                                        # IDCANCEL: neither
        e.run()
        assert e.started == [stock] * 2 and len(_asked(e)) == 2
        e.answer = cinder.IDYES
        e.run()
    assert e.started[-1].startswith(os.path.join(e.source, "app-"))


def test_no_question_when_the_new_app_works_anyway(tmp_path):
    e = Env(tmp_path)
    _classic(e)
    make_build(os.path.join(e.out, "phoenix-2.0.6"), e.src_dir, e.runtime, gate_open=False)
    e.configure(paused="2.0.7")
    e.run()
    assert e.started == [os.path.join(e.src_dir, "Discord.exe")] and not _asked(e) and "No Access" not in e.boxes[0]


def test_without_a_classic_app_the_browser_is_named(tmp_path):
    e = Env(tmp_path)
    e.patch_result = (False, "boom")
    e.run()
    e.run()
    assert e.started == [os.path.join(e.src_dir, "Discord.exe")] * 2 and not _asked(e)
    assert len(e.boxes) == 2 and all("No Access" in b and "https://discord.com/app" in b for b in e.boxes)


def test_a_classic_app_that_cannot_be_started_never_means_no_discord(tmp_path):
    e = Env(tmp_path)
    classic, stock, started = _classic(e), os.path.join(e.src_dir, "Discord.exe"), []

    def start(exe, args=()):
        started.append(exe)
        if exe == classic:
            raise PermissionError(13, "Access is denied")
    with mock.patch.object(cinder, "STATE_PATH", e.state), mock.patch.object(cinder, "DISCORD_SOURCE", e.source), \
            mock.patch.object(cinder, "start_detached", start), \
            mock.patch.object(cinder, "message_box", lambda text, flags: cinder.IDYES):
        write(e.state, json.dumps({"without": {"app": "classic"}}))
        cinder.start_stock(e.src_dir, e.args(), "test")
        assert started == [classic, stock] and "without" not in e.state_now()     # asked again the next time
        assert "classic" not in e.state_now()["stock_started"]


def test_no_to_the_previous_build_can_be_the_classic_app(tmp_path):
    e = _updated(tmp_path)
    classic, answers = _classic(e), iter((IDNO, cinder.IDYES))       # not the previous build; the classic app
    with mock.patch.object(Env, "answer", property(lambda self: next(answers)), create=True):
        e.run()
    assert e.started == [classic] and "used before" in e.boxes[0] and _asked(e) == e.boxes[1:]


def test_stock_asked_for_by_name_is_the_new_app(tmp_path):
    e = Env(tmp_path)
    _classic(e)
    e.run("--stock")
    assert e.started == [os.path.join(e.src_dir, "Discord.exe")] and e.boxes == []


def test_the_button_asks_before_it_wishes(tmp_path):
    """The wish is carried out by whichever start gets to it, so the app has to be known by then."""
    e = Env(tmp_path)
    classic, a = _classic(e), e.args()
    seen, started = [], []
    with mock.patch.object(cinder, "STATE_PATH", e.state), mock.patch.object(cinder, "DISCORD_SOURCE", e.source), \
            mock.patch.object(cinder, "start_detached", lambda exe, args=(): started.append(exe)), \
            mock.patch.object(cinder, "message_box", lambda text, flags: seen.append("stock_wish" in e.state_now()) or 2):
        assert cinder.stock_now(e.src_dir, a) is False and started == []
        with mock.patch.object(cinder, "message_box", lambda text, flags: seen.append("stock_wish" in e.state_now()) or cinder.IDYES):
            assert cinder.stock_now(e.src_dir, a) is True and cinder.stock_now(e.src_dir, a) is True
    assert seen == [False, False] and started == [classic] * 2


def test_the_classic_app_counts_as_open_only_when_cinder_opened_it(tmp_path):
    e = Env(tmp_path)
    classic, a = _classic(e), e.args()
    with mock.patch.object(cinder, "STATE_PATH", e.state), mock.patch.object(cinder, "DISCORD_SOURCE", e.source), \
            mock.patch.object(cinder.updater, "process_paths", lambda: {7: classic}):
        assert cinder.discord_exe(a) is None and not cinder.opened_meanwhile(a)     # the user's own
        write(e.state, json.dumps({"stock_started": {"pid": 7, "classic": True}}))
        assert cinder.discord_exe(a) == classic and cinder.opened_meanwhile(a)
        started = []
        with mock.patch.object(cinder, "start_detached", lambda exe, args=(): started.append((exe, args))):
            a.discord_args = ["--url", "--", "discord://-/x"]
            assert cinder.open_discord(a, os.path.join(e.build, "Discord.exe")) is False
        assert started == [(classic, ["--url", "--", "discord://-/x"])]             # no second app: it takes the link


def test_an_update_going_in_opens_the_classic_app_without_a_question(tmp_path):
    e = Env(tmp_path)
    classic, started, boxes = _classic(e), [], []
    with mock.patch.object(cinder, "STATE_PATH", e.state), mock.patch.object(cinder, "DISCORD_SOURCE", e.source), \
            mock.patch.object(cinder, "CINDER_HOME", str(tmp_path / "Cinder")), \
            mock.patch.object(cinder.updater, "load_state", lambda p: {"state": next(iter(cinder.updater.UNFINISHED))}), \
            mock.patch.object(cinder.updater, "lock_held", lambda p: True), \
            mock.patch.object(cinder, "start_detached", lambda exe, args=(): started.append(exe)), \
            mock.patch.object(cinder, "message_box", lambda text, flags, timeout=None: boxes.append(text)):
        assert cinder.installing_now(e.args())
    assert started == [classic] and len(boxes) == 1 and "installing an update" in boxes[0]


def test_links_are_taken_back_from_the_classic_app_cinder_opened(tmp_path):
    e = Env(tmp_path)
    classic, a, dirs = _classic(e), e.args(), []
    a.source = str(tmp_path / "Cinder" / "phoenix")
    with mock.patch.object(cinder, "STATE_PATH", e.state), mock.patch.object(cinder, "DISCORD_SOURCE", e.source), \
            mock.patch.object(cinder.updater, "process_paths", lambda: {7: classic}), \
            mock.patch.object(cinder.updater, "process_born", lambda pid: 5), \
            mock.patch.object(cinder, "reassert_url_handler", lambda cfg, stock_dirs=(): dirs.append(list(stock_dirs))):
        write(e.state, json.dumps({"stock_started": {"pid": 7, "born": 5, "classic": True}}))
        cinder.take_links_back(a, {})
        write(e.state, json.dumps({}))
        cinder.take_links_back(a, {})
    assert dirs == [[a.source, e.source], []]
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
            good = os.path.isfile(os.path.join(e.build, "vpcore.dll"))
            write(os.path.join(e.build, "build.failed.json" if good else "build.json"), json.dumps(info))
        return e.patch_result
    e.fake_patcher = patcher
    e.stock, e.cinder = os.path.join(e.src_dir, "Discord.exe"), os.path.join(e.build, "Discord.exe")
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
        os.remove(os.path.join(e.build, "vpcore.dll"))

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
        e.confirm(0xC0000409)
    assert len(e.boxes) == 1 and "closed 2 times" in e.boxes[0]
    assert e.started[-1] == stock                                 # started right away
    assert e.state_now().get("stock_started")
    e.run()
    e.run()
    assert e.started[-1] == stock and e.last.started is None      # no question again
    assert len(e.boxes) == 2 and "without Cinder" in e.boxes[1]   # a note, once this session
    e.run("--retry")
    assert e.started[-1] == os.path.join(e.build, "Discord.exe") and e.state_now()["crashes"] == {}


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
            mock.patch.object(cinder, "setup_logging", lambda: None), \
            mock.patch.object(cinder, "launch", lambda a: 1 / 0), \
            mock.patch.object(cinder, "message_box", lambda text, flags: boxes.append(text) or cinder.IDYES), \
            mock.patch.object(cinder, "start_detached", lambda exe, args=(): started.append(exe)):
        assert cinder.main(["--source", e.source, "--out", e.out, "--runtime", e.runtime]) == 1
    assert "without Cinder" in boxes[0] and started == [os.path.join(e.src_dir, "Discord.exe")]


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
    e.confirm(0xC0000409)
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


def test_the_watcher_takes_links_back_only_from_the_stock_discord_cinder_started(tmp_path):
    """stock_started names one process. Another stock Discord is the user's own and keeps discord://."""
    mark = {"at": "x", "pid": 4711, "born": 1}
    for name, running, born, took, left in (
            ("runs", [4711], 1, True, True),
            ("runs beside another", [4711, 5], 1, True, True),
            ("ended", [], 1, True, False),                  # once more, or stock would keep it for good
            ("another later", [5], 1, False, False),
            ("its id again", [4711], 2, False, False)):
        d = tmp_path / name
        os.mkdir(d)
        e = Env(d)
        with open(e.state, "w") as f:
            json.dump({"stock_started": mark}, f)
        exe, a = os.path.join(e.src_dir, "Discord.exe"), e.args()
        reg = {"shell\\open\\command": f'"{exe}" --url -- "%1"'}
        stock = dict(reg)
        with mock.patch.object(cinder, "STATE_PATH", e.state), mock.patch.object(cinder, "discord_procs", lambda a: dict.fromkeys(running, exe)), \
             mock.patch.object(cinder.updater, "process_born", lambda pid: born), \
             mock.patch.object(cinder.reassert_url_handler, "__defaults__", (reg.get, reg.__setitem__, None, ())):
            cinder.take_links_back(a, {"url_handler": "cinder"})
            assert (reg["shell\\open\\command"] == "cinder") == took, name
            assert ("stock_started" in cinder.load_state()) == left, name
            reg.update(stock)       # later the user starts Discord without Cinder
            if not left:
                cinder.take_links_back(a, {"url_handler": "cinder"})
                assert reg == stock, name


def test_a_process_is_named_by_its_id_and_start_time(tmp_path):
    windows_only("process times")
    born = cinder.updater.process_born(os.getpid())
    assert born and born == cinder.updater.process_born(os.getpid())
    assert cinder.updater.process_born(0) is None and cinder.updater.process_born(None) is None


# ---------------------------------------------------------------- watch mode

class _Stop(Exception):
    pass


def _watch(tmp_path, rcs, rounds, cfg=None):
    """Runs watch() for `rounds` looks at the folder; each child build exits with the next of rcs."""
    src_dir, runtime, build = _setup(tmp_path)
    calls, left = [], [rounds]

    def fake_call(cmd, **kw):
        calls.append(cmd)
        return rcs[len(calls) - 1]

    def fake_sleep(_):
        left[0] -= 1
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
            mock.patch.object(cinder, "idle", fake_sleep):
        try:
            cinder.watch(a)
        except _Stop:
            pass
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


def test_watch_does_not_retry_a_failed_build_until_something_changes(tmp_path):
    calls = _watch(tmp_path, [1, 1, 1], 3)
    assert len(calls) == 1


# ---------------------------------------------------------------- launcher.json (install.ps1)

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


def test_config_app_access_change_rebuilds(tmp_path):
    e = Env(tmp_path)
    make_build(e.build, e.src_dir, e.runtime, app_access=True, phash=buildinfo.patcher_hash())
    e.configure(app_access=True)
    e.run()
    assert e.patcher_calls == [("phoenix-2.0.7", "auto")]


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


def test_watch_runs_the_update_check_once_per_new_build(tmp_path):
    script = write(str(tmp_path / "install.ps1"), "#")
    calls = _watch(tmp_path, [0] * 9, 3, cfg={"check_update": script})
    checks = [c for c in calls if "-CheckUpdate" in c]
    assert len(checks) == 1 and checks[0][checks[0].index("-File") + 1] == script
    assert any("--build-only" in c for c in calls)


def test_watch_skips_a_paused_build(tmp_path):
    calls = _watch(tmp_path, [0], 2, cfg={"paused": "2.0.7"})
    assert calls == []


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


# ---------------------------------------------------------------- Discord.lnk (Replace mode)

def _lnks(tmp_path, n=2):
    """A Replace install's record with n taken-over shortcuts; each .lnk is a small fake file whose
    content stands for its target (read back by a fake reader)."""
    cinder._LNK_RETRY.clear()
    rec = {"mode": "Replace", "takeover": [{"kind": "protocol"}]}
    exe = str(tmp_path / "Cinder" / "app" / "Cinder.exe")
    for i in range(n):
        path = write(str(tmp_path / f"menu{i}" / "Discord.lnk"), exe)
        rec["takeover"].append({"kind": "shortcut", "path": path, "backup": str(tmp_path / "Cinder" / "takeover" / f"shortcut-{i + 1}.lnk")})
    return rec, exe


class FakeLnk:
    def __init__(self):
        self.reads, self.writes = [], []

    def read(self, path):
        self.reads.append(path)
        return {"target": open(path).read(), "args": "", "icon": r"C:\Users\u\AppData\Local\Discord\app.ico,0"}

    def write(self, path, target, workdir, icon):
        self.writes.append((path, target, workdir, icon))
        with open(path, "w") as f:
            f.write(target)


STOCK = r"C:\Users\u\AppData\Local\Discord"


def _retake(tmp_path, rec, exe, fake):
    return cinder.retake_shortcuts(rec, exe, [STOCK], read=fake.read, write=fake.write,
                                   state_path=str(tmp_path / "launcher-state.json"))


def test_shortcut_discord_rewrote_is_taken_back(tmp_path):
    rec, exe = _lnks(tmp_path)
    fake = FakeLnk()
    assert _retake(tmp_path, rec, exe, fake) == []              # first look: both point at Cinder
    path = rec["takeover"][1]["path"]
    write(path, STOCK + r"\Update.exe")                          # Discord's updater wrote it again
    assert _retake(tmp_path, rec, exe, fake) == [path]
    assert open(path).read() == exe and fake.writes[0][3].startswith(STOCK)    # Discord's icon kept
    assert open(rec["takeover"][1]["backup"]).read() == STOCK + r"\Update.exe"   # uninstall puts it back
    fake.reads.clear()
    assert _retake(tmp_path, rec, exe, fake) == [] and fake.reads == [path]      # Cinder's file read once, recorded
    fake.reads.clear()
    assert _retake(tmp_path, rec, exe, fake) == [] and fake.reads == []          # unchanged files: not read


def test_shortcut_the_user_changed_is_left_alone(tmp_path):
    rec, exe = _lnks(tmp_path, 1)
    fake = FakeLnk()
    path = rec["takeover"][1]["path"]
    write(path, r"C:\Games\Other.exe")
    assert _retake(tmp_path, rec, exe, fake) == [] and fake.writes == []
    assert open(path).read() == r"C:\Games\Other.exe"


def test_shortcuts_left_alone_in_alongside_mode_and_when_missing(tmp_path):
    rec, exe = _lnks(tmp_path, 1)
    fake = FakeLnk()
    write(rec["takeover"][1]["path"], STOCK + r"\Update.exe")
    assert _retake(tmp_path, dict(rec, mode="Alongside"), exe, fake) == [] and fake.reads == []
    os.remove(rec["takeover"][1]["path"])
    assert _retake(tmp_path, rec, exe, fake) == [] and fake.writes == []


def test_shortcut_stock_prefix_must_be_a_folder(tmp_path):
    rec, exe = _lnks(tmp_path, 1)
    fake = FakeLnk()
    write(rec["takeover"][1]["path"], STOCK + r"PTB\Update.exe")   # Discord PTB is not stock Discord
    assert _retake(tmp_path, rec, exe, fake) == []


def test_shortcut_that_cannot_be_read_is_looked_at_again(tmp_path):
    rec, exe = _lnks(tmp_path, 1)
    fake = FakeLnk()
    path = rec["takeover"][1]["path"]
    write(path, STOCK + r"\Update.exe")
    real = fake.read
    fake.read = lambda p: None                                    # locked / PowerShell failed
    assert _retake(tmp_path, rec, exe, fake) == []
    fake.read = real
    assert cinder.retake_shortcuts(rec, exe, [STOCK], read=fake.read, write=fake.write, now=time.time() + 300,
                                   state_path=str(tmp_path / "launcher-state.json")) == [path]   # not remembered as seen


def test_shortcut_without_a_target_is_not_seen_and_backs_off(tmp_path):
    rec, exe = _lnks(tmp_path, 1)
    fake = FakeLnk()
    path = rec["takeover"][1]["path"]
    write(path, "")                                               # half-written / broken: no target
    assert _retake(tmp_path, rec, exe, fake) == [] and fake.reads == [path]
    fake.reads.clear()
    with mock.patch.object(cinder.time, "time", lambda: 10 ** 9):
        cinder.retake_shortcuts(rec, exe, [STOCK], read=fake.read, write=fake.write,
                                state_path=str(tmp_path / "launcher-state.json"))
    assert fake.reads == []                                       # the same file waits
    write(path, STOCK + r"\Update.exe")                          # the file changed: tried at once
    assert _retake(tmp_path, rec, exe, fake) == [path]


def test_shortcut_that_cannot_be_written_backs_off(tmp_path):
    rec, exe = _lnks(tmp_path, 1)
    path = rec["takeover"][1]["path"]
    write(path, STOCK + r"\Update.exe")
    reads = []

    def read(p):
        reads.append(p)
        return {"target": open(p).read(), "args": "", "icon": ""}

    def fail(*a):
        raise OSError("read-only")
    st = str(tmp_path / "launcher-state.json")
    for t in (1000, 1060, 1100, 1300, 1400):
        cinder.retake_shortcuts(rec, exe, [STOCK], read=read, write=fail, state_path=st, now=t)
    assert len(reads) == 2                                       # at 1000 and 1300 (after 120 s), then not before 1540
    assert "shortcuts" not in cinder.load_state(st) or path not in cinder.load_state(st)["shortcuts"]


def test_read_lnk_takes_failures_as_unreadable(tmp_path):
    def run(stdout, rc=0):
        def fake(cmd, **kw):
            assert kw["encoding"] == "utf-8" and cmd[-1].startswith("[Console]::OutputEncoding")
            return cinder.subprocess.CompletedProcess(cmd, rc, stdout, "")
        with mock.patch.object(cinder.subprocess, "run", fake):
            return cinder._read_lnk(str(tmp_path / "x.lnk"))
    ok = json.dumps({"target": "C:\\Users\\Jöran\\x.exe", "args": "", "icon": ""})
    assert run(ok)["target"] == "C:\\Users\\Jöran\\x.exe"
    assert run(ok, rc=1) is None
    assert run('{"target":"","args":"","icon":""}') is None
    assert run("") is None and run("garbage") is None


def test_read_lnk_keeps_a_non_ascii_target(tmp_path):
    if os.name != "nt":
        return
    target = str(tmp_path / "Jöran Åström" / "Discord.exe")
    lnk = str(tmp_path / "Discord.lnk")
    cinder._write_lnk(lnk, target, os.path.dirname(target), "")
    info = cinder._read_lnk(lnk)
    assert info and info["target"] == target, info


def test_shortcut_state_is_written_only_when_it_changed(tmp_path):
    rec, exe = _lnks(tmp_path, 1)
    fake = FakeLnk()
    _retake(tmp_path, rec, exe, fake)
    calls = []
    with mock.patch.object(cinder, "update_state", lambda fn, path=None: calls.append(path)):
        _retake(tmp_path, rec, exe, fake)
    assert calls == []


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



# ---------------------------------------------------------------- PTB and canary

def test_check_build_of_a_ptb_install(tmp_path):
    src_dir = str(tmp_path / "DiscordPTB" / "phoenix-2.0.101966")
    write(os.path.join(src_dir, "DiscordPTB.exe"), "ptb exe")
    write(os.path.join(src_dir, "DiscordHookHelper.exe"), "helper")
    runtime = write(str(tmp_path / "runtime" / "vpcore.dll"), "runtime v1")
    build = str(tmp_path / "builds" / "phoenix-2.0.101966")
    info = {"version": "phoenix-2.0.101966", "status": "ok", "runtime": True, "app_access": False,
            "sources": {"DiscordPTB.exe": sha(b"ptb exe")}, "runtime_sha256": sha(b"runtime v1"),
            "patcher_sha256": PHASH}
    write(os.path.join(build, "build.json"), json.dumps(info))
    for f in ("DiscordPTB.exe", "vpcore.dll", "vp-symbols.json"):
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
    # request naming the release and Discord build shown, No writes nothing (the release manifest
    # is not signed yet).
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
