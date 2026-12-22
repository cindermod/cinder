"""What an install or update may replace on Linux: a file of the user's in one of Cinder's folders is kept, and
so is a folder of the user's that has a name the installer would use. Every folder here is made up, in a
temporary folder of the test's own. Run with `python -m pytest patcher/tests` or
`python patcher/tests/test_linux_replace.py`."""
import os as _os, sys as _sys
_sys.path.insert(0, _os.path.dirname(_os.path.abspath(__file__)))
import harmless  # noqa: E402
harmless.linux_code_only()     # before anything else of this file
import contextlib, io, os, shutil, subprocess, sys, tempfile, unittest
from unittest import mock

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import linux  # noqa: E402

INSTALL_SH = os.path.join(os.path.dirname(PATCHER), "install", "install.sh")


def write(path, text="mine"):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        f.write(text)
    return path


def tree(root):
    """Everything below root with its content: {path: text, or None for a folder}."""
    out = {}
    for d, folders, files in os.walk(root):
        for n in folders:
            out[os.path.relpath(os.path.join(d, n), root).replace(os.sep, "/")] = None
        for n in files:
            with open(os.path.join(d, n), errors="replace") as f:
                out[os.path.relpath(os.path.join(d, n), root).replace(os.sep, "/")] = f.read()
    return out


@contextlib.contextmanager
def made_up_home():
    saved = dict(os.environ)
    with tempfile.TemporaryDirectory(prefix="cinder-replace-") as t:
        home = os.path.join(os.path.realpath(t), "home")
        os.makedirs(home)
        for k in ("XDG_DATA_HOME", "XDG_CONFIG_HOME", "CINDER_DATA_DIR", "CINDER_INSTALLER"):
            os.environ.pop(k, None)
        os.environ["HOME"] = os.environ["USERPROFILE"] = home
        try:
            yield home
        finally:
            os.environ.clear()
            os.environ.update(saved)


def install(home, root):
    """copy_app with made-up programs. What it logged."""
    runtime, scanner = write(os.path.join(home, "src", "libcinder.so"), "ELF"), write(os.path.join(home, "src", "scan"), "ELF")
    os.makedirs(root, exist_ok=True)
    err = io.StringIO()
    with contextlib.redirect_stderr(err):
        linux.copy_app(root, runtime, scanner)
    return err.getvalue()


def uninstall(root, purge):
    err, code = io.StringIO(), None
    with contextlib.redirect_stderr(err):
        try:
            code = linux.uninstall(root, purge=purge, force=True)
        except SystemExit as e:
            code = e.code
    return code, err.getvalue()


def test_an_install_replaces_its_own_app_and_leaves_nothing_behind():
    with made_up_home() as home:
        root = os.path.join(home, "data")
        assert install(home, root) == ""
        write(os.path.join(root, "app", "patcher", "__pycache__", "linux.cpython-312.pyc"))
        assert install(home, root) == ""
        assert os.listdir(root) == ["app"] and "__pycache__" not in os.listdir(os.path.join(root, "app", "patcher"))


def test_a_file_of_the_users_in_app_survives_installs():
    with made_up_home() as home:
        root = os.path.join(home, "data")
        install(home, root)
        write(os.path.join(root, "app", "notes.txt"))
        write(os.path.join(root, "app", "patcher", "tools", "my.py"))
        said = install(home, root)
        assert "app.kept" in said and "isn't Cinder's" in said, said
        assert tree(os.path.join(root, "app.kept")) == {"notes.txt": "mine", "patcher": None, "patcher/tools": None,
                                                       "patcher/tools/my.py": "mine"}
        write(os.path.join(root, "app", "notes.txt"), "newer")
        install(home, root)                                               # the first one isn't written over
        assert tree(os.path.join(root, "app.kept-2")) == {"notes.txt": "newer"}
        assert tree(os.path.join(root, "app.kept"))["notes.txt"] == "mine"
        assert install(home, root) == "" and sorted(os.listdir(root)) == ["app", "app.kept", "app.kept-2"]
        code, said = uninstall(root, purge=True)                          # nor does an uninstall delete them
        assert not code and sorted(os.listdir(root)) == ["app.kept", "app.kept-2"] and "app.kept" in said, said


def test_a_folder_that_never_was_cinders_stops_the_install():
    """VERSION is a name Cinder uses too: alone it proves nothing."""
    for name in ("app", "app.old", "app.new"):
        with made_up_home() as home:
            root = os.path.join(home, "stuff")
            write(os.path.join(root, name, "photo.jpg"))
            write(os.path.join(root, name, "VERSION"), "my own file")
            before = tree(root)
            try:
                install(home, root)
                raise AssertionError(f"went on with {name}")
            except SystemExit as e:
                assert "isn't Cinder's" in str(e.code) and os.path.join(root, name) in str(e.code), e.code
            assert tree(root) == before


def test_the_message_names_the_folder_and_the_command_that_helps():
    """After an uninstall only a file of the user's is left in app, and app.kept is taken already."""
    with made_up_home() as home:
        root = os.path.join(home, "my data")
        install(home, root)
        write(os.path.join(root, "app", "notes.txt"))
        write(os.path.join(root, "app.kept", "older.txt"))
        assert not uninstall(root, purge=False)[0] and os.listdir(os.path.join(root, "app")) == ["notes.txt"]
        try:
            install(home, root)
            raise AssertionError("went on")
        except SystemExit as e:
            command = str(e.code).split("\n")[-1]
        assert command == f"mv -- '{root}/app' '{root}/app.kept-2'", command
        subprocess.run(["sh", "-c", command], check=True, timeout=60)
        assert install(home, root) == "" and tree(os.path.join(root, "app.kept-2")) == {"notes.txt": "mine"}


def test_what_cannot_be_deleted_is_not_called_the_users():
    with made_up_home() as home:
        root = os.path.join(home, "data")
        install(home, root)
        stuck, remove = os.path.join(root, "app.old", "patcher", "keep.py"), os.remove

        def fails(path, *a, **k):
            if path == stuck:
                raise PermissionError(13, "Permission denied", path)
            return remove(path, *a, **k)
        with mock.patch.object(linux.os, "remove", fails):
            said = install(home, root)                                    # the new one is in all the same
        assert "left " in said and "app.kept" not in said and sorted(os.listdir(root)) == ["app", "app.old"], said
        assert os.path.isfile(os.path.join(root, "app", linux.MODULE_LIST))
        assert "app.old" in linux.our_folders(root)
        assert install(home, root) == "" and os.listdir(root) == ["app"]  # and the next install finishes it


def test_an_app_that_is_a_link_is_not_followed():
    with made_up_home() as home:
        root, away = os.path.join(home, "data"), os.path.join(home, "away")
        write(os.path.join(away, "patcher", "linux.py"))
        os.makedirs(root)
        os.symlink(away, os.path.join(root, "app"))
        install(home, root)
        assert tree(away) == {"patcher": None, "patcher/linux.py": "mine"} and not os.path.islink(os.path.join(root, "app"))
        assert os.path.islink(os.path.join(root, "app.kept"))


def test_an_install_cut_short_leaves_nothing():
    """Stopped while it copied: a module no release had yet is known by the list, which is written first."""
    with made_up_home() as home:
        root = os.path.join(home, "data")
        write(os.path.join(root, "app.new", linux.MODULE_LIST), "linux.py\nbrand_new.py\n")
        write(os.path.join(root, "app.new", "patcher", "brand_new.py"))
        assert install(home, root) == "" and os.listdir(root) == ["app"]


def test_mounts_are_read_from_the_kernels_list():
    with made_up_home() as home:
        d = os.path.join(home, "with space")
        os.makedirs(d)
        assert not linux.mounted_in(d) and linux.mounted_in(os.sep)
        line = "36 35 98:0 / " + os.path.join(d, "usb").replace(" ", "\\040") + " rw - ext4 /dev/x rw\n"
        with mock.patch.object(linux, "open", lambda *a, **k: io.StringIO(line), create=True):
            assert linux.mounted_in(d) and not linux.mounted_in(os.path.join(home, "with")) and linux.mounted_in(home)


def test_a_folder_with_another_disk_in_it_is_not_deleted():
    with made_up_home() as home:
        root = os.path.join(home, "data")
        install(home, root)
        usb, plugin = os.path.join(root, "userplugins"), os.path.join(root, "themes", "a.css")
        photo = write(os.path.join(usb, "usb", "photo.jpg"))
        write(plugin)
        with mock.patch.object(linux, "mounted_in", lambda p: p == usb):
            code, said = uninstall(root, purge=True)
        assert code == 1 and "mounted" in said and os.path.isfile(photo) and not os.path.exists(plugin), said
        assert os.path.isfile(os.path.join(root, "app", "patcher", "linux.py"))      # a second try can start


def sh(home, script, *args):
    """Functions of install.sh, sourced without its last line (which starts it), in a made-up home."""
    if os.name != "posix" or not shutil.which("sh"):
        raise unittest.SkipTest("posix: the shell installer")
    lib = os.path.join(home, "install-lib.sh")
    with open(INSTALL_SH, encoding="utf-8") as f:
        write(lib, "".join(f.read().splitlines(True)[:-1]))
    pre = '. "$1"; shift; os=linux dry_run= verbose= home=$HOME work=$HOME/work log=$HOME/work/log c_dim= c_reset=\n'
    os.makedirs(os.path.join(home, "work"), exist_ok=True)
    return subprocess.run(["sh", "-c", pre + script, "sh", lib, *args], capture_output=True, text=True, timeout=60, cwd=home,
                          env={**os.environ, "HOME": home})


SWAP = '''phx_owned= prev_owned= pick_version=new pick_channel= dir_arg=$1 owned_default=$1
unpack_phoenix() { mkdir -p "$2/bin" && printf '\\177ELF' >"$2/bin/discord-phoenix"; }
install_phoenix pkg'''


def test_install_sh_leaves_an_old_folder_of_the_users_alone():
    """--dir ~/Discord with a ~/Discord.old of the user's beside it."""
    with made_up_home() as home:
        target = os.path.join(home, "Discord")
        write(os.path.join(target, ".cinder-phoenix"), "old\npinned\n")
        write(os.path.join(target + ".old", "save.dat"))
        before = tree(home)
        r = sh(home, SWAP, target)
        assert r.returncode != 0 and "not touching it" in r.stdout, r
        after = tree(home)
        assert {k: after.get(k) for k in before} == before, after


def test_install_sh_replaces_its_own_old_folder():
    with made_up_home() as home:
        target = os.path.join(home, "Discord")
        write(os.path.join(target, ".cinder-phoenix"), "old\npinned\n")
        write(os.path.join(target + ".old", ".cinder-phoenix"), "older\npinned\n")
        r = sh(home, SWAP, target)
        assert r.returncode == 0, r
        assert tree(target)[".cinder-phoenix"] == "new\npinned\n" and not os.path.exists(target + ".old")


def test_install_sh_on_macos_leaves_discord_app_old_alone():
    with made_up_home() as home:
        apps = os.path.join(home, "Applications")
        write(os.path.join(apps, "Discord.app", "x"), "cinder's old one")
        write(os.path.join(apps, "Discord.app.old", "x"))
        r = sh(home, '''os=macos pick_version=new pick_channel= owned_default=$1 phx_owned=$1/Discord.app
unpack_phoenix() { mkdir -p "$2/Discord.app" && echo new >"$2/Discord.app/x"; }
install_phoenix pkg''', apps)
        assert r.returncode == 0, r
        assert tree(apps) == {"Discord.app": None, "Discord.app/x": "new\n", "Discord.app.old": None, "Discord.app.old/x": "mine",
                              ".cinder-phoenix": "new\npinned\nDiscord.app\n"}


def test_install_sh_knows_what_may_go():
    with made_up_home() as home:
        good = os.path.join(home, "opt", "phx")
        write(os.path.join(good, "a"))
        os.symlink(good, os.path.join(home, "opt", "link"))
        r = sh(home, 'for d; do deletable "$d" && echo "yes $d"; done; :', good, os.path.join(home, "opt", "link"), home,
               os.path.dirname(home), "/", os.path.join(home, "none"))
        assert r.returncode == 0 and r.stdout == f"yes {good}\n", r
        r = sh(home, 'mounted_in / && echo root; mounted_in "$1" || echo free', os.path.join(home, "opt"))
        assert r.stdout == "root\nfree\n", r


if __name__ == "__main__":
    bad = 0
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print("ok  ", name)
            except unittest.SkipTest as e:
                print("skip", name, e)
            except BaseException as e:      # noqa: BLE001  (SystemExit too)
                bad += 1
                print("FAIL", name, type(e).__name__, str(e)[:900])
    sys.exit(1 if bad else 0)
