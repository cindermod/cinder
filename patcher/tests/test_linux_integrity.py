"""Integrity checks on temporary Linux release folders. The installer is always a stand-in."""
import os
from pathlib import Path

import pytest

import test_linux_update as T
from test_linux_update import setUpModule, tearDownModule  # noqa: E402,F401


@pytest.mark.parametrize("file", [
    "install.sh", "bundle/libcinder.so", "bundle/cinder-scan", "bundle/patcher/linux.py",
    "bundle/patcher/updater.py", "bundle/VERSION",
])
def test_changed_stage_never_runs_the_installer(file):
    h = T.staged_home()
    path = Path(h.paths.stage("0.15.0"), file)
    # Same size and still present. A check of only names or lengths would miss this.
    original = path.read_bytes()
    path.write_bytes(bytes([original[0] ^ 1]) + original[1:])
    assert h.apply(now=2000) == 0 and not h.runs
    assert h.read("app", "VERSION").strip() == T.OLD


def test_a_download_older_than_a_cinder_installed_by_hand_meanwhile_does_not_go_in():
    h = T.staged_home()
    with open(os.path.join(h.root, "app", "VERSION"), "w") as f:
        f.write("0.16.0+xyz")
    assert h.apply(now=2000) == 0 and not h.runs
    st = h.state()
    assert st["state"] == "idle" and st["current"] == "0.16.0+xyz" and not st.get("wanted")


def test_a_stage_checked_with_another_key_is_never_installed(monkeypatch):
    h = T.staged_home()
    assert T.LU.staged_latest(h.paths, h.state())
    monkeypatch.setattr(T.U, "RELEASE_KEY", "ssh-ed25519 another")
    assert T.LU.staged_latest(h.paths, h.state()) is None
    assert h.apply(now=2000) == 0 and not h.runs


@pytest.mark.parametrize("change", ["extra", "removed", "renamed", "unverified", "record"])
def test_changed_stage_inventory_is_not_reused(change):
    h = T.staged_home()
    root = Path(h.paths.stage("0.15.0"))
    module = root / "bundle" / "patcher" / "updater.py"
    if change == "extra":
        module.with_name("unexpected.py").write_text("# unexpected")
    elif change == "removed":
        module.unlink()
    elif change == "renamed":
        module.rename(module.with_name("other.py"))
    elif change == "unverified":
        T.U.update_state(h.paths, lambda st: st.pop("stage_sha256", None))
    else:
        info = T.U.read_json(root / "staged.json")
        info["discord_builds"] = []
        T.U.write_json(str(root / "staged.json"), info)
    assert T.LU.staged_latest(h.paths, h.state()) is None
    h.tick(T.Web(), now=1000 + T.LU.CHECK_EVERY)
    assert T.LU.staged_latest(h.paths, h.state())
    assert module.read_bytes() == b"# new updater.py" and not module.with_name("unexpected.py").exists()


@pytest.mark.parametrize("embedded", [T.REPLACEMENT, "0.15.0", "0.14.9+other", None])
def test_valid_download_needs_exact_bundle_version(embedded):
    h = T.Home("auto")
    tar = T.bundle_tar(embedded) if embedded else T.bundle_tar(drop=("VERSION",))
    h.tick(T.Web(tar=tar), now=1000)
    assert h.state()["state"] == "failed" and "VERSION" in h.state()["error"]
    assert T.LU.staged_latest(h.paths, h.state()) is None
    assert h.apply(now=1001) == 0 and not h.runs


def test_build_id_must_belong_to_the_manifest_release():
    h = T.Home("auto")
    h.tick(T.Web(version="0.15.0", build="0.16.0+xyz"), now=1000)
    assert h.state()["state"] == "failed"
    assert h.apply(now=1001) == 0 and not h.runs


def test_version_without_build_metadata_can_be_staged():
    h = T.Home("auto")
    w = T.Web(build="0.15.0")
    del w.manifest["build"]
    h.tick(w, now=1000)
    assert T.LU.staged_latest(h.paths, h.state())["build"] == "0.15.0"
