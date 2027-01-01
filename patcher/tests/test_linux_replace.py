"""What an install or update may replace on Linux: a file of the user's in one of Cinder's folders is kept, and
so is a folder of the user's that has a name the installer would use. Every folder here is made up, in a
temporary folder of the test's own. Run with `python -m pytest patcher/tests` or
`python patcher/tests/test_linux_replace.py`."""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import harmless  # noqa: E402
harmless.linux_code_only()     # before anything else of this file
import contextlib, io, json, os, shutil, subprocess, sys, tempfile, time, unittest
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
        assert not code and sorted(os.listdir(root)) == [linux.MARKER, "app.kept", "app.kept-2"] and "app.kept" in said, said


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
        with mock.patch.object(linux.buildinfo, "open", lambda *a, **k: io.BytesIO(os.fsencode(line)), create=True):
            assert linux.mounted_in(d) and not linux.mounted_in(os.path.join(home, "with")) and linux.mounted_in(home)


def test_mounts_are_seen_in_any_locale():
    """The kernel's list has bytes. A Latin-1 locale makes other bytes of a path than UTF-8 does."""
    if not sys.platform.startswith("linux"):
        raise unittest.SkipTest("/proc")
    for encoding in ("latin-1", "utf-8"):
        d = "/nowhere/m\u00fcsic"
        line = b"36 35 98:0 / " + (d + "/usb").encode(encoding) + b" rw - ext4 /dev/x rw\n"
        with mock.patch.object(linux.buildinfo, "open", lambda *a, **k: io.BytesIO(line), create=True), \
                mock.patch.object(linux.os.path, "realpath", lambda p: p), mock.patch.object(linux.os.path, "ismount", lambda p: False), \
                mock.patch.object(linux.os, "fsencode", lambda p: p.encode(encoding)):
            assert linux.mounted_in(d) and not linux.mounted_in(d + "x"), encoding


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


def test_a_purge_needs_a_proof():
    """CINDER_DATA_DIR on another program's folder. Its install.sh is not run either."""
    with made_up_home() as home:
        root = os.path.join(home, "other program")
        for n in ("settings.json", "settings.json.bak", "install.sh", "paused", "update.json", "themes/a.css", "userplugins/b/index.js",
                  "updates/1.2.3/notes.txt", "runtime/song.mp3", "venv/pyvenv.cfg", "venv/lib/python3.12/site-packages/numpy/x",
                  "venv/lib/python3.12/site-packages/capstone/x"):
            write(os.path.join(root, *n.split("/")))
        os.makedirs(os.path.join(root, "backup", "bin"))
        before = tree(root)
        with mock.patch.object(linux.os, "execvpe", side_effect=AssertionError("started their install.sh")):
            for purge in (False, True):
                code, said = uninstall(root, purge)
                assert tree(root) == before and "nothing in it was deleted" in said and code == 1, (purge, code, said)
            subprocess.run(["sh", "-c", next(x for x in said.splitlines() if x.startswith("touch -- "))], check=True, timeout=30)   # (it is the user's word now)
            os.environ["CINDER_INSTALLER"] = "1"                                                # (else install.sh does the work)
            code, said = uninstall(root, purge=True)
        assert not code and sorted(os.listdir(root)) == [linux.MARKER, "install.sh", "runtime", "settings.json.bak"], (said, os.listdir(root))


def test_what_proves_a_folder():
    """linux.py and install.sh agree, or one of them would delete what the other leaves."""
    good = {"phoenix": "/px", "python": "/py", "cli": "ROOT/app/patcher/linux.py", "runtime": "ROOT/app/libcinder.so"}
    dev = {**good, "dev": True, "cli": "/src/patcher/linux.py", "runtime": "/src/runtime/out/libcinder.so"}

    def rec(**k):
        return "linux.json=" + json.dumps({n: v for n, v in {**good, **k}.items() if v is not None}, indent=2)
    ours = ([], ["backup/bin/"], [linux.MARKER], [rec(), "themes/a"], [rec(**dev)], [rec(**dev, folder="ROOT")],
            ["app/libcinder.so", "app/VERSION"], ["app/libcinder.so", "app/patcher/"], ["app.prev/patcher/keep.py", "x"], ["app.new/" + linux.MODULE_LIST],
            ["runtime/vp-symbols.json", "x"], ["installer-undo", "x"], ["install.conf=discord_build=1", "x"], ["linux.json.ab12cd3_.tmp", "x"],
            *([f"updates/{v}/bundle/patcher/linux.py", "x"] for v in ("1.2.3", "1.2.3-rc.1", "10.0.0+build.7", ".new-1.2.3", "1.2.3.old")))
    theirs = (["settings.json"], ["themes/a"], ["app/VERSION"], ["app/patcher/x.py"], ["install.sh", "install.conf=version=1"],
              ["updates/1.2.3/x"], ["updates/1.2.3/staged.json={}"], ["updates/1.2.3/bundle/libcinder.so"], ["updates/bundle/patcher/linux.py"],
              ["updates->real/updates"], ["updates/1.2.3->real/updates/1.2.3"], ["my updates->real/updates"],                # (a real release, through a link)
              *([f"updates/{v}/bundle/patcher/linux.py"] for v in ("my copy", "1.2.3 copy", "1.2", "v1.2.3", "1.2.3\nx", "x\n1.2.3", "1.2.\u0663", ".old", "1.2.3-")),
              ['update.json={"schema": 1, "state": "idle", "mode": "auto", "current": "1.0.0", "checked_at": 1}'],   # (not the default folder)
              ["runtime/x"], ["linux.json/x"], ["paused"], ["link@x"], [linux.MARKER + "@x"],
              ["app/libcinder.so", "x"], ["runtime/libcinder.so"], ["linux.json.my copy.tmp"],
              ["linux.json"], ["linux.json={}"], ["linux.json=[1]"], ['linux.json={"wm": "sway"}'], ["linux.json=" + "[" * 100000],
              *([rec(**{k: v})] for k in good for v in (None, "", 1, ["x"])),
              [rec(cli="/elsewhere/app/patcher/linux.py")], [rec(cli="ROOT/patcher/linux.py")], [rec(dev=1, cli="/src/patcher/linux.py")],
              [rec(**dev, folder="/elsewhere")], [rec(**dev, folder=1)], [rec(**{**dev, "cli": "/src/x.py"})])
    for names, want in [(n, True) for n in ours] + [(n, False) for n in theirs]:
        with made_up_home() as home:
            root = os.path.join(home, "my data")
            os.mkdir(root)
            write(os.path.join(home, "real", "updates", "1.2.3", "bundle", "patcher", "linux.py"))
            for n in names:
                name, eq, text = n.replace("ROOT", root).partition("=")
                if "->" in name:
                    name, to = name.split("->")
                    os.makedirs(os.path.dirname(os.path.join(root, name)), exist_ok=True)
                    os.symlink(os.path.join(home, to), os.path.join(root, name))
                    assert os.path.isdir(os.path.join(root, name))
                elif "@" in name:
                    os.symlink("nowhere", os.path.join(root, name.split("@")[0]))
                elif name.endswith("/"):
                    os.makedirs(os.path.join(root, name))
                else:
                    write(os.path.join(root, *name.split("/")), text if eq else "mine")
            assert linux.is_cinders(root) == want, names
            r = sh(home, 'cinders_folder "$1" && echo yes; :', root)
            assert (r.stdout == "yes\n") == want and not r.stderr, (names, r)


def test_a_missing_tool_makes_no_folder_look_empty():
    with made_up_home() as home:
        root, tools = os.path.join(home, "my data"), os.path.join(home, "tools")
        write(os.path.join(root, "notes.txt"))
        os.makedirs(tools)
        for tools_there in ((), ("find",), ("head",), ("find", "head")):
            for n in os.listdir(tools):
                os.remove(os.path.join(tools, n))
            for n in tools_there:
                os.symlink(shutil.which(n) or n, os.path.join(tools, n))
            r = sh(home, 'PATH=$2; cinders_folder "$1" && echo yes || echo no', root, tools)
            assert r.stdout == "no\n", (tools_there, r)


def test_a_folder_with_only_empty_folders_gets_no_marker():
    with made_up_home() as home:
        root = os.path.join(home, "my data")
        os.makedirs(os.path.join(root, "projects"))
        assert uninstall(root, False)[0] == 0
        assert os.listdir(root) == ["projects"]


def test_the_shell_reads_the_folder_a_launcher_is_for():
    with made_up_home() as home:
        for name in ("plain", "with space", "it's", "'", "a$(x)`y`\"z\\"):
            root, path = os.path.join(home, name), os.path.join(home, ".local", "bin", "cinder")
            write(os.path.join(root, "x"))
            linux.write_launcher({"python": "p", "cli": "c", "phoenix": "x", "runtime": "r", "launcher": path}, root)
            assert linux.launcher_value(path, "data") == root and linux.proof(root) and not linux.proof(home)
            r = sh(home, 'launcher_value "$1" data; cinders_proof "$2" && echo; cinders_proof "$HOME" || echo no', path, root)
            assert r.stdout == root + "\nno\n" and not r.stderr, r


def test_a_record_with_another_name_is_the_users():
    with made_up_home() as home:
        root = os.path.join(home, "data")
        install(home, root)
        for n in ("linux.json.my copy.tmp", "linux.json.ABCDEFGH.tmp", "linux.json.abcdefghi.tmp", "linux.json.ab12cd3_.tmp"):
            write(os.path.join(root, n))
        assert not uninstall(root, purge=True)[0]
        assert sorted(os.listdir(root)) == [linux.MARKER, "linux.json.ABCDEFGH.tmp", "linux.json.abcdefghi.tmp", "linux.json.my copy.tmp"]


def test_an_uninstall_that_keeps_nothing_leaves_no_proof():
    with made_up_home() as home:
        root = os.path.join(home, "data")
        install(home, root)
        assert not uninstall(root, purge=False)[0] and os.listdir(root) == []


def test_a_link_called_updates_is_the_users():
    with made_up_home() as home:
        root, away = os.path.join(home, "data"), os.path.join(home, "away")
        kept = write(os.path.join(away, "1.2.3", "notes.txt"))
        install(home, root)
        os.symlink(away, os.path.join(root, "updates"))
        linux.remove_folder(root, "updates", [])                          # as install() does
        assert os.path.islink(os.path.join(root, "updates")) and os.path.isfile(kept)
        assert not uninstall(root, purge=True)[0] and sorted(os.listdir(root)) == [linux.MARKER, "updates"] and os.path.isfile(kept)


def test_no_list_of_mounts_means_leave_it():
    if not sys.platform.startswith("linux"):
        raise unittest.SkipTest("/proc")
    with made_up_home() as home:
        d = os.path.join(home, "x")
        write(os.path.join(d, "a"))
        with mock.patch.object(linux.buildinfo, "open", mock.Mock(side_effect=PermissionError(13, "no")), create=True):
            assert linux.mounted_in(d)
        r = sh(home, 'deletable "$1" && echo yes; awk() { return 2; }; deletable "$1" || echo no; unset -f awk\nmkdir "$2"; deletable "$2" || echo no',
               d, os.path.join(home, "line\nbreak"))
        assert r.stdout == "yes\nno\nno\n", r


def test_a_command_to_paste_runs_nothing_else():
    with made_up_home() as home:
        for path in (os.path.join(home, "a $(touch RUN) `touch RUN` \"b\" 'c' \\", "install.sh"), "/x/$(touch RUN)'s"):
            printed = sh(home, 'tilde_cmd "$1"', path).stdout
            r = subprocess.run(["sh", "-c", "printf %s " + printed], capture_output=True, text=True, timeout=30, cwd=home, env={**os.environ, "HOME": home})
            assert r.stdout == path and not os.path.exists(os.path.join(home, "RUN")), (printed, r)


DISCORD = {"bin/discord-phoenix": "\x7fELF", "bin/a b.pak": "1", "lib/x/y.so": "2", "discord-packaging.json": "{}"}


def downloaded(home, app, listed):
    """Discord's app as install.sh leaves it: its files, with listed also the list of them, and last the marker. The marker is
    clearly later than the files, and what comes next clearly later than the marker: a newer kernel stamps one file to the
    nanosecond and the next one with the last tick of its clock, so two that follow at once can have their times the wrong way
    round."""
    for name, text in DISCORD.items():
        write(os.path.join(app, *name.split("/")), text)
    if listed:
        r = sh(home, 'phoenix_list "$1" "$work/list" && save_phoenix_list "$1" "$work/list"', app)
        assert r.returncode == 0, r
    time.sleep(0.05)
    write(os.path.join(app, ".cinder-phoenix"), "old\npinned\n")
    time.sleep(0.05)


def add_mine(home, app, what):
    """Something of the user's in the app. What has to be left of the folder's tree when Cinder's files are gone."""
    if what == "file":
        write(os.path.join(app, "notes"))
        return {"notes": "mine"}
    if what == "beside":
        write(os.path.join(app, "bin", "notes"))
        return {"bin": None, "bin/notes": "mine"}
    if what == "moved in":     # (the files in it keep their old times)
        os.rename(os.path.join(home, "photos"), os.path.join(app, "lib", "photos"))
        return {"lib": None, "lib/photos": None, "lib/photos/1.jpg": "mine"}
    if what == "empty folder":
        os.mkdir(os.path.join(app, "later"))
        return {"later": None}
    if what == "link":
        os.symlink(os.path.join(home, "work"), os.path.join(app, "saves"))
        return {"saves": None}
    write(os.path.join(app, "bin", "a b.pak"), "changed")
    return {"bin": None, "bin/a b.pak": "changed"}


MINE = ("file", "beside", "moved in", "empty folder", "link", "changed")


def test_the_users_files_in_the_downloaded_discord_stay_at_the_uninstall():
    for listed in (False, True):
        for what in ("nothing", *MINE):
            with made_up_home() as home:
                app = os.path.join(home, "opt", "phx")
                write(os.path.join(home, "photos", "1.jpg"))
                downloaded(home, app, listed)
                whole = {**tree(app)}
                mine = add_mine(home, app, what) if what != "nothing" else None
                whole = {**whole, **(mine or {})}
                r = sh(home, 'remove_owned_phoenix "$1"; rc=$?; kept_note; exit $rc', app)
                if mine is None:
                    assert r.returncode == 0 and not os.path.exists(app) and "kept ~" not in r.stderr, (listed, what, r)
                    continue
                if not listed:      # nobody knows what the download was: all of it stays
                    mine = {k: v for k, v in whole.items() if not k.startswith(".cinder-phoenix")}
                assert os.path.isdir(app) and tree(app) == mine and r.returncode == 0, (listed, what, tree(app), r)
                assert f"kept ~/opt/phx: {'Cinder did not put this there' if listed else 'something in it was added'}" in r.stderr, (listed, what, r)
                assert "move or delete it yourself" in r.stderr and ("so the whole Discord app stays" in r.stderr) == (not listed), (listed, what, r)
                assert os.path.isdir(os.path.join(home, "work"))


def test_a_download_with_a_wrong_clock_stays():
    """No list, and a marker from the future: nothing in the folder can look newer than it."""
    with made_up_home() as home:
        app = os.path.join(home, "opt", "phx")
        downloaded(home, app, listed=False)
        write(os.path.join(app, "notes"))
        later = time.time() + 86400
        os.utime(os.path.join(app, ".cinder-phoenix"), (later, later))
        r = sh(home, 'remove_owned_phoenix "$1"', app)
        assert r.returncode == 0 and {k: v for k, v in tree(app).items() if v is not None} == {**DISCORD, "notes": "mine"}, r


def test_removing_the_downloaded_discord_can_be_tried_again():
    """The first try fails in the middle. The second one still knows what was Cinder's."""
    for listed in (True, False):
        for what in ("nothing", "beside") if listed else ("nothing",):
            with made_up_home() as home:
                app = os.path.join(home, "opt", "phx")
                downloaded(home, app, listed)
                mine = add_mine(home, app, what) if what != "nothing" else None
                fails = """find() { case "$*" in *"-exec rm"*) command rm -f "$1/discord-packaging.json"; return 1 ;; esac; command find "$@"; }
rm() { case "$*" in *y.so) return 1 ;; esac; command rm "$@"; }
"""
                r = sh(home, fails + 'remove_owned_phoenix "$1"', app)
                assert r.returncode != 0 and os.path.isfile(os.path.join(app, ".cinder-phoenix")), (listed, what, r)
                r = sh(home, 'remove_owned_phoenix "$1"', app)
                assert r.returncode == 0 and (tree(app) == mine if mine else not os.path.exists(app)), (listed, what, r)


def test_the_downloaded_discord_goes_only_when_nothing_is_mounted_in_it():
    with made_up_home() as home:
        app, venv = os.path.join(home, "opt", "phx"), os.path.join(home, "data", "venv.cinder-removing")
        write(os.path.join(app, "usb", "photo.jpg"))
        write(os.path.join(app, ".cinder-phoenix"), "1\nstable\n")
        write(os.path.join(venv, "usb", "photo.jpg"))
        before = tree(home)
        mounted = 'mounted_in() { case $1 in */phx | */venv.cinder-removing) return 0 ;; *) return 1 ;; esac; }\n'
        r = sh(home, mounted + 'remove_owned_phoenix "$1"', app)
        assert r.returncode != 0 and "--keep-phoenix" in r.stdout, r
        r = sh(home, mounted + 'state_dir=$1 bindir=$HOME/none data_home=$HOME/none purge=; undo_extras() { :; }; linux_uninstall', os.path.dirname(venv))
        assert r.returncode != 0 and "left " in r.stdout, r
        assert {k: v for k, v in tree(home).items() if k in before} == before
        os.symlink(app, os.path.join(home, "link"))
        r = sh(home, 'remove_owned_phoenix "$1"', os.path.join(home, "link"))
        assert r.returncode == 0 and "is a link" in r.stdout and os.path.isdir(os.path.join(app, "usb")), r
        r = sh(home, 'remove_owned_phoenix "$1"', app)
        assert r.returncode == 0 and not os.path.exists(app), r


def test_what_is_left_of_a_discord_in_cinders_folder_is_never_purged():
    """There a later --purge deletes themes and userplugins whole. Anywhere else the folder gets nothing of Cinder's."""
    for inside in (True, False):
        with made_up_home() as home:
            data = os.path.join(home, "data")
            app = os.path.join(data if inside else home, "userplugins", "phx")
            write(os.path.join(data, "settings.json"), "{}")
            downloaded(home, app, True)
            write(os.path.join(app, "notes"))
            r = sh(home, 'state_dir=$2; remove_owned_phoenix "$1"; holds_discord "$1" && echo held', app, data)
            left = tree(app)
            assert left.pop("notes") == "mine" and set(left) == ({".cinder-keep"} if inside else set()), (inside, left, r)
            assert ("held" in r.stdout) == inside, (inside, r)
            assert bool(linux.marked_discords(os.path.dirname(app))) == inside


SWAP = '''phx_owned= prev_owned= pick_version=new pick_channel= dir_arg=$1 owned_default=$1
unpack_phoenix() { mkdir -p "$2/bin" && printf '\\177ELF' >"$2/bin/discord-phoenix"; }
install_phoenix pkg'''


def test_an_update_keeps_the_users_files_in_the_downloaded_discord():
    """Beside the new app, under a name that shows. Never in place of what an earlier update kept there."""
    for listed in (False, True):
        for what in ("nothing", *MINE):
            with made_up_home() as home:
                app = os.path.join(home, "opt", "phx")
                write(os.path.join(home, "photos", "1.jpg"))
                write(os.path.join(home, "opt", "phx.kept", "earlier"))
                downloaded(home, app, listed)
                before = tree(app)
                mine = add_mine(home, app, what) if what != "nothing" else None
                if mine and not listed:
                    mine = {k: v for k, v in {**before, **mine}.items() if not k.startswith(".cinder-phoenix")}
                r = sh(home, SWAP + "; rc=$?; kept_note; exit $rc", app)
                assert r.returncode == 0 and tree(app)[".cinder-phoenix"] == "new\npinned\n", (listed, what, r)
                assert "notes" not in tree(app) and tree(os.path.join(home, "opt", "phx.kept")) == {"earlier": "mine"}, (listed, what)
                assert sorted(os.listdir(os.path.join(home, "opt"))) == ["phx", "phx.kept"] + ["phx.kept-2"] * bool(mine), (listed, what, r)
                assert not mine or tree(os.path.join(home, "opt", "phx.kept-2")) == mine and "kept ~/opt/phx.kept-2: " in r.stderr, (listed, what, r)
                # the new app has its list
                write(os.path.join(app, "bin", "notes"))
                r = sh(home, 'remove_owned_phoenix "$1"', app)
                assert r.returncode == 0 and tree(app) == {"bin": None, "bin/notes": "mine"}, (listed, what, r)


def test_install_sh_leaves_an_old_folder_of_the_users_alone():
    """--dir ~/Discord with a ~/Discord.old of the user's beside it, also a copy of the app with Cinder's marker."""
    for name in ("save.dat", ".cinder-phoenix"):
        with made_up_home() as home:
            target = os.path.join(home, "opt", "Discord")
            write(os.path.join(target, ".cinder-phoenix"), "old\npinned\n")
            write(os.path.join(target + ".old", name))
            r = sh(home, "phx_owned= prev_owned= dir_arg=$1; phoenix_leftovers\n" + SWAP, target)
            assert r.returncode == 0, r
            assert tree(target)[".cinder-phoenix"] == "new\npinned\n" and tree(target + ".old") == {name: "mine"}
            assert sorted(os.listdir(os.path.dirname(target))) == ["Discord", "Discord.old"]


def test_install_sh_updates_only_the_app_it_put_there():
    """A copy of the downloaded app has its marker too. With --phoenix, or found by the search, it is used and stays as it is:
    a newer build goes to Cinder's own folder. In a place Cinder knows (--dir, the record, the default once it is
    chosen) it is Cinder's."""
    find = """state_dir=$HOME/none prev_phoenix= owned_default=$HOME/.local/opt/cinder-phoenix dir_arg=$2 prev_owned=$3 phoenix_arg=$4 pick_version=new pick_channel=
unset CINDER_PHOENIX
unpack_phoenix() { mkdir -p "$2/bin" && printf '\\177ELF' >"$2/bin/discord-phoenix"; }
find_phoenix; echo "found=$phx copy=$phx_copy owned=$phx_owned."; phoenix_leftovers; install_phoenix pkg"""
    for place, how, ours in (("Discord-good", "--phoenix", False), ("Discord-good", "search", False), (".local/opt/cinder-phoenix.old", "search", False),
                             ("Discord-good", "--dir", True), ("Discord-good", "record", True), (".local/opt/cinder-phoenix", "--phoenix", True)):
        with made_up_home() as home:
            app = os.path.join(home, *place.split("/"))
            for name, text in ((".cinder-phoenix", "old\npinned\n"), ("bin/discord-phoenix", "\x7fELF"), ("discord-packaging.json", "{}"), ("notes", "mine")):
                write(os.path.join(app, *name.split("/")), text)
            before = tree(app)
            r = sh(home, find, "", *(app if how == x else "" for x in ("--dir", "record", "--phoenix")))
            assert r.returncode == 0 and f"found={app}/bin/discord-phoenix copy={'' if ours else app} owned={app if ours else ''}." in r.stdout, (place, how, r)
            new = app if ours else os.path.join(home, ".local", "opt", "cinder-phoenix")
            assert tree(new)[".cinder-phoenix"] == "new\npinned\n", (place, how)
            assert ours or tree(app) == before, (place, how)


def test_install_sh_killed_at_any_point_knows_the_discord_it_put_there():
    """Right before or after any rename, also with an app of Cinder's there that no record names. As soon as this run has changed
    anything, an uninstall finds Discord in the record, and the folder's mark."""
    killed = {"before": '[ $n != $at ] || { kill -9 $$; exit; }; command mv "$@"', "after": 'command mv "$@"; [ $n != $at ] || { kill -9 $$; exit; }'}
    for when, move, update in [(w, m, u) for w, m in killed.items() for u in (False, True)]:
        seen = []
        while not seen or seen[-1][0]:
            with made_up_home() as home:
                target, data = os.path.join(home, "opt", "Discord"), os.path.join(home, "data")
                if update:
                    write(os.path.join(target, ".cinder-phoenix"), "old\npinned\n")
                r = sh(home, f"""at={len(seen) + 1} n=0 state_dir=$HOME/data conf=$HOME/data/install.conf
mv() {{ n=$(($(cat "$HOME/n" 2>/dev/null) + 1)); echo $n >"$HOME/n"; {move}; }}
{SWAP}""", target)
                there = tree(target).get(".cinder-phoenix", "") == "new\npinned\n"
                seen.append((r.returncode, there))
                if there or update and not os.path.exists(target):
                    assert tree(data) == {"install.conf": f"phoenix_owned={target}\n", ".cinder-folder": ""}, (when, seen, r)
        assert len(seen) > 2 + update and seen[-1] == (0, True) and (when == "before" or (-9, True) in seen), (when, seen)


def test_install_sh_that_can_not_put_the_new_app_in_names_none():
    for which, said in (("2", "could not move the new app"), ("1", "aside to put the new app in its place")):
        with made_up_home() as home:
            target = os.path.join(home, "opt", "Discord")
            if which == "1":
                write(os.path.join(target, ".cinder-phoenix"), "old\npinned\n")
            r = sh(home, f"""state_dir=$HOME/data conf=$HOME/data/install.conf
mv() {{ [ "${which}" != "$target" ] && command mv "$@"; }}
{SWAP}""", target)
            assert r.returncode and said in r.stdout and tree(os.path.join(home, "data"))["install.conf"] == "phoenix_owned=\n", r
            assert which == "2" or tree(target) == {".cinder-phoenix": "old\npinned\n"}, r


def test_install_sh_stopped_while_unpacking_leaves_the_users_copy():
    """Ctrl-C while a new app is unpacked, with the app itself gone and a copy of it at <folder>.old."""
    for finished in (False, True):   # (finished: an older installer, killed between its two renames)
        with made_up_home() as home:
            target = os.path.join(home, "opt", "Discord")
            for name in (".cinder-phoenix", "notes"):
                write(os.path.join(target + ".old", name))
            write(os.path.join(home, "opt", ".Discord.cinder-new", ".cinder-phoenix" if finished else "half"))
            r = sh(home, "phx_owned= prev_owned= owned_default= dir_arg=$1; phoenix_leftovers", target)
            assert r.returncode == 0 and os.listdir(os.path.join(home, "opt")) == ["Discord" if finished else "Discord.old"], r
            assert tree(target if finished else target + ".old") == {".cinder-phoenix": "mine", "notes": "mine"}


def test_install_sh_replaces_its_own_old_folder():
    """The hidden name is the installer's. Something without its marker stays there all the same."""
    for name, ours in ((".cinder-phoenix", True), ("save.dat", False)):
        with made_up_home() as home:
            target = os.path.join(home, "Discord")
            aside = os.path.join(home, ".Discord.cinder-old")
            write(os.path.join(target, ".cinder-phoenix"), "old\npinned\n")
            write(os.path.join(aside, name))
            r = sh(home, SWAP, target)
            assert (r.returncode == 0) == ours and ("not touching it" in r.stdout) != ours, r
            assert tree(target)[".cinder-phoenix"] == ("new" if ours else "old") + "\npinned\n" and os.path.exists(aside) != ours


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
