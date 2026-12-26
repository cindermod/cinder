"""Where Cinder's data folder and menu entries are when a later command runs in another terminal than the install did, with
other variables set. install.sh and linux.py have to agree. In a temp home.

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_linux_data_folder.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import harmless  # noqa: E402
harmless.linux_code_only()     # before anything else of this file
import contextlib, io, os, shutil, subprocess, sys, types, unittest

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import linux  # noqa: E402
import test_linux_install as base  # noqa: E402  (its made-up home, install and installer)

INSTALL_SH = os.path.join(os.path.dirname(PATCHER), "install", "install.sh")


@contextlib.contextmanager
def home():
    if not sys.platform.startswith("linux") or os.geteuid() == 0:
        raise unittest.SkipTest("for a user on Linux")
    with base.temp_home() as h:
        os.rmdir(h.root)
        del os.environ["CINDER_DATA_DIR"]
        yield h


def install(h, folder, desktop_id="none", xdg=None):
    """An install in a terminal where CINDER_DATA_DIR (and XDG_DATA_HOME) were set. The next one has neither."""
    h.root = os.environ["CINDER_DATA_DIR"] = folder
    if xdg:
        os.environ["XDG_DATA_HOME"] = xdg
    os.makedirs(folder, mode=0o700, exist_ok=True)
    err = io.StringIO()
    with contextlib.redirect_stderr(err):
        base.fake_install(h, checkout=False, desktop_id=desktop_id)
    h.said = err.getvalue()
    del os.environ["CINDER_DATA_DIR"]
    os.environ.pop("XDG_DATA_HOME", None)
    return h.root


def shell(h, line, **env):
    """detect_system of install.sh, then this line."""
    with open(INSTALL_SH, encoding="utf-8") as f:
        lib = "".join(f.read().splitlines(True)[:-1])
    r = subprocess.run(["sh", "-s"], input=f"{lib}\naction=${{ACTION:-install}} dry_run= work=$HOME log=$HOME/log\nui_setup\ndetect_system\n{line}\n",
                       env={"HOME": h.home, "PATH": os.environ["PATH"], **env}, capture_output=True, text=True, timeout=60)
    assert r.returncode == 0, r
    return r.stdout.splitlines()


def test_a_later_command_finds_the_folder_that_the_install_used():
    for where in ("usual", "gone", "empty", "usual has one too"):
        with home() as h:
            usual, custom = os.path.join(h.home, ".local", "share", "cinder"), os.path.join(h.home, "it's a disk", "cinder")
            install(h, custom)
            want = usual
            if where == "usual":
                want = custom
                os.makedirs(usual)       # (a leftover without an install in it changes nothing)
            elif where == "gone":
                shutil.rmtree(custom)
            elif where == "empty":
                os.remove(os.path.join(custom, "linux.json"))
            else:
                shutil.copytree(custom, usual)
            assert linux.data_dir() == want, where
            assert shell(h, 'printf "%s\n" "$state_dir"') == [want], where
            other = os.path.join(h.home, "chosen")
            assert shell(h, 'printf "%s\n" "$state_dir"', CINDER_DATA_DIR=other) == [other], where


def test_an_uninstall_from_another_terminal_removes_that_install():
    with home() as h:
        custom = install(h, os.path.join(h.home, "disk", "cinder"))
        base.write(os.path.join(custom, "settings.json"), "{}")
        rc, said = base.installer(h, "--uninstall", "--yes")
        assert rc == 0 and "Cinder is uninstalled" in said, said
        assert not os.path.exists(linux.launcher_path()) and not os.path.exists(os.path.join(custom, "app")), said
        assert os.path.isfile(os.path.join(custom, "settings.json"))


def test_an_uninstall_names_the_cinder_that_is_still_there():
    """Two installs in two folders: the command belongs to the second one."""
    for there in (True, False):
        with home() as h:
            first = install(h, os.path.join(h.home, ".local", "share", "cinder"))
            second = install(h, os.path.join(h.home, "disk", "second"))
            if not there:
                shutil.rmtree(os.path.dirname(second))
            rc, said = base.installer(h, "--uninstall", "--yes")
            assert rc == 0 and "Cinder is uninstalled" not in said and "The Cinder in ~/.local/share/cinder is uninstalled" in said, said
            assert not os.path.exists(os.path.join(first, "app")) and os.path.isfile(linux.launcher_path())
            assert ("There is another Cinder in ~/disk/second" if there else "that folder isn't there now") in " ".join(said.split()), said


def test_the_packages_menu_entry_starts_the_cinder_that_is_there():
    script = os.path.join(os.path.dirname(INSTALL_SH), "linux-pkg", "cinder-setup")
    for state, want in (("whole", "started"), ("cut short", "installer"), ("another program", "installer")):
        with home() as h:
            custom = install(h, os.path.join(h.home, "it's a disk", "cinder"))
            if state == "whole":
                base.write(os.path.join(custom, "install.conf"), "version=1\n")
            launcher = linux.launcher_path()
            with open(launcher) as f:
                text = f.read().splitlines(True)
            base.write(launcher, "#!/bin/sh\necho mine\n" if state == "another program" else "".join([text[0], "echo started; exit\n", *text[1:]]), 0o755)
            with open(script, encoding="utf-8") as f:
                setup = base.write(os.path.join(h.home, "setup"), f.read().replace("sh /usr/share/cinder-setup/install.sh", "echo installer"), 0o755)
            r = subprocess.run(["sh", setup], env={"HOME": h.home, "PATH": os.environ["PATH"]}, capture_output=True, text=True, timeout=60)
            assert r.stdout.split()[:1] == [want], (state, r)


def test_the_folder_of_one_app_and_a_relative_one_are_not_used():
    for value, used in (("disk/share", False), ("~/snap/code/220/.local/share", False), ("~/.var/app/org.example.App/data", False),
                        ("~/snapshots", True), ("~/disk/share", True)):
        with home() as h:
            value = os.path.expanduser(value)
            want = value if used else os.path.join(h.home, ".local", "share")
            os.environ["XDG_DATA_HOME"] = value
            assert (linux.data_dir(), linux.apps_dir()) == (os.path.join(want, "cinder"), os.path.join(want, "applications")), value
            assert shell(h, 'printf "%s\n" "$state_dir" "$data_home"', XDG_DATA_HOME=value) == [os.path.join(want, "cinder"), want], value
            assert ("Cinder doesn't use that" in "".join(shell(h, "show_facts", XDG_DATA_HOME=value))) == (not used), value
            chosen = os.path.join(h.home, "snap", "chosen")
            assert shell(h, 'printf "%s\n" "$state_dir"', XDG_DATA_HOME=value, CINDER_DATA_DIR=chosen) == [chosen], value
            install(h, os.path.join(want, "cinder"), xdg=value)
            assert (linux.NOT_USED in h.said) == (not used), value


ENTRIES = ["com.discord.libdiscord.desktop", "com.discord.libdiscord.url-handler.desktop"]


def test_an_uninstall_finds_the_menu_entries_of_another_terminal():
    for how in ("recorded", "from before the record", "linux.json is lost"):
        with home() as h:
            share = os.path.join(h.home, "disk", "share")
            apps, usual = os.path.join(share, "applications"), os.path.join(h.home, ".local", "share", "applications")
            mine = base.write(os.path.join(apps, ENTRIES[0]), "[Desktop Entry]\nName=Mine\n")
            other = base.write(os.path.join(usual, "mine.desktop"), "[Desktop Entry]\nName=Mine\n")
            root = install(h, os.path.join(share, "cinder"), linux.DEFAULT_DESKTOP_ID, xdg=share)
            assert [linux.is_ours(os.path.join(apps, n)) for n in ENTRIES] == [True, True] and os.listdir(usual) == ["mine.desktop"]
            shutil.copy(os.path.join(apps, ENTRIES[1]), usual)   # (as the runtime writes it while Discord runs from the menu)
            base.write(os.path.join(apps, "dev.inimi.Cinder.desktop"), "[Desktop Entry]\nX-Cinder=true\n")
            if how == "from before the record":
                linux.save_conf(root, {k: v for k, v in linux.load_conf(root).items() if k != "applications"})
            elif how == "linux.json is lost":
                base.write(os.path.join(root, "linux.json"), "{")
            rc, said = base.installer(h, "--uninstall", "--yes")
            assert rc == 0 and "Cinder is uninstalled" in said, (how, said)
            assert not os.path.exists(os.path.join(apps, ENTRIES[1])) and os.listdir(usual) == ["mine.desktop"] and os.path.isfile(other), how
            assert not os.path.exists(os.path.join(apps, "dev.inimi.Cinder.desktop")), how
            with open(mine) as f:
                assert "Name=Mine" in f.read(), how


def test_an_install_from_another_terminal_moves_the_menu_entries():
    for recorded in (True, False):      # (False: installed before linux.json said where they are)
        with home() as h:
            share = os.path.join(h.home, "disk", "share")
            apps, usual = os.path.join(share, "applications"), os.path.join(h.home, ".local", "share", "applications")
            mine = base.write(os.path.join(apps, ENTRIES[0]), "[Desktop Entry]\nName=Mine\n")
            root = install(h, os.path.join(share, "cinder"), linux.DEFAULT_DESKTOP_ID, xdg=share)
            if not recorded:
                linux.save_conf(root, {k: v for k, v in linux.load_conf(root).items() if k != "applications"})
            install(h, root, linux.DEFAULT_DESKTOP_ID)
            assert sorted(os.listdir(usual)) == ENTRIES and os.listdir(apps) == ENTRIES[:1], recorded
            assert [os.path.exists(linux.linux_desktop.icon_path(s)) for s in (share, os.path.dirname(usual))] == [False, True]
            with open(mine) as f:
                assert "Name=Mine" in f.read()
            # what writes them again later, from wherever it was started, leaves them where they are
            os.environ["XDG_DATA_HOME"] = share
            linux.write_desktop(root, linux.launcher_path(), linux.load_conf(root))
            assert sorted(os.listdir(usual)) == ENTRIES and os.listdir(apps) == ENTRIES[:1]


def test_an_update_at_a_start_leaves_the_menu_entries_where_they_are():
    """`cinder` typed in a terminal with another XDG_DATA_HOME puts a waiting update in. The desktop doesn't look there."""
    for recorded in (True, False):
        with home() as h:
            share, usual = os.path.join(h.home, "disk", "share"), os.path.join(h.home, ".local", "share", "applications")
            root = install(h, os.path.join(h.home, ".local", "share", "cinder"), linux.DEFAULT_DESKTOP_ID)
            if not recorded:
                linux.save_conf(root, {k: v for k, v in linux.load_conf(root).items() if k != "applications"})
            os.environ["CINDER_SELF_UPDATE"] = "1"
            install(h, root, linux.DEFAULT_DESKTOP_ID, xdg=share)
            assert sorted(os.listdir(usual)) == ENTRIES and not os.path.exists(os.path.join(share, "applications")), recorded
            conf = linux.load_conf(root)
            assert conf["applications"] == usual and conf["icon"] == linux.linux_desktop.icon_path(os.path.dirname(usual))
            assert os.path.exists(conf["icon"]) and not os.path.exists(linux.linux_desktop.icon_path(share))


def test_an_uninstall_after_the_home_folder_got_another_name():
    """linux.json still names the old one. Discord's own entry comes back all the same, and nothing holds the uninstall up."""
    with home() as h:
        usual = os.path.join(h.home, ".local", "share", "applications")
        mine = base.write(os.path.join(usual, ENTRIES[0]), "[Desktop Entry]\nName=Mine\n")
        root = install(h, os.path.join(h.home, ".local", "share", "cinder"), linux.DEFAULT_DESKTOP_ID)
        linux.save_conf(root, {**linux.load_conf(root), "applications": "/dev/null/old/.local/share/applications"})
        rc, said = base.installer(h, "--uninstall", "--yes")
        assert rc == 0 and "Cinder is uninstalled" in said, said
        with open(mine) as f:
            assert "Name=Mine" in f.read() and not os.path.exists(os.path.join(usual, ENTRIES[1]))


def test_an_uninstall_after_an_install_that_was_cut_short():
    """linux.json has the new folder of the menu entries, and they were not moved there yet."""
    with home() as h:
        share = os.path.join(h.home, "disk", "share")
        apps, usual = os.path.join(share, "applications"), os.path.join(h.home, ".local", "share", "applications")
        root = install(h, os.path.join(share, "cinder"), linux.DEFAULT_DESKTOP_ID, xdg=share)
        os.makedirs(usual)
        linux.save_conf(root, {**linux.load_conf(root), "applications": usual})
        rc, said = base.installer(h, "--uninstall", "--yes")
        assert rc == 0 and os.listdir(apps) == [], said


def test_an_uninstall_leaves_the_login_entry_of_another_cinder():
    with home() as h:
        first = install(h, os.path.join(h.home, ".local", "share", "cinder"))
        phoenix = linux.load_conf(first)["phoenix"]
        entry = base.write(os.path.join(h.home, ".config", "autostart", ENTRIES[0]), f"[Desktop Entry]\nExec={phoenix}\n")
        install(h, os.path.join(h.home, "disk", "second"), linux.DEFAULT_DESKTOP_ID)
        for left in (True, False):      # (the second uninstall is the one of the Cinder that the entry opens)
            with open(entry) as f:
                assert ("X-Cinder-Exec=" in f.read()), left
            rc, said = base.installer(h, "--uninstall", "--yes")
            assert rc == 0, said
        with open(entry) as f:
            assert f.read() == f"[Desktop Entry]\nExec={phoenix}\n"


def test_two_installs_keep_their_own_menu_entries():
    """Each with its own XDG_DATA_HOME. What one of them doesn't use any more goes in its own folder only, while the other is there."""
    for there in (True, False):
        for change in ("no links", "alongside"):
            with home() as h:
                share, usual = os.path.join(h.home, "disk", "share"), os.path.join(h.home, ".local", "share", "applications")
                other = install(h, os.path.join(h.home, ".local", "share", "cinder"), linux.DEFAULT_DESKTOP_ID)
                root = install(h, os.path.join(share, "cinder"), linux.DEFAULT_DESKTOP_ID, xdg=share)
                if not there:
                    shutil.rmtree(other)
                before = linux.load_conf(root)
                conf = {**before, "links": False} if change == "no links" else {**before, "desktop_id": "dev.inimi.Cinder"}
                linux.save_conf(root, conf)
                gone = [n for n in linux.desktop_files(before) if n not in linux.desktop_files(conf)]
                assert gone, change
                linux.hand_over(root, conf, gone)
                assert not set(gone) & set(os.listdir(os.path.join(share, "applications"))), (there, change)
                assert sorted(os.listdir(usual)) == (ENTRIES if there else [n for n in ENTRIES if n not in gone]), (there, change)


def test_an_uninstall_with_the_command_takes_the_entries_that_start_it():
    with home() as h:
        share, usual = os.path.join(h.home, "disk", "share"), os.path.join(h.home, ".local", "share", "applications")
        install(h, os.path.join(h.home, ".local", "share", "cinder"), linux.DEFAULT_DESKTOP_ID)
        root = install(h, os.path.join(share, "cinder"), linux.DEFAULT_DESKTOP_ID, xdg=share)
        rc, said = base.installer(h, "--uninstall", "--yes", CINDER_DATA_DIR=root)
        assert rc == 0 and not os.path.exists(os.path.join(root, "app")), said
        assert not os.path.exists(linux.launcher_path()) and os.listdir(usual) == [], said


def test_an_update_in_the_folder_of_one_app_does_not_say_that_it_is_elsewhere():
    """A Cinder that went there before is updated where it is."""
    with home() as h:
        share = os.path.join(h.home, "snap", "code", "220", ".local", "share")
        root = install(h, os.path.join(share, "cinder"))
        assert shell(h, 'show_facts; printf "%s\n" "$state_dir"', XDG_DATA_HOME=share) == [root]
        install(h, root, xdg=share)
        assert linux.NOT_USED not in h.said


def test_root_reads_that_the_install_is_for_root_only():
    with home() as h:
        tools = os.path.join(h.home, "tools")
        for uid, action, told in (("0", "install", True), ("0", "uninstall", False), ("1000", "install", False)):
            base.write(os.path.join(tools, "id"), f"#!/bin/sh\necho {uid}\n", 0o755)
            lines = shell(h, "show_facts", PATH=tools + ":" + os.environ["PATH"], ACTION=action)
            assert ("only root will have this Cinder" in "".join(lines)) == told, (uid, action, lines)


def test_a_path_with_letters_outside_ascii_is_used_as_it_is():
    with home() as h:
        folder = os.path.join(h.home, "J\u00f6rg M\u00fcller", "\u65e5\u672c", "cinder")
        assert linux.not_utf8(folder, h.home) is None
        assert install(h, folder) == linux.data_dir() == folder and linux.launcher_value(linux.launcher_path(), "data") == folder
        assert shell(h, 'printf "%s\n" "$state_dir"') == [folder]


def test_a_path_that_is_not_utf8_is_refused_before_anything_is_made():
    """The launcher and the menu entries are text, and the runtime stays off in such a folder (platform_linux.cpp data_dir)."""
    with home() as h:
        bad = os.path.join(h.home, os.fsdecode(b"j\xf6rg"))
        os.environ["CINDER_DATA_DIR"] = folder = os.path.join(bad, "cinder")
        for option in ("--install", "--status", "--update", "--scan-only"):
            assert "in UTF-8" in base.refused(base.run_main, option), option
        for args in (("--yes",), ("--check-update",)):
            r = subprocess.run(["sh", INSTALL_SH, *args], stdin=subprocess.DEVNULL, capture_output=True, timeout=60,
                               env={"HOME": h.home, "PATH": os.environ["PATH"], "TMPDIR": h.home, "CINDER_DATA_DIR": folder,
                                    "CINDER_ALLOW_LOCAL": "1", "CINDER_BASE_URL": h.home})   # (no release is in there)
            assert r.returncode == 1 and b"in UTF-8" in r.stderr and b"Nothing was changed" in r.stderr, (args, r)
        # The home folder gets the command and the menu entries, so an install needs it too
        os.environ.update(HOME=bad, CINDER_DATA_DIR=os.path.join(h.home, "cinder"))
        assert "in UTF-8" in base.refused(base.run_main, "--install")
        assert not os.path.exists(bad) and not os.path.exists(os.environ["CINDER_DATA_DIR"])
        # An uninstall is never held up by it
        os.environ.update(HOME=h.home, CINDER_DATA_DIR=folder)
        assert base.run_main("--uninstall") == 0
        assert shell(h, "echo goes on", CINDER_DATA_DIR=folder, ACTION="uninstall") == ["goes on"]


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and isinstance(fn, types.FunctionType):
            try:
                fn()
                print("ok", name)
            except unittest.SkipTest as e:
                print("skipped", name, e)
