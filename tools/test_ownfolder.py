"""tools/ownfolder.py: foreign files stay, at every level. Only temporary folders and made-up files.
python -m pytest tools/test_ownfolder.py"""
import json
import os
import subprocess
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ownfolder as of  # noqa: E402
from ownfolder import NotOurs, OwnFolder, note_files  # noqa: E402

PARTS = ("maps", "replaced", "work")


def put(path, text="somebody's"):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    return path


def snapshot(folder):
    return {str(p.relative_to(folder)): p.read_bytes() if p.is_file() else None for p in sorted(folder.rglob("*"))}


def link(target, path):
    """A folder link that needs no admin rights: a junction on Windows, else a symlink."""
    if os.name == "nt":
        subprocess.run(["cmd", "/c", "mklink", "/J", str(path), str(target)], check=True, capture_output=True)
    else:
        path.symlink_to(target, target_is_directory=True)


def own(path):
    o = OwnFolder(str(path), PARTS)
    o.make()
    return o


def a_job(o, extra=()):
    """A finished job's folder: its files written down, then the foreign ones added."""
    job = o.new_job("stable-win-x64-2.0.9")
    for rel in ("stock/Discord/phoenix-2.0.9/Discord.exe", "scan/build.json", "spec.json"):
        path = os.path.join(job, *rel.split("/"))
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w") as f:
            f.write("ours")
    note_files(job, ("stock/", "scan/", "spec.json"))
    for rel in extra:
        path = os.path.join(job, *rel.split("/"))
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w") as f:
            f.write("somebody's")
    return job


def test_the_case_from_the_review(tmp_path):
    """An existing folder with work/unrelated/notes.txt and work/downloads/readme.txt."""
    put(tmp_path / "work" / "unrelated" / "notes.txt")
    put(tmp_path / "work" / "downloads" / "readme.txt")
    before = snapshot(tmp_path)
    with pytest.raises(NotOurs, match="this tool didn't make"):
        OwnFolder(str(tmp_path), PARTS)
    assert snapshot(tmp_path) == before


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


def test_a_job_goes_and_foreign_files_in_it_stay(tmp_path):
    o = own(tmp_path / "r")
    job = a_job(o)
    assert o.drop_job(job) == [] and os.listdir(o.work) == ["downloads", "made.json"] and o._list()["jobs"] == []
    extra = ["notes.txt", "stock/readme.txt", "stock/Discord/phoenix-2.0.9/deep/x.txt", "mine/y.txt"]
    job = a_job(o, extra)
    with open(os.path.join(job, "scan", "build.json"), "w") as f:         # ours once, changed since
        f.write("somebody edited this")
    assert o.drop_job(job) == sorted(extra + ["scan/build.json"])
    assert not os.path.exists(os.path.join(job, "stock", "Discord", "phoenix-2.0.9", "Discord.exe"))
    assert not os.path.exists(os.path.join(job, "spec.json"))
    # a second time, and by the next run's clean(), nothing more goes
    assert len(o.clean()) == 5 and sorted(r for r in of.files_in(job) if r != of.LIST) == sorted(extra + ["scan/build.json"])


def test_clean_after_a_crash(tmp_path):
    """A run that died: one job with a list, one it had no time to write a list for."""
    o = own(tmp_path / "r")
    a_job(o)
    second = o.new_job("canary-win-x64-2.0.10")
    put(tmp_path / "r" / "work" / os.path.basename(second) / "scan" / "half.bin")
    o.may_download("a.distro")
    o.may_download("b.distro")
    for name in ("a.distro", "b.distro.part"):
        put(tmp_path / "r" / "work" / "downloads" / name, "ours")
    put(tmp_path / "r" / "work" / "downloads" / "readme.txt")
    put(tmp_path / "r" / "work" / "unrelated" / "notes.txt")
    put(tmp_path / "r" / "work" / "loose.txt")
    left = OwnFolder(str(tmp_path / "r"), PARTS).clean({"b.distro"})
    assert left == [os.path.join(second, "scan/half.bin")]
    assert sorted(os.listdir(o.downloads)) == ["b.distro.part", "readme.txt"]
    assert sorted(os.listdir(o.work)) == sorted(["downloads", "loose.txt", "made.json", "unrelated", os.path.basename(second)])
    o.clean()
    assert os.listdir(o.downloads) == ["readme.txt"]


def test_a_list_can_only_name_things_in_the_work_folder(tmp_path):
    o = own(tmp_path / "r")
    outside = put(tmp_path / "outside" / "x.txt")
    here = put(tmp_path / "r" / "maps" / "x.json")
    (tmp_path / "r" / "work" / of.LIST).write_text(json.dumps(
        {"jobs": ["../maps", "..", str(outside.parent), "../../outside", 5], "downloads": ["../../maps/x.json", str(outside), ""]}))
    o.clean()
    assert o.drop_job(str(outside.parent)) and o.drop_job(o.maps if hasattr(o, "maps") else str(here.parent))
    assert outside.exists() and here.exists()
    job = a_job(o)
    stat = os.stat(outside)
    with open(os.path.join(job, of.LIST), "w") as f:                      # nor can a job's own list
        json.dump({"files": {"../../../outside/x.txt": [stat.st_size, stat.st_mtime_ns]}}, f)
    o.drop_job(job)
    assert outside.exists()


def test_links_are_never_followed(tmp_path):
    outside = put(tmp_path / "outside" / "x.txt").parent
    o = own(tmp_path / "r")
    job = a_job(o)
    link(outside, tmp_path / "r" / "work" / os.path.basename(job) / "stock" / "away")
    left = o.drop_job(job)
    assert left == ["stock/away"] and (outside / "x.txt").exists() and os.path.lexists(os.path.join(job, "stock", "away"))
    # a job folder that was swapped for a link
    job = a_job(o)
    inner = tmp_path / "moved"
    os.rename(job, inner)
    link(inner, tmp_path / "r" / "work" / os.path.basename(job))
    assert o.drop_job(job) == [os.path.basename(job)] and (inner / "spec.json").exists()
    # a downloads folder that is a link: refused at the start, and in the middle of a run
    o.may_download("a.distro")
    os.rename(o.downloads, tmp_path / "downloads-moved")
    put(tmp_path / "downloads-moved" / "a.distro", "ours")
    link(tmp_path / "downloads-moved", tmp_path / "r" / "work" / "downloads")
    o.drop_download("a.distro")
    assert (tmp_path / "downloads-moved" / "a.distro").exists()
    with pytest.raises(NotOurs):
        o.may_download("b.distro")
    with pytest.raises(NotOurs, match="is a link"):
        OwnFolder(str(tmp_path / "r"), PARTS)


def test_the_folder_itself_may_be_reached_through_a_link(tmp_path):
    (tmp_path / "real").mkdir()
    link(tmp_path / "real", tmp_path / "short")
    o = own(tmp_path / "short")
    assert o.path == os.path.realpath(tmp_path / "real") and o.drop_job(a_job(o)) == []


def test_downloads_of_somebody_else(tmp_path):
    o = own(tmp_path / "r")
    for name in ("a.distro", "b.distro.part"):
        put(tmp_path / "r" / "work" / "downloads" / name)
        with pytest.raises(NotOurs, match="didn't make it"):
            o.may_download(name.replace(".part", ""))
        o.drop_download(name.replace(".part", ""))
    assert sorted(os.listdir(o.downloads)) == ["a.distro", "b.distro.part"]


def test_put_replaces_only_with_a_finished_file(tmp_path, monkeypatch):
    o = own(tmp_path / "r")
    path, old = tmp_path / "r" / "maps" / "a.json", str(tmp_path / "r" / "replaced")
    o.put(str(path), "one\n", old)
    o.put(str(path), "one\n", old)
    assert os.listdir(old) == []
    o.put(str(path), "two\n", old)
    o.put(str(path), "three\n", old)
    assert path.read_text() == "three\n" and sorted((tmp_path / "r" / "replaced" / n).read_text() for n in os.listdir(old)) == ["one\n", "two\n"]

    def broken(*a, **kw):
        raise OSError("disk full")
    for part in ("fsync", "replace"):                 # writing the new file fails, or moving it does
        with monkeypatch.context() as m:
            m.setattr(of.os, part, broken)
            with pytest.raises(OSError, match="disk full"):
                o.put(str(path), "four\n", old)
        assert path.read_text() == "three\n" and os.listdir(tmp_path / "r" / "maps") == ["a.json"]
    with monkeypatch.context() as m:                  # so does keeping a copy: then nothing is replaced
        m.setattr(of.shutil, "copyfileobj", lambda a, b: None)
        with pytest.raises(OSError, match="isn't the same"):
            o.put(str(path), "four\n", old)
    assert path.read_text() == "three\n"
    (tmp_path / "away").mkdir()
    link(tmp_path / "away", tmp_path / "r" / "maps" / "b.json")
    with pytest.raises(NotOurs):
        o.put(str(tmp_path / "r" / "maps" / "b.json"), "x", old)
    assert os.listdir(tmp_path / "away") == []


def filler(text):
    def fill(dest):
        os.makedirs(os.path.join(dest, "sub"))
        with open(os.path.join(dest, "sub", "a.exe"), "w") as f:
            f.write(text)
    return fill


def test_noted_folders_are_replaced_only_when_they_are_ours(tmp_path):
    base = tmp_path / "stock"
    made = of.NotedFolders(str(base))
    path = made.fill("win-x64/Discord/phoenix-2.0.9", filler("one"))
    assert open(os.path.join(path, "sub", "a.exe")).read() == "one" and os.listdir(base / "win-x64" / "Discord") == ["phoenix-2.0.9"]
    made.fill("win-x64/Discord/phoenix-2.0.9", filler("two"))
    assert open(os.path.join(path, "sub", "a.exe")).read() == "two"

    def fails(dest):
        filler("half")(dest)
        raise OSError("disk full")
    with pytest.raises(OSError):                                          # the old one is still whole
        made.fill("win-x64/Discord/phoenix-2.0.9", fails)
    assert open(os.path.join(path, "sub", "a.exe")).read() == "two" and os.listdir(base / "win-x64" / "Discord") == ["phoenix-2.0.9"]
    put(base / "win-x64" / "Discord" / "phoenix-2.0.9" / "notes.txt")
    with pytest.raises(NotOurs, match="notes.txt"):
        made.fill("win-x64/Discord/phoenix-2.0.9", filler("three"))
    assert (base / "win-x64" / "Discord" / "phoenix-2.0.9" / "notes.txt").exists()
    put(base / "win-x64" / "Discord" / "phoenix-2.0.8" / "Discord.exe")
    with pytest.raises(NotOurs, match="didn't write down"):
        made.fill("win-x64/Discord/phoenix-2.0.8", filler("x"))
    assert made.drop("win-x64/Discord/phoenix-2.0.8") == ["."] and (base / "win-x64" / "Discord" / "phoenix-2.0.8" / "Discord.exe").exists()


def test_noted_folders_after_a_crash_and_through_links(tmp_path):
    base = tmp_path / "stock"
    made = of.NotedFolders(str(base))
    made.fill("a/phoenix-1", filler("one"))
    folders, _ = made._list()
    made._save(folders, ["a/.new-0123", "../outside", "a/../../outside"])   # a run that died, and a list that lies
    put(base / "a" / ".new-0123" / "phoenix-2" / "half.bin")
    outside = put(tmp_path / "outside" / "x.txt")
    made.clean()
    assert os.listdir(base / "a") == ["phoenix-1"] and outside.exists()
    os.rename(base / "a" / "phoenix-1", tmp_path / "moved")
    link(tmp_path / "moved", base / "a" / "phoenix-1")
    assert made.drop("a/phoenix-1") == ["."] and (tmp_path / "moved" / "sub" / "a.exe").exists()
    link(tmp_path / "outside", base / "b")
    with pytest.raises(NotOurs):
        made.fill("b/phoenix-1", filler("x"))
    assert os.listdir(tmp_path / "outside") == ["x.txt"]
