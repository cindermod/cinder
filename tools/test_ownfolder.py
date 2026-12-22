"""tools/ownfolder.py: foreign files stay, at every level. Only temporary folders and made-up files.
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
from ownfolder import Made, NotOurs, OwnFolder  # noqa: E402

PARTS = ("maps", "replaced", "work")


def put(path, text="somebody's"):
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


def step(parent, rels=("a.txt", "sub/deep/b.txt"), **about):
    """A finished step: a new folder with these files written by us."""
    made = Made.new(os.path.realpath(parent), "step", **about)
    with made.recording():
        for rel in rels:
            path = os.path.join(made.path, *rel.split("/"))
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w") as f:
                f.write("ours")
    return made


# --- the reviews' cases

def test_an_existing_folder_with_somebodys_files(tmp_path):
    """work/unrelated/notes.txt and work/downloads/readme.txt were there first."""
    put(tmp_path / "work" / "unrelated" / "notes.txt")
    put(tmp_path / "work" / "downloads" / "readme.txt")
    before = snapshot(tmp_path)
    with pytest.raises(NotOurs, match="this tool didn't make"):
        OwnFolder(str(tmp_path), PARTS)
    assert snapshot(tmp_path) == before


def test_an_edited_file_and_a_new_one_beside_it(tmp_path):
    """Record fixture.txt, edit it, add my-note.txt, clean: both stay."""
    made = step(tmp_path, ["out/fixture.txt", "out/other.txt"])
    out = tmp_path / os.path.basename(made.path) / "out"
    (out / "fixture.txt").write_text("edited")
    put(out / "my-note.txt")
    for folder in (made, Made.load(made.path)):                 # now, and in a later run
        assert folder.drop() == ["out"]
        assert sorted(os.listdir(out)) == ["fixture.txt", "my-note.txt"] and (out / "fixture.txt").read_text() == "edited"


def test_a_file_that_was_only_begun(tmp_path):
    """The name was written down, then the run died, and somebody put a file there."""
    made = step(tmp_path, [])
    with open(os.path.join(made.path, of.JOURNAL), "a") as f:
        f.write('{"did": "file", "path": "sample.txt", "is": null}\n')
    put(tmp_path / os.path.basename(made.path) / "sample.txt")
    assert Made.load(made.path).drop() == ["sample.txt"]


@pytest.mark.parametrize("text", [
    "somebody's own notes, called made.jsonl\n", '{"begun": ["notes"]}\n', '"a string"\n', "[]\n", "", "{", '{"kind": "cinder-made"}\n'])
def test_a_journal_that_isnt_ours_makes_nothing_ours(tmp_path, text):
    folder = tmp_path / "notes"
    put(folder / "sample.txt")
    put(folder / of.JOURNAL, text)
    before = snapshot(tmp_path)
    assert Made.load(str(folder)) is None and of.made_in(str(tmp_path)) == [] and Made(str(folder), {}).drop() == ["."]
    assert snapshot(tmp_path) == before


def test_a_journal_with_lines_that_lie(tmp_path):
    outside = put(tmp_path / "outside" / "x.txt")
    st = of.fingerprint(str(outside))
    for line in ({"did": "file", "path": "../outside/x.txt", "is": st}, {"did": "file", "path": str(outside), "is": st},
                 {"did": "moved", "path": "a.txt", "to": "../outside/x.txt"}, {"did": "dir", "path": ".."}, {"did": "file", "path": "a.txt", "is": "x"},
                 {"did": "burn", "path": "a.txt"}, 5):
        made = step(tmp_path)
        with open(os.path.join(made.path, of.JOURNAL), "a") as f:
            f.write(json.dumps(line) + "\n")
        assert Made.load(made.path) is None and made.drop() == ["."]        # one bad line, and nothing is touched
        assert os.path.exists(os.path.join(made.path, "a.txt"))
    assert outside.exists()
    made = step(tmp_path)                                                    # a line cut off by a crash is no lie
    with open(os.path.join(made.path, of.JOURNAL), "a") as f:
        f.write('{"did": "file", "pa')
    assert Made.load(made.path).drop() == [] and not os.path.exists(made.path)


def test_a_copied_or_renamed_folder_is_somebodys(tmp_path):
    made = step(tmp_path)
    shutil.copytree(made.path, tmp_path / "backup" / os.path.basename(made.path))
    shutil.copytree(made.path, tmp_path / "copy")
    os.makedirs(tmp_path / "moved")
    assert Made.load(str(tmp_path / "copy")) is None and Made.load(str(tmp_path / "backup" / os.path.basename(made.path))) is None
    os.rename(made.path, tmp_path / "renamed")
    assert Made.load(str(tmp_path / "renamed")) is None
    # and a file that was swapped for a copy with the same bytes and time
    made = step(tmp_path)
    path = os.path.join(made.path, "a.txt")
    shutil.copy2(path, tmp_path / "a.txt")
    os.remove(path)
    os.rename(tmp_path / "a.txt", path)
    assert made.drop() == ["a.txt"]


def test_a_work_folder_that_becomes_a_link(tmp_path):
    o = own(tmp_path / "r")
    other = tmp_path / "other"
    put(other / "made.json", "theirs")
    made = step(o.work)
    os.rename(o.work, tmp_path / "work-before")
    link(other, o.work)
    for touch in (o.check, o.make, lambda: Made.new(o.work, "x"), lambda: OwnFolder(str(tmp_path / "r"), PARTS)):
        with pytest.raises(NotOurs):
            touch()
    assert of.made_in(o.work) == [] and made.drop() == ["."]
    assert os.listdir(other) == ["made.json"] and (tmp_path / "work-before" / os.path.basename(made.path) / "a.txt").exists()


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
    theirs = put(tmp_path / "their.lock", "theirs")
    of.Lock(str(theirs)).release()
    assert theirs.read_text() == "theirs"
    link(tmp_path, tmp_path / "link.lock")
    with pytest.raises(NotOurs):
        of.Lock(str(tmp_path / "link.lock"))


# --- the folder

def test_what_counts_as_its_own(tmp_path):
    o = OwnFolder(str(tmp_path / "new"), PARTS)
    assert not o.exists and not (tmp_path / "new").exists()              # looking makes nothing
    o.make()
    assert json.loads((tmp_path / "new" / of.MARKER).read_text())["kind"] == "cinder-allmaps"
    put(tmp_path / "new" / "holiday.txt")
    assert OwnFolder(str(tmp_path / "new"), PARTS).exists                # with the marker, other files don't matter
    (tmp_path / "empty").mkdir()
    own(tmp_path / "empty")
    put(tmp_path / "full" / "one.txt")
    put(tmp_path / "other" / of.MARKER, '{"kind": "something else"}')
    put(tmp_path / "file")
    for name in ("full", "other", "file"):
        with pytest.raises(NotOurs):
            OwnFolder(str(tmp_path / name), PARTS)
    late = OwnFolder(str(tmp_path / "late"), PARTS)
    put(tmp_path / "late" / "x.txt")                                     # filled between looking and making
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
    assert o.path == os.path.realpath(tmp_path / "real") and step(o.work).drop() == [] and os.listdir(o.work) == []


# --- steps

def test_everything_a_step_writes_goes(tmp_path):
    """Every way the scans write: open, copies of files and trees, moves, folders that change names."""
    source = put(tmp_path / "source" / "sub" / "x.bin", "x").parent.parent
    made = Made.new(str(tmp_path), "job", **{"for": "job"})
    p = made.path
    with made.recording():
        shutil.copytree(source, os.path.join(p, "tree.tmp"))
        os.replace(os.path.join(p, "tree.tmp"), os.path.join(p, "tree"))
        shutil.copy2(source / "sub" / "x.bin", os.path.join(p, "copy2"))
        shutil.copyfile(source / "sub" / "x.bin", os.path.join(p, "copyfile"))
        with open(os.path.join(p, "tree", "sub", "x.bin"), "ab") as f:    # ours, written again
            f.write(b"more")
        with open(os.path.join(p, "gone"), "w"):
            pass
        os.remove(os.path.join(p, "gone"))
        os.makedirs(os.path.join(p, "a", "b"))
        of.write_text(os.path.join(p, "a", "b", "c.json"), "{}")
        subprocess.run([sys.executable, "-c", "import sys; open(sys.argv[1], 'w').write('child')", os.path.join(p, "child")], check=True)
        made.wrote("child", "never-written")
    assert sorted(made.files) == ["a/b/c.json", "child", "copy2", "copyfile", "tree/sub/x.bin"]
    assert all(made.unchanged(rel) for rel in made.files)
    assert Made.load(p).files == made.files and Made.load(p).about == {"for": "job", "done": False}
    made.done()
    assert Made.load(p).about["done"] is True and len(of.made_in(str(tmp_path), **{"for": "job", "done": True})) == 1
    assert made.drop() == [] and os.listdir(tmp_path) == ["source"] and (source / "sub" / "x.bin").exists()


def test_foreign_files_at_every_level_of_a_step(tmp_path):
    made = step(tmp_path)
    here = tmp_path / os.path.basename(made.path)
    foreign = [here / "x", here / "sub" / "x", here / "sub" / "deep" / "x", here / "mine" / "y" / "x"]
    for p in foreign:
        put(p)
    (here / "sub" / "empty").mkdir()                                     # an empty folder is somebody's too
    assert made.drop() == ["mine", "sub", "x"]
    assert all(p.exists() for p in foreign) and (here / "sub" / "empty").exists()
    assert not (here / "a.txt").exists() and not (here / "sub" / "deep" / "b.txt").exists()
    with made.recording():                                               # a file that was there isn't ours for being opened
        with open(here / "x", "a") as f:
            f.write("!")
    assert made.drop() == ["mine", "sub", "x"] and (here / "x").exists()


def test_a_file_that_somebody_changes_while_the_step_goes_on(tmp_path):
    made = Made.new(str(tmp_path), "job")
    path = os.path.join(made.path, "a.txt")
    with made.recording():
        with open(path, "w") as f:
            f.write("ours")
        made.finished()
        subprocess.run([sys.executable, "-c", "import sys; open(sys.argv[1], 'a').write('theirs')", path], check=True)
    assert made.drop() == ["a.txt"]
    made = Made.new(str(tmp_path), "job")
    path = os.path.join(made.path, "a.txt")
    with made.recording():
        with open(path, "w") as f:
            f.write("ours")
        os.utime(path, (time.time() - 60,) * 2)                          # written a while ago; the step goes on
        for _ in range(2):
            open(of.__file__).close()
        subprocess.run([sys.executable, "-c", "import sys; open(sys.argv[1], 'a').write('theirs')", path], check=True)
        open(of.__file__).close()
    assert made.drop() == ["a.txt"]


def test_links_in_a_step_are_never_followed(tmp_path):
    outside = put(tmp_path / "outside" / "x.txt").parent
    made = step(tmp_path, ["sub/a.txt"])
    here = tmp_path / os.path.basename(made.path)
    link(outside, here / "sub" / "away")
    assert made.drop() == ["sub"] and (outside / "x.txt").exists() and os.path.lexists(here / "sub" / "away")
    # a folder of the step that was swapped for a link to a place with the same file
    made = step(tmp_path, ["sub/a.txt"])
    here = tmp_path / os.path.basename(made.path)
    os.rename(here / "sub", tmp_path / "elsewhere")
    link(tmp_path / "elsewhere", here / "sub")
    assert made.drop() == ["sub"] and (tmp_path / "elsewhere" / "a.txt").exists()
    # the step's folder itself
    made = step(tmp_path)
    os.rename(made.path, tmp_path / "moved")
    link(tmp_path / "moved", made.path)
    assert made.drop() == ["."] and Made.load(made.path) is None and (tmp_path / "moved" / "a.txt").exists()
    # writing through a link isn't writing here
    made = step(tmp_path, [])
    link(outside, os.path.join(made.path, "out"))
    with made.recording():
        with open(os.path.join(made.path, "out", "new.txt"), "w") as f:
            f.write("x")
    assert made.files == {} and made.drop() == ["out"] and (outside / "new.txt").exists()


# --- replacing

def test_replace_all_or_nothing(tmp_path, monkeypatch):
    a, b, c, old = (tmp_path / n for n in ("a.json", "b.debug.jsonc", "c.json", "replaced"))
    old.mkdir()
    of.replace_all({str(a): "a1", str(b): "b1"}, str(old))
    of.replace_all({str(a): "a1", str(b): "b1"}, str(old))
    assert os.listdir(old) == []
    want, real = {str(a): "a2", str(b): "b2", str(c): "c2"}, {n: getattr(os, n) for n in ("replace", "rename", "fsync")}
    files = lambda: sorted(p.name for p in tmp_path.iterdir() if p.is_file())                      # noqa: E731
    for name, calls in (("fsync", 7), ("rename", 2), ("replace", 3)):        # each write and each move, one after the other
        for n in range(calls):
            left = [n]

            def broken(*args):
                left[0] -= 1
                if left[0] == -1:
                    raise OSError("disk full")
                return real[name](*args)
            with monkeypatch.context() as m:
                m.setattr(of.os, name, broken)
                with pytest.raises(OSError, match="disk full"):
                    of.replace_all(want, str(old))
            assert left[0] <= -1 and (a.read_text(), b.read_text()) == ("a1", "b1"), (name, n)
            assert files() == ["a.json", "b.debug.jsonc"] and os.listdir(old) == [], (name, n)
    of.replace_all(want, str(old), keep=lambda path: path != str(b))
    assert (a.read_text(), b.read_text(), c.read_text()) == ("a2", "b2", "c2")
    assert [p.read_text() for p in old.iterdir()] == ["a1"]
    of.replace_all({str(a): "a3", str(b): "b3"}, str(old))
    of.replace_all({str(a): "a4"}, str(old))
    assert sorted(p.read_text() for p in old.iterdir()) == ["a1", "a2", "a3", "b2"]
    assert files() == ["a.json", "b.debug.jsonc", "c.json"]
    (tmp_path / "folder").mkdir()
    with pytest.raises(NotOurs):
        of.replace_all({str(a): "a5", str(tmp_path / "folder"): "x"})
    assert a.read_text() == "a4"
