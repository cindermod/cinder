"""The files that two of linux.py's processes can write at once (a start, a second one, the look in the background, a command in a
terminal): each stays whole, neither process fails, and a full disk leaves the old file. Temp folders only, nothing is started.

Run with `python -m pytest patcher/tests/test_linux_whole_files.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import json
import os
import sys

import pytest

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import faults  # noqa: E402
import linux  # noqa: E402

KEY = "a" * 64
CONF = {"phoenix": "/opt/discord", "python": "python3", "cli": "/x/linux.py", "runtime": "/x/libcinder.so", "launcher": "/x/cinder",
        "desktop_id": "com.example.app"}


def read(path):
    with open(path) as f:
        return f.read()


def cached(root):
    return json.loads(read(os.path.join(root, "symbols-cache.json")))[KEY]


def save_entry(root, what):
    linux.save_entry(os.path.join(root, "symbols-cache.json"), {}, KEY, {"map": what})
    return lambda: cached(root)["map"] == what


def relink(root, what):
    linux.save_conf(root, {**CONF, "launcher": f"/{what}/cinder"})
    linux.relink(root, secs=0)
    path = os.path.join(linux.apps_dir(), "com.example.app.url-handler.desktop")
    return lambda: read(path) == linux.entry_text(os.path.basename(path), f"/{what}/cinder", linux.load_conf(root))


CASES = [(save_entry, "symbols-cache.json"), (relink, "com.example.app.url-handler.desktop")]
IDS = [f"{w.__name__}-{n}" for w, n in CASES]


@pytest.fixture
def root(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("USERPROFILE", str(tmp_path))
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "share"))
    monkeypatch.setattr(linux.shutil, "which", lambda *a, **k: None)     # no ldd, no update-desktop-database
    os.makedirs(tmp_path / "share" / "applications")
    root = tmp_path / "data"
    root.mkdir()
    return str(root)


@pytest.mark.parametrize("write, name", CASES, ids=IDS)
def test_two_at_once(root, monkeypatch, write, name):
    """The second one does all of its work between the first one's writing and its rename."""
    real, inside = os.replace, []

    def replace(a, b):
        if os.path.basename(b) == name and not inside:
            inside.append(1)
            assert write(root, "second")()
        return real(a, b)
    write(root, "before")
    monkeypatch.setattr(os, "replace", replace)
    is_whole = write(root, "first")
    assert inside and is_whole()


def step_of(root, folder, write, name, what):
    """The number of the step of write() that has this file's name in it."""
    steps = faults.count(str(folder), lambda: write(root, "counted"))
    write(root, "before")
    return next(n for n, s in enumerate(steps, 1) if s.startswith(what) and name in s)


@pytest.mark.parametrize("write, name", CASES, ids=IDS)
def test_a_full_disk_leaves_the_old_file_and_no_half_one(root, tmp_path, write, name):
    write(root, "before")
    n = step_of(root, tmp_path, write, name, "write ")
    folder = next(d for d, _, files in os.walk(tmp_path) if name in files)
    old, there = read(os.path.join(folder, name)), sorted(os.listdir(folder))
    with faults.Faults(str(tmp_path), n, "half"), pytest.raises(OSError):
        write(root, "after")
    assert read(os.path.join(folder, name)) == old and sorted(os.listdir(folder)) == there


@pytest.mark.parametrize("write, name", CASES, ids=IDS)
def test_an_uninstall_knows_what_a_power_cut_left(root, tmp_path, write, name):
    write(root, "before")
    n = step_of(root, tmp_path, write, name, "replace " + name)
    folder = next(d for d, _, files in os.walk(tmp_path) if name in files)
    before = set(os.listdir(folder))
    with faults.Faults(str(tmp_path), n, "killed"):
        write(root, "after")
    left = set(os.listdir(folder)) - before
    assert len(left) == 1, left
    if folder == root:
        assert all(any(linux.fnmatch.fnmatchcase(f, p) for p in linux.OURS_FILES) for f in left), left
    else:
        linux.remove_desktop(root, [name])
        assert not os.listdir(folder)
