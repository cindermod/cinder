"""tools/testguard.py: what a test may not do. The places "outside" are names next to the run's own
folder in the temporary folder, so nothing is hurt if the guard ever fails to stop one of these."""
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile

import pytest

import testguard

OUTSIDE = os.path.join(os.path.dirname(testguard.ROOT), "outside-" + os.path.basename(testguard.ROOT))


@pytest.fixture
def refusal():
    """The refusals made in here are the point of the test, so conftest.py must not count them."""
    before = len(testguard.refused)
    yield lambda: testguard.refused[before:]
    del testguard.refused[before:]


def test_every_folder_a_program_asks_for_is_the_tests_own():
    own = os.path.normcase(testguard.ROOT) + os.sep
    for name in ("HOME", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "TEMP", "TMP", "TMPDIR"):
        assert os.path.normcase(os.path.realpath(os.environ[name])).startswith(own), name
    for path in (os.path.expanduser("~"), pathlib.Path.home(), tempfile.gettempdir(), tempfile.mkdtemp()):
        assert os.path.normcase(os.path.realpath(path)).startswith(own), path


def test_a_test_may_do_anything_in_its_folder(tmp_path):
    a, b = tmp_path / "a", tmp_path / "b"
    a.write_text("x")
    a.rename(b)
    b.unlink()
    (tmp_path / "d" / "e").mkdir(parents=True)
    os.makedirs(os.path.dirname(testguard.ROOT), exist_ok=True)     # there already: changes nothing
    shutil.rmtree(tmp_path / "d")
    with open(os.devnull, "w") as f:
        f.write("x")
    with open(__file__, "rb") as f:                                   # reading is free
        assert f.read(3) == b'"""'


@pytest.mark.parametrize("change", [
    lambda inside: open(OUTSIDE, "w"),
    lambda inside: open(OUTSIDE, "ab"),
    lambda inside: open(OUTSIDE, "r+"),
    lambda inside: os.open(OUTSIDE, os.O_CREAT | os.O_RDWR),
    lambda inside: pathlib.Path(OUTSIDE).write_text("x"),
    lambda inside: os.makedirs(os.path.join(OUTSIDE, "a")),
    lambda inside: os.rename(inside, OUTSIDE),
    lambda inside: os.replace(OUTSIDE, inside),
    lambda inside: shutil.copy2(inside, OUTSIDE),
    lambda inside: shutil.move(inside, OUTSIDE),
    lambda inside: os.remove(OUTSIDE),
    lambda inside: shutil.rmtree(OUTSIDE),
    lambda inside: shutil.rmtree(OUTSIDE, ignore_errors=True),
    lambda inside: os.remove(os.path.join(testguard.ROOT, "..", os.path.basename(OUTSIDE))),
    lambda inside: open(testguard.ROOT + "-longer-name", "w"),
], ids=lambda f: None)
def test_nothing_outside_can_be_changed(tmp_path, refusal, change):
    inside = tmp_path / "inside"
    inside.write_text("x")
    try:
        change(str(inside))
    except PermissionError:
        pass
    assert refusal() and not os.path.lexists(OUTSIDE)


def test_a_link_does_not_lead_out(tmp_path, refusal):
    link = tmp_path / "link"
    try:
        os.symlink(OUTSIDE, link)
    except OSError:
        pytest.skip("no right to make links here")
    with pytest.raises(PermissionError):
        open(link, "w")
    assert not os.path.lexists(OUTSIDE)
    os.remove(link)          # the link itself is the test's own


@pytest.mark.skipif(sys.platform != "win32", reason="Windows' registry")
def test_the_registry_and_shortcuts_outside_are_refused(refusal):
    import winreg
    with pytest.raises(PermissionError):
        winreg.CreateKeyEx(winreg.HKEY_CURRENT_USER, r"Software\CinderTestGuard", 0, winreg.KEY_SET_VALUE)
    with pytest.raises(PermissionError):
        subprocess.run([sys.executable, "-c", ""], env=dict(os.environ, CINDER_LNK=OUTSIDE + ".lnk"))


def test_a_refusal_the_code_swallows_still_fails_the_test(tmp_path):
    """The case that started this: the launcher catches the error and goes on."""
    test = tmp_path / "test_swallows.py"
    test.write_text(f"def test_it():\n    try:\n        open({OUTSIDE!r}, 'w')\n    except OSError:\n        pass\n")
    for name in ("conftest.py", "pytest.ini"):
        shutil.copyfile(os.path.join(testguard.REPO, name), tmp_path / name)
    (tmp_path / "tools").mkdir()
    shutil.copyfile(testguard.__file__, tmp_path / "tools" / "testguard.py")
    r = subprocess.run([sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", str(test)], cwd=tmp_path,
                       capture_output=True, text=True)
    assert r.returncode == 1 and "reached outside its own folder" in r.stdout, r.stdout + r.stderr
    assert not os.path.lexists(OUTSIDE)


def test_a_file_run_by_itself_fails_too():
    code = f"import testguard\ntestguard.start_alone()\ntry:\n    open({OUTSIDE!r}, 'w')\nexcept OSError:\n    print('went on')\n"
    r = subprocess.run([sys.executable, "-c", code], cwd=os.path.dirname(testguard.__file__), capture_output=True, text=True)
    assert r.returncode == 1 and "went on" in r.stdout and "refused, outside" in r.stderr, r.stdout + r.stderr
    assert os.path.isdir(testguard.ROOT)        # it shared this run's folder, and left it alone
