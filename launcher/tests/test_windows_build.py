"""How the Windows programs are put together (installer/build.py): from a starter compiled here, unpacked as a folder, with
complete version details. Builds nothing. `python -m pytest launcher/tests/test_windows_build.py`."""
import hashlib, io, os, re, sys, tarfile
from pathlib import Path
from unittest import mock

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "installer"))
import build  # noqa: E402
import starter  # noqa: E402
import version_info  # noqa: E402


def test_the_details_are_complete_and_the_same_in_both_formats():
    for program in ("Cinder.exe", "CinderInstaller.exe"):
        want = version_info.fields(program, "1.2.3+abc1234")
        assert all(want.values()) and want["OriginalFilename"] == program and want["FileVersion"] == want["ProductVersion"] == "1.2.3+abc1234"
        rc, py = version_info.resource(program, "1.2.3+abc1234"), version_info.pyinstaller(program, "1.2.3+abc1234")
        assert dict(re.findall(r'VALUE "(\w+)", "([^"]*)"\n', rc)) == want and "FILEVERSION 1,2,3,0\n" in rc and "PRODUCTVERSION 1,2,3,0\n" in rc
        assert {k: v for k, v in re.findall(r"StringStruct\('(\w+)', (?:\"([^\"]*)\"|'[^']*')\)", py) if v} | \
            dict(re.findall(r"StringStruct\('(\w+)', '([^']*)'\)", py)) == want and "filevers=(1, 2, 3, 0), prodvers=(1, 2, 3, 0)" in py
        compile(py, "details", "eval")
        rc.encode("ascii")      # (rc.exe would take anything else for the PC's own code page)


@pytest.mark.parametrize("version", ["1.2.3", "1.2.3+1a2b3c4", "1.2.3+1a2b3c4-dirty", "1.2.3-beta.1+1a2b3c4"])
def test_every_version_that_a_build_can_have_fits(version):      # (tools/version.py)
    assert version_info.numbers(version) == (1, 2, 3, 0)


@pytest.mark.parametrize("version", ["", "1.2", "1.2.3.4", "1.2.70000", "v1.2.3"])
def test_a_version_that_windows_has_no_numbers_for_stops_the_build(version):
    with pytest.raises(ValueError):
        version_info.numbers(version)


def archive(folder, *names):
    path = folder / "source.tar.gz"
    with tarfile.open(path, "w:gz") as t:
        for n in names:
            info = tarfile.TarInfo(f"pyinstaller-{starter.VERSION}/{n}")
            info.size = 4
            t.addfile(info, io.BytesIO(b"made"))
    return path


def test_the_ready_made_starters_are_left_in_the_archive(tmp_path):
    a = archive(tmp_path, "PyInstaller/__main__.py", "bootloader/waf", "PyInstaller/bootloader/Windows-64bit-intel/runw.exe", "PyInstaller/bootloader/Darwin-64bit/run")
    top, ready = starter.unpack(str(a), str(tmp_path / "out"))
    got = sorted(p.relative_to(top).as_posix() for p in Path(top).rglob("*") if p.is_file())
    assert got == ["PyInstaller/__main__.py", "bootloader/waf"] and not os.path.exists(ready)


def test_another_archive_stops_the_build(tmp_path):
    a = archive(tmp_path, "bootloader/waf")
    with pytest.raises(SystemExit, match="is not PyInstaller"):
        starter.source(str(tmp_path), str(a))
    with mock.patch.object(starter, "SHA256", hashlib.sha256(a.read_bytes()).hexdigest()):
        assert starter.source(str(tmp_path), str(a)) == str(a)


def test_a_download_with_another_hash_is_not_kept(tmp_path):
    with mock.patch.object(starter.urllib.request, "urlopen", lambda *a, **k: io.BytesIO(b"something else")), pytest.raises(SystemExit):
        starter.source(str(tmp_path))
    assert list(tmp_path.iterdir()) == []


def test_the_installed_packager_is_the_same_release():
    assert build.requirements(ROOT / "installer/requirements-build.txt")["pyinstaller"] == starter.VERSION
    with mock.patch("importlib.metadata.version", lambda name: "0.0.1"), pytest.raises(SystemExit, match="0.0.1 is installed"):
        starter.same_version()


def test_every_package_of_the_build_has_a_version_and_hashes():
    text = (ROOT / "installer/requirements-build.txt").read_text(encoding="utf-8")
    lines = [line for line in text.splitlines() if not line.startswith("#")]
    assert lines[:2] == ["--require-hashes", "--only-binary :all:"]
    packages = re.findall(r"^([a-z0-9-]+)==[0-9.]+((?: \\\n    --hash=sha256:[0-9a-f]{64})+)$", text, re.M)
    assert 2 + sum(1 + hashes.count("--hash") for _, hashes in packages) == len(lines), "a line that is none of these"
    scan = (ROOT / "patcher/requirements-scan.txt").read_text(encoding="utf-8")
    assert set(re.findall(r"^[a-z0-9-]+", scan, re.M)) < {name for name, _ in packages} == set(build.requirements(ROOT / "installer/requirements-build.txt"))


def test_another_version_of_a_package_stops_the_build():
    there = build.requirements(ROOT / "installer/requirements-build.txt")
    with mock.patch("importlib.metadata.version", there.__getitem__):
        build.need_requirements()
    with mock.patch("importlib.metadata.version", {**there, "numpy": "0.1"}.__getitem__), pytest.raises(SystemExit, match="numpy is 0.1 instead of"):
        build.need_requirements()


def test_cinder_is_a_plain_folder_with_details(tmp_path):
    """No program that unpacks itself, no packed code, and PyInstaller runs from the folder with the starter compiled here."""
    ran = []
    with mock.patch.object(build, "OUT", str(tmp_path)), mock.patch.object(starter, "build", lambda folder, vcvars: "own"), \
            mock.patch.object(build, "need_requirements"), mock.patch.object(build, "need_brotli"), \
            mock.patch.object(build, "check_program", lambda *a: ran.append(a)), \
            mock.patch.object(build.subprocess, "run", lambda cmd, **k: ran.append((cmd, k))):
        app = build.freeze("cinder.ico", "1.2.3")
    (cmd, more), checked = ran
    assert "--noupx" in cmd and not {"--onefile", "-F", "--upx-dir", "--key"} & set(cmd) and more["check"]
    assert more["env"]["PYTHONPATH"].split(os.pathsep)[0] == "own"
    details = Path(cmd[cmd.index("--version-file") + 1]).read_text(encoding="utf-8")
    assert details == version_info.pyinstaller("Cinder.exe", "1.2.3")
    assert checked[:2] == (os.path.join(app, "Cinder.exe"), "1.2.3") and checked[2].startswith("own") and checked[2].endswith("runw.exe")
