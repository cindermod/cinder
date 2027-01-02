"""Replace: the user's usual Discord icon opens Cinder again after the regular Discord wrote it anew, and what is not Cinder's to
change stays. The shortcuts are small text files that hold their target; only the last test writes a real one, in its own folder."""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import contextlib
import ctypes
import errno
import io
import json
import os
import re
import stat
import subprocess
import sys
import threading
from pathlib import Path
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "launcher"), str(ROOT / "patcher"), str(ROOT / "patcher/tests")]
import cinder  # noqa: E402
import faults  # noqa: E402

DISCORD = r"C:\Users\u\AppData\Local\Discord"
ICON = DISCORD + r"\app.ico,0"
# what install.ps1's Remove-Later takes away with a saved copy
LATER = re.compile(r"shortcut-1\.lnk" + re.findall(r"Split-Path -Leaf \$Backup\)\) \+ '(.+)\$'", (ROOT / "install/install.ps1").read_text(encoding="utf-8-sig"))[0])


PROGRAMS = "Roaming/Microsoft/Windows/Start Menu/Programs"


@pytest.fixture(autouse=True)
def no_real_start_menu(tmp_path, monkeypatch):
    """The Start menu and Cinder's folder are the test's own."""
    monkeypatch.setenv("APPDATA", str(tmp_path / "Roaming"))
    monkeypatch.setattr(cinder, "programs_dir", lambda: str(tmp_path / PROGRAMS))
    monkeypatch.setattr(cinder, "DISCORD_SOURCE", DISCORD)
    monkeypatch.setattr(cinder, "CINDER_HOME", str(tmp_path / "Cinder"))
    monkeypatch.setattr(cinder, "CHANNEL", "stable")


@pytest.fixture(autouse=True)
def no_lock_off_windows(monkeypatch):
    if os.name != "nt":     # (launcher-state.json's lock is Windows' own. Nobody else has that file here)
        monkeypatch.setattr(cinder, "single_instance", lambda *a, **k: contextlib.nullcontext())


class Pc:
    """A Replace install that took over n icons, all of which open Cinder."""
    def __init__(self, home, n=1):
        self.home, self.reads, self.writes = home, [], []
        self.meanwhile = self.after = lambda: None
        self.exe = str(home / "Cinder/app/Cinder.exe")
        os.makedirs(os.path.dirname(self.exe))
        Path(self.exe).write_text("")
        self.icons = [home / f"menu{i}/Discord.lnk" for i in range(n)]
        self.backups = [home / f"Cinder/takeover/shortcut-{i + 1}.lnk" for i in range(n)]
        self.record = {"mode": "Replace", "takeover": [{"kind": "protocol"}] + [
            {"kind": "shortcut", "path": str(p), "backup": str(b)} for p, b in zip(self.icons, self.backups)]}
        for p in self.icons:
            p.parent.mkdir()
            p.write_text(self.exe)
        cinder._LNK_RETRY.clear()

    def read(self, path):
        self.reads.append(path)
        target = Path(path).read_text()
        self.meanwhile()
        return {"target": target, "args": "--processStart Discord.exe" if target.endswith("Update.exe") else "", "icon": ICON}

    def write(self, path, target, workdir, description, icon):
        """Changes the copy it gets, which is not the icon itself yet."""
        assert Path(path).parent == self.home / "Cinder/takeover" and Path(path).read_text().startswith(DISCORD)
        self.writes.append((target, workdir, icon))
        Path(path).write_text(target)
        self.after()

    def look(self, **how):
        how = {"read": self.read, "write": self.write, "state_path": str(self.home / "launcher-state.json"), **how}
        return cinder.retake_shortcuts(lambda: self.record, self.exe, [DISCORD], **how)

    def saved(self):
        folder = self.home / "Cinder/takeover"
        return {p.name: p.read_text() for p in folder.iterdir()} if folder.exists() else {}


@pytest.fixture
def pc(tmp_path):
    return Pc(tmp_path)


@pytest.mark.parametrize("target", [r"\Discord.exe", r"\Update.exe", r"\app-1.0.9\Discord.exe"])
def test_the_usual_icon_opens_cinder_again(tmp_path, target):
    pc = Pc(tmp_path, 2)
    assert pc.look() == []                      # (first look: both open Cinder)
    icon = pc.icons[0]
    icon.write_text(DISCORD + target)
    assert pc.look() == [str(icon)] and icon.read_text() == pc.exe
    assert pc.writes == [(pc.exe, os.path.dirname(pc.exe), ICON)]      # Discord's icon stays
    assert pc.saved() == {"shortcut-1.lnk": DISCORD + target}
    pc.reads.clear()
    assert pc.look() == [] and pc.reads == [str(icon)]      # what Cinder wrote is read once and noted
    pc.reads.clear()
    assert pc.look() == [] and pc.reads == []               # then only a changed file is


def test_the_log_names_the_icon_before_windows_code_gets_it(pc, caplog):
    caplog.set_level("INFO")
    said = []
    pc.meanwhile = lambda: said.append(caplog.text)
    pc.icons[0].write_text(DISCORD + r"\Discord.exe")
    assert pc.look() and len(said) == 1 and str(pc.icons[0]) in said[0]
    pc.look()
    caplog.clear()
    assert pc.look() == [] and not caplog.text      # (not in every round)


def locked(path):
    return not os.stat(path).st_mode & stat.S_IWRITE


@pytest.mark.parametrize("before", [True, False])
@pytest.mark.parametrize("noted", [True, False])
def test_a_read_only_icon(pc, monkeypatch, before, noted):
    """The one the installer made read-only is that again, also when Discord's new one wasn't."""
    icon = pc.icons[0]
    icon.write_text(DISCORD + r"\Discord.exe")
    if before:
        os.chmod(icon, stat.S_IREAD)
    pc.record["takeover"][1]["locked"] = noted
    replace = os.replace

    def windows(src, dst):
        if str(dst) == str(icon) and locked(dst):
            raise PermissionError(13, "Access is denied")
        replace(src, dst)
    monkeypatch.setattr(cinder.os, "replace", windows)
    assert pc.look() == [str(icon)] and icon.read_text() == pc.exe and locked(icon) == (before or noted)
    os.chmod(icon, stat.S_IREAD | stat.S_IWRITE)


@pytest.fixture
def other_drive(monkeypatch, tmp_path):
    """The icons are on another drive than Cinder's folder. .beside: the names that took an icon's place from beside it."""
    d, replace = SimpleNamespace(beside=[], fails=False, before=lambda: None), os.replace

    def windows(src, dst):
        if Path(src).parent != Path(dst).parent:
            d.before()
            raise OSError(errno.EXDEV, "The system cannot move the file to a different disk drive", str(src), 17, str(dst))
        if str(dst).endswith(".lnk"):
            if locked(dst) or d.fails:
                raise PermissionError(13, "Access is denied")
            assert re.fullmatch(re.escape(Path(dst).name) + r"\.[0-9a-f]{32}\.cinder-new", Path(src).name)
            d.beside.append(Path(src).name)
        replace(src, dst)
    monkeypatch.setattr(cinder.os, "replace", windows)
    d.left = lambda: [str(p) for p in tmp_path.rglob("*") if p.name.endswith((".cinder-new", ".tmp")) or ".new-" in p.name]
    return d


@pytest.mark.parametrize("read_only", [True, False])
def test_an_icon_on_another_drive(pc, other_drive, read_only):
    icon = pc.icons[0]
    icon.write_text(DISCORD + r"\Discord.exe")
    if read_only:
        os.chmod(icon, stat.S_IREAD)
    assert pc.look() == [str(icon)] and icon.read_text() == pc.exe and locked(icon) == read_only
    assert len(other_drive.beside) == 1 and other_drive.left() == []
    os.chmod(icon, stat.S_IREAD | stat.S_IWRITE)


def test_one_on_another_drive_that_cannot_be_replaced_or_was_changed(pc, other_drive):
    icon = pc.icons[0]
    icon.write_text(DISCORD + r"\Discord.exe")
    other_drive.fails = True
    assert pc.look() == [] and icon.read_text() == DISCORD + r"\Discord.exe" and other_drive.left() == []
    other_drive.fails, other_drive.before = False, lambda: icon.write_text("the user's")
    cinder._LNK_RETRY.clear()
    assert pc.look() == [] and icon.read_text() == "the user's" and other_drive.left() == [] and other_drive.beside == []


def test_the_users_original_is_never_replaced(pc):
    pc.backups[0].parent.mkdir()
    pc.backups[0].write_text("the user's own")
    for version in ("app-1.0.1", "app-1.0.2", "app-1.0.1"):
        pc.icons[0].write_text(DISCORD + rf"\{version}\Discord.exe")
        assert pc.look() and pc.icons[0].read_text() == pc.exe
    assert pc.saved() == {"shortcut-1.lnk": "the user's own", "shortcut-1.lnk.kept-1": DISCORD + r"\app-1.0.1\Discord.exe",
                          "shortcut-1.lnk.kept-2": DISCORD + r"\app-1.0.2\Discord.exe"}


@pytest.mark.parametrize("target", [r"C:\Games\Other.exe", DISCORD + r"PTB\Update.exe"])
def test_an_icon_that_points_somewhere_else_stays(pc, target):
    pc.icons[0].write_text(target)
    assert pc.look() == [] and pc.icons[0].read_text() == target and not pc.writes and not pc.saved()


@pytest.mark.parametrize("file,args", [
    ("Update.exe", "--uninstall"), ("Update.exe", ""), ("Discord.exe", "--custom"),
    ("Discord.exe", "--start-inactive"), ("Other.exe", ""), ("Update.exe", "--processStart Other.exe"),
])
def test_changed_commands_are_left_alone(pc, file, args):
    target = DISCORD + chr(92) + file
    pc.icons[0].write_text(target)
    assert pc.look(read=lambda path: {"target": target, "args": args}) == []
    assert pc.icons[0].read_text() == target and not pc.writes and not pc.saved()


def in_the_start_menu(pc, target):
    menu = pc.home / PROGRAMS / "Discord.lnk"
    menu.parent.mkdir(parents=True, exist_ok=True)
    menu.write_text(target)
    return menu


@pytest.mark.parametrize("record", ["none", "Cinder made one"])
def test_the_one_discord_makes_in_the_start_menu_later(pc, record):
    """Discord makes it when it starts and there is none, or writes over the one that Cinder made. The record has no backup of it."""
    menu = in_the_start_menu(pc, DISCORD + r"\Discord.exe")
    if record == "Cinder made one":
        pc.record["takeover"].append({"kind": "shortcut", "path": str(menu).upper(), "backup": "", "created": True})
    assert pc.look() == [str(menu)] and menu.read_text() == pc.exe
    assert not menu.stat().st_mode & stat.S_IWRITE      # (Discord doesn't change it back then)
    assert pc.saved() == {"start-menu.lnk": DISCORD + r"\Discord.exe"}
    assert pc.look() == pc.look() == []


@pytest.mark.parametrize("why", ["it opens something else", "alongside", "uninstalled", "nothing is taken over", "ptb"])
def test_the_one_in_the_start_menu_stays(pc, monkeypatch, why):
    menu = in_the_start_menu(pc, r"C:\Games\Other.exe" if why == "it opens something else" else DISCORD + r"\Discord.exe")
    was = menu.read_text()
    if why == "ptb":
        monkeypatch.setattr(cinder, "CHANNEL", "ptb")
    pc.record = {"alongside": dict(pc.record, mode="Alongside"), "uninstalled": {}, "nothing is taken over": dict(pc.record, takeover=[])}.get(why, pc.record)
    assert pc.look() == [] and menu.read_text() == was and not pc.saved()


def test_the_one_in_the_start_menu_is_never_made(pc):
    assert pc.look() == [] and not (pc.home / "Roaming").exists()


def test_the_one_in_the_start_menu_that_opens_a_discord_elsewhere_stays(pc):
    """The uninstall only knows Discord's usual folder. One that was taken over has a backup, so there the other folder counts too."""
    elsewhere = r"D:\Discord"
    menu = in_the_start_menu(pc, elsewhere + r"\Discord.exe")
    pc.icons[0].write_text(elsewhere + r"\Discord.exe")
    dirs = [elsewhere, DISCORD]
    assert cinder.retake_shortcuts(lambda: pc.record, pc.exe, dirs, read=pc.read, write=lambda new, target, *a: Path(new).write_text(target),
                                   state_path=str(pc.home / "launcher-state.json")) == [str(pc.icons[0])]
    assert menu.read_text() == elsewhere + r"\Discord.exe" and list(pc.saved()) == ["shortcut-1.lnk"]


def test_a_start_menu_in_another_folder_is_left_alone(pc, monkeypatch):
    """The uninstall wouldn't look there."""
    monkeypatch.setattr(cinder, "programs_dir", lambda: str(pc.home / "Redirected"))
    here, there = in_the_start_menu(pc, DISCORD + r"\Discord.exe"), pc.home / "Redirected/Discord.lnk"
    there.parent.mkdir()
    there.write_text(DISCORD + r"\Discord.exe")
    assert pc.look() == [] and not pc.saved() and str(there) not in pc.reads and str(here) not in pc.reads
    assert here.read_text() == there.read_text() == DISCORD + r"\Discord.exe"


def test_one_in_the_start_menu_that_was_taken_over_keeps_its_backup(pc):
    menu = in_the_start_menu(pc, DISCORD + r"\Discord.exe")
    pc.record["takeover"][1]["path"] = str(menu).upper()
    assert cinder.taken_shortcuts(pc.record) == [(str(menu).upper(), str(pc.backups[0]))]      # (Windows' names have no case)
    pc.record["takeover"][1].update(path=str(menu), readonly=True)
    assert pc.look() == [str(menu)] and list(pc.saved()) == ["shortcut-1.lnk"]
    assert not menu.stat().st_mode & stat.S_IWRITE


def test_with_alongside_and_without_an_icon_nothing_is_written(pc):
    pc.icons[0].write_text(DISCORD + r"\Discord.exe")
    replace, pc.record = pc.record, dict(pc.record, mode="Alongside")
    assert pc.look() == [] and not pc.reads
    pc.record = replace
    pc.icons[0].unlink()
    assert pc.look() == [] and not pc.writes and not pc.icons[0].exists()


@pytest.mark.parametrize("record", [{}, {"mode": "Replace"}, {"mode": "Replace", "takeover": None}, {"mode": "Replace", "takeover": 3},
                                    {"mode": "Replace", "takeover": [None, 3, {"kind": "shortcut"}, {"kind": "shortcut", "path": "x", "backup": ""}]}])
def test_an_odd_record_names_no_icon(pc, record):
    pc.record = record
    assert pc.look() == [] and not pc.reads


@pytest.mark.parametrize("change", ["uninstalled", "alongside", "not named any more", "an install began", "the user changed it", "it is gone", "Cinder.exe is gone"])
@pytest.mark.parametrize("when", ["while it is read", "while it is saved", "while the new one is made"])
def test_what_changed_meanwhile_counts(pc, monkeypatch, change, when):
    """Right before the new icon goes in its place, Cinder looks again: an uninstall, the installer or the user can have been quicker."""
    icon = pc.icons[0]
    icon.write_text(DISCORD + r"\Discord.exe")

    def happens():
        if change == "uninstalled":
            pc.record = {}
        elif change == "alongside":
            pc.record = dict(pc.record, mode="Alongside")
        elif change == "not named any more":
            pc.record = dict(pc.record, takeover=[])
        elif change == "an install began":
            Path(pc.exe).with_name("install-unfinished").write_text("")
        elif change == "Cinder.exe is gone":
            os.remove(pc.exe)
        elif change == "the user changed it":
            icon.write_text(r"C:\Games\Other.exe")
        else:
            icon.unlink()
    keep = cinder.keep.keep
    if when == "while it is read":
        pc.meanwhile = happens
    elif when == "while the new one is made":
        pc.after = happens
    else:
        monkeypatch.setattr(cinder.keep, "keep", lambda *a: (keep(*a), happens())[0])
    assert pc.look() == [] and (when != "while it is read" or not pc.writes)
    assert (icon.read_text() if icon.exists() else None) == {
        "the user changed it": r"C:\Games\Other.exe", "it is gone": None}.get(change, DISCORD + r"\Discord.exe")
    assert list(pc.saved()) == ([] if when == "while it is read" else ["shortcut-1.lnk"])      # (nothing half made stays)


@pytest.mark.parametrize("where", ["one the install took over", "the one in the Start menu"])
@pytest.mark.parametrize("who", ["another Cinder", "the installer", "the user"])
def test_only_the_icon_that_was_looked_at_is_saved(pc, monkeypatch, who, where):
    """Somebody changes it right after Cinder has looked that it is still the same: what is there then isn't Discord's, and isn't
    saved as that. For the one in the Start menu that would be the first one saved, which the uninstall gives back."""
    icon, name = (in_the_start_menu(pc, ""), "start-menu.lnk") if "Start" in where else (pc.icons[0], "shortcut-1.lnk")
    icon.write_text(DISCORD + r"\Discord.exe")
    looks = []

    def sha(path):
        digest = cinder._file_sha(path)
        looks.append(path)
        if path == str(icon) and looks.count(path) == 2:
            if who == "another Cinder":
                with monkeypatch.context() as m:
                    m.setattr(cinder.os, "getpid", lambda: 4711)
                    assert pc.look() == [path]
            else:
                icon.write_text(pc.exe if who == "the installer" else r"C:\Games\Other.exe")
        return digest
    assert pc.look(sha=sha) == [] and looks.count(str(icon)) >= 2
    assert icon.read_text() == (r"C:\Games\Other.exe" if who == "the user" else pc.exe)
    assert pc.saved() == ({name: DISCORD + r"\Discord.exe"} if who == "another Cinder" else {})


def test_a_cinder_that_is_ended_leaves_discords_icon(pc):
    """The uninstall ends Cinder.exe. Ended while it makes the new icon, it hasn't touched the one the user clicks."""
    class Ended(BaseException):
        pass

    def ended():
        raise Ended
    pc.icons[0].write_text(DISCORD + r"\Discord.exe")
    pc.after = ended
    with pytest.raises(Ended):
        pc.look()
    assert pc.icons[0].read_text() == DISCORD + r"\Discord.exe"


def test_an_icon_on_another_drive_stays_discords(pc, monkeypatch):
    def other_drive(src, dst):
        raise OSError(18, "The system cannot move the file to a different disk drive")
    pc.icons[0].write_text(DISCORD + r"\Discord.exe")
    monkeypatch.setattr(cinder.os, "replace", other_drive)
    assert pc.look(now=1000) == [] and pc.look(now=1060) == [] and len(pc.reads) == 1
    assert pc.icons[0].read_text() == DISCORD + r"\Discord.exe" and list(pc.saved()) == ["shortcut-1.lnk"]


def test_while_an_install_is_unfinished_the_icon_waits_for_it(pc):
    mark = Path(pc.exe).with_name("install-unfinished")
    mark.write_text("")
    pc.icons[0].write_text(DISCORD + r"\Discord.exe")
    assert pc.look() == [] and not pc.writes and not pc.saved()
    mark.rename(mark.with_name("done"))
    assert pc.look() == [str(pc.icons[0])]


def test_two_cinders_at_once_leave_one_good_icon(pc):
    """The second one read the icon before the first one wrote it: it doesn't take Cinder's icon for Discord's."""
    pc.icons[0].write_text(DISCORD + r"\Discord.exe")
    first = []

    def other():
        pc.meanwhile = lambda: None
        first.extend(pc.look())
    pc.meanwhile = other
    assert pc.look() == [] and first == [str(pc.icons[0])]
    assert len(pc.writes) == 1 and pc.icons[0].read_text() == pc.exe and pc.saved() == {"shortcut-1.lnk": DISCORD + r"\Discord.exe"}


def test_each_cinder_makes_its_own_new_icon(pc, monkeypatch):
    """A second one that is quicker doesn't put the first one's in place, which can be half made."""
    pc.icons[0].write_text(DISCORD + r"\Discord.exe")
    second = []

    def other():
        pc.after = lambda: None
        with monkeypatch.context() as m:
            m.setattr(cinder.os, "getpid", lambda: 4711)
            second.extend(pc.look())
        assert sorted(pc.saved()) == ["shortcut-1.lnk", f"shortcut-1.lnk.new-{os.getpid()}"]
    pc.after = other
    assert pc.look() == [] and second == [str(pc.icons[0])] and pc.icons[0].read_text() == pc.exe
    assert list(pc.saved()) == ["shortcut-1.lnk"]


def test_two_cinders_side_by_side(pc, monkeypatch):
    """Both have read Discord's icon before either writes. One of them can fail; the icon still opens Cinder, and Discord's is saved whole."""
    pc.icons[0].write_text(DISCORD + r"\Discord.exe")
    monkeypatch.setattr(cinder.os, "getpid", threading.get_ident)      # (two processes, really)
    both, went_wrong = threading.Barrier(2, timeout=20), []
    pc.meanwhile = both.wait

    def one():
        try:
            pc.look()
        except Exception as e:
            went_wrong.append(e)
    threads = [threading.Thread(target=one) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(30)
    pc.meanwhile = lambda: None
    cinder._LNK_RETRY.clear()
    pc.look()
    assert not went_wrong and pc.icons[0].read_text() == pc.exe
    assert pc.saved()["shortcut-1.lnk"] == DISCORD + r"\Discord.exe"


def test_one_that_cannot_be_saved_is_left_alone(pc, monkeypatch):
    def full(*a):
        raise OSError(28, "No space left on device")
    pc.icons[0].write_text(DISCORD + r"\Discord.exe")
    with monkeypatch.context() as m:
        m.setattr(cinder.keep, "keep", full)
        assert pc.look() == [] and pc.icons[0].read_text() == DISCORD + r"\Discord.exe"
    cinder._LNK_RETRY.clear()
    assert pc.look() == [str(pc.icons[0])]


@pytest.mark.parametrize("info", [None, {"target": "", "args": "", "icon": ""}])
def test_one_that_cannot_be_read_is_looked_at_again_later(pc, info):
    pc.icons[0].write_text(DISCORD + r"\Update.exe")
    reads = []

    def read(path):
        reads.append(path)
        return info
    for t in (1000, 1060, 1300, 1400):
        assert pc.look(read=read, now=t) == []
    assert len(reads) == 2                      # at 1000 and 1300, then not before 1540
    assert pc.look(now=1600) == [str(pc.icons[0])]


def test_a_changed_file_is_tried_at_once(pc):
    pc.icons[0].write_text("half")
    assert pc.look(read=lambda path: None, now=1000) == []
    pc.icons[0].write_text(DISCORD + r"\Update.exe")
    assert pc.look(now=1001) == [str(pc.icons[0])]


def test_one_that_cannot_be_written_is_not_tried_every_round(pc):
    def locked(*a):
        raise PermissionError(13, "Access is denied")
    pc.icons[0].write_text(DISCORD + r"\Update.exe")
    for t in (1000, 1060, 1100, 1300, 1400):
        assert pc.look(write=locked, now=t) == []
    assert len(pc.reads) == 2 and str(pc.icons[0]) not in cinder.load_state(str(pc.home / "launcher-state.json")).get("shortcuts", {})


def test_without_a_change_nothing_is_saved(pc, monkeypatch):
    pc.look()
    monkeypatch.setattr(cinder, "update_state", lambda *a: pytest.fail("the state was written"))
    assert pc.look() == []


def test_whatever_step_fails_once(tmp_path):
    """The user's original stays as it is, Discord's file is there whole or saved, and a later look finishes."""
    for mode in faults.MODES:
        for n in range(1, 200):
            home = tmp_path / f"{mode}-{n}"
            home.mkdir()
            pc = Pc(home)
            pc.backups[0].parent.mkdir()
            pc.backups[0].write_text("the user's own")
            pc.icons[0].write_text(DISCORD + r"\Discord.exe")
            done = []
            with faults.Faults(str(home), n, mode) as f:
                try:
                    done = pc.look()
                except OSError:
                    pass
            if len(f.steps) < n:
                break
            where = f"{mode}, step {n}: {f.steps[n - 1]}"
            saved = [text for name, text in pc.saved().items() if name == "shortcut-1.lnk" or ".kept-" in name]
            assert pc.backups[0].read_text() == "the user's own", where
            assert DISCORD + r"\Discord.exe" in [pc.icons[0].read_text(), *saved], where
            assert not done or pc.icons[0].read_text() == pc.exe, where
            assert pc.icons[0].read_text() in (pc.exe, DISCORD + r"\Discord.exe"), where         # (never half an icon)
            assert all(LATER.fullmatch(name) for name in pc.saved() if name != "shortcut-1.lnk"), where
            cinder._LNK_RETRY.clear()
            if pc.icons[0].read_text() == DISCORD + r"\Discord.exe":
                assert pc.look() == [str(pc.icons[0])], where
        assert 5 < n < 199, n


# ---- an update that was cut short: Windows wrote app.prev into the shortcut somebody clicked

@pytest.fixture
def prev(tmp_path):
    p = SimpleNamespace(home=tmp_path / "Cinder", folders={}, wrote=[])
    p.exe, p.old = (str(p.home / f / "Cinder.exe") for f in ("app", "app.prev"))
    for exe in p.exe, p.old:
        os.makedirs(os.path.dirname(exe))
        Path(exe).write_text("")

    def write(path, target, workdir):
        """Changes the copy it gets, never the icon itself."""
        assert Path(path).parent == p.home and re.fullmatch(r"shortcut\.[0-9a-z_]{8}\.tmp", Path(path).name)
        p.wrote.append((target, workdir))
        Path(path).write_text(target)
    p.icon = lambda name, target: (tmp_path / name).write_text(target) and str(tmp_path / name)
    p.go = lambda *where, **how: cinder.shortcut.open_app_again(str(p.home), where, **{"read": lambda path: {"target": Path(path).read_text()}, "write": write, **how})
    p.discover = lambda **how: cinder.shortcut.open_app_again(str(p.home), **{"read": lambda path: {"target": Path(path).read_text()}, "write": write, **how})
    return p


@pytest.mark.parametrize("read_only", [True, False])
def test_one_that_opens_the_cinder_from_before_an_update(prev, read_only):
    icon = prev.icon("Discord.lnk", prev.old.upper() if os.name == "nt" else prev.old)
    if read_only:
        os.chmod(icon, stat.S_IREAD)
    assert prev.go(icon) == [] and prev.wrote == [(prev.exe, os.path.dirname(prev.exe))] and locked(icon) == read_only
    assert prev.go(icon) == [] and len(prev.wrote) == 1
    os.chmod(icon, stat.S_IREAD | stat.S_IWRITE)


def test_every_other_one_stays(prev, tmp_path):
    others = [prev.icon(f"{n}.lnk", target) for n, target in enumerate((prev.exe, prev.old + "x", str(prev.home / "ptb/app.prev/Cinder.exe"), str(prev.home / "app.prev/other.exe"),
                                                                       str(tmp_path / "Other/app.prev/Cinder.exe"), DISCORD + r"\Discord.exe", ""), 1) if target]
    (tmp_path / "folder.lnk").mkdir()
    assert prev.go(*others, str(tmp_path / "folder.lnk"), str(tmp_path / "gone.lnk")) == [] and not prev.wrote


def test_one_that_cannot_be_put_right_is_named(prev):
    """app.prev isn't deleted before these are right."""
    bad, good, none = (prev.icon(f"{n}.lnk", prev.old + end) for n, end in (("bad", " "), ("good", ""), ("none", "")))

    def write(path, target, workdir):
        """The disk is full for the first: half of it is written."""
        half = Path(path).read_text().endswith(" ")
        Path(path).write_text(target[:5] if half else target)
        if half:
            raise OSError("made up")

    def read(path):
        if path == none:
            raise OSError("no shortcut")
        return {"target": Path(path).read_text().strip()}
    assert prev.go(bad, none, good, read=read, write=write) == [(bad, "made up"), (none, "can't be read: no shortcut")]
    assert Path(good).read_text() == prev.exe and Path(none).read_text() == prev.old and Path(bad).read_text() == prev.old + " "
    assert sorted(os.listdir(prev.home)) == ["app", "app.prev"]
    os.remove(prev.exe)
    assert prev.go(bad, read=read) == [(bad, f"{prev.exe} is not there")] and Path(bad).read_text() == prev.old + " "


def test_one_that_somebody_changes_meanwhile_stays(prev):
    icon = prev.icon("Discord.lnk", prev.old)

    def write(path, target, workdir):
        Path(path).write_text(target)
        Path(icon).write_text("the user's")
    assert prev.go(icon, write=write) == [(icon, "it was changed meanwhile")] and Path(icon).read_text() == "the user's"
    assert sorted(os.listdir(prev.home)) == ["app", "app.prev"]


def test_one_on_another_drive(prev, other_drive):
    """A desktop on D:, say."""
    icon = prev.icon("Discord.lnk", prev.old)
    other_drive.fails = True
    (path, why), = prev.go(icon)
    assert path == icon and "Access is denied" in why and Path(icon).read_text() == prev.old and other_drive.left() == []
    other_drive.fails, other_drive.before = False, lambda: Path(icon).write_text("the user's")
    assert prev.go(icon) == [(icon, "it was changed meanwhile")] and Path(icon).read_text() == "the user's" and other_drive.left() == []
    Path(icon).write_text(prev.old)
    other_drive.before = lambda: None
    os.chmod(icon, stat.S_IREAD)
    assert prev.go(icon) == [] and Path(icon).read_text() == prev.exe and locked(icon) and len(other_drive.beside) == 1 and other_drive.left() == []
    os.chmod(icon, stat.S_IREAD | stat.S_IWRITE)


def test_the_other_drive_is_full(prev, tmp_path, other_drive, monkeypatch):
    """Writing the copy fails, and closing it fails again."""
    class Full(io.FileIO):
        def write(self, data):
            tries.append(self.name)
            raise OSError(errno.ENOSPC, "No space left on device")
    tries = []
    monkeypatch.setattr(cinder.shortcut, "open", lambda path, mode: io.BufferedWriter(Full(path, "x")) if "x" in mode else open(path, mode), raising=False)
    icon = prev.icon("Discord.lnk", prev.old)
    (path, why), = prev.go(icon)
    assert path == icon and "No space left" in why and Path(icon).read_text() == prev.old and other_drive.left() == []
    assert len(tries) == 2 and tries[0] == tries[1] and tries[0].endswith(".cinder-new")
    pc = Pc(tmp_path / "another")
    pc.icons[0].write_text(DISCORD + r"\Discord.exe")
    assert pc.look() == [] and pc.icons[0].read_text() == DISCORD + r"\Discord.exe" and other_drive.left() == [] and len(tries) == 4


def test_one_that_goes_while_it_is_read(prev):
    icon = prev.icon("Discord.lnk", prev.old)

    def read(path):
        os.remove(path)
        raise OSError("gone")
    assert prev.go(icon, read=read) == []


@pytest.mark.skipif(not hasattr(os, "symlink") or os.name == "nt", reason="a link needs a right of its own on Windows")
def test_a_link_is_left_out(prev, tmp_path):
    os.symlink(prev.icon("real.lnk", prev.old), tmp_path / "Discord.lnk")
    assert prev.go(str(tmp_path / "Discord.lnk")) == [] and not prev.wrote


@pytest.fixture
def recorded(tmp_path, prev, monkeypatch):
    """The installer uses APPDATA for Programs, even with a redirected Start menu. Only look in this test's folders."""
    desk = tmp_path / "Desktop"
    menu = tmp_path / PROGRAMS
    bar = tmp_path / "Roaming/Microsoft/Internet Explorer/Quick Launch/User Pinned/TaskBar"
    monkeypatch.setattr(cinder.shortcut, "known_folder", {cinder.shortcut.PROGRAMS: str(tmp_path / "Redirected"), cinder.shortcut.DESKTOP: str(desk)}.get)
    folders = [desk, menu, menu / "Discord Inc", menu / "Startup", bar]
    (prev.home / "takeover").mkdir()
    icons, entries = [], []
    for i, folder in enumerate(folders, 1):
        folder.mkdir(parents=True, exist_ok=True)
        backup = prev.home / f"takeover/shortcut-{i}.lnk"
        backup.write_text("original")
        icon = folder / f"My chat {i}.LnK"
        icon.write_text(prev.old)
        entries.append({"kind": "shortcut", "path": str(icon), "backup": str(backup)})
        icons.append(icon)

    def save(mode="Replace", items=entries):
        (prev.home / "install.json").write_text(json.dumps({"mode": mode, "takeover": items}), encoding="utf-8-sig")
    save()
    return SimpleNamespace(icons=icons, entries=entries, save=save)


def test_update_repairs_recorded_names_including_startup(prev, recorded):
    recorded.save(mode="Alongside")
    assert not prev.discover() and not prev.wrote
    recorded.save(items=[*recorded.entries, recorded.entries[0]])
    assert not prev.discover() and len(prev.wrote) == 5
    assert all(p.read_text() == prev.exe for p in recorded.icons)
    assert all(Path(e["backup"]).read_text() == "original" for e in recorded.entries)
    assert not prev.discover() and len(prev.wrote) == 5


def test_update_leaves_other_icons_alone(prev, recorded, tmp_path):
    a, b, c, d, e = recorded.entries
    another = tmp_path / "Other.lnk"
    another.write_text(prev.old)
    other_target = str(prev.home / "ptb/app.prev/Cinder.exe")
    recorded.icons[3].write_text(other_target)
    missing = recorded.icons[4].with_name("Removed.lnk")
    recorded.save(items=[None, {}, dict(a, backup=None), dict(b, backup=str(another)), dict(c, created=True), d, dict(e, kind="protocol"),
                         dict(a, path=str(another)), dict(a, path=str(missing)), dict(a, path=[]), dict(a, path="bad\0.lnk")])
    assert not prev.discover() and not prev.wrote and not missing.exists()
    assert another.read_text() == prev.old and recorded.icons[3].read_text() == other_target
    assert recorded.icons[0].read_text() == prev.old


def test_update_keeps_the_old_folder_when_a_recorded_icon_is_busy(prev, recorded):
    def read(path):
        if path == str(recorded.icons[3]):
            raise PermissionError("busy")
        return {"target": Path(path).read_text()}
    assert prev.discover(read=read) == [(str(recorded.icons[3]), "can't be read: busy")]
    assert len(prev.wrote) == 4 and recorded.icons[3].read_text() == prev.old
    assert not prev.discover() and recorded.icons[3].read_text() == prev.exe


def test_missing_backup_keeps_the_old_target_until_the_link_is_gone(prev, recorded):
    icon = recorded.icons[0]
    entry = dict(recorded.entries[0], backup=str(prev.home / "takeover/shortcut-20.lnk"))
    recorded.save(items=[entry])
    assert prev.discover() == [(str(icon), "the shortcut backup is missing or not a plain file")]
    assert not prev.wrote and icon.read_text() == prev.old
    gone = icon.with_name("Gone.lnk")
    recorded.save(items=[dict(entry, path=str(gone))])
    assert not prev.discover() and not gone.exists()
    icon.write_text("a different target")
    recorded.save(items=[entry])
    assert not prev.discover() and not prev.wrote


def test_a_busy_recorded_link_does_not_stop_discovery(prev, recorded, monkeypatch):
    lstat = os.lstat
    busy = str(recorded.icons[0])

    def look(path, *args, **kwargs):
        if path == busy:
            raise PermissionError("busy")
        return lstat(path, *args, **kwargs)
    monkeypatch.setattr(os, "lstat", look)
    assert prev.discover() == [(busy, "can't be read: busy")]
    assert len(prev.wrote) == 4 and all(p.read_text() == prev.exe for p in recorded.icons[1:])


def test_an_icon_removed_during_the_read_does_not_hold_the_old_folder(prev, recorded):
    icon = recorded.icons[0]
    recorded.save(items=[recorded.entries[0]])

    def read(path):
        assert path == str(icon)
        icon.unlink()
        raise OSError("gone")
    assert not prev.discover(read=read) and not prev.wrote and not icon.exists()


def test_a_damaged_record_does_not_prevent_repair_of_the_usual_names(prev, recorded):
    usual = recorded.icons[0].with_name("Discord.lnk")
    usual.write_text(prev.old)
    (prev.home / "install.json").write_text("{")
    assert prev.discover() and usual.read_text() == prev.exe
    assert all(p.read_text() == prev.old for p in recorded.icons)


def test_where_it_looks(monkeypatch):
    """The places install.ps1 knows for Discord's icons, and Cinder's own names."""
    monkeypatch.setattr(cinder.shortcut, "known_folder", {cinder.shortcut.PROGRAMS: "programs", cinder.shortcut.DESKTOP: "desktop"}.get)
    monkeypatch.setenv("APPDATA", "roaming")
    where = cinder.shortcut.places()
    taskbar = os.path.join("roaming", "Microsoft", "Internet Explorer", "Quick Launch", "User Pinned", "TaskBar")
    for folder in "programs", os.path.join("programs", "Discord Inc"), "desktop", taskbar:
        assert os.path.join(folder, "Discord.lnk") in where
    for name in "Cinder", "Cinder PTB", "Cinder Canary", cinder.RETRY_NAME[:-4]:
        assert os.path.join("programs", name + ".lnk") in where and os.path.join("desktop", name + ".lnk") in where
    monkeypatch.setattr(cinder.shortcut, "known_folder", lambda which: "")
    monkeypatch.delenv("APPDATA")
    assert cinder.shortcut.places() == []


# ---- when it looks

@pytest.fixture
def start(tmp_path, monkeypatch):
    """main() with the regular Discord open. did: what happened, in order."""
    p = SimpleNamespace(did=[], open=True)

    def regular_open(a):
        p.did.append("the click is answered")
        return p.open
    for name, value in {"use_channel": lambda ch: None, "setup_logging": lambda: None, "CINDER_HOME": str(tmp_path), "RECORD_PATH": str(tmp_path / "install.json"),
                        "CONFIG_PATH": str(tmp_path / "launcher.json"), "STATE_PATH": str(tmp_path / "launcher-state.json"), "regular_open": regular_open,
                        "discord_exe": lambda a: None, "message_box": lambda *a, **k: p.did.append("a message"), "installing_now": lambda a: p.did.append("a start goes on") or True}.items():
        monkeypatch.setattr(cinder, name, value)
    monkeypatch.setattr(cinder.buildinfo, "FROZEN", True)
    p.exe = tmp_path / "app/Cinder.exe"
    p.exe.parent.mkdir()
    p.exe.write_text("")
    monkeypatch.setattr(cinder, "retake_shortcuts", lambda record, exe, dirs: p.did.append("the icons") if exe == str(p.exe) else p.did.append(exe))
    p.run = lambda: cinder.main(["--source", str(tmp_path / "Discord"), "--out", str(tmp_path / "builds"), "--runtime", str(tmp_path / "r.dll")])
    return p


def test_the_click_is_answered_first(start):
    assert start.run() == 0 and start.did == ["the click is answered", "the icons"]


def test_a_start_of_discord_does_not_wait_for_the_icons(start):
    """The watcher that comes with Discord looks at them."""
    start.open = False
    assert start.run() == 0 and start.did == ["the click is answered", "a start goes on"]


def test_an_icon_that_goes_wrong_stops_nothing(start, monkeypatch):
    def broken(*a):
        raise RuntimeError("broken")
    monkeypatch.setattr(cinder, "retake_shortcuts", broken)
    assert start.run() == 0 and start.did == ["the click is answered"]


def test_without_an_installed_cinder_no_icon_is_touched(start):
    """The one that runs can be last version's, in app.prev: an icon never opens that."""
    start.exe.unlink()
    assert start.run() == 0 and start.did == ["the click is answered"]


def test_from_a_checkout_no_icon_is_touched(start, monkeypatch):
    monkeypatch.setattr(cinder.buildinfo, "FROZEN", False)
    assert start.run() == 0 and start.did == ["the click is answered"]


def test_the_watcher_looks_in_each_whole_round_also_the_last(tmp_path, monkeypatch):
    did, open_ = [], [True, False, False]
    for name, value in {"CINDER_HOME": str(tmp_path), "RECORD_PATH": str(tmp_path / "install.json"), "CONFIG_PATH": str(tmp_path / "launcher.json"),
                        "STATE_PATH": str(tmp_path / "launcher-state.json"), "watched_discord": lambda a: open_.pop(0) if len(open_) > 1 else open_[0],
                        "idle": lambda *a, **k: did.append("waits"), "update_round": lambda a, cfg, name: did.append("round"),
                        "retake_shortcuts": lambda record, exe, dirs: did.append((record(), exe, dirs))}.items():
        monkeypatch.setattr(cinder, name, value)
    monkeypatch.setattr(cinder.buildinfo, "FROZEN", True)
    monkeypatch.setattr(cinder.updater, "clean_stages", lambda paths: None)
    monkeypatch.setattr(cinder.updater, "clear_way_back", lambda paths: None)
    (tmp_path / "install.json").write_text('{"mode": "Replace"}')
    exe = tmp_path / "app/Cinder.exe"
    exe.parent.mkdir()
    exe.write_text("")
    source = str(tmp_path / "Discord")
    a = SimpleNamespace(interval=120, source=source, out=str(tmp_path / "builds"), runtime="")
    assert cinder.watch_rounds(a) == "over"
    look = ({"mode": "Replace"}, str(exe), [source, cinder.DISCORD_SOURCE])
    assert did == [look, "round", "waits", look, "round"]


# ---- Windows' own shortcuts

def test_an_icon_that_windows_cannot_read_or_that_names_no_file(monkeypatch):
    def broken(path):
        raise OSError(22, "not a shortcut")
    good = {"target": "C:\\Björk\\x.exe", "args": "", "icon": ",0"}
    for read, want in (lambda path: good, good), (lambda path: dict(good, target=""), None), (broken, None):
        monkeypatch.setattr(cinder.shortcut, "read", read)
        assert cinder._read_lnk("x.lnk") == want


def make(path, target, icon, more):
    """A shortcut as install.ps1 and Discord's updater make it, with Windows Script Host."""
    ps = ("$ErrorActionPreference = 'Stop'; $s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:T_LNK); $s.TargetPath = $env:T_TARGET;"
          "$s.IconLocation = $env:T_ICON; $s.Arguments = $env:T_ARGS; $s.Hotkey = 'CTRL+ALT+K'; $s.Save()")
    subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", ps], check=True, timeout=120, stdin=subprocess.DEVNULL,
                   env=dict(os.environ, T_LNK=path, T_TARGET=target, T_ICON=icon, T_ARGS=more))


@pytest.mark.skipif(sys.platform != "win32", reason="real shortcuts are Windows'")
def test_a_real_icon(tmp_path):
    """Discord's, in a folder with letters that aren't English, opens Cinder afterwards. No other program is started for it."""
    pc = Pc(tmp_path)
    own = tmp_path / "Jöran, Åström" / "Discord"
    icon, look = str(pc.icons[0]), f"{own / 'app.ico'},-3"
    pc.icons[0].unlink()
    make(icon, str(own / "Update.exe"), look, "--processStart Discord.exe")
    assert cinder.shortcut.read(icon) == {"target": str(own / "Update.exe"), "args": "--processStart Discord.exe", "icon": look}
    key = ctypes.c_ushort()
    with pytest.MonkeyPatch.context() as m:
        m.setattr(cinder.subprocess, "Popen", lambda *a, **k: pytest.fail(f"started {a}"))
        assert cinder.retake_shortcuts(lambda: pc.record, pc.exe, [str(own)], state_path=str(tmp_path / "launcher-state.json")) == [icon]
        assert cinder.shortcut.read(icon) == {"target": pc.exe, "args": "", "icon": look}
        m.setitem(cinder.shortcut.CALLS, "GetHotkey", (12, ctypes.c_void_p))
        with cinder.shortcut._opened(icon, 0) as call:
            call("GetHotkey", ctypes.byref(key))
    assert key.value == 0x064B                      # (what else the shortcut has stays: Ctrl+Alt+K)
    assert list(pc.backups[0].parent.iterdir()) == [pc.backups[0]]


@pytest.mark.skipif(sys.platform != "win32", reason="real shortcuts are Windows'")
def test_a_real_icon_that_opens_the_cinder_from_before_an_update(tmp_path):
    exe, old, icon = str(tmp_path / "app/Cinder.exe"), str(tmp_path / "app.prev/Cinder.exe"), str(tmp_path / "Cinder (try again).lnk")
    for f in exe, old:
        os.makedirs(os.path.dirname(f))
        Path(f).write_text("")
    make(icon, old, f"{exe},0", "--retry")
    os.chmod(icon, stat.S_IREAD)
    assert cinder.shortcut.open_app_again(str(tmp_path), [icon]) == [] and locked(icon)
    assert cinder.shortcut.read(icon) == {"target": exe, "args": "--retry", "icon": f"{exe},0"}
    os.chmod(icon, stat.S_IREAD | stat.S_IWRITE)


@pytest.mark.skipif(sys.platform != "win32", reason="real shortcuts are Windows'")
def test_the_recorded_startup_link_keeps_its_arguments_after_an_update(prev, recorded):
    icon = str(recorded.icons[3].with_name("My Discord.lnk"))
    recorded.save(items=[dict(recorded.entries[3], path=icon)])
    look = f"{prev.exe},0"
    make(icon, prev.old, look, "-- --start-minimized")
    os.chmod(icon, stat.S_IREAD)
    try:
        assert cinder.shortcut.open_app_again(str(prev.home)) == [] and locked(icon)
        assert cinder.shortcut.read(icon) == {"target": prev.exe, "args": "-- --start-minimized", "icon": look}
    finally:
        os.chmod(icon, stat.S_IREAD | stat.S_IWRITE)


@pytest.mark.skipif(sys.platform != "win32", reason="real shortcuts are Windows'")
def test_a_file_that_is_no_shortcut(tmp_path):
    for n, content in enumerate((b"", b"garbage", b"L\0\0\0" + b"\0" * 100)):
        file = tmp_path / f"{n}.lnk"
        file.write_bytes(content)
        assert cinder._read_lnk(str(file)) is None, content
        assert file.read_bytes() == content
    assert cinder._read_lnk(str(tmp_path / "missing.lnk")) is None
