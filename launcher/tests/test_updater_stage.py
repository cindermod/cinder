"""A download that fails leaves no partial updates\\<version> folder, and never touches a complete
stage (launcher/updater.py new_stage, clean_stages). Temp folders and a fake web only.
Run with `python -m pytest launcher/tests`.
"""
import os, sys
from pathlib import Path

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from test_updater import TAG, Home, Web, _staged_home, updater  # noqa: E402


def listing(h):
    return sorted(os.listdir(h.paths.updates)) if os.path.isdir(h.paths.updates) else []


def staged_015(h):
    w = Web()
    updater.stage(h.paths, w.manifest, TAG, w.open)
    assert updater.staged(h.paths, "0.15.0") and listing(h) == ["0.15.0"]
    return w


@pytest.mark.parametrize("entry", ["tick", "_apply"])
@pytest.mark.parametrize("change", [
    "0.16.0+abc", "0.15.0+abc", "app/vpcore.dll", "app/Cinder.exe", "install.ps1",
    "app/version.txt", "app/_internal/extra.txt",
])
def test_stale_or_damaged_stage_cannot_run(entry, change):
    # Stage 0.15.0+def while 0.14.0 is installed. A separate install or damage can
    # happen before the watcher hands off, or between handoff and the actual swap.
    h, w = _staged_home()
    stage = Path(h.paths.stage("0.15.0"))
    if change.startswith("0."):
        (Path(h.paths.app) / "version.txt").write_text(change, encoding="utf-8")
        h.record["version"] = change
        updater.write_json(h.paths.record, h.record)
    elif change.endswith("extra.txt"):
        (stage / change).write_bytes(b"unexpected")
    else:
        target = stage / change
        original = target.read_bytes()
        target.write_bytes(original[:-1] + b"X")  # same size, different content
        assert target.read_bytes() != original

    installed = updater.installed_build(h.paths)
    if entry == "tick":
        result = h.tick(w, now=h.state()["checked_at"] + 1)  # no new check due
        assert h.started == [] and result is None
    else:
        runs = []
        code, busy = updater._apply(h.paths, "0.15.0", lambda cmd: runs.append(cmd) or 0, {}, "2.0.7")
        assert not runs and code != 0 and not busy
    assert h.read("app", "Cinder.exe") == b"MZ Cinder old"
    assert updater.installed_build(h.paths) == updater.read_json(h.paths.record)["version"] == installed
    assert h.read("install.ps1") == b"# install.ps1 old"
    assert not os.path.exists(h.paths.prev)


def test_a_wrong_checksum_leaves_no_folder():
    h, w = Home(), Web()
    good = w.files["vpcore-windows-x86_64.dll"]
    w.files["vpcore-windows-x86_64.dll"] = b"X" * len(good)   # same size, other bytes: the zip came first
    assert h.tick(w) is None
    assert h.state()["state"] == "failed" and "SHA-256" in h.state()["error"]
    assert listing(h) == [], "nothing of the download is left, the zip that did check out included"


def test_a_wrong_size_leaves_no_folder():
    h, w = Home(), Web()
    w.files["install.ps1"] += b" and more"   # the manifest's size is the old one
    assert h.tick(w) is None
    assert "the manifest says" in h.state()["error"]
    assert listing(h) == []


def test_a_bad_archive_leaves_no_folder():
    h, w = Home(), Web(zipdata=b"PK not a zip")
    w.manifest["files"][0].update(size=len(w.files["cinder-windows-x86_64.zip"]))
    import hashlib
    w.manifest["files"][0]["sha256"] = hashlib.sha256(w.files["cinder-windows-x86_64.zip"]).hexdigest()
    assert h.tick(w) is None and h.state()["state"] == "failed"
    assert listing(h) == []


def test_a_failed_download_leaves_a_complete_stage_of_another_version_alone():
    h = Home()
    staged_015(h)
    before = sorted(os.listdir(os.path.join(h.paths.stage("0.15.0"), "app")))
    w = Web(version="0.16.0")
    w.files["install.ps1"] = b"broken"   # size and checksum wrong
    try:
        updater.stage(h.paths, w.manifest, TAG, w.open)
    except ValueError:
        pass
    else:
        raise AssertionError("the bad download was staged")
    assert listing(h) == ["0.15.0"], "no 0.16.0 (or 0.16.0.new) folder, 0.15.0 kept"
    assert updater.staged(h.paths, "0.15.0") and sorted(os.listdir(os.path.join(h.paths.stage("0.15.0"), "app"))) == before


def test_a_failed_download_of_another_build_keeps_the_complete_stage_of_that_version():
    h = Home()
    staged_015(h)
    w = Web()
    w.manifest["build"] = "0.15.0+new"
    w.files["install.ps1"] = b"broken"
    try:
        updater.stage(h.paths, w.manifest, TAG, w.open)
    except ValueError:
        pass
    assert listing(h) == ["0.15.0"]
    assert updater.staged(h.paths, "0.15.0", "0.15.0+def"), "the stage there before is whole"


def test_a_good_download_replaces_the_older_stages_once_it_is_in():
    h = Home()
    staged_015(h)
    w = Web(version="0.16.0")
    updater.stage(h.paths, w.manifest, TAG, w.open)
    assert listing(h) == ["0.16.0"] and updater.staged(h.paths, "0.16.0")


def test_the_next_start_cleans_what_a_crash_left_and_keeps_the_staged_release():
    h = Home()
    staged_015(h)
    st = updater.load_state(h.paths)
    st.update(state="staged", latest="0.15.0", latest_build="0.15.0+def")
    updater.save_state(h.paths, st)
    # a download cut short by a crash or power cut (the new and old ways), and a swap cut short
    for name in ("0.16.0.new", "0.16.0", "0.15.0.old"):
        os.makedirs(os.path.join(h.paths.updates, name, "files"))
    updater.clean_stages(h.paths)
    assert listing(h) == ["0.15.0"] and updater.staged(h.paths, "0.15.0", "0.15.0+def")


def test_interrupted_check_keeps_only_the_complete_current_build():
    for damage in (None, "different build", "incomplete"):
        h, w = Home(), Web()
        updater.check(h.paths, h.cfg, h.record, "2.0.7", opener=w.open, now=1000)
        staged_015(h)

        def stop(url, timeout=60):
            assert h.state()["state"] == "checking"
            raise SystemExit("check interrupted")

        try:
            updater.check(h.paths, h.cfg, h.record, "2.0.7", opener=stop, now=2000)
        except SystemExit as exc:
            assert str(exc) == "check interrupted"
        assert h.state()["state"] == "checking"
        if damage == "different build":
            updater.save_state(h.paths, dict(h.state(), latest_build="0.15.0+replacement"))
        elif damage == "incomplete":
            os.remove(os.path.join(h.paths.stage("0.15.0"), "app", "Cinder.exe"))
        os.makedirs(os.path.join(h.paths.updates, ".new-0.16.0"))
        before = h.state()
        updater.clean_stages(h.paths)
        assert h.state() == before, "cleanup must not approve or install anything"
        assert listing(h) == ([] if damage else ["0.15.0"]), damage
        if not damage:
            assert updater.staged_latest(h.paths, before)
            st, _, _ = updater.check(h.paths, h.cfg, h.record, "2.0.7", opener=w.open, now=3000)
            assert st["state"] == "staged"


def test_the_next_start_after_a_failed_download_leaves_nothing():
    h, w = Home(), Web()
    w.files["install.ps1"] = b"broken"
    h.tick(w)
    os.makedirs(os.path.join(h.paths.updates, "0.15.0.new", "files"))   # as an older Cinder could leave
    updater.clean_stages(h.paths)
    assert listing(h) == []


def test_release_suffixes_are_not_workspace_names():
    for suffix in (".new", ".old"):
        h = Home()
        base = "0.15.0+abc"
        prior = Web(version=base + suffix)
        updater.stage(h.paths, prior.manifest, TAG, prior.open)
        w = Web(version=base)
        w.files["install.ps1"] = b"broken"
        try:
            updater.stage(h.paths, w.manifest, TAG, w.open)
        except ValueError:
            pass
        else:
            raise AssertionError("accepted a bad download")
        assert updater.staged(h.paths, base + suffix)


def test_failed_swap_preserves_previous_build_and_cleans_workspace():
    from unittest.mock import patch
    for failing_call in (1, 2):
        h = Home()
        w = staged_015(h)
        w.manifest["build"] = "0.15.0+replacement"
        rename = updater._rename
        calls = []

        def move(src, dst):
            calls.append((src, dst))
            if len(calls) == failing_call:
                raise PermissionError("locked")
            rename(src, dst)

        with patch.object(updater, "_rename", move):
            try:
                updater.stage(h.paths, w.manifest, TAG, w.open)
            except PermissionError:
                pass
            else:
                raise AssertionError("swap should fail")
        assert listing(h) == ["0.15.0"]
        assert updater.staged(h.paths, "0.15.0", "0.15.0+def")


@pytest.mark.parametrize("how", ["full disk", "lost"])
def test_the_old_stage_stays_until_the_new_one_is_recorded(how):
    from unittest.mock import patch
    h = Home()
    staged_015(h)
    before, w, write_json = h.state()["stage_sha256"], Web(build="0.15.0+other"), updater.write_json

    def last_write(path, obj):
        if path == h.paths.state and obj.get("state") == "staged":
            if how == "full disk":
                raise OSError(28, "No space left on device")
            return None
        return write_json(path, obj)
    with patch.object(updater, "write_json", last_write), pytest.raises(OSError, match="could not save the download"):
        updater.stage(h.paths, w.manifest, TAG, w.open)
    assert listing(h) == ["0.15.0"] and h.state()["stage_sha256"] == before
    assert updater.staged(h.paths, "0.15.0", "0.15.0+def")
    updater.stage(h.paths, w.manifest, TAG, w.open)
    assert listing(h) == ["0.15.0"] and updater.staged(h.paths, "0.15.0", "0.15.0+other")


@pytest.mark.parametrize("how, stays", [("one failed read", True), ("no read at all", True), ("full disk", False), ("lost", False)])
def test_the_folder_is_the_one_the_record_names(how, stays):
    """The last write of update.json, and the read after it: whatever fails, a fresh read finds one download."""
    from unittest.mock import patch
    h = Home()
    staged_015(h)
    # what a check leaves before it downloads the same release again under another build
    updater.save_state(h.paths, dict(h.state(), latest="0.15.0", latest_build="0.15.0+other"))
    w, load, write_json, written, failed = Web(build="0.15.0+other"), updater.json.load, updater.write_json, [], []

    def last_write(path, obj):
        if path != h.paths.state or obj.get("state") != "staged":
            return write_json(path, obj)
        written.append(how)
        if how == "full disk":
            raise OSError(28, "No space left on device")
        return None if how == "lost" else write_json(path, obj)

    def read(f, *a, **k):
        if written and getattr(f, "name", None) == h.paths.state and (how == "no read at all" or how == "one failed read" and not failed):
            failed.append(how)
            raise OSError(5, "read error")
        return load(f, *a, **k)
    with patch.object(updater, "write_json", last_write), patch.object(updater.json, "load", read):
        try:
            updater.stage(h.paths, w.manifest, TAG, w.open)
            ok = True
        except OSError:
            ok = False
    assert written and bool(failed) == stays and ok == stays
    for start in (False, True):
        if start:
            updater.clean_stages(h.paths)
        # (without a read of the record the replaced one stays beside it until the next start)
        beside = [".old-0.15.0"] if how == "no read at all" and not start else []
        assert sorted(listing(h)) == beside + ["0.15.0"], start
        assert updater.staged(h.paths, "0.15.0", "0.15.0+other" if stays else "0.15.0+def"), start
        assert updater._digest(os.path.join(h.paths.stage("0.15.0"), "staged.json")) == h.state()["stage_sha256"], start
    # the next download goes in as usual, and only that one is left
    updater.stage(h.paths, w.manifest, TAG, w.open)
    assert listing(h) == ["0.15.0"] and updater.staged(h.paths, "0.15.0", "0.15.0+other")


def test_cleanup_keeps_no_other_stage_after_a_failed_download():
    h = Home()
    staged_015(h)
    updater.save_state(h.paths, dict(h.state(), state="failed", latest="0.16.0", latest_build="0.16.0+x"))
    os.makedirs(os.path.join(h.paths.updates, "0.16.0", "app"))
    updater.clean_stages(h.paths)
    assert listing(h) == ["0.15.0"]                         # the receipt's
    os.remove(os.path.join(h.paths.stage("0.15.0"), "app", "Cinder.exe"))
    updater.clean_stages(h.paths)
    assert listing(h) == []                                 # no longer complete


def test_cleanup_respects_active_download_and_unrelated_folders():
    h = Home()
    marker = os.path.join(h.paths.updates, "other", "files")
    os.makedirs(marker)
    with updater.new_stage(h.paths, "0.15.0") as work:
        updater.clean_stages(h.paths)
        assert os.path.isdir(work)
    assert os.path.isdir(marker)
    updater.clean_stages(h.paths)
    assert os.path.isdir(marker)


def test_failed_final_rename_cannot_erase_a_release_ending_in_old():
    from unittest.mock import patch
    h = Home()
    base = "0.15.0+abc"
    prior = Web(version=base + ".old")
    updater.stage(h.paths, prior.manifest, TAG, prior.open)
    w = Web(version=base)
    with patch.object(updater, "_rename", side_effect=PermissionError("locked")):
        try:
            updater.stage(h.paths, w.manifest, TAG, w.open)
        except PermissionError:
            pass
        else:
            raise AssertionError("swap should fail")
    assert listing(h) == [base + ".old"]
    assert updater.staged(h.paths, base + ".old")


@pytest.mark.parametrize("damage", ["empty", "receipt", "legacy", "unknown", "bad encoding"])
def test_failed_checks_leave_the_installed_app_and_a_fresh_download_can_recover(damage):
    h, w = _staged_home()
    stage = Path(h.paths.stage("0.15.0"))
    receipt = stage / "staged.json"
    version = Path(h.paths.app) / "version.txt"
    if damage == "empty":
        (stage / "app/vpcore.dll").write_bytes(b"")
    elif damage == "receipt":
        receipt.write_bytes(receipt.read_bytes() + b" ")
    elif damage == "legacy":
        st = h.state()
        st.pop("stage_sha256")
        updater.save_state(h.paths, st)
        old = updater.read_json(receipt)
        old.pop("payload")
        updater.write_json(receipt, old)
    else:
        version.write_bytes(b"unknown" if damage == "unknown" else b"\xff")
    assert updater._apply(h.paths, "0.15.0", lambda cmd: pytest.fail(str(cmd)), {}, "2.0.7") == (1, False)
    assert h.read("app", "Cinder.exe") == b"MZ Cinder old"
    if damage == "legacy":
        assert "installer" in h.state()["error"].lower()
    if damage in ("unknown", "bad encoding"):
        assert not h.state().get("wanted")
        return
    w.asked.clear()
    h.request("check")
    assert h.tick(w) == "exit" and len(w.asked) == 4
    assert (stage / "app/vpcore.dll").read_bytes() == w.files["vpcore-windows-x86_64.dll"]


@pytest.mark.parametrize("current", ["0.16.0+abc", "0.15.0+manual", "0.14.5+manual"])
@pytest.mark.parametrize("entry", ["watcher", "applier"])
def test_manual_install_supersedes_stale_rollback(current, entry):
    h, w = _staged_home()
    updater.swap_in(h.paths, "0.15.0")
    st = h.state()
    st.update(state="applying", applying={"version": "0.15.0", "from": "0.14.0+abc", "swapped": True})
    updater.save_state(h.paths, st)
    (Path(h.paths.app) / "version.txt").write_text(current, encoding="utf-8")
    if entry == "watcher":
        assert h.tick(w, now=st["checked_at"] + 1) is None and not h.started
    else:
        assert updater._finish_rollback(h.paths, "0.15.0") == 1
    assert updater.installed_build(h.paths) == current
    assert h.state()["state"] == "idle" and "applying" not in h.state()
    assert h.read("app.prev", "Cinder.exe") == b"MZ Cinder old"


def test_recovery_never_starts_a_changed_launcher():
    h, w = _staged_home()
    updater.swap_in(h.paths, "0.15.0")
    st = h.state()
    st.update(state="applying", applying={"version": "0.15.0", "from": "0.14.0+abc", "swapped": True})
    updater.save_state(h.paths, st)
    (Path(h.paths.stage("0.15.0")) / "app/Cinder.exe").write_bytes(b"")
    assert h.tick(w) is None and not h.started
    assert h.state()["state"] == "rollback-pending" and "repair" in h.state()["error"]


def test_recheck_refreshes_compatibility_of_the_same_build():
    h, _ = _staged_home()
    h.request("check")
    assert h.tick(Web(discord=["2.0.7", "2.0.8"]), discord="2.0.8") == "exit"
    assert "2.0.8" in updater.staged_latest(h.paths, h.state())["discord_builds"]


def test_applier_refuses_another_build_after_an_approved_handoff():
    h, _ = _staged_home()
    st = h.state()
    st.update(mode="notify", wanted=True, wanted_for=updater.approval_of(st, "2.0.7"))
    updater.save_state(h.paths, st)
    w = Web(build="0.15.0+other")
    updater.check(h.paths, dict(h.cfg, updates="notify"), h.record, "2.0.7", w.open)
    updater.stage(h.paths, w.manifest, TAG, w.open)
    assert updater._apply(h.paths, "0.15.0", lambda cmd: pytest.fail(str(cmd)), {}, "2.0.7") == (1, False)
    assert h.read("app", "Cinder.exe") == b"MZ Cinder old" and not h.state().get("wanted")


def test_copy_checked_before_swap(monkeypatch):
    h, _ = _staged_home()
    real = updater.shutil.copytree

    def corrupt(src, dst, *args, **kwargs):
        result = real(src, dst, *args, **kwargs)
        if dst == h.paths.app + ".new":
            (Path(dst) / "vpcore.dll").write_bytes(b"")
        return result

    monkeypatch.setattr(updater.shutil, "copytree", corrupt)
    assert updater._apply(h.paths, "0.15.0", lambda cmd: pytest.fail(str(cmd)), {}, "2.0.7") == (1, False)
    assert h.read("app", "Cinder.exe") == b"MZ Cinder old" and not os.path.exists(h.paths.prev)


def test_an_installer_changed_during_the_build_does_not_replace_the_saved_copy():
    h, _ = _staged_home()

    def build(cmd):
        (Path(h.paths.stage("0.15.0")) / "install.ps1").write_bytes(b"")
        return 0

    assert updater._apply(h.paths, "0.15.0", build, {}, "2.0.7") == (0, False)
    assert h.read("install.ps1") == b"# install.ps1 old"


def test_unreadable_version_never_uses_stale_registry(monkeypatch):
    h, w = _staged_home()
    real = open

    def locked(path, *args, **kwargs):
        if path == os.path.join(h.paths.app, "version.txt"):
            raise PermissionError
        return real(path, *args, **kwargs)

    monkeypatch.setattr(updater, "open", locked, raising=False)
    monkeypatch.setattr(updater, "display_version", lambda: "0.14.0+abc")
    assert h.tick(w) is None and not h.started and h.state()["state"] == "idle"


@pytest.mark.parametrize("build", ["0.13.0+old", "invalid"])
def test_build_id_must_match_the_release(build):
    h = Home()
    assert h.tick(Web(build=build)) is None and not h.started
    assert h.state()["state"] == "failed" and not listing(h)


def test_killed_download_retries_at_the_failure_interval(monkeypatch):
    h, w = Home(), Web()

    def interrupt(*args):
        raise KeyboardInterrupt

    h.request("check")
    with monkeypatch.context() as m, pytest.raises(KeyboardInterrupt):
        m.setattr(updater, "_stage_windows", interrupt)
        h.tick(w, now=1000)
    updater.clean_stages(h.paths)
    assert h.tick(w, now=1000 + updater.RETRY_EVERY - 1) is None
    assert h.tick(w, now=1000 + updater.RETRY_EVERY) == "exit"


def test_live_download_keeps_requests_for_the_next_watcher_round():
    h, w = Home(), Web()
    updater.save_state(h.paths, {"state": "downloading"})
    h.request("check")
    with updater.file_lock(os.path.join(h.paths.home, "update-stage.lock")):
        assert h.tick(w) is None and not w.asked
    assert h.state()["state"] == "downloading" and os.path.exists(h.paths.request)
    assert h.tick(w) == "exit"


@pytest.mark.parametrize("when", ["copy", "build"])
def test_manual_install_during_a_slow_update_stays_installed(when, monkeypatch):
    h, _ = _staged_home()
    version = Path(h.paths.app) / "version.txt"
    real = updater.shutil.copytree

    def copy(src, dst, *args, **kwargs):
        result = real(src, dst, *args, **kwargs)
        if when == "copy" and dst == h.paths.app + ".new":
            version.write_text("0.16.0+manual", encoding="utf-8")
        return result

    def build(cmd):
        assert when == "build"
        version.write_text("0.16.0+manual", encoding="utf-8")
        return 1

    monkeypatch.setattr(updater.shutil, "copytree", copy)
    assert updater._apply(h.paths, "0.15.0", build, {}, "2.0.7") == (1, False)
    assert updater.installed_build(h.paths) == "0.16.0+manual"
