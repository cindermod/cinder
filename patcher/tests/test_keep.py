"""patcher/keep.py: a backup is written once, read back, and never written over. Temp folders only.
`python -m pytest patcher/tests/test_keep.py`.
"""
import os
import stat
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import faults  # noqa: E402
import keep  # noqa: E402


def put(path, data):
    path.write_bytes(data)
    return str(path)


def names(folder):
    return {n: open(os.path.join(folder, n), "rb").read() for n in sorted(os.listdir(folder))}


def test_the_first_is_never_written_over(tmp_path):
    src, folder = tmp_path / "discord", str(tmp_path / "backup" / "bin")
    for text in (b"original", b"second", b"original", b"second", b"", b"third"):
        path = keep.keep(put(src, text), folder, "discord")
        assert open(path, "rb").read() == text
    assert names(folder) == {"discord": b"original", "discord.kept-1": b"second", "discord.kept-2": b"", "discord.kept-3": b"third"}
    assert [n for n in names(folder) if keep.is_original(n)] == ["discord"]


@pytest.mark.parametrize("there", ["folder", "file", "unreadable"])
def test_whatever_has_the_name_stays(tmp_path, monkeypatch, there):
    folder = tmp_path / "backup"
    folder.mkdir()
    taken = folder / "a.lnk"
    if there == "folder":
        taken.mkdir()
    else:
        taken.write_bytes(b"somebody's")
    if there == "unreadable":
        real = open

        def deny(p, mode="r", *a, **k):
            if str(p) == str(taken) and "r" in mode:
                raise PermissionError(13, "denied", str(p))
            return real(p, mode, *a, **k)
        monkeypatch.setattr("builtins.open", deny)
    path = keep.keep(put(tmp_path / "src", b"mine"), str(folder), "a.lnk")
    monkeypatch.undo()
    assert os.path.basename(path) == "a.lnk.kept-1" and open(path, "rb").read() == b"mine"
    assert taken.is_dir() if there == "folder" else taken.read_bytes() == b"somebody's"


def test_one_that_appears_in_between_is_not_written_over(tmp_path, monkeypatch):
    folder = tmp_path / "backup"
    folder.mkdir()
    real, first = keep._write_new, []

    def race(path, want):
        if not first:
            first.append(path)
            (folder / "a").write_bytes(b"quicker")
        real(path, want)
    monkeypatch.setattr(keep, "_write_new", race)
    assert os.path.basename(keep.keep(put(tmp_path / "src", b"mine"), str(folder), "a")) == "a.kept-1"
    assert names(folder) == {"a": b"quicker", "a.kept-1": b"mine"}


@pytest.mark.parametrize("how", ["write", "read back"])
def test_one_that_cannot_be_written_or_read_back_leaves_nothing(tmp_path, monkeypatch, how):
    src, folder = put(tmp_path / "src", b"mine"), tmp_path / "backup"
    keep.keep(put(tmp_path / "old", b"original"), str(folder), "a")
    if how == "write":
        def full(fd):
            raise OSError(28, "No space left on device")
        monkeypatch.setattr(keep.os, "fsync", full)
    else:
        real = keep._content
        monkeypatch.setattr(keep, "_content", lambda p: ("file", b"garbage") if p.endswith(keep.PART) else real(p))
    with pytest.raises(OSError):
        keep.keep(src, str(folder), "a")
    monkeypatch.undo()
    assert names(folder) == {"a": b"original"} and open(src, "rb").read() == b"mine"


@pytest.mark.parametrize("mode", faults.MODES)
def test_every_step(tmp_path, mode):
    """Whatever fails or ends halfway: nothing that looks like a backup is cut short, and the next try works."""
    steps = faults.count(str(tmp_path), lambda: keep.keep(put(tmp_path / "src", b"original"), str(tmp_path / "count"), "a"))
    assert len(steps) >= 4, steps
    for n in range(1, len(steps) + 2):
        folder = tmp_path / f"{mode}-{n}"
        with faults.Faults(str(folder), n, mode):
            try:
                keep.keep(str(tmp_path / "src"), str(folder), "a")
            except OSError:
                pass
        there = names(folder) if folder.is_dir() else {}
        assert all(data == b"original" for name, data in there.items() if keep.is_original(name)), (n, there)
        assert keep.keep(str(tmp_path / "src"), str(folder), "a") == str(folder / "a")
        assert names(folder) == {"a": b"original"}, n


@pytest.mark.skipif(os.name == "nt", reason="modes: posix")
@pytest.mark.parametrize("mode", [0o600, 0o700, 0o644, 0o755, 0o444])
def test_the_mode_is_kept(tmp_path, mode):
    src = put(tmp_path / "src", b"mine")
    os.chmod(src, mode)
    assert os.stat(keep.keep(src, str(tmp_path / "backup"), "a")).st_mode & 0o7777 == mode


def test_a_read_only_one_leaves_nothing_half_done(tmp_path, monkeypatch):
    """Discord's icon can be read-only, and so is the copy while it is made."""
    src, folder = put(tmp_path / "src", b"mine"), tmp_path / "backup"
    os.chmod(src, stat.S_IREAD)
    real = keep._content
    monkeypatch.setattr(keep, "_content", lambda p: ("file", b"garbage") if p.endswith(keep.PART) else real(p))
    with pytest.raises(OSError):
        keep.keep(src, str(folder), "a")
    monkeypatch.undo()
    assert os.listdir(folder) == []
    os.chmod(put(folder / ("a" + keep.PART), b"cut short"), stat.S_IREAD)
    path = keep.keep(src, str(folder), "a")
    assert names(folder) == {"a": b"mine"}
    for p in src, path:
        os.chmod(p, stat.S_IREAD | stat.S_IWRITE)


def test_a_source_that_cannot_be_read_is_not_kept(tmp_path):
    with pytest.raises(OSError):
        keep.keep(str(tmp_path / "gone"), str(tmp_path / "backup"), "a")
    assert os.listdir(tmp_path / "backup") == []


@pytest.mark.skipif(os.name == "nt", reason="links: posix")
def test_a_link_is_kept_as_the_link(tmp_path):
    folder = str(tmp_path / "backup")
    os.symlink("gone/original", tmp_path / "l")
    keep.keep(put(tmp_path / "f", b"x"), folder, "a")
    path = keep.keep(str(tmp_path / "l"), folder, "a")
    assert path.endswith("a.kept-1") and os.readlink(path) == "gone/original"
    assert keep.keep(str(tmp_path / "l"), folder, "a") == path


# ---------------------------------------------------------------- Cinder's own files: put, copy, whole

def test_a_file_is_the_old_or_the_new_one_at_every_step(tmp_path):
    src = put(tmp_path / "src", b"new")
    for write in (lambda p: keep.put(p, "new"), lambda p: keep.copy(src, p)):
        folder = tmp_path / "count"
        folder.mkdir(exist_ok=True)
        steps = faults.count(str(folder), lambda: write(str(folder / "a")))
        assert len(steps) >= 3, steps
        for mode in faults.MODES:
            for n, step in enumerate(steps, 1):
                if mode == "half" and not step.startswith("write "):
                    continue
                folder = tmp_path / f"{mode}-{n}"
                folder.mkdir(exist_ok=True)
                put(folder / "a", b"old")
                with faults.Faults(str(folder), n, mode):
                    with pytest.raises(OSError):
                        write(str(folder / "a"))
                there = names(folder)
                assert there.pop("a") == b"old", (mode, n)
                # (killed, or with a disk that is read-only from now on, its unfinished file can stay: under a name of its own)
                assert not there or mode in ("rest", "killed"), (mode, n, there)
                keep.drop_left(str(folder / "a"), None)
                assert names(folder) == {"a": b"old"}, (mode, n)


def test_the_new_file_is_on_the_disk_before_it_gets_the_name(tmp_path, monkeypatch):
    done, real_sync, real_replace = [], os.fsync, os.replace
    monkeypatch.setattr(os, "fsync", lambda fd: done.append("on the disk") or real_sync(fd))
    monkeypatch.setattr(os, "replace", lambda a, b: done.append("named") or real_replace(a, b))
    keep.put(str(tmp_path / "a"), "x")
    keep.copy(str(tmp_path / "a"), str(tmp_path / "b"))
    assert done == ["on the disk", "named"] * 2 and names(tmp_path) == {"a": b"x", "b": b"x"}


def test_what_an_ended_run_left_goes_and_nothing_else(tmp_path, monkeypatch):
    left = [".a.ab_d3fgh.cinder-new", ".a.12345678.cinder-new"]
    others = [".a.mine.cinder-new", ".a.ab_d3fgh.cinder-new.txt", ".b.ab_d3fgh.cinder-new", "a.ab_d3fgh.cinder-new", ".a.b.ab_d3fgh.cinder-new"]
    for n in left + others:
        put(tmp_path / n, b"x")
    (tmp_path / ".a.abcdefgh.cinder-new").mkdir()
    keep.put(str(tmp_path / "a"), "1")   # (another run can be writing them just now)
    assert {*left, *others} < set(os.listdir(tmp_path))
    now = keep.time.time()
    monkeypatch.setattr(keep.time, "time", lambda: now + keep.LEFT + 60)
    keep.put(str(tmp_path / "a"), "2")
    assert set(os.listdir(tmp_path)) == {"a", ".a.abcdefgh.cinder-new", *others}


@pytest.mark.skipif(os.name == "nt", reason="modes and links: posix")
def test_mode_times_and_links(tmp_path):
    src = put(tmp_path / "src", b"x")
    os.chmod(src, 0o750)
    os.utime(src, (1000, 2000))
    os.symlink("src", tmp_path / "a")
    keep.put(str(tmp_path / "a"), "mine")
    assert not os.path.islink(tmp_path / "a") and os.stat(tmp_path / "a").st_mode & 0o7777 == 0o600 and names(tmp_path)["src"] == b"x"
    keep.copy(src, str(tmp_path / "a"))
    st = os.stat(tmp_path / "a")
    assert st.st_mode & 0o7777 == 0o750 and st.st_mtime == 2000
