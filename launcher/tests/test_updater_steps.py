"""An update where every step that changes something on disk fails once (see patcher/tests/faults.py).

After each failure: app is one whole release (or app.prev is, when the process ended between the two renames);
"installed" is only reported when update.json says so too; and while the new release is in but not settled, the
record, app.prev and the staged copy are all there. Then the next rounds run, and everything has to agree.

On Windows only the renames fail: a virus scanner makes the whole list take half an hour there. CINDER_ALL_STEPS=1
makes every step fail in every mode there too, goes on after a wrong one, and names them all at the end.
"""
import contextlib, os, sys
from unittest import mock

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), "patcher", "tests"))
import faults  # noqa: E402
import test_updater as t  # noqa: E402
import updater  # noqa: E402

ALL = os.environ.get("CINDER_ALL_STEPS") == "1"
SHORT = os.name == "nt" and not ALL
OLD, NEW = "0.14.0+abc", "0.15.0+def"
PAUSED = {"paused": "phoenix-2.0.7", "source": "x"}
UPDATED = {"source": "x", "allowed": {"2.0.7": "list"}}   # the new release lists that build (updater.unpause)


def release(folder):
    """Which whole release is in this folder: OLD, NEW, None (no folder) or what is wrong with it."""
    if not os.path.isdir(folder):
        return None
    got = {}
    for name in ("Cinder.exe", "version.txt"):
        try:
            with open(os.path.join(folder, name), encoding="utf-8") as f:
                got[name] = f.read()
        except OSError:
            got[name] = None
    for version, exe in ((OLD, "MZ Cinder old"), (NEW, "MZ Cinder new")):
        if got == {"Cinder.exe": exe, "version.txt": version}:
            if version == NEW and not os.path.isfile(os.path.join(folder, "_internal", "base_library.zip")):
                break
            return version
    return f"not whole: {got}"


def home():
    h = t.Home()
    updater.write_json(h.paths.config, PAUSED)
    h.tick(t.Web(), procs={42: os.path.join(h.paths.builds, "x", "Discord.exe")})
    with open(h.paths.script, "w") as f:
        f.write("# install.ps1 old")
    assert h.state()["state"] == "staged"
    return h


def apply(h, exit_code):
    return updater.apply_update(h.paths, "0.15.0", run=lambda c: exit_code, start=h.start, procs={}, discord_build="2.0.7")


def next_rounds(h):
    """What the watcher does at its next starts."""
    for _ in range(4):
        updater.recover(h.paths)
        if h.state().get("state") in updater.UNFINISHED:
            updater.apply_update(h.paths, "0.15.0", run=lambda c: 0, start=h.start, procs={}, roll_back_only=True)
    updater.confirmed(h.paths)


def check(h, where, rc=None, ended=False):
    st, app, prev = updater.read_json(h.paths.state), release(h.paths.app), release(h.paths.prev)
    busy = st.get("state") in updater.UNFINISHED
    assert app in (OLD, NEW) or (app is None and prev == OLD), (where, app, prev)
    if rc == 0:
        assert app == NEW and st["state"] == "idle" and st["last"]["result"] == "ok", (where, st)
    if app == NEW and not (st.get("last") or {}).get("result") == "ok":
        assert busy and st["applying"]["version"] == "0.15.0" and prev == OLD, (where, st, prev)
        assert updater._verified_stage(h.paths, st), (where, "the staged copy the rollback runs from is gone")
    if app != NEW and not busy:
        assert (st.get("last") or {}).get("result") != "ok", (where, st)
    if ended:
        assert not busy and app in (OLD, NEW), (where, st, app)
        assert st.get("current") in (None, app), (where, st, app)
        assert updater.read_json(h.paths.record)["version"] == app, (where, app)
        assert updater.read_json(h.paths.config) == (PAUSED if app == OLD else UPDATED), (where, app)
        with open(h.paths.script, "rb") as f:
            assert f.read() in (b"# install.ps1 old", b"# install.ps1 0.15.0"), where


def chosen(name, steps, hits, short):
    """(mode, number, step) of every fault to make. After each mode it says how many there were and which
    ones the code never came to (pytest -s shows it). hits: the caller adds the number of each step that failed. short(mode, step): whether the short list has it."""
    for mode in faults.MODES:
        every = [(n, step) for n, step in enumerate(steps, 1)      # (nothing is ever written into a lock file)
                 if mode != "half" or step.startswith("write ") and not step.endswith(".lock")]
        some = [(n, step) for n, step in every if not SHORT or short(mode, step)]
        hits.clear()
        for n, step in some:
            yield mode, n, step
            if n not in hits:
                print(f"\nNOT REACHED {name}, {mode}, step {n}: {step}", flush=True)
        print(f"\nSTEPS {name}, {mode}: {len(some)} of {len(every)} tried, {len(hits)} reached", flush=True)


@contextlib.contextmanager
def noted(wrong, where):
    try:
        yield
    except Exception as e:
        if not ALL:
            raise
        wrong.append(where)
        print(f"\nWRONG {where}: {e!r}", flush=True)


def every_step(exit_code):
    h, hits, wrong = home(), [], []
    with mock.patch.object(updater.time, "sleep", lambda s: None):
        steps = faults.count(h.dir, lambda: apply(h, exit_code))
        check(h, "no failure", ended=exit_code == 0)
        assert len(steps) > 15, steps
        for mode, n, step in chosen(f"exit {exit_code}", steps, hits, lambda mode, step: mode == "rest" and step.startswith("replace ")):
            where = f"exit {exit_code}, {mode}, step {n}: {step}"
            with noted(wrong, where):
                h, rc = home(), None
                with faults.Faults(h.dir, n, mode) as f:
                    try:
                        rc = apply(h, exit_code)
                    except OSError:
                        pass   # reported: --apply-update ends with an error
                if not f.hit:
                    continue   # (a retry took another way)
                hits.append(n)
                check(h, where, rc)
                next_rounds(h)
                check(h, where + ", afterwards", ended=True)
    assert not wrong, wrong
    return steps


def test_every_step_of_an_update_that_works():
    every_step(0)


def test_every_step_of_an_update_that_cannot_patch():
    every_step(1)


@pytest.mark.skipif(SHORT, reason="takes long on Windows: only with CINDER_ALL_STEPS=1")
def test_every_step_of_an_update_the_patcher_gives_up():
    every_step(updater.EXIT_REPORTED)


def test_the_last_record_cannot_be_written():
    """Success is not reported, and what the rollback needs stays."""
    h, real = home(), updater.write_json

    def write(path, value):
        if path == h.paths.state and value.get("last", {}).get("result") == "ok":
            raise OSError(28, "No space left on device")
        return real(path, value)
    with mock.patch.object(updater, "write_json", write):
        assert apply(h, 0) == 1
    check(h, "last record", 1)
    assert os.path.isdir(h.paths.stage("0.15.0")) and updater.read_json(h.paths.record)["version"] == OLD
    next_rounds(h)
    check(h, "last record, afterwards", ended=True)
    assert release(h.paths.app) == OLD and h.state()["state"] == "staged"


def downloads(h):
    """The complete releases in updates: all their files as their receipt says."""
    whole = []
    for name in sorted(os.listdir(h.paths.updates)) if os.path.isdir(h.paths.updates) else []:
        folder = os.path.join(h.paths.updates, name)
        s = updater.read_json(os.path.join(folder, "staged.json"))
        if s.get("version") == name and s["payload"] == updater._payload(os.path.join(folder, "app"), os.path.join(folder, "install.ps1")):
            whole.append(name)
    return whole


def newer(h, now=None):
    """The watcher's round after "Check for updates" (h.request): it finds 0.16.0, while 0.15.0 is downloaded
    and Discord is open."""
    return h.tick(t.Web("0.16.0"), procs={42: os.path.join(h.paths.builds, "x", "Discord.exe")}, now=now)


def check_downloads(h, where):
    st = h.state()
    assert release(h.paths.app) == OLD, where
    updater.clean_stages(h.paths)   # the next start
    assert downloads(h), (where, st, os.listdir(h.paths.updates))
    if st["state"] == "staged":
        assert updater._verified_stage(h.paths, st), (where, st)
    for later in (1e10, 2e10):      # and the next checks
        h.request("check")
        newer(h, later)
    updater.clean_stages(h.paths)
    st = h.state()
    assert st["state"] == "staged" and st["latest"] == "0.16.0" and updater._verified_stage(h.paths, st), (where, st)
    assert downloads(h) == ["0.16.0"] == os.listdir(h.paths.updates), (where, os.listdir(h.paths.updates))


def test_a_new_download_that_cannot_be_recorded():
    """Only the write that says "staged" fails: once, or as long as this round lasts."""
    for times in (1, 99):
        h, real, left = home(), updater.write_json, [times]
        h.request("check")

        def write(path, value):
            if path == h.paths.state and value.get("state") == "staged" and value.get("latest") == "0.16.0" and left[0]:
                left[0] -= 1
                raise OSError(28, "No space left on device")
            return real(path, value)
        with mock.patch.object(updater, "write_json", write):
            newer(h, 1e9)
            assert h.state()["state"] != "staged", times
            assert "0.16.0" in downloads(h), (times, downloads(h))
        check_downloads(h, f"{times} times")


def test_a_found_release_that_cannot_be_recorded():
    """0.16.0 is found, but update.json still names 0.15.0: a download now would be recorded as 0.15.0, and
    the cleanup would delete both. Nothing is downloaded, and 0.15.0 stays ready."""
    h, real, failed = home(), updater.write_json, []
    h.request("check")

    def write(path, value):
        if path == h.paths.state and value.get("latest") == "0.16.0" and not failed:
            failed.append(value["state"])
            raise OSError(28, "No space left on device")
        return real(path, value)
    with mock.patch.object(updater, "write_json", write):
        newer(h, 1e9)
    assert failed == ["available"]
    assert downloads(h) == ["0.15.0"] and h.state()["latest"] == "0.15.0", (h.state(), downloads(h))
    check_downloads(h, "found, not recorded")


def test_every_step_of_a_newer_download():
    h, hits, wrong = home(), [], []
    h.request("check")
    with mock.patch.object(updater.time, "sleep", lambda s: None):
        steps = faults.count(h.dir, lambda: newer(h, 1e9))
        check_downloads(h, "no failure")
        assert len(steps) > 15, steps
        for mode, n, step in chosen("download", steps, hits, lambda mode, step: mode == "rest" and step.startswith("replace ")
                                    or mode == "once" and step == "write update.json.lock"):   # (each record)
            where = f"download, {mode}, step {n}: {step}"
            with noted(wrong, where):
                h = home()
                h.request("check")
                with faults.Faults(h.dir, n, mode) as f:
                    newer(h, 1e9)
                if f.hit:
                    hits.append(n)
                    check_downloads(h, where)
    assert not wrong, wrong


def test_a_pause_that_cannot_be_put_back_is_not_forgotten():
    h, real, full = home(), updater.write_json, [True]

    def write(path, value):
        if full[0] and path == h.paths.config and "paused" in value:
            raise PermissionError(13, "in use")
        return real(path, value)
    with mock.patch.object(updater, "write_json", write):
        assert apply(h, 1) == 1
        assert release(h.paths.app) == OLD and h.state()["applying"]["paused"] == PAUSED["paused"]
        next_rounds(h)
        assert h.state()["state"] == "applying"
        full[0] = False
        next_rounds(h)
    check(h, "pause", ended=True)


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
    print("STEPS", *every_step(0), sep="\n  ")
