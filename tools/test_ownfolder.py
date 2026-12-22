"""tools/ownfolder.py: foreign files stay. Only temporary folders and made-up files.
python -m pytest tools/test_ownfolder.py"""
import json
import os
import shutil
import subprocess
import sys
import time

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ownfolder as of  # noqa: E402
from ownfolder import NotOurs, OwnFolder, new_run, put, runs, write_own  # noqa: E402

PARTS = ("maps", "replaced", "work")


def make(path, text="somebody's"):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    return path


def snapshot(folder):
    return {str(p.relative_to(folder)): p.read_bytes() if p.is_file() else None for p in folder.rglob("*")}


def link(target, path):
    """A folder link that needs no admin rights: a junction on Windows, else a symlink."""
    if os.name == "nt":
        subprocess.run(["cmd", "/c", "mklink", "/J", str(path), str(target)], check=True, capture_output=True)
    else:
        os.symlink(target, path, target_is_directory=True)


def own(path):
    o = OwnFolder(str(path), PARTS)
    o.make()
    return o


def test_an_existing_folder_with_somebodys_files(tmp_path):
    """work/unrelated/notes.txt and work/downloads/readme.txt were there first."""
    make(tmp_path / "work" / "unrelated" / "notes.txt")
    make(tmp_path / "work" / "downloads" / "readme.txt")
    before = snapshot(tmp_path)
    with pytest.raises(NotOurs, match="this tool didn't make"):
        OwnFolder(str(tmp_path), PARTS)
    assert snapshot(tmp_path) == before


def test_the_lock_is_the_processes_not_the_files(tmp_path):
    path = str(tmp_path / "job.lock")
    hold = "import sys, time; sys.path.insert(0, sys.argv[1]); import ownfolder; l = ownfolder.Lock(sys.argv[2]); print('held', flush=True); time.sleep(60)"
    p = subprocess.Popen([sys.executable, "-c", hold, os.path.dirname(of.__file__), path], stdout=subprocess.PIPE, text=True)
    try:
        assert p.stdout.readline().strip() == "held"
        os.utime(path, (time.time() - 21601,) * 2)               # more than six hours old, and in use
        with pytest.raises(of.Locked):
            of.Lock(path)
    finally:
        p.kill()                                                 # a run that dies lets go at once
        p.wait()
        p.stdout.close()
    with of.Lock(path):
        with pytest.raises(of.Locked):
            of.Lock(path)
    of.Lock(path).release()
    theirs = make(tmp_path / "their.lock", "theirs")
    of.Lock(str(theirs)).release()
    assert theirs.read_text() == "theirs"
    link(tmp_path, tmp_path / "link.lock")
    with pytest.raises(NotOurs):
        of.Lock(str(tmp_path / "link.lock"))


def test_what_counts_as_its_own(tmp_path):
    o = OwnFolder(str(tmp_path / "new"), PARTS)
    assert not o.exists and not (tmp_path / "new").exists()              # looking makes nothing
    o.make()
    assert json.loads((tmp_path / "new" / of.MARKER).read_text())["kind"] == "cinder-allmaps"
    make(tmp_path / "new" / "holiday.txt")
    assert OwnFolder(str(tmp_path / "new"), PARTS).exists                # with the marker, other files don't matter
    (tmp_path / "empty").mkdir()
    own(tmp_path / "empty")
    make(tmp_path / "full" / "one.txt")
    make(tmp_path / "other" / of.MARKER, '{"kind": "something else"}')
    make(tmp_path / "file")
    for name in ("full", "other", "file"):
        with pytest.raises(NotOurs):
            OwnFolder(str(tmp_path / name), PARTS)
    late = OwnFolder(str(tmp_path / "late"), PARTS)
    make(tmp_path / "late" / "x.txt")                                     # filled between looking and making
    with pytest.raises(NotOurs):
        late.make()
    assert os.listdir(tmp_path / "late") == ["x.txt"]


def test_refused_places(tmp_path, monkeypatch):
    home = tmp_path / "home"
    local = home / "AppData" / "Local"
    monkeypatch.setenv("USERPROFILE", str(home))
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("LOCALAPPDATA", str(local))
    monkeypatch.setenv("APPDATA", str(home / "AppData" / "Roaming"))
    monkeypatch.setenv("XDG_CONFIG_HOME", str(home / "conf"))
    monkeypatch.setenv("XDG_DATA_HOME", str(home / "data"))
    bad = [home, tmp_path, os.path.abspath(os.sep), of.REPO, os.path.join(of.REPO, "maps"), os.path.dirname(of.REPO)]
    bad += [local, local / "Discord", local / "DiscordPTB" / "phoenix-2.0.9", local / "Cinder" / "maps", os.environ["SystemRoot"]] \
        if os.name == "nt" else [home / "conf" / "discord" / "x", home / "data" / "cinder", home / "conf", "/usr/share/x"]
    for path in bad:
        assert of.refused(str(path)), path
        with pytest.raises(NotOurs, match="can't be used"):
            OwnFolder(str(path), PARTS)
    assert of.refused(str(home / "cinder-maps")) == "" and of.refused(str(home / "Documents" / "maps")) == ""
    home.mkdir()
    link(home, tmp_path / "looks-fine")                                  # the real path counts
    assert of.refused(str(tmp_path / "looks-fine"))


def test_the_folder_itself_may_be_reached_through_a_link(tmp_path):
    (tmp_path / "real").mkdir()
    link(tmp_path / "real", tmp_path / "short")
    o = own(tmp_path / "short")
    assert o.path == os.path.realpath(tmp_path / "real") and os.path.isdir(new_run(o.work, "run"))


def test_a_work_folder_that_becomes_a_link(tmp_path):
    o = own(tmp_path / "r")
    run = new_run(o.work, "run")
    other = make(tmp_path / "other" / "x.txt").parent
    os.rename(o.work, tmp_path / "work-before")
    link(other, o.work)
    link(tmp_path / "work-before" / os.path.basename(run), other / os.path.basename(run))
    for touch in (o.check, o.make, lambda: new_run(o.work, "run"), lambda: OwnFolder(str(tmp_path / "r"), PARTS)):
        with pytest.raises(NotOurs):
            touch()
    assert runs(o.work) == [] and of.clean(o.work, lambda text: 1 / 0, log=lambda line: None) == (0, 0)
    assert len(os.listdir(other)) == 2 and len(os.listdir(tmp_path / "work-before")) == 1


# --- run folders and cleaning

def test_clean_takes_whole_run_folders_after_a_yes(tmp_path):
    work, said, asked = str(tmp_path), [], []
    a, b = new_run(work, "run"), new_run(work, "package", sha256="ab")
    make(tmp_path / os.path.basename(a) / "sub" / "x.bin", "x" * 1000)
    marker = tmp_path / os.path.basename(b) / of.RUN_MARKER
    marker.write_text(json.dumps(json.loads(marker.read_text()) | {"when": int(time.time()) - 8 * 86400}))
    outside = make(tmp_path / "theirs" / "x.txt").parent
    link(outside, os.path.join(a, "away"))
    theirs = [make(tmp_path / "notes" / "sample.txt"), make(tmp_path / "loose.txt"), make(tmp_path / "run-0123456789abcdef" / "x.txt"),
              make(tmp_path / "junk" / of.RUN_MARKER, "not json"), make(tmp_path / "list" / of.RUN_MARKER, "[1]"),
              make(tmp_path / "liar" / of.RUN_MARKER, json.dumps({"kind": "cinder-run", "folder": "liar", "for": "run", "when": 1})),
              make(tmp_path / "other" / of.RUN_MARKER, open(os.path.join(a, of.RUN_MARKER)).read())]          # copied, renamed
    link(a, tmp_path / "run-fedcba9876543210")
    before = snapshot(tmp_path / "theirs")
    assert [p for p, _ in runs(work)] == [b, a] and [m["sha256"] for _, m in runs(work, "package")] == ["ab"]

    def no(text):
        asked.append(text)
        return False
    assert of.clean(work, no, log=said.append) == (2, 0) and "Delete these 2 folders" in asked[0] and any(a in line and "0.0 MB" in line for line in said)
    assert of.clean(work, lambda text: True, 7 * 86400, said.append) == (1, 1) and not os.path.exists(b) and os.path.exists(a)

    def swap(text):                                             # something else is there by the time of the yes
        os.rename(a, tmp_path / "aside")
        make(tmp_path / os.path.basename(a) / "x.txt")
        return True
    assert of.clean(work, swap, log=said.append) == (1, 0) and (tmp_path / os.path.basename(a) / "x.txt").exists()
    shutil.rmtree(a)
    os.rename(tmp_path / "aside", a)

    def copy(text):                                             # the same name and marker, and a file of somebody's
        os.rename(a, tmp_path / "aside")
        shutil.copytree(tmp_path / "aside", a, symlinks=True, ignore=shutil.ignore_patterns("away"))
        make(tmp_path / os.path.basename(a) / "mine.txt")
        return True
    assert of.clean(work, copy, log=said.append) == (1, 0) and (tmp_path / os.path.basename(a) / "mine.txt").exists()
    assert runs(work) == [] and of.clean(work, lambda text: 1 / 0, log=said.append) == (0, 0)
    shutil.rmtree(a)
    os.rename(tmp_path / "aside", a)
    assert of.clean(work, lambda text: True, log=said.append) == (1, 1) and not os.path.exists(a)
    assert all(p.exists() for p in theirs) and snapshot(tmp_path / "theirs") == before


def test_unpacked_files_shrink_through_their_own_handles(tmp_path):
    files, paths = of.Unpacked(), [tmp_path / "s" / n for n in ("a", "b")]
    for p in paths:
        files.make(str(p)).write(b"x" * 100000)
        files[-1].flush()
    if os.name != "nt":                                         # Windows doesn't let go of a file in use
        os.rename(paths[0], tmp_path / "moved")
        paths[0].write_text("somebody's")
    with pytest.raises(FileExistsError):                        # and never takes over one that is there
        files.make(str(paths[1]))
    files.empty()
    files.empty()
    assert paths[1].read_bytes() == b"" and (os.name == "nt" or (paths[0].read_text() == "somebody's" and (tmp_path / "moved").read_bytes() == b""))


# --- files people keep

def place(tmp_path):
    for n in ("run", "aside"):
        (tmp_path / n).mkdir(exist_ok=True)
    return dict(aside=str(tmp_path / "aside"), run=str(tmp_path / "run"))


def test_put_moves_the_old_one_aside_as_it_is(tmp_path):
    at, a, b = place(tmp_path), tmp_path / "a.json", tmp_path / "b.json"
    put({str(a): "a1"}, **at)
    a.write_bytes(b"\xff not text \x00")
    number = os.stat(a).st_ino
    put({str(a): "a2", str(b): "b2"}, **at)
    put({str(a): "a2", str(b): "b2"}, **at)                      # says the same: nothing moves
    old, = (tmp_path / "aside").iterdir()
    assert old.read_bytes() == b"\xff not text \x00" and os.stat(old).st_ino == number and old.name.endswith("-a.json")
    assert (a.read_text(), b.read_text()) == ("a2", "b2")


def test_put_all_or_nothing(tmp_path, monkeypatch):
    at, a, b, c = place(tmp_path), *(tmp_path / f"{n}.json" for n in "abc")
    put({str(a): "a1", str(b): "b1"}, **at)
    real = {n: getattr(os, n) for n in ("rename", "fsync")}

    def failing(name, first, last):
        n = [0]

        def broken(*args):
            n[0] += 1
            if first <= n[0] <= last:
                raise OSError("disk full")
            return real[name](*args)
        return broken

    def state():
        return {p.name: p.read_text() for p in tmp_path.iterdir() if p.is_file()} | {"aside": os.listdir(at["aside"])}
    before = state()
    for name, calls in (("fsync", 3), ("rename", 5)):
        for n in range(1, calls + 1):
            with monkeypatch.context() as m:
                m.setattr(of.os, name, failing(name, n, n))
                with pytest.raises(OSError, match="disk full"):
                    put({str(a): "a2", str(b): "b2", str(c): "c2"}, **at)
            assert state() == before, (name, n)
    with monkeypatch.context() as m:                            # the disk stays broken: nothing can be put back
        m.setattr(of.os, "rename", failing("rename", 4, 99))
        with pytest.raises(OSError) as e:
            put({str(a): "a2", str(b): "b2", str(c): "c2"}, **at)
    old = {p.name.split("-")[-1]: p for p in (tmp_path / "aside").iterdir()}
    assert {n: p.read_text() for n, p in old.items()} == {"a.json": "a1", "b.json": "b1"}       # the old ones are whole
    assert all(f"{tmp_path / n} is at {p} now" in str(e.value) for n, p in old.items())         # and the error says where


def test_two_files_with_the_same_name(tmp_path, monkeypatch):
    at, a, b = place(tmp_path), make(tmp_path / "a" / "one.txt", "a1"), make(tmp_path / "b" / "one.txt", "b1")
    real, left = os.rename, [4]

    def last_fails(*args):
        left[0] -= 1
        if left[0] == 0:
            raise OSError("disk full")
        return real(*args)
    with monkeypatch.context() as m:
        m.setattr(of.os, "rename", last_fails)
        with pytest.raises(OSError, match="as it was"):
            put({str(a): "a2", str(b): "b2"}, **at)
    assert (a.read_text(), b.read_text()) == ("a1", "b1")
    put({str(a): "a2", str(b): "b2"}, **at)
    assert (a.read_text(), b.read_text()) == ("a2", "b2")
    assert sorted(p.read_text() for p in (tmp_path / "aside").iterdir()) == ["a1", "b1"]


def test_write_whole_touches_nothing_else(tmp_path, monkeypatch):
    path, theirs = tmp_path / "x.json", make(tmp_path / "x.json.part")
    of.write_whole(str(path), "one")
    of.write_whole(str(path), "two")
    with monkeypatch.context() as m:
        m.setattr(of.os, "replace", lambda *a: (_ for _ in ()).throw(OSError("disk full")))
        with pytest.raises(OSError):
            of.write_whole(str(path), "three")
    with pytest.raises(UnicodeEncodeError):
        of.write_whole(str(path), "\ud800")
    assert path.read_text() == "two" and theirs.read_text() == "somebody's" and sorted(os.listdir(tmp_path)) == ["x.json", "x.json.part"]


@pytest.mark.parametrize("kind", ["link", "folder"])
def test_links_and_folders_in_the_way_are_refused_before_anything_moves(tmp_path, kind):
    at, a, b = place(tmp_path), tmp_path / "a.json", tmp_path / "b.json"
    a.write_text("a1")
    away = make(tmp_path / "away" / "x.txt").parent
    if kind == "link":
        link(away, b)
    else:
        b.mkdir()
    for write in (lambda: put({str(a): "a2", str(b): "b2"}, **at), lambda: put({str(b): "b2", str(a): "a2"}, **at),
                  lambda: write_own(str(b), "b2", at["run"]), lambda: write_own(str(b), "{}", at["run"], at["aside"])):
        with pytest.raises(NotOurs):
            write()
    assert a.read_text() == "a1" and os.path.lexists(b) and os.listdir(away) == ["x.txt"] and os.listdir(at["aside"]) == os.listdir(at["run"]) == []


@pytest.mark.skipif(os.name == "nt", reason="a link to a file needs admin rights on Windows")
def test_a_link_to_a_file_is_refused_too(tmp_path):
    at, a, b, target = place(tmp_path), tmp_path / "a.json", tmp_path / "b.json", make(tmp_path / "away" / "x.txt")
    os.symlink(target, a)
    with pytest.raises(NotOurs):
        put({str(a): "a2", str(b): "b2"}, **at)
    assert os.path.islink(a) and target.read_text() == "somebody's" and not b.exists()
    link_marker = new_run(str(tmp_path / "run"), "run")
    os.rename(os.path.join(link_marker, of.RUN_MARKER), tmp_path / "marker")
    os.symlink(tmp_path / "marker", os.path.join(link_marker, of.RUN_MARKER))
    assert runs(str(tmp_path / "run")) == []


def test_write_own_keeps_what_nobody_can_read(tmp_path):
    at, path = place(tmp_path), tmp_path / "index.json"
    for text in ('{"a": 1}\n', '{"a": 2}\n'):
        write_own(str(path), text, at["run"], at["aside"])
    assert path.read_text() == '{"a": 2}\n' and os.listdir(at["aside"]) == []
    path.write_bytes(b'{"a": "\xc3')
    write_own(str(path), '{"a": 3}\n', at["run"], at["aside"])
    assert path.read_text() == '{"a": 3}\n' and [p.read_bytes() for p in (tmp_path / "aside").iterdir()] == [b'{"a": "\xc3']


def test_nobody_is_at_an_empty_input():
    """Not even on Windows, where Python takes NUL for a terminal."""
    ask = [sys.executable, "-c", "import sys; sys.path.insert(0, sys.argv[1]); import ownfolder; print(ownfolder.a_person_is_here())", os.path.dirname(of.__file__)]
    for stdin in (subprocess.DEVNULL, subprocess.PIPE):
        assert subprocess.run(ask, stdin=stdin, capture_output=True, text=True, timeout=60).stdout.split() == ["False"]
