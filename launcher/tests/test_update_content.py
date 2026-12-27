"""Compare a synthetic release with a test folder. No programs or downloads."""
import keep_in_folder  # noqa: F401
import hashlib
from pathlib import Path
import sys
import zipfile

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / name) for name in ("launcher", "install", "patcher", "installer")]
import make_manifest  # noqa: E402
import updater  # noqa: E402
import version_info  # noqa: E402


@pytest.fixture
def release(tmp_path):
    paths = updater.Paths(str(tmp_path))
    app = Path(paths.app)
    app.mkdir()
    content = {"Cinder.exe": version_info.pyinstaller("Cinder.exe", "1.0.1").encode(), "lib/module": b"module"}
    listing = make_manifest.app_list(content).encode()
    archive = tmp_path / "app.zip"
    with zipfile.ZipFile(archive, "w") as z:
        for name, data in content.items():
            z.writestr(name, data)
            (app / name).parent.mkdir(exist_ok=True)
            (app / name).write_bytes(data)
        z.writestr("VERSION", "1.1.0")
        z.writestr("cinder-files.txt", listing)
    (app / "cinder-files.txt").write_bytes(listing)
    (app / "VERSION").write_text("1.0.1")
    (app / "version.txt").write_text("1.0.1")
    (app / "cindercore.dll").write_bytes(b"runtime")
    Path(paths.script).write_bytes(b"script")

    def entry(role, name, data):
        return {"role": role, "name": name, "size": len(data), "sha256": hashlib.sha256(data).hexdigest(),
                "os": "windows", "arch": "x86_64"}

    package = entry("app", "app.zip", archive.read_bytes())
    package.update(make_manifest.windows_content(archive))
    return paths, {"version": "1.1.0", "files": [package, entry("runtime", "runtime.dll", b"runtime"),
                   entry("script", "install.ps1", b"script"), entry("gui-installer", "setup.exe", b"new")]}


def test_only_the_installer_or_stamp_changed(release, monkeypatch):
    paths, manifest = release
    assert updater.installed_matches(paths, manifest)
    monkeypatch.setattr(updater, "read_manifest", lambda *args: (manifest, "example"))
    monkeypatch.setattr(updater, "save_state", lambda *args: True)
    state, _, _ = updater.check(paths, {"update_base": "https://example.com"}, {}, None)
    assert state["state"] == "idle" and not state["error"]
    assert state["current"] == "1.0.1"


@pytest.mark.parametrize("file", ["app/Cinder.exe", "app/cindercore.dll", "app/lib/module", "app/cinder-files.txt", "install.ps1"])
def test_any_changed_component_still_gets_the_update(release, file):
    paths, manifest = release
    (Path(paths.home) / file).write_bytes(b"changed")
    assert not updater.installed_matches(paths, manifest)


def test_old_manifests_and_missing_files_keep_the_normal_update_path(release):
    paths, manifest = release
    package = manifest["files"][0]
    assert package.pop("content_sha256")
    assert not updater.installed_matches(paths, manifest)
    assert not updater.installed_matches(paths, {"files": []})


@pytest.mark.parametrize("blocked", ["minimum", "discord"])
def test_identical_payload_does_not_prompt_repair(release, monkeypatch, blocked):
    paths, manifest = release
    manifest["min_updater"] = "1.1.0"
    monkeypatch.setattr(updater, "read_manifest", lambda *args: (manifest, "example"))
    monkeypatch.setattr(updater, "save_state", lambda *args: True)
    monkeypatch.setattr(updater, "supports", lambda *args: blocked != "discord")
    monkeypatch.setattr(updater, "runs_from_map", lambda *args: False)

    def check():
        return updater.check(paths, {"update_base": "https://example.com"}, {}, "2.0.0")[0]

    state = check()
    assert state["state"] == "idle" and not state["error"]
    # A rebuild changes the version resource itself, even with no source edits.
    (Path(paths.app) / "Cinder.exe").write_bytes(version_info.pyinstaller("Cinder.exe", "1.1.0").encode())
    state = check()
    assert state["state"] == "available"
    assert ("Repair / Update" if blocked == "minimum" else "does not yet list") in state["error"]
