"""A download that fails leaves no partial updates\\<version> folder, and never touches a complete
stage (launcher/updater.py new_stage, clean_stages). Temp folders and a fake web only.
Run with `python -m pytest launcher/tests`.
"""
import os, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from test_updater import TAG, Home, Web, updater  # noqa: E402


def listing(h):
    return sorted(os.listdir(h.paths.updates)) if os.path.isdir(h.paths.updates) else []


def staged_015(h):
    w = Web()
    updater.stage(h.paths, w.manifest, TAG, w.open)
    assert updater.staged(h.paths, "0.15.0") and listing(h) == ["0.15.0"]
    return w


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
