"""tools/testguard.py: what a test may not do. The places "outside" are names next to the run's own
folder in the temporary folder, so nothing is hurt if the guard ever fails to stop one of these."""
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import time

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


# --- paths relative to an open folder (dir_fd), as shutil.rmtree uses them on Linux and macOS

handles = pytest.mark.skipif(os.open not in os.supports_dir_fd, reason="no dir_fd on this system")


def tree(top):
    out = {}
    for d, dirs, files in os.walk(top):
        for n in dirs + files:
            p = os.path.join(d, n)
            st = os.lstat(p)
            out[os.path.relpath(p, top)] = (st.st_mode, st.st_mtime, open(p).read() if n in files else None)
    return out


@pytest.fixture
def two(tmp_path, monkeypatch, refusal):
    """own and outside, with the same names in them. Both are in this test's folder, so nothing else is hurt
    if the guard fails; but for the length of the test it takes own for the only place that may be changed."""
    folders = []
    for name in ("own", "outside"):
        top = tmp_path / name
        (top / "d" / "e").mkdir(parents=True)
        (top / "empty").mkdir()
        for f in ("f", "d/f", "d/e/f"):
            (top / f).write_text(name)
        folders.append(top)
    monkeypatch.setattr(testguard, "_root", os.path.normcase(os.path.realpath(folders[0])))
    fds = [os.open(top, os.O_RDONLY) for top in folders]
    yield (*folders, *fds)
    for fd in fds:
        os.close(fd)


def write(path, flags, fd):
    f = os.open(path, os.O_WRONLY | flags, dir_fd=fd)
    os.write(f, b"new")
    os.close(f)


# (at: the folder's handle. mine: the handle of a folder that may be changed.)
BY_HANDLE = {
    "unlink": lambda at, mine: os.unlink("f", dir_fd=at),
    "remove": lambda at, mine: os.remove("d/f", dir_fd=at),
    "rmdir": lambda at, mine: os.rmdir("empty", dir_fd=at),
    "mkdir": lambda at, mine: os.mkdir("new", dir_fd=at),
    "rename from": lambda at, mine: os.rename("f", "renamed", src_dir_fd=at, dst_dir_fd=mine),
    "rename to": lambda at, mine: os.rename("f", "renamed", src_dir_fd=mine, dst_dir_fd=at),
    "replace from": lambda at, mine: os.replace("f", "d/f", src_dir_fd=at, dst_dir_fd=mine),
    "replace to": lambda at, mine: os.replace("f", "d/f", src_dir_fd=mine, dst_dir_fd=at),
    "link": lambda at, mine: os.link("f", "linked", src_dir_fd=mine, dst_dir_fd=at),
    "symlink": lambda at, mine: os.symlink("f", "linked", dir_fd=at),
    "chmod": lambda at, mine: os.chmod("f", 0o600, dir_fd=at),
    "chown": lambda at, mine: os.chown("f", os.getuid(), os.getgid(), dir_fd=at),
    "utime": lambda at, mine: os.utime("f", (1, 1), dir_fd=at),
    "open to write": lambda at, mine: write("f", os.O_TRUNC, at),
    "open a new one": lambda at, mine: write("new", os.O_CREAT, at),
    "up and down again": lambda at, mine: os.unlink("d/../f", dir_fd=at),
}


@handles
@pytest.mark.parametrize("change", BY_HANDLE.values(), ids=BY_HANDLE)
def test_a_handle_counts_and_not_the_current_folder(two, refusal, monkeypatch, change):
    own, outside, own_fd, outside_fd = two
    monkeypatch.chdir(own)               # the same names are harmless here
    before = tree(own), tree(outside)
    with pytest.raises(PermissionError):
        change(outside_fd, own_fd)
    assert len(refusal()) == 1 and (tree(own), tree(outside)) == before
    monkeypatch.chdir(outside)           # and here they are not
    change(own_fd, own_fd)
    assert len(refusal()) == 1 and tree(outside) == before[1]


@handles
def test_a_harmless_rmtree_passes_from_anywhere(two, refusal, monkeypatch):
    own, outside, own_fd, _ = two
    before = tree(outside)
    monkeypatch.chdir(outside)
    shutil.rmtree(own / "d")
    assert not (own / "d").exists()
    if sys.version_info >= (3, 11):
        shutil.rmtree("empty", dir_fd=own_fd)
        assert not (own / "empty").exists()
    assert not refusal() and tree(outside) == before


@handles
def test_an_rmtree_outside_is_refused_although_the_name_is_harmless_here(two, refusal, monkeypatch):
    own, outside, _, outside_fd = two
    before = tree(own), tree(outside)
    monkeypatch.chdir(own)
    with pytest.raises(PermissionError):
        shutil.rmtree(outside / "d")
    if sys.version_info >= (3, 11):
        with pytest.raises(PermissionError):
            shutil.rmtree("d", dir_fd=outside_fd)
    # what rmtree does inside: were its first step let through, each of these would still be refused
    for entry in list(os.scandir(outside_fd)):
        with pytest.raises(PermissionError):
            (os.rmdir if entry.is_dir(follow_symlinks=False) else os.unlink)(entry.name, dir_fd=outside_fd)
    assert (tree(own), tree(outside)) == before


@handles
def test_the_current_folder_may_change_in_between(two, refusal, monkeypatch):
    own, outside, own_fd, outside_fd = two
    before = tree(outside)
    monkeypatch.chdir(own)               # (puts the folder back after the test)
    os.fchdir(outside_fd)
    with pytest.raises(PermissionError):
        os.unlink("f")
    with pytest.raises(PermissionError):
        os.open("new", os.O_CREAT | os.O_WRONLY)
    os.chdir(own)
    os.unlink("f")
    os.fchdir(own_fd)
    write("new", os.O_CREAT, None)
    os.rename(own / "d", own / "moved")
    inner = os.open("moved", os.O_RDONLY, dir_fd=own_fd)
    os.rename("moved", "moved again")    # the handle goes along
    os.fchdir(outside_fd)
    os.unlink("f", dir_fd=inner)
    os.close(inner)
    assert not (own / "f").exists() and (own / "new").exists() and not (own / "moved again" / "f").exists()
    assert len(refusal()) == 2 and tree(outside) == before


@handles
def test_a_handle_that_leads_nowhere_is_refused(two, refusal, monkeypatch):
    own, _, own_fd, _ = two
    monkeypatch.chdir(own)
    gone = os.open("empty", os.O_RDONLY, dir_fd=own_fd)
    os.rmdir("empty")
    for change in (lambda: os.unlink("f", dir_fd=gone), lambda: write("f", 0, gone), lambda: os.rename("f", "g", dst_dir_fd=gone)):
        with pytest.raises(PermissionError):
            change()
    os.close(gone)

    def unknown(fd):
        raise OSError("no /proc here")
    with monkeypatch.context() as m:
        m.setattr(testguard, "_behind", unknown)
        with pytest.raises(PermissionError):
            os.unlink("f", dir_fd=own_fd)
        os.unlink(own / "d" / "f", dir_fd=own_fd)        # a whole path doesn't need the handle
    assert len(refusal()) == 4 and (own / "f").read_text() == "own"


@handles
def test_an_open_that_hides_its_folder_is_refused(two, refusal, monkeypatch):
    """os.open's audit event has no dir_fd. One that went round testguard's own os.open can't be judged."""
    import posix
    own, outside, _, outside_fd = two
    monkeypatch.chdir(own)
    before = tree(outside)
    with pytest.raises(PermissionError):
        posix.open("f", os.O_WRONLY | os.O_TRUNC, dir_fd=outside_fd)
    assert len(refusal()) == 1 and tree(outside) == before


@handles
def test_a_handle_opened_to_read_changes_nothing_outside(two, refusal):
    own, outside, _, _ = two
    for top, wrong in ((own, 0), (outside, 1)):
        fd = os.open(top / "f", os.O_RDONLY)
        if wrong:
            with pytest.raises(PermissionError):
                os.fchmod(fd, 0o600)
        else:
            os.fchmod(fd, 0o600)
        os.close(fd)
        assert len(refusal()) == wrong
    with tempfile.TemporaryFile(dir=own / "d") as f:
        os.fchmod(f.fileno(), 0o600)
    assert len(refusal()) == 1


@handles
def test_up_from_a_link_is_where_the_link_leads(two, refusal):
    own, outside, own_fd, _ = two
    os.symlink(outside / "d", own / "link")
    for change in (lambda: open(own / "link" / ".." / "f", "w"), lambda: os.unlink("link/../f", dir_fd=own_fd)):
        with pytest.raises(PermissionError):
            change()
    assert len(refusal()) == 2 and (outside / "f").read_text() == "outside"


@handles
@pytest.mark.parametrize("name", ["NUL", "nul", "CONIN$", "CONOUT$"])
def test_the_names_of_windows_devices_are_files_here(two, refusal, monkeypatch, name):
    own, outside, _, outside_fd = two
    monkeypatch.chdir(outside)
    for change in (lambda: open(name, "w"), lambda: open(outside / name, "w"), lambda: write(name, os.O_CREAT, outside_fd)):
        with pytest.raises(PermissionError):
            change()
    assert len(refusal()) == 3 and not (outside / name).exists()
    monkeypatch.chdir(own)
    write(name, os.O_CREAT, None)
    assert (own / name).read_text() == "new" and len(refusal()) == 3
    with open("/dev/null", "w") as f:
        f.write("x")
    assert len(refusal()) == 3


# --- links in the folder that lead out of it

def details(path):
    """Everything about a file that one of the calls below changes. (ctime: also what was set to the same again.)"""
    st = os.stat(path)
    try:
        names = os.listxattr(path) if hasattr(os, "listxattr") else ()
    except OSError:
        names = ()           # no attributes on this file system
    return (st.st_mode, st.st_size, st.st_nlink, st.st_mtime_ns, st.st_ctime_ns, getattr(st, "st_flags", 0),
            {n: os.getxattr(path, n) for n in names}, path.read_text())


def write_through(link, mode):
    with open(link, mode) as f:
        f.write("new")


# (link: own/link, which leads to outside/f. own: its folder, own_fd: the handle of that.)
THROUGH = {
    "truncate": lambda link, own, own_fd: os.truncate(link, 1),
    "chmod": lambda link, own, own_fd: os.chmod(link, 0o600),
    "chmod by handle": lambda link, own, own_fd: os.chmod("link", 0o600, dir_fd=own_fd),
    "chown": lambda link, own, own_fd: os.chown(link, os.getuid(), os.getgid()),
    "utime": lambda link, own, own_fd: os.utime(link, (1, 1)),
    "utime by handle": lambda link, own, own_fd: os.utime("link", (1, 1), dir_fd=own_fd),
    "open w": lambda link, own, own_fd: write_through(link, "w"),
    "open a": lambda link, own, own_fd: write_through(link, "a"),
    "open r+": lambda link, own, own_fd: write_through(link, "r+"),
    "os.open": lambda link, own, own_fd: write(link, 0, None),
    "os.open by handle": lambda link, own, own_fd: write("link", os.O_TRUNC, own_fd),
    "write_text": lambda link, own, own_fd: link.write_text("new"),
    "touch": lambda link, own, own_fd: link.touch(),
    "copyfile": lambda link, own, own_fd: shutil.copyfile(own / "f", link),
    "copy": lambda link, own, own_fd: shutil.copy(own / "f", link),
    "copy2": lambda link, own, own_fd: shutil.copy2(own / "f", link),
    "copymode": lambda link, own, own_fd: shutil.copymode(own / "f", link),
    "copystat": lambda link, own, own_fd: shutil.copystat(own / "f", link),
    "shutil.chown": lambda link, own, own_fd: shutil.chown(link, os.getuid(), os.getgid()),
    "second name": lambda link, own, own_fd: os.link("link", "second", src_dir_fd=own_fd, dst_dir_fd=own_fd, follow_symlinks=True),
    "second name of the target": lambda link, own, own_fd: os.link(os.path.realpath(link), own / "second"),
}
if hasattr(os, "setxattr"):
    THROUGH["setxattr"] = lambda link, own, own_fd: os.setxattr(link, "user.new", b"x")
    THROUGH["removexattr"] = lambda link, own, own_fd: os.removexattr(link, "user.old")
if hasattr(os, "chflags"):
    THROUGH["chflags"] = lambda link, own, own_fd: os.chflags(link, 1)       # UF_NODUMP


@handles
@pytest.mark.parametrize("name", THROUGH)
@pytest.mark.parametrize("steps", [1, 2])
def test_nothing_goes_out_through_a_link(two, refusal, monkeypatch, name, steps):
    own, outside, own_fd, _ = two
    target, link = outside / "f", own / "link"
    os.symlink(target if steps == 1 else "between", link)
    if steps == 2:
        os.symlink(target, own / "between")
    attributes = True
    with monkeypatch.context() as m:
        m.setattr(testguard, "_check", lambda *a, **k: None)
        if hasattr(os, "setxattr"):
            try:
                os.setxattr(target, "user.old", b"x")
            except OSError:
                attributes = False
    time.sleep(0.05)         # so that a change shows in the file's times
    before = details(target)
    with pytest.raises(PermissionError):
        THROUGH[name](link, own, own_fd)
    assert refusal() and details(target) == before
    if "xattr" in name and not attributes:
        pytest.skip("refused as it should be, but no attributes on this file system to show the opposite")
    # the control: without the guard the same call does change the file outside
    with monkeypatch.context() as m:
        m.setattr(testguard, "_check", lambda *a, **k: None)
        THROUGH[name](link, own, own_fd)
    assert details(target) != before


@handles
def test_a_folder_behind_a_link_is_outside_too(two, refusal):
    own, outside, _, _ = two
    os.symlink(outside / "d", own / "link")
    def now():
        st = os.stat(outside / "d")
        return st.st_mode, st.st_ctime_ns, tree(outside)
    time.sleep(0.05)
    before = now()
    for path in (own / "link", f"{own}/link/", f"{own}/link/."):
        with pytest.raises(PermissionError):
            os.chmod(path, 0o700)
    with pytest.raises(PermissionError):
        shutil.copy(own / "f", own / "link")         # into the folder
    assert len(refusal()) == 4 and now() == before


@handles
def test_the_link_itself_may_be_changed(two, refusal):
    own, outside, own_fd, _ = two
    target, link, other = outside / "f", own / "link", own / "other"
    time.sleep(0.05)
    before = details(target)
    os.symlink(target, link)
    os.utime(link, (1, 1), follow_symlinks=False)
    assert os.lstat(link).st_mtime == 1
    os.utime("link", (2, 2), dir_fd=own_fd, follow_symlinks=False)
    os.chown(link, os.getuid(), os.getgid(), follow_symlinks=False)
    os.lchown(link, os.getuid(), os.getgid())
    if os.chmod in os.supports_follow_symlinks:
        try:
            os.chmod(link, 0o700, follow_symlinks=False)
        except (NotImplementedError, OSError) as e:
            assert not isinstance(e, PermissionError)       # Linux has no mode of a link's own
    shutil.copyfile(link, other, follow_symlinks=False)
    shutil.copystat(link, other, follow_symlinks=False)
    assert os.readlink(other) == str(target) and os.lstat(other).st_mtime == 2
    os.rename(link, own / "renamed")
    os.replace(own / "f", own / "renamed")                  # in the place of the link, not into its target
    assert not (own / "renamed").is_symlink()
    os.unlink("other", dir_fd=own_fd)
    os.symlink(target, own / "d" / "link")
    os.symlink(outside / "d", own / "d" / "folder")
    shutil.rmtree(own / "d")
    assert not (own / "d").exists() and not refusal() and details(target) == before and (outside / "d" / "f").exists()
    # and the next call without follow_symlinks=False counts for the target again
    os.symlink(target, link)
    with pytest.raises(PermissionError):
        os.utime(link, (1, 1))
    assert len(refusal()) == 1 and details(target) == before


@handles
def test_a_link_that_stays_inside_may_be_followed(two, refusal):
    own, outside, _, _ = two
    os.symlink("d/f", own / "link")
    before = tree(outside)
    os.chmod(own / "link", 0o600)
    os.utime(own / "link", (1, 1))
    os.truncate(own / "link", 1)
    assert (own / "d" / "f").read_text() == "o"
    shutil.copy2(own / "f", own / "link")
    assert (own / "d" / "f").read_text() == "own" and not refusal() and tree(outside) == before


@pytest.mark.skipif(sys.platform != "win32", reason="Windows' long form of a path")
def test_a_path_in_the_long_form_is_the_same_path(tmp_path, refusal, monkeypatch):
    def refused(change):
        n = len(refusal())
        with pytest.raises(PermissionError):
            change()
        assert len(refusal()) == n + 1
    long = "\\\\?\\"
    inside, outside = str(tmp_path / "f"), os.path.join(os.path.dirname(testguard.ROOT), "no-such-folder", "f")
    with open(long + inside, "w") as f:
        f.write("x")
    os.chmod(long + inside, 0o600)
    os.remove(long + inside)
    assert testguard.refused == []
    volume = long + "Volume{00000000-0000-0000-0000-000000000000}" + os.path.splitdrive(outside)[1]
    monkeypatch.chdir(tmp_path)     # (where a path that is taken for a relative one would be allowed)
    for path in long + outside, long.replace("\\", "/") + outside, long + testguard.ROOT + r"\..\no-such-folder\f", volume:
        refused(lambda: open(path, "w"))
        refused(lambda: os.remove(path))

    real = os.path.realpath
    with monkeypatch.context() as m:        # (what Windows answers now and then)
        m.setattr(os.path, "realpath", lambda p, **how: p if p.startswith(long) else long + real(p, **how))
        testguard._check("open", inside, through=True)
        for path in outside, testguard.ROOT + r"x\f":
            refused(lambda: testguard._check("open", path, through=True))
    with monkeypatch.context() as m:        # (a network folder, without asking the network)
        m.setattr(os.path, "realpath", lambda p, **how: p)
        m.setattr(testguard, "_root", r"\\pc\share\run")
        for form in "\\\\", long + "UNC\\", long + "unc\\":
            testguard._check("open", form + r"PC\share\run\f", through=True)
            for other in r"pc\share\other\f", r"pc\share\run2\f", r"pc2\share\run\f", r"pc\share\run\..\f":
                refused(lambda: testguard._check("open", form + other, through=True))


@pytest.mark.skipif(sys.platform != "win32", reason="Windows' registry")
def test_the_registry_and_shortcuts_outside_are_refused(refusal):
    import winreg
    with pytest.raises(PermissionError):
        winreg.CreateKeyEx(winreg.HKEY_CURRENT_USER, r"Software\CinderTestGuard", 0, winreg.KEY_SET_VALUE)
    with pytest.raises(PermissionError):
        subprocess.run([sys.executable, "-c", ""], env=dict(os.environ, CINDER_LNK=OUTSIDE + ".lnk"))


def pytest_in(folder, test):
    """Runs a test file with this repo's conftest.py in a pytest of its own."""
    for name in ("conftest.py", "pytest.ini"):
        shutil.copyfile(os.path.join(testguard.REPO, name), folder / name)
    (folder / "tools").mkdir(exist_ok=True)
    for name in ("testguard.py", "mapneeds.py"):                # what conftest.py imports
        shutil.copyfile(os.path.join(testguard.REPO, "tools", name), folder / "tools" / name)
    return subprocess.run([sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", str(test)], cwd=folder,
                          capture_output=True, text=True)


def test_pytest_started_by_hand_may_keep_its_cache(tmp_path):
    """Without -p no:cacheprovider, in a folder that has no cache yet. In a checkout the cache is outside the tests' folder."""
    test = tmp_path / "test_one.py"
    test.write_text("def test_it():\n    pass\n")
    pytest_in(tmp_path, test)        # (copies what a checkout has)
    env = {k: v for k, v in os.environ.items() if k != "CINDER_TEST_DIR"}        # so it makes a folder of its own
    for extra in ([], ["--lf"], ["-p", "no:cacheprovider"]):
        r = subprocess.run([sys.executable, "-m", "pytest", "-q", *extra, str(test)], cwd=tmp_path, env=env, capture_output=True, text=True)
        assert r.returncode == 0 and "1 passed" in r.stdout and "PytestCacheWarning" not in r.stdout, r.stdout + r.stderr
        assert (tmp_path / ".pytest_cache").is_dir() and not list(tmp_path.glob("pytest-cache-files-*"))
    # the control: the same run may not write anywhere else in that checkout
    test.write_text(f"def test_it():\n    open({str(tmp_path / 'other.txt')!r}, 'w')\n")
    r = subprocess.run([sys.executable, "-m", "pytest", "-q", str(test)], cwd=tmp_path, env=env, capture_output=True, text=True)
    assert r.returncode == 1 and "reached outside its own folder" in r.stdout and not (tmp_path / "other.txt").exists(), r.stdout + r.stderr


def test_a_refusal_the_code_swallows_still_fails_the_test(tmp_path):
    """The case that started this: the launcher catches the error and goes on."""
    test = tmp_path / "test_swallows.py"
    test.write_text(f"def test_it():\n    try:\n        open({OUTSIDE!r}, 'w')\n    except OSError:\n        pass\n")
    r = pytest_in(tmp_path, test)
    assert r.returncode == 1 and "reached outside its own folder" in r.stdout, r.stdout + r.stderr
    assert not os.path.lexists(OUTSIDE)


@pytest.mark.parametrize("tests", ["def test_it():\n    pass\n", ""], ids=["one passes", "none"])
def test_a_refusal_while_a_test_file_is_imported_fails_the_run(tmp_path, tests):
    """No test is running then, and the error is caught."""
    test = tmp_path / "test_imports.py"
    test.write_text(f"try:\n    open({OUTSIDE!r}, 'w')\nexcept OSError:\n    pass\n\n\n" + tests)
    r = pytest_in(tmp_path, test)
    assert r.returncode == 1 and "but not in a test" in r.stdout and OUTSIDE in r.stdout, r.stdout + r.stderr
    assert ("1 passed" in r.stdout) == bool(tests) and not os.path.lexists(OUTSIDE)
    test.write_text("def test_it():\n    pass\n")          # and without it the same run is fine
    r = pytest_in(tmp_path, test)
    assert r.returncode == 0 and "but not in a test" not in r.stdout, r.stdout + r.stderr


def test_no_bytecode_is_written_here_or_by_a_python_started_from_here(tmp_path):
    (tmp_path / "some_module.py").write_text("x = 1\n")
    assert sys.dont_write_bytecode
    r = subprocess.run([sys.executable, "-c", "import some_module, sys; print(sys.dont_write_bytecode)"], cwd=tmp_path,
                       capture_output=True, text=True)
    assert r.stdout.strip() == "True" and os.listdir(tmp_path) == ["some_module.py"], r.stdout + r.stderr


def test_a_file_run_by_itself_fails_too():
    code = f"import testguard\ntestguard.start_alone()\ntry:\n    open({OUTSIDE!r}, 'w')\nexcept OSError:\n    print('went on')\n"
    r = subprocess.run([sys.executable, "-c", code], cwd=os.path.dirname(testguard.__file__), capture_output=True, text=True)
    assert r.returncode == 1 and "went on" in r.stdout and "refused, outside" in r.stderr, r.stdout + r.stderr
    assert os.path.isdir(testguard.ROOT)        # it shared this run's folder, and left it alone


@pytest.mark.parametrize("times, stays", [(3, False), (1000, True)])
def test_its_folder_goes_although_a_file_in_it_is_held_for_a_moment(times, stays):
    """Windows can hold a program's file for a moment after that has ended. Held for good, the folder stays and that is said once."""
    code = ("import os, shutil, testguard as t; t.start(); real, left = shutil.rmtree, [%d]; print(t.ROOT, flush=True)\n"
            "def held(path, **k):\n    left[0] -= 1\n    if left[0] >= 0: raise PermissionError(13, 'held')\n    real(path, **k)\n"
            "shutil.rmtree, t.time.sleep = held, lambda s: None") % times
    env = {k: v for k, v in os.environ.items() if k != "CINDER_TEST_DIR"}       # (else it would share this run's)
    r = subprocess.run([sys.executable, "-c", code], cwd=os.path.dirname(testguard.__file__), env=env, capture_output=True, text=True)
    root = r.stdout.strip()
    assert r.returncode == 0 and os.path.basename(root).startswith(testguard.PREFIX) and testguard._inside(root)
    assert os.path.isdir(root) == stays and r.stderr.count("could not delete the tests' folder") == stays
