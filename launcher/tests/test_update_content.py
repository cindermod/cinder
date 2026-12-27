"""Compare a synthetic release with a test folder. Fake network only. Staging tests run on isolated runners."""
import keep_in_folder  # noqa: F401
import hashlib
import io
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
        return {"role": role, "name": name, "url": name, "size": len(data), "sha256": hashlib.sha256(data).hexdigest(),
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


def runtime_release(paths, manifest, asked, during=None):
    files = {"app.zip": (Path(paths.home) / "app.zip").read_bytes(),
             "runtime.dll": b"new runtime", "install.ps1": b"script"}
    runtime = updater.assets(manifest, paths.os_arch)["runtime"]
    runtime.update(size=len(files["runtime.dll"]), sha256=hashlib.sha256(files["runtime.dll"]).hexdigest())

    def open_file(url):
        name = url.split("/")[-1]
        asked.append(name)
        if during and name == "runtime.dll":
            during()
        return io.BytesIO(files[name]), url

    return updater.stage(paths, manifest, "https://example.test", open_file)


@pytest.mark.parametrize("changed", ["", "app/Cinder.exe", "app/lib/module", "install.ps1", "app/cinder-files.txt", "old manifest"])
def test_runtime_download_keeps_a_complete_verified_stage(release, changed):
    paths, manifest = release
    asked = []
    app = Path(paths.app)
    (app / "unrelated.txt").write_bytes(b"keep")
    if changed == "old manifest":
        manifest["files"][0].pop("content_sha256")
    elif changed:
        (Path(paths.home) / changed).write_bytes(b"different")
    version = runtime_release(paths, manifest, asked)
    assert asked == (["app.zip", "runtime.dll", "install.ps1"] if changed else ["runtime.dll"])
    staged = Path(paths.stage(version)) / "app"
    state = dict(updater.load_state(paths), latest=version, latest_build=version)
    assert updater._verified_stage(paths, state)
    assert (staged / "cindercore.dll").read_bytes() == b"new runtime"
    assert (staged / "lib/module").read_bytes() == b"module"
    assert (staged / "version.txt").read_text() == (staged / "VERSION").read_text().strip() == version
    assert (staged.parent / "install.ps1").read_bytes() == b"script"
    assert not (staged / "unrelated.txt").exists()
    assert (app / "unrelated.txt").read_bytes() == b"keep"
    assert (app / "cindercore.dll").read_bytes() == b"runtime"
    (staged / "lib/module").write_bytes(b"different")
    assert updater._verified_stage(paths, state) is None


def test_a_file_changed_during_the_download_cannot_enter_the_receipt(release):
    paths, manifest = release
    asked = []
    module = Path(paths.app) / "lib/module"
    with pytest.raises(ValueError, match="installed files changed"):
        runtime_release(paths, manifest, asked, lambda: module.write_bytes(b"changed"))
    assert asked == ["runtime.dll"]
    assert not updater.staged(paths, manifest["version"])
    asked.clear()
    runtime_release(paths, manifest, asked)
    assert asked == ["app.zip", "runtime.dll", "install.ps1"]


@pytest.mark.parametrize("fail", [False, True])
def test_apply_or_roll_back_a_runtime_download(release, fail, monkeypatch):
    monkeypatch.setattr(updater, "set_run_once", lambda name, command: None)
    monkeypatch.setattr(updater, "display_version", lambda paths: None)
    monkeypatch.setattr(updater, "set_display_version", lambda paths, build: None)
    monkeypatch.setattr(updater, "process_paths", lambda **kwargs: {})
    paths, manifest = release
    asked = []
    updater.write_json(paths.record, {"version": "1.0.1", "mode": "Replace"})
    version = runtime_release(paths, manifest, asked)
    assert asked == ["runtime.dll"]
    state = dict(updater.load_state(paths), state="staged", latest=version, latest_build=version, current="1.0.1")
    updater.save_state(paths, state)
    runs = []

    def build(cmd):
        runs.append(cmd)
        assert (Path(paths.app) / "cindercore.dll").read_bytes() == b"new runtime"
        return updater.EXIT_REPORTED if fail else 0

    result = updater.apply_update(paths, version, run=build, start=lambda *args: None, procs={})
    assert runs and result == int(fail)
    app = Path(paths.app)
    assert (app / "cindercore.dll").read_bytes() == (b"runtime" if fail else b"new runtime")
    assert (app / "lib/module").read_bytes() == b"module"
    assert Path(paths.script).read_bytes() == b"script"
    assert updater.installed_build(paths) == ("1.0.1" if fail else version)
    assert updater.load_state(paths)["last"]["result"] == ("rolled-back" if fail else "ok")
    if not fail:
        assert (Path(paths.prev) / "cindercore.dll").read_bytes() == b"runtime"
