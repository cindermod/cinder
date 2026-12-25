"""A download that fails leaves no partial updates\\<version> folder, and never touches a complete
stage (launcher/updater.py new_stage, clean_stages). Temp folders and a fake web only.
Run with `python -m pytest launcher/tests`.
"""
import contextlib, os, shutil, sys, tempfile, time
from pathlib import Path
from unittest import mock

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from test_updater import TAG, Home, Web, _staged_home, updater  # noqa: E402


def listing(h):
    return sorted(os.listdir(h.paths.updates)) if os.path.isdir(h.paths.updates) else []


@pytest.fixture(autouse=True)
def signed(monkeypatch):
    """Web's made-up releases have no real signature (test_release_signing.py checks those)."""
    monkeypatch.setattr(updater, "verify_manifest", lambda *a, **k: None)


def staged_015(h):
    w = Web()
    updater.stage(h.paths, w.manifest, TAG, w.open)
    assert updater.staged(h.paths, "0.15.0") and listing(h) == ["0.15.0"]
    return w


@pytest.mark.parametrize("entry", ["tick", "_apply"])
@pytest.mark.parametrize("change", [
    "0.16.0+abc", "0.15.0+abc", "app/cindercore.dll", "app/Cinder.exe", "install.ps1",
    "app/version.txt", "app/_internal/extra.txt",
])
def test_stale_or_damaged_stage_cannot_run(entry, change):
    # Stage 0.15.0+def while 0.14.0 is installed. A separate install or damage can
    # happen before the watcher hands off, or between handoff and the actual swap.
    h, w = _staged_home()
    stage = Path(h.paths.stage("0.15.0"))
    if change.startswith("0."):
        (Path(h.paths.app) / "version.txt").write_text(change, encoding="utf-8")
        h.record["version"] = change
        updater.write_json(h.paths.record, h.record)
    elif change.endswith("extra.txt"):
        (stage / change).write_bytes(b"unexpected")
    else:
        target = stage / change
        original = target.read_bytes()
        target.write_bytes(original[:-1] + b"X")  # same size, different content
        assert target.read_bytes() != original

    installed = updater.installed_build(h.paths)
    if entry == "tick":
        result = h.tick(w, now=h.state()["checked_at"] + 1)  # no new check due
        assert h.started == [] and result is None
    else:
        runs = []
        code, busy = updater._apply(h.paths, "0.15.0", lambda cmd: runs.append(cmd) or 0, {}, "2.0.7")
        assert not runs and code != 0 and not busy
    assert h.read("app", "Cinder.exe") == b"MZ Cinder old"
    assert updater.installed_build(h.paths) == updater.read_json(h.paths.record)["version"] == installed
    assert h.read("install.ps1") == b"# install.ps1 old"
    assert not os.path.exists(h.paths.prev)


def test_a_wrong_checksum_leaves_no_folder():
    h, w = Home(), Web()
    good = w.files["cindercore-windows-x86_64.dll"]
    w.files["cindercore-windows-x86_64.dll"] = b"X" * len(good)   # same size, other bytes: the zip came first
    assert h.tick(w) is None
    assert h.state()["state"] == "failed" and "SHA-256" in h.state()["error"]
    assert listing(h) == [], "nothing of the download is left, the zip that did check out included"


def test_a_wrong_size_leaves_no_folder():
    h, w = Home(), Web()
    w.files["install.ps1"] += b" and more"   # the manifest's size is the old one
    assert h.tick(w) is None
    assert "the manifest says" in h.state()["error"]
    assert listing(h) == []


def test_a_bad_archive_leaves_no_folder():
    h, w = Home(), Web(zipdata=b"PK not a zip")
    w.manifest["files"][0].update(size=len(w.files["cinder-windows-x86_64.zip"]))
    import hashlib
    w.manifest["files"][0]["sha256"] = hashlib.sha256(w.files["cinder-windows-x86_64.zip"]).hexdigest()
    assert h.tick(w) is None and h.state()["state"] == "failed"
    assert listing(h) == []


def test_a_failed_download_leaves_a_complete_stage_of_another_version_alone():
    h = Home()
    staged_015(h)
    before = sorted(os.listdir(os.path.join(h.paths.stage("0.15.0"), "app")))
    w = Web(version="0.16.0")
    w.files["install.ps1"] = b"broken"   # size and checksum wrong
    try:
        updater.stage(h.paths, w.manifest, TAG, w.open)
    except ValueError:
        pass
    else:
        raise AssertionError("the bad download was staged")
    assert listing(h) == ["0.15.0"], "no 0.16.0 (or 0.16.0.new) folder, 0.15.0 kept"
    assert updater.staged(h.paths, "0.15.0") and sorted(os.listdir(os.path.join(h.paths.stage("0.15.0"), "app"))) == before


def test_a_failed_download_of_another_build_keeps_the_complete_stage_of_that_version():
    h = Home()
    staged_015(h)
    w = Web()
    w.manifest["build"] = "0.15.0+new"
    w.files["install.ps1"] = b"broken"
    try:
        updater.stage(h.paths, w.manifest, TAG, w.open)
    except ValueError:
        pass
    assert listing(h) == ["0.15.0"]
    assert updater.staged(h.paths, "0.15.0", "0.15.0+def"), "the stage there before is whole"


def test_a_good_download_replaces_the_older_stages_once_it_is_in():
    h = Home()
    staged_015(h)
    w = Web(version="0.16.0")
    updater.stage(h.paths, w.manifest, TAG, w.open)
    assert listing(h) == ["0.16.0"] and updater.staged(h.paths, "0.16.0")


def test_the_next_start_cleans_what_a_crash_left_and_keeps_the_staged_release():
    h = Home()
    staged_015(h)
    st = updater.load_state(h.paths)
    st.update(state="staged", latest="0.15.0", latest_build="0.15.0+def")
    updater.save_state(h.paths, st)
    # a download cut short by a crash or power cut (the new and old ways), and a swap cut short
    for name in ("0.16.0.new", "0.16.0", "0.15.0.old"):
        os.makedirs(os.path.join(h.paths.updates, name, "files"))
    updater.clean_stages(h.paths)
    assert listing(h) == ["0.15.0"] and updater.staged(h.paths, "0.15.0", "0.15.0+def")


def test_interrupted_check_keeps_only_the_complete_current_build():
    for damage in (None, "different build", "incomplete"):
        h, w = Home(), Web()
        updater.check(h.paths, h.cfg, h.record, "2.0.7", opener=w.open, now=1000)
        staged_015(h)

        def stop(url, timeout=60):
            assert h.state()["state"] == "checking"
            raise SystemExit("check interrupted")

        try:
            updater.check(h.paths, h.cfg, h.record, "2.0.7", opener=stop, now=2000)
        except SystemExit as exc:
            assert str(exc) == "check interrupted"
        assert h.state()["state"] == "checking"
        if damage == "different build":
            updater.save_state(h.paths, dict(h.state(), latest_build="0.15.0+replacement"))
        elif damage == "incomplete":
            os.remove(os.path.join(h.paths.stage("0.15.0"), "app", "Cinder.exe"))
        os.makedirs(os.path.join(h.paths.updates, ".new-0.16.0"))
        before = h.state()
        updater.clean_stages(h.paths)
        assert h.state() == before, "cleanup must not approve or install anything"
        assert listing(h) == ([] if damage else ["0.15.0"]), damage
        if not damage:
            assert updater.staged_latest(h.paths, before)
            st, _, _ = updater.check(h.paths, h.cfg, h.record, "2.0.7", opener=w.open, now=3000)
            assert st["state"] == "staged"


def test_interrupted_check_after_a_failed_newer_download_keeps_the_older_one():
    h, w = Home(), Web()
    updater.check(h.paths, h.cfg, h.record, "2.0.7", opener=w.open, now=1000)
    staged_015(h)
    updater.save_state(h.paths, dict(h.state(), state="checking", latest="0.16.0", latest_build="0.16.0+new"))
    updater.clean_stages(h.paths)
    assert listing(h) == ["0.15.0"]


def test_the_next_start_after_a_failed_download_leaves_nothing():
    h, w = Home(), Web()
    w.files["install.ps1"] = b"broken"
    h.tick(w)
    os.makedirs(os.path.join(h.paths.updates, "0.15.0.new", "files"))   # as an older Cinder could leave
    updater.clean_stages(h.paths)
    assert listing(h) == []


def test_release_suffixes_are_not_workspace_names():
    for suffix in (".new", ".old"):
        h = Home()
        base = "0.15.0+abc"
        prior = Web(version=base + suffix)
        updater.stage(h.paths, prior.manifest, TAG, prior.open)
        w = Web(version=base)
        w.files["install.ps1"] = b"broken"
        try:
            updater.stage(h.paths, w.manifest, TAG, w.open)
        except ValueError:
            pass
        else:
            raise AssertionError("accepted a bad download")
        assert updater.staged(h.paths, base + suffix)


def test_failed_swap_preserves_previous_build_and_cleans_workspace():
    from unittest.mock import patch
    for failing_call in (1, 2):
        h = Home()
        w = staged_015(h)
        w.manifest["build"] = "0.15.0+replacement"
        rename = updater._rename
        calls = []

        def move(src, dst):
            calls.append((src, dst))
            if len(calls) == failing_call:
                raise PermissionError("locked")
            rename(src, dst)

        with patch.object(updater, "_rename", move):
            try:
                updater.stage(h.paths, w.manifest, TAG, w.open)
            except PermissionError:
                pass
            else:
                raise AssertionError("swap should fail")
        assert listing(h) == ["0.15.0"]
        assert updater.staged(h.paths, "0.15.0", "0.15.0+def")


def power_cuts(home, action, after):
    """Runs action, and copies home before and after every step of it that changes a file, also with a deletion
    half done: what is there when the computer goes off at that moment. (An exception would not do: new_stage
    cleans up after one.) Then after(copy, step) for each copy. Returns the steps."""
    copies, base, depth = [], tempfile.mkdtemp(), []

    def copy(step):
        to = os.path.join(base, str(len(copies)))
        copytree(home, to, ignore=shutil.ignore_patterns("*.lock"))     # (Windows doesn't let anybody read those)
        copies.append((to, step))
        return to

    def watched(name, f):
        def call(*a, **k):
            if depth or not str(a[0]).startswith(home):
                return f(*a, **k)
            depth.append(name)
            try:
                step = f"{name} {' '.join(os.path.basename(str(x)) for x in a[:2] if isinstance(x, str))}"
                copy("before " + step)
                if name == "rmtree" and os.path.isdir(a[0]):
                    for half in ("staged.json", "app", "bundle"):       # (in whatever order the names come)
                        part = os.path.join(copy(f"in {step}, without {half}"), os.path.relpath(a[0], home), half)
                        if os.path.isdir(part):
                            rmtree(part)
                        elif os.path.exists(part):
                            os.remove(part)
                try:
                    return f(*a, **k)
                finally:
                    copy("after " + step)
            finally:
                depth.pop()
        return call
    copytree, rmtree = shutil.copytree, shutil.rmtree
    spots = [(shutil, "rmtree"), (os, "makedirs"), (os, "replace"), (updater, "write_json")]
    saved = [getattr(o, n) for o, n in spots]
    for (o, n), f in zip(spots, saved):
        setattr(o, n, watched(n, f))
    try:
        with contextlib.suppress(OSError):
            action()
    finally:
        for (o, n), f in zip(spots, saved):
            setattr(o, n, f)
    for to, step in copies:
        after(to, step)
    rmtree(base)
    return [step for _, step in copies]


def _whole(home, step):
    """Its build: the stage update.json's receipt names, in its own folder and complete. No .new- or .old- is left.
    While only an older release than "latest" is there, a lost receipt may name none: it isn't installed anyway."""
    paths = updater.Paths(home)
    names = os.listdir(paths.updates)
    assert names and all(updater.VERSION_RE.fullmatch(n) for n in names), (step, names)
    st = updater.load_state(paths)
    named = [n for n in names if updater._digest(os.path.join(paths.stage(n), "staged.json")) == st["stage_sha256"]]
    if not named and st["latest"] not in names:
        named = names
    assert len(named) == 1 and all(updater._intact(paths.stage(n), n) for n in names), (step, names, named)
    return updater.read_json(os.path.join(paths.stage(named[0]), "staged.json"))["build"]


def _found(h, version, build):
    """As the check before a download leaves it: the release is found, and the user has asked for it."""
    st = dict(h.state(), state="available", latest=version, latest_build=build, checked_at=1000)
    st.update(wanted=True, wanted_for=updater.approval_of(st, "2.0.7"))
    updater.save_state(h.paths, st)


@pytest.mark.parametrize("version", ["0.15.0", "0.16.0"])
@pytest.mark.parametrize("fails", [False, True])
def test_a_power_cut_at_any_step_of_the_swap_loses_no_download(version, fails):
    """The same release again under another build, or a newer one; it goes in, or can't be renamed and is undone."""
    from unittest.mock import patch
    h = Home()
    staged_015(h)
    new, rename, ends = version + "+other", updater._rename, []
    _found(h, version, new)
    w = Web(version=version, build=new)

    def locked(src, dst, *a):
        if fails and os.path.basename(src).startswith(".new-"):
            raise PermissionError("in use")
        return rename(src, dst, *a)

    def again(home, step):
        """The next start, cut short at every step as well, and the start after that."""
        straight = tempfile.mkdtemp()

        def fresh():
            shutil.rmtree(straight)
            shutil.copytree(home, straight)
            return updater.Paths(straight)
        with patch.object(updater, "_rename", rename):
            updater.clean_stages(fresh())
            build = _whole(straight, step)
            ends.append(build)
            # a download that comes before any such start, and fails
            bad = Web(version=version, build=new)
            bad.files["install.ps1"] = b"broken"
            with pytest.raises(ValueError):
                updater.stage(fresh(), bad.manifest, TAG, bad.open)
            updater.clean_stages(updater.Paths(straight))
            assert _whole(straight, (step, "a failed download")) == build
            # the watcher's rounds: what the user asked for is still going to be installed
            next_ = Home()
            shutil.rmtree(next_.dir)
            shutil.copytree(home, next_.dir)
            updater.clean_stages(next_.paths)
            for now in (1001, 1e9, 2e9):
                next_.tick(Web(version=version, build=new), now=now)
            assert next_.started, (step, next_.state())
            assert updater._verified_stage(next_.paths, next_.state())["build"] == new, step
            shutil.rmtree(straight)
            power_cuts(home, lambda: updater.clean_stages(updater.Paths(home)),
                       lambda copy, inner: _same(copy, (step, inner), build))

    def _same(copy, where, build):
        updater.clean_stages(updater.Paths(copy))
        assert _whole(copy, where) == build, where

    with patch.object(updater, "_rename", locked):
        steps = power_cuts(h.dir, lambda: updater.stage(h.paths, w.manifest, TAG, w.open), again)
    if version == "0.15.0":
        assert "after replace 0.15.0 .old-0.15.0" in steps
    assert ends[0] == "0.15.0+def"
    if fails:
        assert ends[-1] == "0.15.0+def"
    else:
        assert f"after replace .new-{version} {version}" in steps
        # the old one up to the new one's receipt, the new one from there on
        assert ends[-1] == new and ends == sorted(ends)


CUT = """
import os, sys
sys.path[:0] = sys.argv[1:3]
from test_updater import TAG, Web, updater
paths, cut, rename = updater.Paths(sys.argv[3]), int(sys.argv[4]), updater._rename
if cut < 0:
    updater.clean_stages(paths)
    sys.exit()

def counted(src, dst, *a):
    global cut
    if not cut:
        os._exit(9)
    cut -= 1
    rename(src, dst, *a)
    if not cut:
        os._exit(9)
updater._rename = counted
w = Web(build="0.15.0+other")
updater.stage(paths, w.manifest, TAG, w.open)
"""


@pytest.mark.parametrize("renames", [0, 1, 2])
def test_a_killed_process_leaves_the_new_download_ready(renames):
    """Really killed after its receipt is recorded: before, between and after the two renames."""
    import subprocess
    h = Home()
    staged_015(h)
    _found(h, "0.15.0", "0.15.0+other")
    here = os.path.dirname(os.path.abspath(__file__))

    def run(n):
        return subprocess.run([sys.executable, "-c", CUT, here, os.path.dirname(here), h.dir, str(n)], timeout=120).returncode
    assert run(renames) == 9
    assert listing(h) == [[".new-0.15.0", "0.15.0"], [".new-0.15.0", ".old-0.15.0"], [".old-0.15.0", "0.15.0"]][renames]
    assert run(-1) == 0
    assert listing(h) == ["0.15.0"] and updater._verified_stage(h.paths, h.state())["build"] == "0.15.0+other"
    assert h.tick(Web(build="0.15.0+other"), now=1001) == "exit" and h.started   # as the user asked


@pytest.mark.parametrize("place", ["nothing", "half a download", "another file in it"])
@pytest.mark.parametrize("receipt", ["its own", "a lost one"])
def test_the_stage_moved_aside_comes_back(place, receipt):
    h = Home()
    staged_015(h)
    st = dict(h.state(), state="downloading", latest="0.15.0", latest_build="0.15.0+def")
    updater.save_state(h.paths, dict(st, stage_sha256=st["stage_sha256"] if receipt == "its own" else "0" * 64))
    dest, old = h.paths.stage("0.15.0"), os.path.join(h.paths.updates, ".old-0.15.0")
    os.rename(dest, old)
    if place != "nothing":
        shutil.copytree(old, dest)
        if place == "half a download":
            os.remove(os.path.join(dest, "staged.json"))
        else:
            Path(dest, "app", "extra.txt").write_text("x")
    updater.clean_stages(h.paths)
    assert listing(h) == ["0.15.0"] and _whole(h.dir, place) == "0.15.0+def"


def test_a_swap_that_can_be_neither_finished_nor_undone_is_settled_later():
    """The new one can't take its place and the old one can't go back: both renames are refused."""
    from unittest.mock import patch
    h = Home()
    staged_015(h)
    _found(h, "0.15.0", "0.15.0+other")
    rename = updater._rename

    def locked(src, dst, *a):
        if os.path.basename(src) != "0.15.0":
            raise PermissionError("in use")
        rename(src, dst, *a)
    with patch.object(updater, "_rename", locked):
        h.tick(Web(build="0.15.0+other"), now=1e9)
    assert h.state()["state"] == "failed" and listing(h) == [".old-0.15.0"]
    updater.clean_stages(h.paths)
    assert _whole(h.dir, "later") == "0.15.0+def"


def test_a_folder_in_use_or_an_unreadable_record_deletes_nothing():
    from unittest.mock import patch
    h = Home()
    staged_015(h)
    updater.save_state(h.paths, dict(h.state(), state="downloading"))
    os.rename(h.paths.stage("0.15.0"), os.path.join(h.paths.updates, ".old-0.15.0"))
    os.makedirs(h.paths.stage("0.15.0"))
    w = Web(build="0.15.0+other")
    with patch.object(updater, "_rename", side_effect=PermissionError("in use")):
        updater.clean_stages(h.paths)
        with pytest.raises(PermissionError):
            updater.stage(h.paths, w.manifest, TAG, w.open)
    state = h.read("update.json")
    Path(h.paths.state).write_bytes(b"")
    updater.clean_stages(h.paths)
    assert listing(h) == [".old-0.15.0", "0.15.0"]
    Path(h.paths.state).write_bytes(state)
    updater.clean_stages(h.paths)
    assert _whole(h.dir, "later") == "0.15.0+def"


@pytest.mark.parametrize("what", ["receipt", "staged"])
@pytest.mark.parametrize("how", ["full disk", "lost", "unreadable"])
def test_a_record_that_fails_leaves_one_download_that_is_ready(what, how):
    """The write of the new receipt or of "staged" fails, is lost, or update.json can't be opened from then on."""
    from unittest.mock import patch
    h = Home()
    staged_015(h)
    _found(h, "0.15.0", "0.15.0+other")
    before, write_json, hit = h.state(), updater.write_json, []

    def write(path, obj):
        if path == h.paths.state and not hit and (obj["state"] == "staged" if what == "staged" else
                                                  obj["stage_sha256"] != before["stage_sha256"]):
            hit.append(how)
            if how == "full disk":
                raise OSError(28, "No space left on device")
            if how == "lost":
                return None
        return write_json(path, obj)

    def opened(path, *a, **k):
        if hit and how == "unreadable" and path == h.paths.state:
            raise PermissionError("in use")
        return open(path, *a, **k)
    w = Web(build="0.15.0+other")
    with patch.object(updater, "write_json", write), patch.object(updater, "open", opened, create=True):
        with contextlib.suppress(OSError):
            updater.stage(h.paths, w.manifest, TAG, w.open)
    assert hit
    updater.clean_stages(h.paths)
    assert _whole(h.dir, (what, how)) == "0.15.0+" + ("other" if what == "staged" else "def")
    assert h.state()["latest_build"] == "0.15.0+other" and h.state()["wanted"]      # nothing else in it is lost
    for now in (1001, 1e9):
        h.tick(w, now=now)
    assert h.started and updater._verified_stage(h.paths, h.state())["build"] == "0.15.0+other"


@contextlib.contextmanager
def unreadable(h, nth):
    """Only the nth open of update.json fails, as while a scanner holds it. Yields the count of opens."""
    seen = [0]

    def locked(path, *args, **kwargs):
        if path == h.paths.state:
            seen[0] += 1
            if seen[0] == nth:
                raise PermissionError(13, "Permission denied", path)
        return open(path, *args, **kwargs)
    with mock.patch.object(updater, "open", locked, create=True), \
            contextlib.suppress(getattr(updater, "StateUnreadable", ())):   # (the watcher tries again next round)
        yield seen


def _round(h, w, after=60, **kw):
    procs = {42: os.path.join(h.paths.builds, "x", "Discord.exe")}
    return h.tick(w, procs=procs, now=h.state().get("checked_at", 0) + after, **kw)


def _swap(h, rc=0, **kw):
    return updater.apply_update(h.paths, "0.15.0", run=lambda cmd: rc, start=h.start, procs={}, discord_build="2.0.7", **kw)


def _cut_short(h, w):
    """An install of 0.15.0 that was killed after the swap."""
    with pytest.raises(KeyboardInterrupt):
        updater.apply_update(h.paths, "0.15.0", run=mock.Mock(side_effect=KeyboardInterrupt), start=h.start, procs={})
    assert h.state()["state"] == "applying"


def _yes(h, w):
    h.cfg["updates"] = "notify"
    h.request("install", version="0.15.0", build="0.15.0+def")


NEWER = dict(version="0.16.0")
READERS = {   # name: (what comes before, the run whose opens fail one after the other)
    "start": (None, lambda h, w: updater.clean_stages(h.paths)),
    "round": (None, _round),
    "check": (None, lambda h, w: _round(h, w, updater.CHECK_EVERY)),
    "asked check": (lambda h, w: h.request("check"), _round),
    "yes": (_yes, _round),
    "hand-off": (None, lambda h, w: h.tick(w, now=h.state()["checked_at"] + 60)),
    "other build": (None, lambda h, w: _round(h, Web(build="0.15.0+new"), updater.CHECK_EVERY)),
    "newer": (None, lambda h, w: _round(h, Web(**NEWER), updater.CHECK_EVERY)),
    "install": (None, lambda h, w: _swap(h)),
    "failed install": (None, lambda h, w: _swap(h, rc=1)),
    "roll back": (_cut_short, lambda h, w: _swap(h, roll_back_only=True)),
    "after a cut": (_cut_short, _round),
}


def _ready(h):
    """The versions of the complete downloads, and what is installed."""
    return [n for n in listing(h) if updater._intact(os.path.join(h.paths.updates, n), n)], updater.installed_build(h.paths)


@pytest.mark.parametrize("name", READERS)
def test_an_update_record_that_cannot_be_read_never_costs_the_download(name):
    before, run = READERS[name]
    for nth in range(1, 60):
        h, w = _staged_home()
        if before:
            before(h, w)
        with unreadable(h, nth) as seen:
            run(h, w)
        if seen[0] < nth:   # it needs no more opens than that
            break
        where = (name, nth, h.state(), listing(h))
        whole, have = _ready(h)
        assert whole or have == "0.15.0+def", where
        assert h.state().get("latest") and h.state().get("checked_at"), where   # not written over with an empty one
        updater.clean_stages(h.paths)   # the next start
        whole, have = _ready(h)
        assert whole or have == "0.15.0+def", where
        if name in ("start", "round", "check", "asked check", "yes", "hand-off"):
            assert h.state()["state"] in ("staged", "checking") and whole == ["0.15.0"], where
            assert updater._verified_stage(h.paths, h.state(), "2.0.7"), where
        if name == "yes":   # the user's yes counts in this round or in the next one
            assert h.state().get("wanted") or os.path.exists(h.paths.request), where
        # and it still goes in, or is loaded again after a failure
        for i in range(1, 5):
            if updater.installed_build(h.paths) != "0.14.0+abc":
                break
            target = Web(**NEWER) if name == "newer" else Web(build="0.15.0+new") if name == "other build" else w
            if h.tick(target, now=time.time() + i * updater.CHECK_EVERY) == "exit" and "--roll-back" not in h.started[-1][1]:
                break
            if h.state()["state"] in updater.UNFINISHED:
                _swap(h, roll_back_only=True)
        else:
            raise AssertionError((where, h.state(), h.started))
    else:
        raise AssertionError("it opens update.json again and again")
    assert nth > 1


def test_the_message_says_what_could_not_be_read():
    h, _ = _staged_home()
    with unreadable(h, 1), pytest.raises(updater.StateUnreadable) as e:
        updater.load_state(h.paths)
    assert str(e.value) == "could not read update.json (Permission denied)"


def test_a_record_that_stays_unreadable_changes_nothing():
    for name, (before, run) in READERS.items():
        h, w = _staged_home()
        if before:
            before(h, w)
        with open(h.paths.state, "rb") as f:
            record = f.read()
        stage = _ready(h)
        real, started = updater.json.load, len(h.started)

        def broken_disk(f, *a, **kw):
            if f.name == h.paths.state:
                raise OSError(5, "Input/output error")
            return real(f, *a, **kw)
        now = h.state()["checked_at"]
        with mock.patch.object(updater.json, "load", broken_disk), mock.patch.object(Home, "state", lambda h: {"checked_at": now}), \
                contextlib.suppress(updater.StateUnreadable):
            run(h, w)
        with open(h.paths.state, "rb") as f:
            assert f.read() == record, name
        assert _ready(h) == stage and "--apply-update" not in str(h.started[started:]), name
        if name in ("yes", "asked check"):
            assert os.path.exists(h.paths.request), name


@pytest.mark.parametrize("text", ["", "{", "[]", "{}"])
def test_a_broken_record_keeps_the_download_until_a_check_writes_it_again(text):
    h, w = _staged_home()
    with open(h.paths.state, "w", encoding="utf-8") as f:
        f.write(text)
    updater.clean_stages(h.paths)
    assert _ready(h)[0] == ["0.15.0"]
    assert not updater.confirmed(h.paths)   # (writes the record)
    updater.clean_stages(h.paths)
    assert _ready(h)[0] == ["0.15.0"] and h.state()["state"] == "failed"
    assert h.tick(w) == "exit" and h.state()["state"] == "staged"


def test_discord_starts_again_after_a_failed_hand_off_with_an_unreadable_record():
    class Dead:
        def poll(self):
            return 1
    for nth in range(1, 60):
        h, w = _staged_home()
        h.request("restart", version="0.15.0", build="0.15.0+def")

        def start(exe, args=()):
            h.started.append((exe, list(args)))
            return Dead()
        with unreadable(h, nth) as seen:
            updater.tick(h.paths, h.cfg, h.record, "2.0.7", start=start, my_pid=1, opener=w.open, procs={},
                         now=h.state()["checked_at"] + 60, handoff_wait=0)
        if seen[0] < nth:
            break
        if any("--apply-update" in args for _, args in h.started):
            assert h.started[-1] == (os.path.join(h.paths.app, "Cinder.exe"), []), nth
        else:   # nothing was done yet: the wish waits for the next round
            assert os.path.exists(h.paths.request) or h.state().get("restart"), nth
    assert 1 < nth < 59


def test_a_changed_receipt_outside_a_download_is_not_made_valid():
    h, _ = _staged_home()
    receipt = Path(h.paths.stage("0.15.0"), "staged.json")
    receipt.write_bytes(receipt.read_bytes() + b" ")
    updater.clean_stages(h.paths)
    assert updater._verified_stage(h.paths, h.state()) is None


def test_cleanup_respects_active_download_and_unrelated_folders():
    h = Home()
    marker = os.path.join(h.paths.updates, "other", "files")
    os.makedirs(marker)
    with updater.new_stage(h.paths, "0.15.0") as work:
        updater.clean_stages(h.paths)
        assert os.path.isdir(work)
    assert os.path.isdir(marker)
    updater.clean_stages(h.paths)
    assert os.path.isdir(marker)


def test_failed_final_rename_cannot_erase_a_release_ending_in_old():
    from unittest.mock import patch
    h = Home()
    base = "0.15.0+abc"
    prior = Web(version=base + ".old")
    updater.stage(h.paths, prior.manifest, TAG, prior.open)
    w = Web(version=base)
    with patch.object(updater, "_rename", side_effect=PermissionError("locked")):
        try:
            updater.stage(h.paths, w.manifest, TAG, w.open)
        except PermissionError:
            pass
        else:
            raise AssertionError("swap should fail")
    assert listing(h) == [base + ".old"]
    assert updater.staged(h.paths, base + ".old")


@pytest.mark.parametrize("damage", ["empty", "receipt", "legacy", "unknown", "bad encoding"])
def test_failed_checks_leave_the_installed_app_and_a_fresh_download_can_recover(damage):
    h, w = _staged_home()
    stage = Path(h.paths.stage("0.15.0"))
    receipt = stage / "staged.json"
    version = Path(h.paths.app) / "version.txt"
    if damage == "empty":
        (stage / "app/cindercore.dll").write_bytes(b"")
    elif damage == "receipt":
        receipt.write_bytes(receipt.read_bytes() + b" ")
    elif damage == "legacy":
        st = h.state()
        st.pop("stage_sha256")
        updater.save_state(h.paths, st)
        old = updater.read_json(receipt)
        old.pop("payload")
        updater.write_json(receipt, old)
    else:
        version.write_bytes(b"unknown" if damage == "unknown" else b"\xff")
    assert updater._apply(h.paths, "0.15.0", lambda cmd: pytest.fail(str(cmd)), {}, "2.0.7") == (1, False)
    assert h.read("app", "Cinder.exe") == b"MZ Cinder old"
    if damage == "legacy":
        assert "installer" in h.state()["error"].lower()
    if damage in ("unknown", "bad encoding"):
        assert not h.state().get("wanted")
        return
    w.asked.clear()
    h.request("check")
    assert h.tick(w) == "exit" and len(w.asked) == 4
    assert (stage / "app/cindercore.dll").read_bytes() == w.files["cindercore-windows-x86_64.dll"]


@pytest.mark.parametrize("current", ["0.16.0+abc", "0.15.0+manual", "0.14.5+manual"])
@pytest.mark.parametrize("entry", ["watcher", "applier"])
def test_manual_install_supersedes_stale_rollback(current, entry):
    h, w = _staged_home()
    updater.swap_in(h.paths, "0.15.0")
    st = h.state()
    st.update(state="applying", applying={"version": "0.15.0", "from": "0.14.0+abc", "swapped": True})
    updater.save_state(h.paths, st)
    (Path(h.paths.app) / "version.txt").write_text(current, encoding="utf-8")
    if entry == "watcher":
        assert h.tick(w, now=st["checked_at"] + 1) is None and not h.started
    else:
        assert updater._finish_rollback(h.paths, "0.15.0", lambda: ()) == 1
    assert updater.installed_build(h.paths) == current
    assert h.state()["state"] == "idle" and "applying" not in h.state()
    assert h.read("app.prev", "Cinder.exe") == b"MZ Cinder old"


def test_recovery_never_starts_a_changed_launcher():
    h, w = _staged_home()
    updater.swap_in(h.paths, "0.15.0")
    st = h.state()
    st.update(state="applying", applying={"version": "0.15.0", "from": "0.14.0+abc", "swapped": True})
    updater.save_state(h.paths, st)
    (Path(h.paths.stage("0.15.0")) / "app/Cinder.exe").write_bytes(b"")
    assert h.tick(w) is None and not h.started
    assert h.state()["state"] == "rollback-pending" and "repair" in h.state()["error"]


def test_recheck_refreshes_compatibility_of_the_same_build():
    h, _ = _staged_home()
    h.request("check")
    assert h.tick(Web(discord=["2.0.7", "2.0.8"]), discord="2.0.8") == "exit"
    assert "2.0.8" in updater.staged_latest(h.paths, h.state())["discord_builds"]


def test_applier_refuses_another_build_after_an_approved_handoff():
    h, _ = _staged_home()
    st = h.state()
    st.update(mode="notify", wanted=True, wanted_for=updater.approval_of(st, "2.0.7"))
    updater.save_state(h.paths, st)
    w = Web(build="0.15.0+other")
    updater.check(h.paths, dict(h.cfg, updates="notify"), h.record, "2.0.7", w.open)
    updater.stage(h.paths, w.manifest, TAG, w.open)
    assert updater._apply(h.paths, "0.15.0", lambda cmd: pytest.fail(str(cmd)), {}, "2.0.7") == (1, False)
    assert h.read("app", "Cinder.exe") == b"MZ Cinder old" and not h.state().get("wanted")


def test_copy_checked_before_swap(monkeypatch):
    h, _ = _staged_home()
    real = updater.shutil.copytree

    def corrupt(src, dst, *args, **kwargs):
        result = real(src, dst, *args, **kwargs)
        if dst == h.paths.app + ".new":
            (Path(dst) / "cindercore.dll").write_bytes(b"")
        return result

    monkeypatch.setattr(updater.shutil, "copytree", corrupt)
    assert updater._apply(h.paths, "0.15.0", lambda cmd: pytest.fail(str(cmd)), {}, "2.0.7") == (1, False)
    assert h.read("app", "Cinder.exe") == b"MZ Cinder old" and not os.path.exists(h.paths.prev)


def test_an_installer_changed_during_the_build_does_not_replace_the_saved_copy():
    h, _ = _staged_home()

    def build(cmd):
        (Path(h.paths.stage("0.15.0")) / "install.ps1").write_bytes(b"")
        return 0

    assert updater._apply(h.paths, "0.15.0", build, {}, "2.0.7") == (0, False)
    assert h.read("install.ps1") == b"# install.ps1 old"


def test_unreadable_version_never_uses_stale_registry(monkeypatch):
    h, w = _staged_home()
    real = open

    def locked(path, *args, **kwargs):
        if path == os.path.join(h.paths.app, "version.txt"):
            raise PermissionError
        return real(path, *args, **kwargs)

    monkeypatch.setattr(updater, "open", locked, raising=False)
    monkeypatch.setattr(updater, "display_version", lambda paths: "0.14.0+abc")
    assert h.tick(w) is None and not h.started and h.state()["state"] == "idle"


@pytest.mark.parametrize("build", ["0.13.0+old", "invalid"])
def test_build_id_must_match_the_release(build):
    h = Home()
    assert h.tick(Web(build=build)) is None and not h.started
    assert h.state()["state"] == "failed" and not listing(h)


def test_killed_download_retries_at_the_failure_interval(monkeypatch):
    h, w = Home(), Web()

    def interrupt(*args):
        raise KeyboardInterrupt

    h.request("check")
    with monkeypatch.context() as m, pytest.raises(KeyboardInterrupt):
        m.setattr(updater, "_stage_windows", interrupt)
        h.tick(w, now=1000)
    updater.clean_stages(h.paths)
    assert h.tick(w, now=1000 + updater.RETRY_EVERY - 1) is None
    assert h.tick(w, now=1000 + updater.RETRY_EVERY) == "exit"


def test_live_download_keeps_requests_for_the_next_watcher_round():
    h, w = Home(), Web()
    updater.save_state(h.paths, {"state": "downloading"})
    h.request("check")
    with updater.file_lock(os.path.join(h.paths.home, "update-stage.lock")):
        assert h.tick(w) is None and not w.asked
    assert h.state()["state"] == "downloading" and os.path.exists(h.paths.request)
    assert h.tick(w) == "exit"


@pytest.mark.parametrize("when", ["copy", "build"])
def test_manual_install_during_a_slow_update_stays_installed(when, monkeypatch):
    h, _ = _staged_home()
    version = Path(h.paths.app) / "version.txt"
    real = updater.shutil.copytree

    def copy(src, dst, *args, **kwargs):
        result = real(src, dst, *args, **kwargs)
        if when == "copy" and dst == h.paths.app + ".new":
            version.write_text("0.16.0+manual", encoding="utf-8")
        return result

    def build(cmd):
        assert when == "build"
        version.write_text("0.16.0+manual", encoding="utf-8")
        return 1

    monkeypatch.setattr(updater.shutil, "copytree", copy)
    assert updater._apply(h.paths, "0.15.0", build, {}, "2.0.7") == (1, False)
    assert updater.installed_build(h.paths) == "0.16.0+manual"


@pytest.mark.parametrize("link", ["", ".", "updates", "updates/0.13.0"])
def test_no_download_is_deleted_through_a_link(tmp_path, link):
    """The names of the links are enough here: what is behind them would be deleted by its path."""
    paths = updater.Paths(str(tmp_path / "Cinder"))
    for v in ("0.12.0", "0.13.0"):
        os.makedirs(paths.stage(v))
    linked = os.path.normpath(os.path.join(paths.home, link)) if link else None
    with mock.patch.object(updater, "_is_link", lambda p: os.path.normpath(p) == linked):
        updater._prune_stages(paths, ())
        if link == "updates":
            updater._drop(paths, paths.stage("0.12.0"))
            with pytest.raises(OSError, match="is a link"):
                with updater.new_stage(paths, "0.13.0"):
                    raise AssertionError("it went on")
            assert not os.path.exists(paths.state)
    assert sorted(os.listdir(paths.updates)) == {"": [], "updates/0.13.0": ["0.13.0"]}.get(link, ["0.12.0", "0.13.0"])


def test_no_download_with_discords_app_in_it_is_deleted(tmp_path):
    paths = updater.Paths(str(tmp_path / "Cinder"))
    for n in ("0.12.0", "0.13.0", ".new-0.14.0"):
        os.makedirs(os.path.join(paths.updates, n, "mine"))
        if n != "0.12.0":
            open(os.path.join(paths.updates, n, "mine", ".cinder-phoenix"), "w").close()
    updater._prune_stages(paths, ())
    updater._drop(paths, paths.stage("0.13.0"))
    with pytest.raises(OSError, match="A copy of Discord's app is, or may be, in"):
        with updater.new_stage(paths, "0.14.0"):
            raise AssertionError("it went on")
    assert sorted(os.listdir(paths.updates)) == [".new-0.14.0", "0.13.0"]
