"""The files that two of linux.py's processes can write at once (a start, a second one, the look in the background, a command in a
terminal): each stays whole, neither process fails, and a full disk leaves the old file. Temp folders only, nothing is started.

Run with `python -m pytest patcher/tests/test_linux_whole_files.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import contextlib
import json
import os
import sys

import pytest

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import faults  # noqa: E402
import linux  # noqa: E402
import linux_maps  # noqa: E402
import linux_update  # noqa: E402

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


def change_entry(root, what):
    path = os.path.join(root, "symbols-cache.json")
    if not os.path.exists(path):
        linux.save_entry(path, {}, KEY, {"map": "old"})
    was = cached(root)
    assert linux_maps._change(root, KEY, was, offered=what)
    return lambda: cached(root) == {**was, "offered": what}


def save_state(root, what):
    linux.save_state(root, {"failed": {what: {"count": 1}}})
    return lambda: list(linux.load_state(root)["failed"]) == [what]


def write_stock(root, what):
    linux.write_stock(root, what, "why")
    return lambda: linux.read_stock(root) == (what, "why")


def install_conf(root, what):
    linux_update.set_install_conf(root, version=what)
    return lambda: linux.install_conf(root) == {"version": what}


def sha256(root, what):
    """The checksum of Discord's program that every command keeps."""
    program = os.path.join(root, "program")
    with open(program, "w") as f:
        f.write(what)
    sha = linux.phoenix_sha256(program, root)
    return lambda: json.loads(read(os.path.join(root, linux.HASH_CACHE)))["sha256"] == sha


def relink(root, what):
    launcher = os.path.join(root, what, "cinder")
    linux.save_conf(root, {**CONF, "launcher": launcher})
    linux.write_launcher({**CONF, "launcher": launcher}, root)
    linux.relink(root, secs=-1)   # (one round, also on a computer whose processors do not agree about the time)
    path = os.path.join(linux.apps_dir(), "com.example.app.url-handler.desktop")
    return lambda: read(path) == linux.entry_text(os.path.basename(path), launcher, linux.load_conf(root))


def prepare(root, what):
    phoenix, runtime = os.path.join(root, "discord"), os.path.join(root, "built.so")
    for path in (phoenix, runtime):
        with open(path, "w") as f:
            f.write(what)
    linux.symbol_map = lambda *a, **k: ({"symbols": {what: {}}}, [])
    linux.prepare(phoenix, runtime, root)
    rt = os.path.join(root, "runtime")
    return lambda: read(os.path.join(rt, "libcinder.so")) == what and list(json.loads(read(os.path.join(rt, "vp-symbols.json")))["symbols"]) == [what]


FILES = {save_entry: "symbols-cache.json", change_entry: "symbols-cache.json", save_state: "launcher-state.json", write_stock: "stock", install_conf: "install.conf",
         relink: "com.example.app.url-handler.desktop", prepare: "libcinder.so"}
CASES = [*FILES.items(), (prepare, "vp-symbols.json")]
IDS = [f"{w.__name__}-{n}" for w, n in CASES]


@pytest.fixture
def root(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("USERPROFILE", str(tmp_path))
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "share"))
    monkeypatch.setattr(linux.shutil, "which", lambda *a, **k: None)     # no ldd, no update-desktop-database
    monkeypatch.setattr(linux, "symbol_map", linux.symbol_map)           # (prepare above puts its own in: this puts it back)
    monkeypatch.setattr(linux, "write_preload", lambda *a: None)
    monkeypatch.setattr(linux_maps, "watch", lambda *a: None)
    monkeypatch.setattr(linux, "entries_lock", lambda root: contextlib.nullcontext())   # (as on a file system without locks)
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
            if write is change_entry:   # (compares with what is there: the same change by both)
                linux.save_entry(os.path.join(root, name), {}, KEY, {"map": "between"})
            else:
                assert write(root, "second")()
        return real(a, b)
    write(root, "before")
    monkeypatch.setattr(os, "replace", replace)
    is_whole = write(root, "first")
    assert inside
    if write is prepare:   # (the second one was through with both files; this one goes on where it was)
        rt = os.path.join(root, "runtime")
        assert read(os.path.join(rt, "libcinder.so")) == ("first" if name == "libcinder.so" else "second")
        assert list(json.loads(read(os.path.join(rt, "vp-symbols.json")))["symbols"]) == ["first"]
    else:
        assert is_whole()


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


def test_the_record_of_the_install_is_on_the_disk_before_it_gets_the_name(root, monkeypatch):
    """Without linux.json nothing starts any more."""
    done, real_sync, real_replace = [], os.fsync, os.replace
    monkeypatch.setattr(os, "fsync", lambda fd: done.append("on the disk") or real_sync(fd))
    monkeypatch.setattr(os, "replace", lambda a, b: done.append(os.path.basename(b)) or real_replace(a, b))
    linux.save_conf(root, CONF)
    assert done == ["on the disk", "linux.json"]


@pytest.mark.parametrize("write, name", [*CASES, (sha256, linux.HASH_CACHE)], ids=[*IDS, "sha256"])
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
    elif os.path.basename(folder) == "runtime":
        assert {os.path.join(folder, f) for f in left} <= set(linux.our_files(folder)), left
    else:
        linux.remove_desktop(root, [name])
        assert not os.listdir(folder)


def test_the_look_in_the_background_deletes_what_ended_runs_left(root, monkeypatch):
    """After a day, and only names that are Cinder's. (os.nice would last for all the tests.)"""
    left = ["symbols-cache.json.new", ".symbols-cache.json.ab_d3fgh.cinder-new", "linux.json.ab_d3fgh.tmp", "update.json.ab_d3fgh.tmp",
            "discord.json.ab_d3fgh.tmp", ".install.conf.aB3xY9", ".log.aB3xY9", "install.conf.tmp", "runtime/say.aB3xY9",
            "runtime/libcinder.so.new", "runtime/.libcinder.so.ab_d3fgh.cinder-new", "maps/tmpab_d3fgh"]
    stay = ["linux.json", "symbols-cache.json", "install.conf", "update.json", "notes.tmp", ".log.mine", "linux.json.mine.tmp", "settings.json",
            "settings.json.tmp", "runtime/libcinder.so", "runtime/stamp", "runtime/say.hello", "runtime/mine.new", "maps/mine.json", "maps/template"]
    for name in left + stay:
        path = os.path.join(root, *name.split("/"))
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w") as f:
            f.write("{}")
    os.makedirs(os.path.join(root, "install.sh.new"))

    def there():
        return {n for n in left + stay if os.path.exists(os.path.join(root, *n.split("/")))}
    import linux_discord
    monkeypatch.setattr(os, "nice", lambda n: 0, raising=False)
    monkeypatch.setattr(linux, "private_root", lambda root: None)
    monkeypatch.setattr(linux_discord, "refresh", lambda *a: 0)
    monkeypatch.setenv("CINDER_DATA_DIR", root)
    monkeypatch.setattr(sys, "argv", ["linux.py", "--update-check"])
    assert linux.main() == 0 and there() == {*left, *stay}   # (another process can be writing them just now)
    now = linux.time.time()
    monkeypatch.setattr(linux.time, "time", lambda: now + linux.keep.LEFT + 60)
    assert linux.main() == 0 and there() == set(stay) and os.path.isdir(os.path.join(root, "install.sh.new"))
