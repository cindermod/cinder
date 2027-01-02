"""Force specific interleavings on a temporary install. Independent opens contend on real locks."""
import contextlib
import io
import os
from unittest.mock import patch

from test_linux_update import DISCORD, Home, LU, NEW, OLD, U, Web, staged_home, write
from test_linux_update import setUpModule, tearDownModule  # noqa: E402,F401

SHOWN = {"version": "0.15.0", "build": NEW}


def interrupted():
    h = staged_home()
    os.replace(h.app, h.app + ".prev")
    U.update_state(h.paths, lambda st: st.update(state="applying", attempts={"version": "0.15.0", "count": 1},
                                                 applying={"version": "0.15.0", "from": OLD, "swapped": True}))
    return h


def test_overdue_restart_only_installs_the_named_build():
    h, w = Home("notify"), Web()
    U.write_json(h.paths.request, {"action": "install", **SHOWN})
    h.tick(Web(), now=1000)
    U.write_json(h.paths.request, {"action": "restart", **SHOWN})
    h.tick(w, now=1000 + LU.CHECK_EVERY)
    assert not w.asked and not os.path.exists(h.paths.request)
    assert h.apply() == LU.EXIT_RELAUNCH and h.apply() == 0 and len(h.runs) == 1


def test_check_cannot_save_an_old_snapshot_over_an_install():
    h = staged_home()
    save = U.save_state
    results = []

    def competing_start(paths, st):
        if st.get("looking"):   # (the check is at work, whatever the state says meanwhile)
            results.append(h.apply())
        save(paths, st)

    with patch.object(U, "save_state", competing_start):
        h.tick(Web(), now=1000 + LU.CHECK_EVERY)
    assert results == [0] and not h.runs
    assert h.apply() == LU.EXIT_RELAUNCH and h.apply() == 0
    assert len(h.runs) == 1 and h.state()["state"] == "idle"


def test_check_during_swap_leaves_the_install_record_alone():
    h = staged_home()
    replace = os.replace
    seen = []

    def race(src, dst):
        replace(src, dst)
        if src == h.app:
            h.tick(Web(), now=50000)
            seen.append(h.state()["state"])

    with patch.object(os, "replace", race):
        result = h.apply()
    assert seen == ["applying"] and result == LU.EXIT_RELAUNCH
    assert h.state()["last"]["result"] == "ok" and h.read("app", "VERSION").strip() == NEW


def test_recovery_takes_the_lock_before_reading_or_restoring():
    h = interrupted()
    read, restore = U.load_state, LU._put_back
    observations = []

    def observe(paths):
        observations.append(("read", U.lock_held(paths.lock)))
        return read(paths)

    def recover(root, lx):
        observations.append(("restore", U.lock_held(h.paths.lock)))
        restore(root, lx)

    with patch.object(U, "load_state", observe), patch.object(LU, "_put_back", recover):
        assert LU.finish_interrupted(h.root, h.lx())
    assert observations[0] == ("read", True) and ("restore", True) in observations
    assert not LU.finish_interrupted(h.root, h.lx()) and h.read("app", "VERSION").strip() == OLD


def test_missing_app_is_recovered_before_release_detection():
    for entry in ("tick", "apply"):
        h = interrupted()
        if entry == "tick":
            h.tick(Web(), now=2000)
        else:
            h.apply(now=2000)
        assert h.read("app", "VERSION").strip() == OLD and h.state()["last"]["result"] == "retry"
        assert not h.runs


def test_update_now_never_reports_cached_idle_as_a_fresh_check():
    h, w = Home("notify"), Web()
    h.tick(Web(version="0.14.0", build=OLD), now=1000)
    out = io.StringIO()
    with contextlib.redirect_stdout(out), U.file_lock(h.paths.lock), U.file_lock(os.path.join(h.root, "update-check.lock")):
        result = LU.want(h.root, h.lx(), opener=w.open)
    assert not w.asked and "up to date" not in out.getvalue() and result != 0
    assert "queued" in out.getvalue() and os.path.exists(h.paths.request)
    h.tick(w)
    assert w.asked and h.state()["state"] == "staged"


def test_off_mode_never_reports_cached_idle_as_a_fresh_check():
    h = Home("off")

    def no_network(*a, **kw):
        raise OSError("no network")
    U.save_state(h.paths, {"state": "idle", "current": OLD})
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        result = LU.want(h.root, h.lx(), opener=no_network)
    assert "no network" in out.getvalue() and "up to date" not in out.getvalue() and result != 0


def test_installer_success_with_another_build_rolls_back():
    h = staged_home()

    def wrong(cmd, env):
        h.install(cmd, env)
        write(os.path.join(h.app, "VERSION"), "0.15.0+other\n")
        return 0

    assert LU.apply_staged(h.root, h.lx(), run=wrong) == 0
    assert h.read("app", "VERSION").strip() == OLD and h.state()["last"]["result"] == "retry"
    assert h.runs[0][1].get("PYTHONDONTWRITEBYTECODE") == "1"


def test_direct_check_cannot_change_state_during_install():
    h, w = staged_home(), Web()
    before = h.state()
    with U.file_lock(h.paths.lock):
        state, manifest, _ = LU.check(h.paths, h.root, h.lx(), LU.config(h.paths), DISCORD, opener=w.open)
    assert state == before == h.state() and manifest is None and not w.asked


def test_corrupt_stage_leaves_ready_and_schedules_a_fresh_check():
    h = staged_home()
    write(os.path.join(h.paths.stage("0.15.0"), "bundle", "libcinder.so"), b"")
    assert h.apply(now=1001) == 0 and not h.runs
    assert h.state()["state"] == "failed" and h.state()["error"]
    # The shell uses the mtime, then the background tick uses checked_at.
    assert os.path.getmtime(h.paths.state) == 0
    h.tick(Web(), now=1002)
    assert h.state()["state"] == "staged" and h.apply(now=1003) == LU.EXIT_RELAUNCH


def test_recovery_does_not_replace_a_checkout():
    h = interrupted()
    lx = h.lx()
    lx.save_conf(h.root, dict(h.conf, source="/src/cinder"))
    write(os.path.join(h.app, "VERSION"), NEW)
    assert h.apply(now=1001) == 0 and not h.runs
    assert h.read("app", "VERSION").strip() == NEW and os.path.isdir(h.app + ".prev")


def test_manual_install_cannot_be_replaced_by_an_older_or_equal_stage():
    for version in ("0.16.0+manual", "0.15.0+manual", NEW):
        h = staged_home()
        write(os.path.join(h.app, "VERSION"), version)
        assert h.apply() == 0 and not h.runs
        assert h.read("app", "VERSION") == version
        assert h.state()["state"] == "idle" and h.state()["current"] == version


def test_recovery_never_restores_a_backup_over_a_newer_manual_install():
    h = interrupted()
    write(os.path.join(h.app, "VERSION"), "0.16.0+manual")
    write(os.path.join(h.app, "manual"), "keep")
    assert h.apply() == 0 and not h.runs
    assert h.read("app", "VERSION") == "0.16.0+manual" and h.read("app", "manual") == "keep"
    assert h.state()["state"] == "idle" and not h.state().get("applying")
    assert not LU.finish_interrupted(h.root, h.lx())


def test_failed_installer_cannot_roll_back_a_newer_manual_install():
    h = staged_home()

    def newer(cmd, env):
        h.install(cmd, env)
        write(os.path.join(h.app, "VERSION"), "0.16.0+manual")
        return 1

    assert LU.apply_staged(h.root, h.lx(), run=newer) == 0
    assert h.read("app", "VERSION") == "0.16.0+manual" and h.state()["state"] == "idle"
