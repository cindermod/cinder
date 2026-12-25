"""A self-update cut short between the two renames that swap app\\ (launcher/updater.py way_back):
no app\\, so nothing Cinder registered starts. A RunOnce entry, there for that moment only, starts the
downloaded copy at the next sign-in; a click on a shortcut can start the old release from app.prev.

Temp folders only; the RunOnce key is a dict or, across processes, a file.
Run with `python -m pytest launcher/tests`.
"""
import json, os, re, subprocess, sys
from pathlib import Path
from unittest import mock

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from test_updater import _staged_home, updater  # noqa: E402

KEY = "CinderUpdate"
RUN_ONCE = {}


@pytest.fixture(autouse=True)
def the_key(monkeypatch):
    RUN_ONCE.clear()
    updater._moved.clear()   # (one process here has many Cinder folders, a launcher only one)
    updater._stays.clear()
    monkeypatch.setattr(updater, "set_run_once",
                        lambda n, c: RUN_ONCE.pop(n, None) if c is None else RUN_ONCE.__setitem__(n, c))


def applying(h, **k):
    st = h.state()
    st.update(state="applying", applying={"version": "0.15.0", "from": "0.14.0+abc", "swapped": False}, **k)
    updater.save_state(h.paths, st)


def split(command):
    exe, rest = re.fullmatch(r'"([^"]+)" (.+)', command).groups()
    return exe, rest.split()


def seen_at_each_rename(h, do):
    """[(from, to, whether app\\ is there, the RunOnce entry)] just after each rename of do()."""
    out, real = [], updater._rename

    def rename(src, dst, tries=20):
        real(src, dst, tries)
        out.append((os.path.basename(src), os.path.basename(dst), os.path.isdir(h.paths.app), RUN_ONCE.get(KEY)))
    with mock.patch.object(updater, "_rename", rename):
        do()
    return out


def test_the_entry_is_there_exactly_while_app_is_missing():
    h, _ = _staged_home()
    applying(h)
    order = []
    real = updater.set_run_once
    with mock.patch.object(updater, "set_run_once", lambda n, c: (order.append((c is not None, os.path.isdir(h.paths.app))), real(n, c))):
        first, second = seen_at_each_rename(h, lambda: updater.swap_in(h.paths, "0.15.0"))
    assert first[:3] == ("app", "app.prev", False) and second[:3] == ("app.new", "app", True)
    exe, args = split(first[3])
    assert exe == os.path.join(h.paths.stage("0.15.0"), "app", "Cinder.exe")
    assert args == ["--apply-update", "0.15.0", "--roll-back", "--if-missing"]
    assert order == [(True, True), (False, True)] and RUN_ONCE == {}   # set before the first, gone after the second


def test_a_rollback_swaps_too_and_is_covered_too():
    h, _ = _staged_home()
    applying(h)
    updater.swap_in(h.paths, "0.15.0")
    first, second = seen_at_each_rename(h, lambda: updater.roll_back(h.paths))
    assert first[:3] == ("app", "app.failed", False) and split(first[3])[1][-1] == "--if-missing"
    assert second[:3] == ("app.prev", "app", True) and RUN_ONCE == {}


@pytest.mark.parametrize("damage", ["app/Cinder.exe", "app/_internal/base_library.zip", "staged.json"])
def test_a_damaged_download_is_never_named(damage):
    h, _ = _staged_home()
    applying(h)
    with open(os.path.join(h.paths.stage("0.15.0"), *damage.split("/")), "ab") as f:
        f.write(b" ")
    first, _ = seen_at_each_rename(h, lambda: updater.swap_in(h.paths, "0.15.0"))
    assert first[3] is None


def test_no_entry_is_no_reason_not_to_update():
    for why in (OSError("access denied"), ImportError("no winreg")):
        h, _ = _staged_home()

        def blocked(name, command):
            raise why
        with mock.patch.object(updater, "set_run_once", blocked):
            assert updater.apply_update(h.paths, "0.15.0", run=lambda c: 0, start=h.start, procs={}) == 0
        assert h.read("app", "Cinder.exe") == b"MZ Cinder new"


def test_a_command_windows_would_ignore_is_not_written():
    h, _ = _staged_home()
    applying(h)
    with mock.patch.object(updater, "RUN_ONCE_MAX", 40):
        first, _ = seen_at_each_rename(h, lambda: updater.swap_in(h.paths, "0.15.0"))
    assert first[3] is None and h.read("app", "Cinder.exe") == b"MZ Cinder new"


@pytest.mark.parametrize("rc,ends_as", [(0, b"MZ Cinder new"), (1, b"MZ Cinder old")])
def test_a_cinder_that_never_ends_only_makes_an_update_later(rc, ends_as):
    """A whole install, and one that goes back: a Cinder.exe that started while app.new was copied stays, in app\\ and in app.prev."""
    h, _ = _staged_home()
    copied, real = [], updater._copy_tree
    ran = lambda: {4242: os.path.join(h.paths.app, "Cinder.exe"), 4243: os.path.join(h.paths.prev, "Cinder.exe")} if copied else {}   # noqa: E731
    with mock.patch.multiple(updater, LAUNCHER_ENDS=0.4, process_paths=ran, _copy_tree=lambda *a: (real(*a), copied.append(1))):
        assert updater.apply_update(h.paths, "0.15.0", run=lambda c: rc, start=h.start) == rc
    assert h.read("app", "Cinder.exe") == ends_as and h.state()["state"] == ("idle" if rc == 0 else "staged") and RUN_ONCE == {}


def test_a_failed_swap_leaves_no_entry():
    h, _ = _staged_home()
    applying(h)
    real = updater._rename

    def rename(src, dst, tries=20):
        if src.endswith("app.new"):
            raise OSError("in use")
        real(src, dst, tries)
    with mock.patch.object(updater, "_rename", rename), pytest.raises(OSError):
        updater.swap_in(h.paths, "0.15.0")
    assert h.read("app", "Cinder.exe") == b"MZ Cinder old" and RUN_ONCE == {}


def test_each_channel_has_its_own_entry():
    names = {c: updater.run_once_name(updater.Paths(os.path.join("x", "Cinder", *c))) for c in ((), ("ptb",), ("canary",))}
    assert list(names.values()) == ["CinderUpdate", "CinderUpdate-ptb", "CinderUpdate-canary"]


# A real process that dies right after the first rename: no finally, no except. The entry is a file.
KILLED = """
import os, sys, json
sys.path[:0] = json.loads(sys.argv[1])
import updater
updater.set_display_version = lambda p, b: None
updater.display_version = lambda p: None
paths, entry = updater.Paths(sys.argv[2]), os.path.join(sys.argv[2], "runonce")
updater.set_run_once = lambda n, c: os.path.exists(entry) and os.remove(entry) if c is None else open(entry, "w").write(c)
real = updater._rename
def rename(src, dst, tries=20):
    real(src, dst, tries)
    if os.path.basename(src) == "app" and dst.endswith(sys.argv[3]):
        os._exit(9)
updater._rename = rename
updater.apply_update(paths, "0.15.0", run=lambda c: 1, start=lambda e, a: None, procs={})
"""


@pytest.mark.parametrize("killed_after", ["app.prev", "app.failed"])
def test_a_process_killed_between_the_renames(killed_after):
    h, _ = _staged_home()
    r = subprocess.run([sys.executable, "-c", KILLED, json.dumps(sys.path), h.dir, killed_after])
    entry = Path(h.dir, "runonce")
    assert r.returncode == 9 and not os.path.isdir(h.paths.app) and os.path.isdir(h.paths.prev)

    exe, args = split(entry.read_text())                    # the next sign-in: Windows removes it, then runs it
    entry.unlink()
    assert os.path.isfile(exe) and args[2:] == ["--roll-back", "--if-missing"]
    assert updater.put_back(h.paths, args[1], start=h.start) == 0
    assert h.read("app", "Cinder.exe") == b"MZ Cinder old" and not os.path.exists(h.paths.prev)
    assert h.started == [(os.path.join(h.paths.app, "Cinder.exe"), ["--watch"])]
    st = h.state()
    assert st["state"] == "staged" and st["retry_after"] and "applying" not in st   # tried again later


def test_an_entry_left_behind_changes_nothing():
    """Weeks later: the update went in, or an installer put another Cinder there."""
    for version in ("0.15.0+def", "0.16.0+x"):
        h, _ = _staged_home()
        updater.swap_in(h.paths, "0.15.0")
        Path(h.paths.app, "version.txt").write_text(version)
        applying(h)                                          # even with the record of an unfinished install
        before = h.state()
        assert updater.put_back(h.paths, "0.15.0", start=h.start) == 0
        assert h.started == [] and h.state() == before
        assert updater.installed_build(h.paths) == version and os.path.isdir(h.paths.prev)


def test_put_back_without_a_readable_record():
    """update.json lost with the power: the previous release goes back all the same."""
    h, _ = _staged_home()
    os.rename(h.paths.app, h.paths.prev)
    Path(h.paths.state).write_text("")
    assert updater.put_back(h.paths, "0.15.0", start=h.start) == 0
    assert h.read("app", "Cinder.exe") == b"MZ Cinder old" and h.started[-1][1] == ["--watch"]


def leave(h, *args, **k):
    return updater.leave_prev(h.paths, h.start, 77, list(args), **k)


def test_a_click_that_started_app_prev_repairs_app():
    h, _ = _staged_home()
    applying(h)
    os.rename(h.paths.app, h.paths.prev)                     # killed between the renames, no sign-in since
    assert leave(h)
    exe, args = h.started.pop()
    assert exe == os.path.join(h.paths.stage("0.15.0"), "app", "Cinder.exe")
    assert args == updater.put_back_args("0.15.0") + ["--wait-pid", "77", "--restart"]
    waited = []
    assert updater.put_back(h.paths, "0.15.0", start=h.start, restart=True, wait=lambda: waited.append(1)) == 0
    app = os.path.join(h.paths.app, "Cinder.exe")
    assert waited and h.started == [(app, ["--watch"]), (app, [])]   # and Discord starts, as clicked


def test_app_prev_hands_over_to_app_when_it_is_there():
    h, _ = _staged_home()
    updater.swap_in(h.paths, "0.15.0")
    assert leave(h, "--retry") and h.started == [(os.path.join(h.paths.app, "Cinder.exe"), ["--retry"])]


def test_app_prev_waits_for_an_update_between_its_renames():
    h, _ = _staged_home()
    os.rename(h.paths.app, h.paths.prev)
    looks = []

    def held(path):
        looks.append(1)
        if len(looks) == 3:
            os.rename(h.paths.prev, h.paths.app)
        return True
    with mock.patch.object(updater, "lock_held", held):
        assert leave(h) and h.started == [(os.path.join(h.paths.app, "Cinder.exe"), [])]


def test_app_prev_goes_on_by_itself_when_the_download_is_damaged():
    h, _ = _staged_home()
    applying(h)
    os.rename(h.paths.app, h.paths.prev)
    Path(h.paths.stage("0.15.0"), "app", "Cinder.exe").write_bytes(b"")
    assert not leave(h) and h.started == []


@pytest.mark.parametrize("sign", [".cinder-phoenix", ".cinder-keep", "install-state/phoenix.toml", "phoenix-2.0.9/Discord.exe"])
@pytest.mark.parametrize("where", ["app/mine", "app/_internal/a/mine", "app.prev/mine", "app"])
def test_a_discord_in_the_app_folder_stops_the_swap(where, sign):
    h, _ = _staged_home()
    at = Path(h.paths.home, where, sign)
    at.parent.mkdir(parents=True, exist_ok=True)
    at.write_text("x")
    before = sorted(p.relative_to(h.paths.home) for p in Path(h.paths.home).rglob("*"))
    with pytest.raises(OSError, match="A copy of Discord's app is, or may be, in"):
        updater.swap_in(h.paths, "0.15.0")
    assert sorted(p.relative_to(h.paths.home) for p in Path(h.paths.home).rglob("*")) == before


@pytest.mark.parametrize("sign", ["", "mine/.cinder-phoenix"])
def test_the_last_resort_copy_never_deletes_a_discord(sign):
    """app.prev can't be renamed and app is gone: it is copied, under another name when app.new has to stay."""
    h, _ = _staged_home()
    os.rename(h.paths.app, h.paths.prev)
    left = Path(h.paths.app + ".new", sign or "half.dll")
    left.parent.mkdir(parents=True)
    left.write_text("x")
    updater.copy_back(h.paths)
    assert h.read("app", "Cinder.exe") == b"MZ Cinder old" and left.exists() == bool(sign)
    assert [n for n in os.listdir(h.paths.home) if n.startswith("app.new")] == (["app.new"] if sign else [])


def everything(folder):
    return sorted(p.relative_to(folder).as_posix() for p in Path(folder).rglob("*") if p.is_file())


@pytest.mark.parametrize("listed", ["Cinder.exe\n_internal/a.dll\n_internal/b/c.dll\n../out.txt\n", None, b"\xff\xfe"])
def test_what_is_not_cinders_in_app_is_kept(listed):
    """With the list only somebody's files are kept, without one also what may be Cinder's, and everything when it can't be read."""
    h, _ = _staged_home()
    for n in ("_internal/a.dll", "_internal/b/c.dll", "_internal/mine.txt", "notes/a.txt"):
        os.makedirs(os.path.dirname(os.path.join(h.paths.app, n)), exist_ok=True)
        Path(h.paths.app, n).write_text(n)
    if listed is not None:
        Path(h.paths.app, updater.APP_LIST).write_bytes(listed if isinstance(listed, bytes) else listed.encode())
    before = everything(h.paths.app)
    out = Path(h.dir, "out.txt")
    out.write_text("x")
    st = h.state()
    st.update(state="idle", last={"version": "0.15.0", "result": "ok"}, confirm=True)
    updater.save_state(h.paths, st)
    updater.swap_in(h.paths, "0.15.0")
    assert everything(h.paths.prev) == before                # a rollback still has everything
    assert updater.confirmed(h.paths) and not os.path.exists(h.paths.prev) and out.exists()
    kept = h.state()["last"]["kept"]
    assert os.path.dirname(kept) == os.path.join(h.paths.home, "kept-files")
    mine = ["_internal/mine.txt", "notes/a.txt"]
    assert everything(kept) == (before if isinstance(listed, bytes) else mine if listed else sorted([*mine, "_internal/a.dll", "_internal/b/c.dll"]))
    assert Path(kept, "notes", "a.txt").read_text() == "notes/a.txt"
    again = Path(h.paths.prev, "again.txt")                  # a second time on the same day
    again.parent.mkdir()
    again.write_text("x")
    second = updater.set_aside(h.paths, h.paths.prev)
    assert second == kept + "-2" and everything(second) == ["again.txt"]


def test_an_app_without_other_files_leaves_nothing():
    h, _ = _staged_home()
    updater.swap_in(h.paths, "0.15.0")
    assert updater.set_aside(h.paths, h.paths.prev) is None
    assert not os.path.exists(h.paths.prev) and not os.path.exists(os.path.join(h.paths.home, "kept-files"))


def test_an_old_app_that_can_not_be_moved_stops_the_swap():
    h, _ = _staged_home()
    mine = Path(h.paths.prev, "mine.txt")
    mine.parent.mkdir()
    mine.write_text("x")
    real = updater._rename

    def held(src, dst, tries=20):
        if src == h.paths.prev:
            raise PermissionError(5, "Access is denied")
        real(src, dst, tries)
    with mock.patch.object(updater, "_rename", held), pytest.raises(OSError):
        updater.swap_in(h.paths, "0.15.0")
    assert mine.exists() and h.read("app", "Cinder.exe") == b"MZ Cinder old" and not os.path.exists(h.paths.app + ".new")
    assert not updater.roll_back(h.paths)   # (what is left in app.prev is no release)


def confirming(h):
    st = h.state()
    st.update(state="idle", last={"version": "0.15.0", "result": "ok"}, confirm=True)
    updater.save_state(h.paths, st)


def test_a_file_of_ones_own_that_is_open_during_an_update_is_told_and_moved_later():
    """What the Updater page says comes from "last" (runtime/test/updater_test.mjs has its words)."""
    h, _ = _staged_home()
    Path(h.paths.app, "mine.txt").write_text("mine")
    updater.swap_in(h.paths, "0.15.0")
    confirming(h)
    real = updater._rename

    def held(src, dst, tries=20):   # (as Windows refuses it while a file in there is open)
        if src == h.paths.prev:
            raise PermissionError(13, "Access is denied")
        real(src, dst, tries)
    with mock.patch.object(updater, "_rename", held):
        assert updater.confirmed(h.paths)
    assert h.state()["last"]["left"] == h.paths.prev and "kept" not in h.state()["last"]
    assert Path(h.paths.prev, "mine.txt").read_text() == "mine"
    confirming(h)
    assert updater.confirmed(h.paths)
    last = h.state()["last"]
    assert "left" not in last and Path(last["kept"], "mine.txt").read_text() == "mine" and not os.path.exists(h.paths.prev)


@pytest.mark.skipif(sys.platform != "win32", reason="Windows only")
def test_the_same_with_a_file_that_is_really_open(monkeypatch):
    monkeypatch.setattr(updater.time, "sleep", lambda s: None)
    h, _ = _staged_home()
    Path(h.paths.app, "mine.txt").write_text("mine")
    updater.swap_in(h.paths, "0.15.0")
    confirming(h)
    with open(os.path.join(h.paths.prev, "mine.txt")):
        assert updater.confirmed(h.paths)
        assert h.state()["last"]["left"] == h.paths.prev
    confirming(h)
    assert updater.confirmed(h.paths) and Path(h.state()["last"]["kept"], "mine.txt").read_text() == "mine"


@pytest.mark.parametrize("code", [1, 0])
def test_what_an_update_moves_before_and_after_a_rollback_is_told(code):
    """The old app.prev goes before the swap, app.failed after a rollback: both are in the result."""
    h, _ = _staged_home()
    for d in ("app.prev", "app.failed"):
        Path(h.dir, d).mkdir()
        Path(h.dir, d, d + ".txt").write_text(d)
    updater.apply_update(h.paths, "0.15.0", run=lambda c: code, start=h.start, procs={}, discord_build="2.0.7")
    if not code:
        assert updater.confirmed(h.paths)
    st = h.state()
    folders = st["last"]["kept"].split(", ")
    assert st["last"]["result"] == ("retry" if code else "ok") and "left" not in st["last"] and "kept" not in st
    assert sorted(n for f in folders for n in os.listdir(f)) == ["app.failed.txt", "app.prev.txt"]


@pytest.mark.parametrize("sign", ["file", "link"])
def test_kept_files_that_is_no_folder_is_left_alone(sign):
    h, _ = _staged_home()
    Path(h.paths.prev).mkdir()
    Path(h.paths.prev, "mine.txt").write_text("mine")
    at, theirs = Path(h.dir, "kept-files"), Path(h.dir, "theirs")
    theirs.mkdir()
    if sign == "file":
        at.write_text("x")
    elif os.name == "nt":
        subprocess.run(["cmd", "/c", "mklink", "/J", str(at), str(theirs)], check=True, capture_output=True)
    else:
        at.symlink_to(theirs)
    for _ in range(2):
        with pytest.raises(OSError, match="is a link or a file"):
            updater.swap_in(h.paths, "0.15.0")
    assert os.listdir(theirs) == [] and os.listdir(h.paths.prev) == ["mine.txt"] and h.read("app", "Cinder.exe") == b"MZ Cinder old"


@pytest.mark.parametrize("what", ["Cinder's", "with a file of one's own", "a Discord in it", "a link"])
def test_an_update_cleans_up_the_second_copy(what):
    """app.new-2, from a last-resort copy that the power cut short."""
    h, _ = _staged_home()
    at, theirs = Path(h.paths.app + ".new-2"), Path(h.dir, "theirs")
    where = theirs if what == "a link" else at
    (where / "_internal").mkdir(parents=True)
    (where / "_internal/a.dll").write_text("x")
    (where / updater.APP_LIST).write_text("_internal/a.dll\n_internal/b.dll\n")
    if what == "a link":
        if os.name == "nt":
            subprocess.run(["cmd", "/c", "mklink", "/J", str(at), str(theirs)], check=True, capture_output=True)
        else:
            at.symlink_to(theirs)
    elif what != "Cinder's":
        (at / ("mine.txt" if "file" in what else ".cinder-phoenix")).write_text("mine")
    before = everything(where)
    if what == "a Discord in it":
        with pytest.raises(OSError, match="A copy of Discord's app is, or may be, in"):
            updater.swap_in(h.paths, "0.15.0")
        assert everything(at) == before
        return
    updater.swap_in(h.paths, "0.15.0")
    assert not os.path.lexists(at) and (what != "a link" or everything(theirs) == before)
    kept = Path(h.dir, "kept-files")
    assert [p.split("/")[-1] for p in everything(kept)] == (["mine.txt"] if "file" in what else [])


def test_the_last_resort_copy_starts_with_the_list():
    h, _ = _staged_home()
    os.rename(h.paths.app, h.paths.prev)
    Path(h.paths.prev, updater.APP_LIST).write_text("_internal/a.dll\n")
    seen = []

    def cut(src, dst, **kw):
        seen.append(everything(dst))
        raise KeyboardInterrupt
    with mock.patch.object(updater.shutil, "copytree", cut), pytest.raises(KeyboardInterrupt):
        updater.copy_back(h.paths)
    assert seen == [[updater.APP_LIST]]
    updater.copy_back(h.paths)
    assert h.read("app", "Cinder.exe") == b"MZ Cinder old"


def test_the_last_resort_copy_leaves_a_folder_made_meanwhile():
    """Something else makes app.new between the look and the mkdir."""
    h, _ = _staged_home()
    os.rename(h.paths.app, h.paths.prev)
    theirs, real = Path(h.paths.app + ".new"), os.mkdir

    def taken(path, *a, **k):
        assert path == str(theirs)
        real(path)
        (theirs / "a.txt").write_text("theirs")
        raise FileExistsError(17, "File exists", path)
    with mock.patch.object(updater.os, "mkdir", taken), pytest.raises(FileExistsError):
        updater.copy_back(h.paths)
    assert (theirs / "a.txt").read_text() == "theirs" and h.read("app.prev", "Cinder.exe") == b"MZ Cinder old"


def test_the_last_resort_copy_is_on_the_disk_before_the_rename():
    h, _ = _staged_home()
    os.rename(h.paths.app, h.paths.prev)
    copied, real = [], updater._copy_file
    with mock.patch.object(updater, "_copy_file", lambda s, d, **k: (copied.append(os.path.basename(s)), real(s, d, **k))[1]):
        updater.copy_back(h.paths)
    assert sorted(copied) == sorted(os.listdir(h.paths.app))
