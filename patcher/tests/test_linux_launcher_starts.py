"""What the `cinder` launcher does before and after it starts Discord, with a stand-in Phoenix in a temp home.

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_linux_launcher_starts.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import harmless  # noqa: E402
harmless.linux_code_only()     # before anything else of this file
import contextlib, io, os, shutil, subprocess, sys, tempfile, time, types, unittest

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import linux  # noqa: E402
import linux_start  # noqa: E402


def write(path, text, mode=None):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb" if isinstance(text, bytes) else "w") as f:
        f.write(text)
    if mode:
        os.chmod(path, mode)
    return path


@contextlib.contextmanager
def home(data="data", **conf):
    """An installed launcher for a Discord that was scanned already. The stand-in writes its environment into <home>/env."""
    if not sys.platform.startswith("linux"):
        raise unittest.SkipTest("the launcher is for Linux")
    with tempfile.TemporaryDirectory() as t:
        t = os.path.realpath(t)
        root = os.path.join(t, data)
        phoenix = write(os.path.join(t, "discord"), f"#!/bin/sh\nenv >>'{t}/env'\n", 0o755)
        so = write(os.path.join(t, "libcinder.so"), b"\x7fELF")
        write(os.path.join(root, "runtime", "libcinder.so"), b"\x7fELF")
        write(os.path.join(root, "runtime", "vp-symbols.json"), "{}")
        os.chmod(root, 0o700)
        write(os.path.join(root, "runtime", "stamp"), linux.stamp(phoenix, so))
        for name in ("update.json", "discord.json"):       # just written: no check for updates beside this start
            write(os.path.join(root, name), "{}")
        conf = {"launcher": os.path.join(t, "bin", "cinder"), "python": sys.executable, "cli": os.path.join(PATCHER, "linux.py"),
                "phoenix": phoenix, "runtime": so, "desktop_id": "none", **conf}
        env = {"HOME": t, "PATH": os.path.join(t, "tools") + ":/usr/bin:/bin"}
        # (what a notification says goes into <home>/notes)
        write(os.path.join(t, "tools", "notify-send"), f"#!/bin/sh\necho \"$*\" >>'{t}/notes'\n", 0o755)
        yield types.SimpleNamespace(home=t, root=root, conf=conf, launcher=linux.write_launcher(conf, root), env=env)


def start(h, *args, **env):
    for name in ("env", "notes"):
        with contextlib.suppress(OSError):
            os.remove(os.path.join(h.home, name))
    r = subprocess.run([h.launcher, *args], env={**h.env, **env}, cwd=h.home, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60)
    return r.returncode, r.stdout + r.stderr


def said(h, name="env"):
    try:
        with open(os.path.join(h.home, name)) as f:
            return f.read()
    except OSError:
        return ""


def test_discord_does_not_get_the_launchers_own_marks():
    """A restart from inside Discord starts the launcher with Discord's environment. "Already checked" was for one start."""
    with home() as h:
        for plain in (False, True):
            stamp = os.path.join(h.root, "runtime", "stamp")
            if plain:   # a failed scan: Discord without Cinder
                write(os.path.join(h.root, "runtime", "stock"), linux.stamp(h.conf["phoenix"], h.conf["runtime"]) + "\nwhy\n")
            assert os.path.isfile(stamp)
            assert start(h, CINDERLAUNCH_CHECKED="1")[0] == 0
            assert "HOME=" in said(h) and ("LD_PRELOAD=" in said(h)) != plain and "CINDERLAUNCH_" not in said(h), said(h)
        os.chmod(h.root, 0o755)     # a folder that others can open: Discord without Cinder, before anything else
        start(h, CINDERLAUNCH_CHECKED="1")
        assert "HOME=" in said(h) and "LD_PRELOAD=" not in said(h) and "CINDERLAUNCH_" not in said(h), said(h)


def test_a_message_file_that_is_gone_is_no_error():
    """What install.sh said waits in runtime/say.XXXXXX. The question that it asks can end with an uninstall, which deletes that."""
    with home() as h:
        os.remove(os.path.join(h.root, "runtime", "stamp"))
        write(os.path.join(h.root, "install.sh"), f"echo a word\nls '{h.root}/runtime' >'{h.home}/there'\nrm -r '{h.root}/runtime' '{h.launcher}'\n")
        rc, out = start(h)
        assert rc == 0 and "say." in said(h, "there") and "HOME=" in said(h) and out == "", (rc, out)


def test_sudo_does_not_start_discord():
    with home() as h:
        write(os.path.join(h.home, "tools", "id"), "#!/bin/sh\necho 0\n", 0o755)      # root, as far as the script can see
        assert start(h)[0] == 0 and "HOME=" in said(h)                 # (in a folder of root's own)
        with open(h.launcher) as f:
            text = f.read()
        write(h.launcher, text.replace(f"data={h.root}\n", "data=/usr\n"), 0o755)     # (a folder of somebody else's)
        for args in ((), ("--status",)):
            rc, out = start(h, *args)
            assert rc == 1 and out == "cinder: run this as yourself, without sudo. Nothing was changed.\n" and not said(h), out


# What /proc/self/cgroup says in a GNOME session
SERVICES = "0::/user.slice/user-1000.slice/user@1000.service/"             # private-check: ok (names of systemd's, no addresses)
SHELL = SERVICES + "session.slice/org.gnome.Shell@wayland.service\n"        # private-check: ok (as above)
LOGIN = SERVICES + "session.slice/gnome-session-manager@gnome.service\n"  # private-check: ok (as above)
SCOPE = SERVICES + "app.slice/app-gnome-com.discord.libdiscord-42.scope\n"


def in_gnome(h):
    """The launcher reads <home>/group instead. With <home>/moves its third nap ends with the move. Discord writes its group down."""
    group, naps = os.path.join(h.home, "group"), os.path.join(h.home, "naps")
    with open(h.launcher) as f:
        text = f.read()
    assert text.count("/proc/self/cgroup") == 1
    write(h.launcher, text.replace("/proc/self/cgroup", f"'{group}'"), 0o755)
    write(h.conf["phoenix"], f"#!/bin/sh\ncat '{group}' >'{h.home}/env' 2>/dev/null || echo none >'{h.home}/env'\n", 0o755)
    write(os.path.join(h.root, "runtime", "stamp"), linux.stamp(h.conf["phoenix"], h.conf["runtime"]))
    write(os.path.join(h.home, "tools", "sleep"), f"#!/bin/sh\n/bin/sleep $1\n[ $1 = 0.05 ] || exit 0\necho nap >>'{naps}'\n"
          f"[ ! -f '{h.home}/moves' ] || [ $(wc -l <'{naps}') -lt 3 ] || echo '{SCOPE.strip()}' >'{group}'\n", 0o755)
    return group, naps


def test_discord_starts_after_gnome_has_moved_the_launcher():
    """GNOME starts it in its shell's own service and moves it a moment later. Only what starts after that is moved with it."""
    v1 = "4:memory:/user.slice\n1:name=systemd:" + SHELL[3:] + "0::/user.slice\n"
    with home() as h:
        group, naps = in_gnome(h)
        # (never moved: another program of GNOME's started it, or there is no systemd to ask. Discord starts all the same)
        for at, moves, waits in ((SHELL, True, 3), (LOGIN, True, 3), (v1, True, 3), (SHELL, False, 10), (SCOPE, True, 0),
                                 ("0::/user.slice/user-1000.slice/session-2.scope\n", True, 0), ("", True, 0), (None, True, 0)):
            for path in (group, naps, os.path.join(h.home, "moves")):
                with contextlib.suppress(OSError):
                    os.remove(path)
            if at is not None:
                write(group, at)
            if moves:
                write(os.path.join(h.home, "moves"), "")
            rc, out = start(h)
            errors = [line for line in out.splitlines() if "LD_PRELOAD" not in line]     # (the stand-in is no real library)
            assert (rc, errors, said(h, "naps").count("nap")) == (0, [], waits), (at, rc, out, said(h, "naps"))
            assert said(h) == (SCOPE if moves and waits else "none\n" if at is None else at), (at, said(h))


def test_a_scan_starts_after_gnome_has_moved_the_launcher():
    """It takes as much memory as Discord."""
    with home() as h:
        group, naps = in_gnome(h)
        with open(h.launcher) as f:
            text = f.read()
        cli = write(os.path.join(h.home, "cli.py"), f"import sys\nwith open({group!r}) as f, open({h.home + '/ran'!r}, 'a') as out:\n"
                    "    out.write(sys.argv[1] + ' ' + f.read())\n")
        assert text.count(f"cli={h.conf['cli']}\n") == 1
        write(h.launcher, text.replace(f"cli={h.conf['cli']}\n", f"cli={cli}\n"), 0o755)
        discord, stamp, sh, update = (os.path.join(h.root, *p) for p in (("discord.json",), ("runtime", "stamp"), ("install.sh",),
                                                                         ("update.json",)))

        def ran(what, moves):
            write(group, SHELL)
            for name in ("naps", "ran", "moves"):
                with contextlib.suppress(OSError):
                    os.remove(os.path.join(h.home, name))
            if moves:
                write(os.path.join(h.home, "moves"), "")
            assert start(h)[0] == 0 and said(h) == (SCOPE if moves else SHELL), (what, said(h))
            end = time.monotonic() + 20
            while f"{what} " not in said(h, "ran") and time.monotonic() < end:   # (the check runs in the background)
                time.sleep(0.05)
            assert f"{what} {SCOPE if moves else SHELL}" in said(h, "ran"), (what, said(h, "ran"))
            return said(h, "naps").count("nap")

        write(discord, "{}")
        write(update, '{"state": "staged"}')                # a new Cinder goes in, and scans Discord
        assert ran("--apply-staged", True) == 3
        write(update, "{}")
        write(discord, '{"state": "ready"}')                # a new Discord goes in (scanned again when Cinder is another one)
        assert ran("--discord-start", True) == 3
        os.remove(discord)                                  # a look for updates, which scans a new Discord
        assert ran("--update-check", True) == 3
        write(discord, "{}")
        os.remove(stamp)
        assert ran("--scan-only", True) == 3
        assert ran("--scan-only", False) == 10              # (never moved: half a second in all, not for each)
        write(sh, f"echo \"--check-update $(cat '{group}')\" >>'{h.home}/ran'\n")
        assert ran("--check-update", True) == 3


def test_a_start_without_the_symbol_map_makes_it_again():
    """Its stamp is there, so Discord and Cinder are the ones that were scanned."""
    with home() as h:
        made = {n: os.path.join(h.root, "runtime", n) for n in ("vp-symbols.json", "libcinder.so")}
        cli = write(os.path.join(h.home, "cli.py"), f"import sys\nif sys.argv[1] != '--scan-only':\n    sys.exit()\n"
                    f"open({h.home + '/ran'!r}, 'a').write('scan ')\nfor path in {list(made.values())!r}:\n    open(path, 'w').write('{{}}')\n")
        with open(h.launcher) as f:
            text = f.read()
        write(h.launcher, text.replace(f"cli={h.conf['cli']}\n", f"cli={cli}\n"), 0o755)
        assert start(h)[0] == 0 and "LD_PRELOAD=" in said(h) and said(h, "ran") == ""      # all there: no scan
        for name, left in (("vp-symbols.json", None), ("vp-symbols.json", ""), ("libcinder.so", None)):
            os.remove(made[name])
            if left is not None:
                write(made[name], left)
            assert start(h)[0] == 0 and "LD_PRELOAD=" in said(h), (name, left)
            assert said(h, "ran") == "scan " and os.path.getsize(made[name]), (name, left)
            os.remove(os.path.join(h.home, "ran"))
            assert start(h)[0] == 0 and said(h, "ran") == "", (name, left)                  # once


def test_the_notice_of_a_start_without_cinder():
    """The command first: not every desktop shows an entry's own menu. And with Cinder's icon."""
    with home() as h:
        write(os.path.join(h.root, "runtime", "stock"), linux.stamp(h.conf["phoenix"], h.conf["runtime"]) + "\nwhy\n")
        assert start(h)[0] == 0
        told = said(h, "notes")
        assert told.startswith("-a Cinder -i dev.inimi.Cinder Discord started without Cinder why. "), told
        assert "To try now: run " in told and told.index(" --retry") < told.index("right-click"), told


def test_the_launcher_keeps_a_python_that_stays():
    """Run from a venv, the installer writes down the system's Python. Without a good one there, its own."""
    from unittest import mock
    with tempfile.TemporaryDirectory() as t:
        for body, want in (("exit 0", True), ("exit 1", False), (None, False)):
            system = os.path.join(t, "python3")
            if body:
                write(system, f"#!/bin/sh\n{body}\n", 0o755)
            else:
                os.remove(system)
            with mock.patch.object(linux_start, "SYSTEM_PYTHON", system):
                assert linux_start.lasting_python() == (system if want else sys.executable), body


def test_a_python_that_is_gone_is_replaced():
    """The venv that ran an older installer was deleted: the commands and the crash count go on with another Python."""
    with home() as h:
        h.conf["python"] = os.path.join(h.home, "project", "venv", "bin", "python3")
        linux.write_launcher(h.conf, h.root)
        rc, out = start(h, "--status")
        assert rc == 1 and "Cinder is not installed" in out, out      # (linux.py ran; this home has no linux.json)
        write(h.conf["phoenix"], "#!/bin/sh\nkill -s SEGV $$\n", 0o755)
        write(os.path.join(h.root, "runtime", "stamp"), linux.stamp(h.conf["phoenix"], h.conf["runtime"]))
        start(h)
        assert os.path.isfile(os.path.join(h.root, linux.STATE))
        # and with no Python at all it says so
        with open(h.launcher) as f:
            text = f.read().replace(linux_start.SYSTEM_PYTHON, "/nowhere/python3")
        write(h.launcher, text)
        for tool in ("sh", "id", "stat", "mktemp", "rm", "cat"):
            os.symlink(shutil.which(tool) or tool, os.path.join(h.home, "tools", tool))
        rc, out = start(h, "--status", PATH=os.path.join(h.home, "tools"))
        assert rc != 0 and "Python 3 is gone" in out, out


def test_the_library_is_loaded_from_a_folder_with_a_space_or_a_colon():
    """LD_PRELOAD is cut at both. A real library and a real program: what the program has loaded is in its maps."""
    with open("/proc/self/maps") as f:
        some = next((line.split()[-1] for line in f if line.rstrip().endswith("/libm.so.6")), None)
    if not some:
        raise unittest.SkipTest("no small library to load")
    for data in ("data", "my disk/cinder", "disk:1/cinder"):
        with home(data) as h:
            folder = os.path.join(h.root, "runtime")
            library = shutil.copyfile(some, os.path.join(folder, "libcinder.so"))
            write(h.conf["phoenix"], f"#!/bin/sh\nexec cat /proc/self/maps >'{h.home}/env'\n", 0o755)
            write(os.path.join(folder, "stamp"), linux.stamp(h.conf["phoenix"], h.conf["runtime"]))
            session = os.path.join(h.home, "session")
            os.mkdir(session, 0o700)
            for _ in range(2):
                rc, out = start(h, XDG_RUNTIME_DIR=session)
                assert rc == 0 and library in said(h) and not said(h, "notes"), (data, out, said(h))
            assert len(os.listdir(session)) == (data != "data")      # one link, however often it starts


def test_without_a_link_discord_opens_without_cinder_and_says_why():
    from unittest import mock
    with home("my disk/cinder") as h:
        taken = os.path.join(h.home, "taken")
        write(os.path.join(taken, "theirs"), "mine")
        with mock.patch.object(linux_start, "preload_links", lambda folder: [taken]):
            assert linux_start.preload_path(os.path.join(h.root, "runtime", "libcinder.so")) is None
            linux_start.drop_preload_links(os.path.join(h.root, "runtime"))
        assert os.listdir(taken) == ["theirs"] and not [n for n in os.listdir(h.home) if n.startswith("taken.")]
        h.conf["cli"] = write(os.path.join(h.home, "no-link", "linux.py"), "")
        linux.write_launcher(h.conf, h.root)
        assert start(h)[0] == 0 and "LD_PRELOAD=" not in said(h) and "HOME=" in said(h)
        assert "a space or a colon" in said(h, "notes"), said(h, "notes")


def test_an_uninstall_takes_the_link_along():
    with tempfile.TemporaryDirectory() as t:
        from unittest import mock
        folder = os.path.join(t, "my disk", "runtime")
        with mock.patch.dict(os.environ, {"XDG_RUNTIME_DIR": t}):
            link = os.path.dirname(linux_start.preload_path(os.path.join(folder, "libcinder.so")) or "")
            assert os.readlink(link) == folder and os.path.dirname(link) == t
            name = os.path.basename(link)
            linux_start.drop_preload_links(os.path.join(t, "another disk", "runtime"))
            assert os.path.islink(link)
            linux_start.drop_preload_links(folder)
            assert not os.path.lexists(link)
        for session in ("", "session", os.path.join(t, "my session")):       # (none, or one that LD_PRELOAD can't name either)
            with mock.patch.dict(os.environ, {"XDG_RUNTIME_DIR": session}):
                assert linux_start.preload_links(folder) == [f"/tmp/{name}-{os.geteuid()}"]


def login_entry(h, line, name="com.discord.libdiscord"):
    return write(os.path.join(h.home, ".config", "autostart", name + ".desktop"), f"[Desktop Entry]\nType=Application\n{line}\nName=Discord\n")


def with_cinder(launcher, discord, args=""):
    """What runtime/platform/linux/autostart.cpp writes (runtime/test/autostart_test.cpp)."""
    return f"""Exec=/bin/sh -c "[ -x '{launcher}' ] && exec '{launcher}'{args}; exec '{discord}'{args}\""""


def test_discord_opened_at_login_has_cinder_from_the_install_on():
    """The entry can be older than Cinder, and a start without Cinder writes it anew. (With Cinder the runtime keeps it.)"""
    from unittest import mock
    with home(desktop_id="com.discord.libdiscord") as h, mock.patch.dict(os.environ, {"HOME": h.home, "CINDER_DATA_DIR": h.root}), \
            mock.patch.object(linux.subprocess, "call", lambda *a, **k: 0):
        os.environ.pop("XDG_CONFIG_HOME", None)
        linux.save_conf(h.root, h.conf)
        exe, launcher = h.conf["phoenix"], h.launcher
        other = login_entry(h, "Exec=/usr/bin/other --discord", "other")
        for theirs, args in ((f"{exe}", ""), (f"{exe} --start-minimized", " --start-minimized"), (f'"{exe}" --start-minimized', " --start-minimized")):
            entry = login_entry(h, "Exec=" + theirs)
            os.chmod(entry, 0o600)
            before = open(entry).read()
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                linux.doctor(h.root)
            assert f"at login Discord opens without Cinder ({entry})" in out.getvalue() and open(entry).read() == before
            linux.write_desktop(h.root, launcher, h.conf)      # an install
            ours = before.replace("Exec=" + theirs, f"{with_cinder(launcher, exe, args)}\nX-Cinder-Exec={theirs}")
            assert open(entry).read() == ours and os.stat(entry).st_mode & 0o777 == 0o600, open(entry).read()
            linux.write_desktop(h.root, launcher, h.conf)
            assert open(entry).read() == ours
            for links in (False, True):                        # (also with discord:// links left to another app)
                linux.save_conf(h.root, {**h.conf, "links": links})
                write(entry, before)                           # Discord without Cinder wrote it again
                with contextlib.redirect_stderr(io.StringIO()):
                    assert linux.relink(h.root, secs=0) == 0
                assert open(entry).read() == ours
            linux.restore_autostart(launcher)
            assert open(entry).read() == before
        assert "Exec=/usr/bin/other --discord\n" in open(other).read()
        os.remove(entry)
        linux.write_desktop(h.root, launcher, h.conf)
        assert not os.path.exists(entry)                       # it never turns that on
        # the user's own: another name for this Discord, a line changed since Cinder's, a link to where settings are kept
        mine, kept = login_entry(h, "Exec=" + exe, "mine"), write(os.path.join(h.home, "kept"), f"Exec={exe}\n")
        changed = login_entry(h, f"Exec=/bin/true\nX-Cinder-Exec={exe}", "discord")
        link = os.path.join(os.path.dirname(mine), "discord-ptb.desktop")
        os.symlink(kept, link)
        texts = [open(p).read() for p in (mine, kept, changed)]
        linux.write_desktop(h.root, launcher, h.conf)
        assert [open(p).read() for p in (mine, kept, changed)] == texts and os.path.islink(link)
        entry = login_entry(h, "Exec=" + exe)                  # menu entries left alone: this one too
        assert linux.take_autostart({**h.conf, "desktop_id": "none"}) == [] and "X-Cinder" not in open(entry).read()


def test_a_login_entry_stays_with_cinder_when_discord_was_moved():
    """Its old place, which Discord's own line names, can't be opened any more. The launcher finds the new one."""
    with home(desktop_id="com.discord.libdiscord") as h:
        old = write(os.path.join(h.home, "old", "discord"), "")
        entry = open(login_entry(h, "Exec=" + old)).read()
        ours = linux.cinders_autostart(entry, {**h.conf, "phoenix": old})
        assert f"{with_cinder(h.launcher, old)}\nX-Cinder-Exec={old}\n" in ours
        assert linux.cinders_autostart(ours, h.conf) == entry      # another Discord that is there: its own line
        os.remove(old)
        assert linux.cinders_autostart(ours, h.conf) == ours


def test_the_login_entry_and_the_launchers_path():
    with home(desktop_id="com.discord.libdiscord") as h:
        exe = h.conf["phoenix"]
        entry = f"[Desktop Entry]\nExec={exe} -a\nName=Discord\n"
        def written(launcher, text=entry):
            with mock_path(launcher):
                return linux.cinders_autostart(text, h.conf)
        # what can't be quoted for both the entry and sh: the launcher alone
        assert written("/x/it's $1/cinder") == entry.replace(f"Exec={exe} -a", f'Exec="/x/it\'s $1/cinder" -a\nX-Cinder-Exec={exe} -a')
        for path in ("/x/50%/cinder", '/x/a"b/cinder', "/x/a\\b/cinder"):      # not every desktop reads these right: Discord's line stays
            assert written(path) == entry
        # Cinder is in another folder now, and the launcher that the entry names is gone
        for before in ("/x/old/cinder", "/x/it's old/cinder"):
            assert written(h.launcher, written(before)) == written(h.launcher)
        assert written("/x/new/cinder", written(h.launcher)) == written(h.launcher)      # (another Cinder that is there)


def mock_path(launcher):
    from unittest import mock
    return mock.patch.object(linux, "launcher_path", lambda *a: launcher)


def test_the_login_entry_of_discords_own_package():
    with tempfile.TemporaryDirectory() as t:
        from unittest import mock
        t = os.path.realpath(t)
        root, package = os.path.join(t, "discord"), os.path.join(t, "usr", "share", "discord", "discord")
        os.makedirs(os.path.join(root, "install-state"))
        phoenix = os.path.join(root, "phoenix-2.0.2", "bin", "discord-phoenix")
        with mock.patch.dict(os.environ, {"XDG_CONFIG_HOME": t}):
            write(package, "")
            for conf, chosen, want in ((False, "phoenix", False), (True, "phoenix", True), (True, "app", False)):
                if conf:
                    write(os.path.join(os.path.dirname(package), "launcher.conf"), "")
                write(os.path.join(root, "launcher_settings.toml"), f'distribution = "{chosen}"\n')
                assert linux.linux_official.starts(package, phoenix) == want, (conf, chosen)
            assert linux.linux_official.starts(os.path.join(root, "phoenix-2.0.1", "bin", "discord-phoenix"), phoenix)
            assert not linux.linux_official.starts(os.path.join(t, "another", "phoenix-2.0.1", "bin", "discord-phoenix"), phoenix)
            assert not linux.linux_official.starts(package, os.path.join(t, "loose", "discord-phoenix"))


def test_a_discord_that_was_open_without_cinder_is_named_once():
    """The second Discord only hands over to the first one, and ends well: Cinder isn't there, and nothing said why."""
    with open("/proc/self/maps") as f:
        some = next((line.split()[-1] for line in f if line.rstrip().endswith("/libm.so.6")), None)
    with home() as h:
        exe = shutil.copy2(os.path.realpath("/bin/sh"), h.conf["phoenix"])      # (it ends at once with -c :)
        write(os.path.join(h.root, "runtime", "stamp"), linux.stamp(exe, h.conf["runtime"]))
        linux.save_conf(h.root, h.conf)
        assert start(h, "-c", ":")[0] == 0
        assert said(h, "notes") == ""          # none was open
        for library in ("", some):
            if library is None:
                continue
            os.makedirs(os.path.join(h.home, "first"), exist_ok=True)
            env = {**h.env, "LD_PRELOAD": shutil.copyfile(library, os.path.join(h.home, "first", "libcinder.so"))} if library else h.env
            with subprocess.Popen([exe, "-c", "read line"], env=env, stdin=subprocess.PIPE) as p:
                try:
                    time.sleep(0.3)
                    for again in (False, True):
                        rc, out = start(h, "-c", ":")
                        want = not library and not again
                        assert rc == 0 and ("open already, without Cinder" in said(h, "notes")) == want, (library, again, out, said(h, "notes"))
                finally:
                    p.kill()


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and isinstance(fn, types.FunctionType):
            try:
                fn()
                print("ok", name)
            except unittest.SkipTest as e:
                print("skipped", name, e)
