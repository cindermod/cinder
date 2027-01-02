"""linux.py's install records, launcher and uninstall, in a temp home (nothing of the real install is
touched: HOME, XDG_* and CINDER_DATA_DIR point into a temp folder, and no helper program runs).

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_linux_install.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import harmless  # noqa: E402
harmless.linux_code_only()     # before anything else of this file
import contextlib, io, json, os, re, shutil, signal, subprocess, sys, tempfile, types, unittest, unittest.mock
from typing import Any

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import linux  # noqa: E402
from linux_home import ELF, fake_install, temp_home, write  # noqa: E402

INSTALLER = "#!/bin/sh\n# Cinder installer for Linux and macOS\n"   # how install.sh begins: its copy in the data folder is known by that


def record(root, **more):
    """linux.json as every install wrote it."""
    app = os.path.join(root, "app")
    return json.dumps({"phoenix": "/px/discord", "python": "/usr/bin/python3", "cli": os.path.join(app, "patcher", "linux.py"),
                       "runtime": os.path.join(app, "libcinder.so"), **more})


def test_a_scanner_without_its_x_bit_is_installed_runnable():
    """A bundle unpacked on a noexec /tmp (or by a tar that drops the x bit): its cinder-scan cannot
    run there, so install checks it by its ELF header, and the copy in <data>/app gets the x bit."""
    with temp_home() as h:
        linux.REPO = os.path.join(h.home, "bundle")
        bundled = write(os.path.join(linux.REPO, linux.SCANNER), ELF, 0o644)
        write(os.path.join(linux.REPO, "VERSION"), "0.9.0+test\n")
        phx = write(os.path.join(h.home, "phoenix", "bin", "discord-phoenix"), ELF, 0o755)
        write(os.path.join(h.home, "phoenix", "discord-packaging.json"), "{}")
        a = types.SimpleNamespace(runtime=write(os.path.join(h.home, "libcinder.so"), ELF), phoenix=phx, dev=False,
                                  desktop_id="none", bindir=None)
        assert linux.install(a, h.root) == 0
        assert os.access(os.path.join(linux.app_dir(h.root), linux.SCANNER), os.X_OK)
        # not an ELF (a damaged bundle): stopped before anything is replaced
        write(bundled, "<html>", 0o644)
        try:
            linux.install(a, h.root)
            raise AssertionError("no exit")
        except SystemExit as e:
            assert "is not a Linux program" in str(e.code), e.code
        assert os.access(os.path.join(linux.app_dir(h.root), linux.SCANNER), os.X_OK)


def test_a_release_install_takes_the_bundles_scanner_not_cinder_scan():
    """$CINDER_SCAN (a developer's scanner) is not what a release install copies into <data>/app:
    only --dev reads it. And a relative one is taken from the current folder, made absolute."""
    with temp_home() as h:
        os.environ["CINDER_SCAN"] = write(os.path.join(h.home, "elsewhere", "cinder-scan"), ELF + b"other", 0o755)
        fake_install(h, checkout=False)
        with open(os.path.join(linux.app_dir(h.root), linux.SCANNER), "rb") as f:
            assert f.read() == ELF
        cwd = os.getcwd()
        try:
            os.chdir(os.path.join(h.home, "elsewhere"))
            os.environ["CINDER_SCAN"] = "cinder-scan"
            assert linux.scanner_binary() == os.path.join(h.home, "elsewhere", "cinder-scan")
        finally:
            os.chdir(cwd)


def test_an_app_folder_that_cannot_run_the_scanner_is_not_swapped_in():
    """<data> itself on a noexec mount: the new app is dropped with a message that says so, and the
    old one stays."""
    with temp_home() as h:
        fake_install(h, checkout=False)
        app = linux.app_dir(h.root)
        before = open(os.path.join(app, "VERSION")).read()
        saved = linux.os.access
        linux.os.access = lambda p, m, **k: False if p.endswith(os.path.join("app.new", linux.SCANNER)) else saved(p, m, **k)
        try:
            write(os.path.join(linux.REPO, "VERSION"), "0.9.1+test\n")
            linux.install(types.SimpleNamespace(runtime=os.path.join(h.home, "libcinder.so"),
                          phoenix=os.path.join(h.home, "phoenix", "bin", "discord-phoenix"), dev=False,
                          desktop_id="none", bindir=None), h.root)
            raise AssertionError("no exit")
        except SystemExit as e:
            assert "noexec" in str(e.code), e.code
        finally:
            linux.os.access = saved
        assert open(os.path.join(app, "VERSION")).read() == before
        assert not os.path.exists(app + ".new")


def test_checkout_install_takes_over_from_the_one_line_installer():
    """A source install over a script install: the saved install.sh would make the launcher check
    for (and install) a release at the next Discord update, and the pause would keep Cinder off."""
    with temp_home() as h:
        write(os.path.join(h.root, "install.sh"), INSTALLER)
        write(os.path.join(h.root, "paused"), "2.0.1\n1 2 3\n")
        write(os.path.join(h.root, "install.conf"), "version=0.8.0\nphoenix_owned=/x\n")
        fake_install(h, checkout=True)
        assert not os.path.exists(os.path.join(h.root, "install.sh"))
        assert not os.path.exists(os.path.join(h.root, "paused"))
        # kept: the only record of a Phoenix the installer downloaded (its --uninstall offers it)
        assert os.path.exists(os.path.join(h.root, "install.conf"))
        assert linux.load_conf(h.root)["source"] == linux.REPO


def test_install_shows_the_full_command_outside_path():
    messages, original = [], linux.log
    with temp_home() as h:
        os.environ["PATH"] = ""
        try:
            linux.log = messages.append
            fake_install(h, checkout=False)
        finally:
            linux.log = original
        command = linux.shlex.quote(linux.launcher_path(linux.load_conf(h.root)))
        assert f"Run `{command}`" in messages[-1]
        assert f"`{command} --doctor`" in messages[-1]


def test_release_install_carries_the_scanner_and_no_venv():
    """The app folder has cinder-scan next to patcher/, the launcher runs linux.py with a Python that stays,
    the old scanner's venv is gone, and the scan the install runs is linux.py --scan-only."""
    with temp_home() as h:
        old_venv(h.root)
        fake_install(h, checkout=False)
        app = linux.app_dir(h.root)
        assert os.access(os.path.join(app, linux.SCANNER), os.X_OK)
        conf = linux.load_conf(h.root)
        assert conf["python"] == linux.linux_start.lasting_python()
        assert not os.path.exists(os.path.join(h.root, "venv"))
        assert [conf["python"], conf["cli"], "--scan-only"] in h.calls


def old_venv(root, packages=("numpy", "capstone", "pefile")):
    write(os.path.join(root, "linux.json"), record(root))
    """<data>/venv as the Python scanner left it."""
    venv = os.path.join(root, "venv")
    write(os.path.join(venv, "pyvenv.cfg"), "home = /usr/bin\n")
    write(os.path.join(venv, "bin", "python"), "#!/bin/sh\n", 0o755)
    for p in packages:
        write(os.path.join(venv, "lib", "python3.12", "site-packages", p, "__init__.py"), "")
    return venv


def test_only_the_old_scanners_venv_is_removed():
    """<data>/venv goes only when it is a venv (pyvenv.cfg) with the old scanner's numpy and
    capstone; anything else by that name stays. A removal that fails is not logged as done."""
    with temp_home() as h:
        write(os.path.join(h.root, "linux.json"), record(h.root))
        mine = write(os.path.join(h.root, "venv", "notes.txt"), "not a venv")
        fake_install(h, checkout=False)
        assert os.path.isfile(mine)
    with temp_home() as h:
        venv = old_venv(h.root, packages=("requests",))
        fake_install(h, checkout=False)
        assert os.path.isfile(os.path.join(venv, "pyvenv.cfg"))
    with temp_home() as h:
        venv = old_venv(h.root)
        saved, err = linux.shutil.rmtree, io.StringIO()
        linux.shutil.rmtree = lambda p, ignore_errors=False, **k: None if p == venv else saved(p, ignore_errors, **k)
        try:
            with contextlib.redirect_stderr(err):
                fake_install(h, checkout=False)
        finally:
            linux.shutil.rmtree = saved
        assert os.path.isdir(venv)
        assert "removed " + venv not in err.getvalue() and "could not remove " + venv in err.getvalue(), err.getvalue()


def test_release_install_drops_the_checkout_it_replaced():
    """A script install over a checkout install: `cinder --update` must not git-pull the old checkout."""
    with temp_home() as h:
        linux.save_conf(h.root, json.loads(record(h.root, source="/old/checkout", version="0.8.0 (dev)")))
        fake_install(h, checkout=False)
        assert "source" not in linux.load_conf(h.root)


def test_launcher_keeps_odd_paths_as_they_are():
    """The launcher's shell variables hold any path: a quote, `$(...)`, a backslash or a space is
    neither cut nor run."""
    if os.name == "nt":
        return   # (runs the launcher with sh)
    with temp_home() as h:
        odd = os.path.join(h.home, "it's $(touch PWNED) \\x `id` a")
        py = write(os.path.join(odd, "python"), '#!/bin/sh\nprintf "%s\\n" "$CINDER_DATA_DIR" "$@"\n', 0o755)
        conf = {"python": py, "cli": os.path.join(odd, "linux.py"), "phoenix": os.path.join(odd, "bin"),
                "runtime": os.path.join(odd, "libcinder.so"), "version": "0.9.0", "desktop_id": "com.discord.libdiscord",
                "launcher": os.path.join(h.home, "bin", "cinder")}
        launcher = linux.write_launcher(conf, os.path.join(odd, "data"))
        out = subprocess.run(["sh", launcher, "--status"], capture_output=True, text=True, cwd=h.home)
        assert out.stdout.splitlines() == [os.path.join(odd, "data"), conf["cli"], "--status"], out
        assert not os.path.exists(os.path.join(h.home, "PWNED"))
        assert "linux.py --install" in open(launcher).read()   # as every Cinder's has it (tools/testguard.py)


def test_what_helpers_say_goes_into_the_log_whole_and_clean():
    """People share launcher.log: a helper can write half an address now and the rest later, on either stream."""
    if os.name == "nt":
        return   # (runs the launcher with sh)
    with temp_home() as h:
        data, app = os.path.join(h.home, "data"), os.path.join(h.home, "app", "patcher")
        os.mkdir(data, 0o700)
        write(os.path.join(data, "launcher.log"), "2026-12-22 12:00:01,250 INFO SECRET\n")
        write(os.path.join(data, "vpcore.log"), "12:00:01.250 SECRET\n")
        write(os.path.join(data, "redirect.log"), "12:00 my own letter\n")
        for name in ("update.json", "discord.json"):       # just written: no check for updates beside this start
            write(os.path.join(data, name), "{}")
        halves = ("printf 'from https://site.example/SEC'; sleep 0.2; printf 'RET?q=SECRET %s\\n' end; printf 'in /home/SEC' >&2; "  # private-check: ok, made up
                  "sleep 0.2; printf 'RET/x\\n' >&2\n")
        write(os.path.join(data, "install.sh"), halves)
        cli = write(os.path.join(app, "linux.py"), "import os, sys, time\n"
                    "os.write(2, b'scan of /home/SEC'); time.sleep(0.2); os.write(2, b'RET/bin 1234567890'); os.write(1, b'12345678\\n')\n"  # private-check: ok, made up
                    "sys.exit(1)\n")
        write(os.path.join(app, "buildinfo.py"), open(os.path.join(PATCHER, "buildinfo.py"), encoding="utf-8").read())
        phoenix = write(os.path.join(h.home, "bin", "phoenix"), "#!/bin/sh\necho started\n", 0o755)
        conf = {"python": sys.executable, "cli": cli, "phoenix": phoenix, "runtime": os.path.join(h.home, "libcinder.so"),
                "version": "0.9.0", "desktop_id": "none", "launcher": os.path.join(h.home, "bin", "cinder")}
        launcher = linux.write_launcher(conf, data)
        env = {k: v for k, v in os.environ.items() if k != "CINDERLAUNCH_CHECKED"}
        out = subprocess.run(["sh", launcher], capture_output=True, text=True, cwd=h.home, env=env, stdin=subprocess.DEVNULL, timeout=60)
        assert out.stdout == "started\n", out   # the scan failed: Discord starts without Cinder
        text = open(os.path.join(data, "launcher.log")).read()
        assert text == linux.buildinfo.LOG_FIRST + "from https://site.example end\nin /home/~/x\nscan of /home/~/bin :id\n", text  # private-check: ok, made up
        assert open(os.path.join(data, "vpcore.log")).read() == linux.buildinfo.LOG_FIRST
        assert open(os.path.join(data, "redirect.log")).read() == "12:00 my own letter\n"
        # nothing of what the helpers said, only the marks of a start that failed (with flock)
        assert set(os.listdir(os.path.join(data, "runtime"))) == ({"start.lock", "start.stock"} if shutil.which("flock") else set())


def test_the_check_before_a_start_gets_the_data_folder():
    """install.sh --check-update looks in $CINDER_DATA_DIR: in the default folder it would find no install
    and check nothing when Cinder's data is elsewhere."""
    if os.name == "nt":
        return   # (runs the launcher with sh)
    with temp_home() as h:
        del os.environ["CINDER_DATA_DIR"]       # as for a start from the menu
        data, out = os.path.join(h.home, "else where"), os.path.join(h.home, "out")
        os.mkdir(data, 0o700)
        write(os.path.join(data, "install.sh"), f'echo "$CINDER_DATA_DIR" "$@" >>"{out}"\n')
        ok = write(os.path.join(h.home, "true"), "#!/bin/sh\nexit 0\n", 0o755)
        conf = {"python": ok, "cli": "linux.py", "phoenix": ok, "runtime": write(os.path.join(h.home, "libcinder.so"), ""),
                "launcher": os.path.join(h.home, "bin", "cinder"), "desktop_id": "none"}
        subprocess.run(["sh", linux.write_launcher(conf, data)], capture_output=True, timeout=30)
        assert open(out).read() == f"{data} --check-update --gui\n"


def test_the_installer_names_everything_that_is_missing_at_once():
    """A Linux with neither Python, tar nor a brotli decoder: one message, before anything is changed. And one before that
    for what the script itself needs."""
    if not sys.platform.startswith("linux"):
        return
    script = os.path.join(os.path.dirname(PATCHER), "install", "install.sh")
    with temp_home() as h:
        tools, release = os.path.join(h.home, "bin"), os.path.join(h.home, "release")
        os.makedirs(tools)
        for n in ("sh", "awk", "sed", "grep", "cut", "head", "tail", "tr", "sort", "wc", "cat", "cp", "mv", "rm", "mkdir", "mktemp",
                  "date", "uname", "dirname", "basename", "stat", "od", "sha256sum", "sleep", "find", "gzip", "id", "chmod", "touch", "env"):
            os.symlink(shutil.which(n), os.path.join(tools, n))
        for n in ("apt-get", "curl"):       # no package manager runs, and nothing is asked of the network
            write(os.path.join(tools, n), "#!/bin/sh\nexit 7\n", 0o755)
        write(os.path.join(release, "manifest.txt"), "cinder\t1\nversion\t1.0.0\nbuild\t1.0.0\nsystem\tlinux\n" + "".join(
            f"file\tlinux\t{a}\tbundle\tcinder.tar.gz\t5\t{'0' * 64}\tcinder.tar.gz\n"     # (the plan names its size)
            f"compat\tlinux-{a}\t2.0.1\tok\t1.0.0\nphoenix\tlinux-{a}\t2.0.1\t5\t{'0' * 64}\t"
            f"https://stable.dl2.discordapp.net/distro/phoenix/stable/linux/x64/2.0.1/full.distro\t1\n" for a in ("x86_64", "aarch64")))
        env = {"HOME": h.home, "PATH": tools, "CINDER_ALLOW_LOCAL": "1", "CINDER_BASE_URL": release, "TMPDIR": h.home}
        r = subprocess.run([shutil.which("sh"), script, "--yes"], env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60)
        said = r.stdout + r.stderr
        assert r.returncode == 1 and "Cinder needs: python3 brotli tar. Install it with: sudo apt install python3 brotli tar" in said, said
        assert os.listdir(h.root) in ([], ["install.log"]), os.listdir(h.root)
        # Files that only python3 could tell from another program's: it says so, not that they are somebody else's.
        settings = write(os.path.join(h.root, "settings.json"), json.dumps({"plugins": {"Cinder": {"welcomeSeen": True}}}))
        for marked in (False, True):
            if marked:
                write(os.path.join(h.root, linux.MARKER), "")
            r = subprocess.run([shutil.which("sh"), script, "--yes"], env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60)
            said = r.stdout + r.stderr
            assert r.returncode == 1 and "holds other files" not in said and "cannot be read" not in said and os.path.isfile(settings), said
            assert ("Cinder needs: python3 brotli tar" if marked else "needs python3 to see whether") in said, (marked, said)
            assert "sudo apt install python3" in said, (marked, said)
        for n in ("curl", "awk", "find", "gzip"):
            os.rename(os.path.join(tools, n), os.path.join(h.home, n))
        ldd = write(os.path.join(tools, "ldd"), "#!/bin/sh\necho 'musl libc (x86_64)' >&2\nexit 1\n", 0o755)
        r = subprocess.run(["/bin/sh", script, "--yes"], env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60)
        assert r.returncode == 1 and "needs glibc" in r.stdout + r.stderr and "Cinder needs:" not in r.stdout + r.stderr, r.stdout + r.stderr
        os.remove(ldd)
        packages, last = "curl gawk findutils gzip", "apt-get"
        for command, how in (("apt-get", f"Install it with: sudo apt install {packages}\n"), ("dnf", f"Install it with: sudo dnf install {packages}\n"),
                             ("none", f"Please install {packages} with your distribution's package manager\n")):
            os.rename(os.path.join(tools, last), os.path.join(tools, command))
            last = command
            r = subprocess.run(["/bin/sh", script, "--yes"], env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60)
            said = r.stdout + r.stderr
            assert r.returncode == 1 and "Cinder needs: curl awk find gzip. " + how in said and "not found" not in said, said
        # An uninstall downloads and unpacks nothing, so it doesn't stop because of what only that needs.
        for n in ("awk", "find"):
            os.rename(os.path.join(h.home, n), os.path.join(tools, n))
        r = subprocess.run(["/bin/sh", script, "--uninstall", "--yes"], env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60)
        said = r.stdout + r.stderr
        assert r.returncode == 0 and "Cinder is not installed" in said and "not found" not in said, said


def test_packages_install_without_hidden_questions():
    """The output of the package manager goes into the log, so one that asks something would wait unseen. When it fails,
    the message names the log that stays, not the one in the temporary folder."""
    if not sys.platform.startswith("linux"):
        return
    import pty
    with open(os.path.join(os.path.dirname(PATCHER), "install", "install.sh"), encoding="utf-8") as f:
        functions = f.read().rstrip("\n").rsplit("\n", 1)[0]
    with temp_home() as h:
        tools = os.path.join(h.home, "bin")
        write(os.path.join(tools, "sudo"), '#!/bin/sh\n[ "$1" = sh ] && exec "$@"\n', 0o755)
        write(os.path.join(tools, "apt-get"), f'#!/bin/sh\necho "$DEBIAN_FRONTEND $*" >>"{h.home}/ran"\nexit 1\n', 0o755)
        script = write(os.path.join(h.home, "run.sh"), functions + f"""
yes=1 verbose= dry_run= gui= win= os=linux pf_first='Why they come first.' state_dir='{h.root}' work='{h.home}' log='{h.home}/install.log'
ui_setup
pf_missing() {{ miss=' python3'; }}
linux_preflight
""")
        env = {"HOME": h.home, "PATH": tools + os.pathsep + os.environ["PATH"], "TERM": "dumb"}
        pid, terminal = pty.fork()          # (it asks and runs sudo only in a terminal of its own)
        if pid == 0:
            os.execve("/bin/sh", ["sh", script], env)
        said = b""
        while True:
            try:
                part = os.read(terminal, 4096)
            except OSError:                 # (Linux says so when the other end is closed)
                break
            if not part:
                break
            said += part
        os.close(terminal)
        assert os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]) == 1
        said = said.decode()
        with open(os.path.join(h.home, "ran"), encoding="utf-8") as f:
            assert f.read().splitlines() == ["noninteractive install -y python3", "noninteractive update"], said
        assert "    sudo apt-get install -y python3" in said and "  Why they come first." in said, said
        assert "could not install: python3. Try: sudo apt install python3" in said and f"{h.home}/install.log" not in said, said


def test_the_shell_knows_a_folder_with_only_the_installers_files():
    """It lists the folder itself, without a tool that could be missing. Hidden files and broken links count."""
    if not sys.platform.startswith("linux"):
        return
    script = os.path.join(os.path.dirname(PATCHER), "install", "install.sh")
    with temp_home() as h:
        with open(script, encoding="utf-8") as f:
            lib = write(os.path.join(h.home, "lib.sh"), "".join(f.read().splitlines(True)[:-1]))
        for i, (names, want) in enumerate((((), True), (("install.log", ".brotli-venv"), True), (("paused", ".x"), False), (("..x",), False), (("*",), False),
                                          (("install.log\nx",), False), (("link@",), False), (("install.conf", "a b"), False))):
            d = os.path.join(h.home, f"a folder {i}")
            os.mkdir(d)
            for n in names:
                if n.endswith("@"):
                    os.symlink("nowhere", os.path.join(d, n[:-1]))
                else:
                    write(os.path.join(d, n), "")
            r = subprocess.run([shutil.which("sh") or "sh", "-c", '. "$1"; PATH=/nothing; only_the_installers "$2"', "sh", lib, d], capture_output=True, text=True, timeout=60)
            assert (r.returncode == 0) == want and not r.stderr, (names, r)


def test_undo_keeps_what_it_could_not_undo():
    """installer-undo keeps the lines that failed (and uninstall keeps the backups they name);
    the ones that worked are gone from it."""
    with temp_home() as h:
        cmd = write(os.path.join(h.home, ".local", "bin", "discord"), "#!/bin/sh\n# cinder-install\n", 0o755)
        backup = write(os.path.join(h.root, "backup", "bin", "discord"), "#!/bin/sh\n# the user's own\n", 0o755)
        blocked = write(os.path.join(h.home, "not-a-folder"), "")   # the restore's target folder is a file
        failing = f"restore\t{backup}\t{blocked}/discord"
        write(os.path.join(h.root, "installer-undo"), f"remove\t{cmd}\tcinder-install\n{failing}\n")
        linux.uninstall(h.root, purge=False, force=True)
        assert not os.path.exists(cmd)
        assert open(os.path.join(h.root, "installer-undo")).read() == failing + "\n"
        assert os.path.isfile(backup)
        write(os.path.join(h.root, "settings.json"), "{}")
        linux.uninstall(h.root, purge=True, force=True)
        assert sorted(os.listdir(h.root)) == [linux.MARKER, "backup", "installer-undo"]
        assert os.path.isfile(backup)
        os.remove(blocked)                       # now it can go back, and nothing is left that needs the marker
        os.mkdir(blocked)
        assert linux.uninstall(h.root, purge=False, force=True) == 0
        assert os.listdir(h.root) == [] and "the user's own" in open(os.path.join(blocked, "discord")).read()


def test_what_a_power_cut_left_beside_the_launcher_goes_with_it():
    with temp_home() as h:
        fake_install(h, checkout=False)
        launcher = linux.launcher_path(linux.load_conf(h.root))
        folder = os.path.dirname(launcher)
        for n in (".cinder.ab_d3fgh.cinder-new", ".cinder.mine.cinder-new"):
            write(os.path.join(folder, n), "")
        assert linux.uninstall(h.root, purge=False, force=True) == 0
        assert os.listdir(folder) == [".cinder.mine.cinder-new"]


def test_temp_home_is_home_on_windows_too():
    """expanduser("~") is the temp home with Windows' rules too (USERPROFILE), so a run there never
    writes into the real home."""
    import ntpath
    with temp_home() as h:
        assert ntpath.expanduser("~") == h.home
        assert os.path.expanduser("~") == h.home


def test_failed_remove_keeps_its_restore():
    """linux_mode's real order: the restore of the user's own `discord`, then the remove of Cinder's
    (undone last line first). When the remove fails, the restore is not done either: it fails too
    and keeps its line and its backup, or the user's command would only survive in backup/. The same
    case as run_sh.sh linux-real-undo-order."""
    if os.name == "nt" or os.geteuid() == 0:
        return   # (a read-only folder: posix, not root)
    with temp_home() as h:
        b = os.path.join(h.home, ".local", "bin")
        cmd = write(os.path.join(b, "discord"), "#!/bin/sh\n# cinder-install\n", 0o755)
        backup = write(os.path.join(h.root, "backup", "bin", "discord"), "#!/bin/sh\n# the user's own\n", 0o755)
        lines = [f"restore\t{backup}\t{cmd}", f"remove\t{cmd}\tcinder-install"]
        write(os.path.join(h.root, "installer-undo"), "".join(line + "\n" for line in lines))
        os.chmod(b, 0o555)
        try:
            with contextlib.redirect_stderr(io.StringIO()):
                assert linux.undo_installer_extras(h.root) == lines
        finally:
            os.chmod(b, 0o755)
        assert open(os.path.join(h.root, "installer-undo")).read().splitlines() == lines
        assert os.path.isfile(backup)


def test_checkout_install_that_fails_keeps_the_one_line_installer():
    """The one-line installer's install.sh and pause go only once the checkout is installed: an
    install that fails before (here: writing the launcher) leaves them as they were."""
    with temp_home() as h:
        write(os.path.join(h.root, "install.sh"), INSTALLER)
        write(os.path.join(h.root, "paused"), "2.0.1\n1 2 3\n")
        saved = linux.write_launcher
        def fail(conf, root):
            raise OSError("disk full")
        linux.write_launcher = fail
        try:
            try:
                fake_install(h, checkout=True)
            except OSError:
                pass
        finally:
            linux.write_launcher = saved
        assert os.path.exists(os.path.join(h.root, "install.sh"))
        assert os.path.exists(os.path.join(h.root, "paused"))


def test_purge_that_cannot_remove_a_file_says_what_it_kept():
    """--purge with something kept (an undo line that failed): a file that cannot be removed does not
    stop the rest, and the log names what stayed instead of saying everything went."""
    with temp_home() as h:
        blocked = write(os.path.join(h.home, "not-a-folder"), "")
        backup = write(os.path.join(h.root, "backup", "bin", "discord"), "x")
        write(os.path.join(h.root, "installer-undo"), f"restore\t{backup}\t{blocked}/discord\n")
        write(os.path.join(h.root, "settings.json"), "{}")
        write(os.path.join(h.root, "linux.json"), "{}")
        write(os.path.join(h.root, "app", "patcher", "linux.py"), "x")
        write(os.path.join(h.home, ".local", "bin", "cinder"), a_launcher(h.root))
        saved = os.remove
        def remove(p, *a, **k):
            if os.path.basename(p) == "settings.json":
                raise PermissionError(13, "Permission denied", p)
            return saved(p, *a, **k)
        os.remove = remove
        err = io.StringIO()
        try:
            with contextlib.redirect_stderr(err):
                assert linux.uninstall(h.root, purge=True, force=True) == 1
        finally:
            os.remove = saved
        assert sorted(os.listdir(h.root)) == [linux.MARKER, "app", "backup", "installer-undo", "linux.json", "settings.json"]
        assert f"could not remove {os.path.join(h.root, 'settings.json')}" in err.getvalue()
        assert f"not completely uninstalled: settings.json in {h.root}" in err.getvalue()
        launcher = os.path.join(h.home, ".local", "bin", "cinder")
        assert os.path.isfile(launcher)                       # what a second try starts from is still there
        with contextlib.redirect_stderr(io.StringIO()):
            assert linux.uninstall(h.root, purge=True, force=True) == 1   # Cinder is gone, the user's file is not back
        assert sorted(os.listdir(h.root)) == [linux.MARKER, "backup", "installer-undo"] and not os.path.exists(launcher)
        os.remove(blocked)
        os.mkdir(blocked)
        with contextlib.redirect_stderr(io.StringIO()):
            assert linux.uninstall(h.root, purge=True, force=True) == 0
        assert not os.path.exists(h.root) and open(os.path.join(blocked, "discord")).read() == "x"


def test_undo_links():
    """The same cases as install/tests/run_sh.sh (linux-real-undo-links): the installer writes files, never links,
    so a link in the place of its `discord` is somebody's and stays, whatever its text or its target holds, as does
    a file without the marker. A restore treats a link, dangling or not, as there."""
    if os.name == "nt":
        return   # (links: posix)
    for there in ("ours", "link with the marker in its text", "link to a file with the marker", "their file", "nothing"):
        for saved in ("link", "file"):
            with temp_home() as h:
                cmd = os.path.join(h.home, "bin", "discord")
                backup = os.path.join(h.root, "backup", "bin", "discord")
                for d in (cmd, backup):
                    os.makedirs(os.path.dirname(d))
                if saved == "link":
                    os.symlink(os.path.join(h.home, "gone", "original"), backup)
                else:
                    write(backup, "# the user's own\n")
                if there == "ours":
                    write(cmd, "# cinder-install\n")
                elif there == "link with the marker in its text":
                    os.symlink(os.path.join(h.home, "gone", "cinder-install-wrapper"), cmd)
                elif there == "link to a file with the marker":
                    os.symlink(write(os.path.join(h.home, "their-copy"), "# cinder-install\n"), cmd)
                elif there == "their file":
                    write(cmd, "# newer\n")
                was = os.readlink(cmd) if os.path.islink(cmd) else None
                lines = [f"restore\t{backup}\t{cmd}", f"remove\t{cmd}\tcinder-install"]
                write(os.path.join(h.root, "installer-undo"), "".join(line + "\n" for line in lines))
                with contextlib.redirect_stderr(io.StringIO()):
                    left = linux.undo_installer_extras(h.root)
                if there in ("ours", "nothing"):
                    assert left == [] and not os.path.lexists(backup), (there, saved)
                    assert (os.readlink(cmd) == os.path.join(h.home, "gone", "original")) if saved == "link" else \
                        (open(cmd).read() == "# the user's own\n"), (there, saved)
                else:   # the user's own is still in backup/, and what is there now is untouched
                    assert left == lines[:1] and os.path.lexists(backup), (there, saved)
                    assert (os.readlink(cmd) == was) if was else (open(cmd).read() == "# newer\n"), (there, saved)


def test_uninstall_keeps_what_a_second_try_needs():
    """A file in the way of the user's own, or its backup gone: not done, so the line, the backup and
    the script that can try again stay, also with --purge. The same as install/tests/test_uninstall_keeps.sh."""
    for how, says in (("in the way", "something else is at"), ("backup gone", "is gone")):
        for purge in (False, True):
            with temp_home() as h:
                cmd = os.path.join(h.home, ".local", "bin", "discord")
                backup = os.path.join(h.root, "backup", "bin", "discord")
                os.makedirs(os.path.dirname(backup))
                write(cmd if how == "in the way" else os.path.join(h.home, "x"), "# newer\n")
                if how == "in the way":
                    write(backup, "# the user's own\n")
                line = f"restore\t{backup}\t{cmd}\n"
                write(os.path.join(h.root, "installer-undo"), line)
                for f in ("install.sh", "install.conf", "linux.json"):
                    write(os.path.join(h.root, f), "{}")
                err = io.StringIO()
                old = os.environ.get("CINDER_INSTALLER")
                os.environ["CINDER_INSTALLER"] = "1"   # (else it hands over to install.sh)
                try:
                    with contextlib.redirect_stderr(err):
                        linux.uninstall(h.root, purge=purge, force=True)
                finally:
                    os.environ.pop("CINDER_INSTALLER") if old is None else os.environ.__setitem__("CINDER_INSTALLER", old)
                assert sorted(os.listdir(h.root)) == [linux.MARKER] + (["backup"] if how == "in the way" else []) + \
                    ["install.conf", "install.sh", "installer-undo"], (how, purge)
                assert open(os.path.join(h.root, "installer-undo")).read() == line
                assert os.path.isfile(backup) == (how == "in the way") and says in err.getvalue()


def test_a_lost_record_is_not_nothing_to_do():
    """installer-undo missing or cut off: what linux_mode makes is found by itself. linux.json gone: saved
    menu entries of any desktop id go back. Nothing of the user's goes with backup/."""
    for undo in (None, "", "remove\t/x\nrestore\t/a\t/tmp/nowhere-cut"):
        with temp_home() as h:
            cmd = write(os.path.join(h.home, ".local", "bin", "discord"), "#!/bin/sh\n# cinder-install\n")
            backup = write(os.path.join(h.root, "backup", "bin", "discord"), "# the user's own\n")
            apps = linux.apps_dir()
            entry = write(os.path.join(apps, "dev.inimi.Cinder.desktop"), "X-Cinder=true\n")
            saved = write(os.path.join(h.root, "backup", "applications", "my.discord.desktop"), "[Desktop Entry]\nName=Mine\n")
            write(os.path.join(apps, "my.discord.desktop"), linux.MARK + "\n")
            write(os.path.join(h.root, "linux.json"), '{"desktop_id": "my.disc')
            linux.mark(h.root)
            if undo is not None:
                write(os.path.join(h.root, "installer-undo"), undo)
            with contextlib.redirect_stderr(io.StringIO()):
                linux.uninstall(h.root, purge=True, force=True)
            assert open(cmd).read() == "# the user's own\n" and not os.path.exists(entry)
            assert open(os.path.join(apps, "my.discord.desktop")).read() == "[Desktop Entry]\nName=Mine\n"
            assert not os.path.exists(backup) and not os.path.exists(saved)


def test_a_second_install_adds_a_backup_and_never_replaces_the_first():
    with temp_home() as h:
        name = linux.desktop_files({})[0]
        path = os.path.join(linux.apps_dir(), name)
        folder = os.path.join(h.root, "backup", "applications")
        for text in ("Name=First\n", "Name=Second\n", "Name=First\n"):
            write(path, text)                                   # the user's own, again and again
            linux.write_desktop(h.root, "/bin/cinder", {})
            assert linux.is_ours(path)
        assert {n: open(os.path.join(folder, n)).read() for n in os.listdir(folder)} == {
            name: "Name=First\n", name + ".kept-1": "Name=Second\n"}
        assert linux.remove_desktop(h.root, [*linux.desktop_files({}), *linux.saved_entries(h.root)]) == []
        assert open(path).read() == "Name=First\n" and os.listdir(folder) == [name + ".kept-1"]


def test_an_entry_that_cannot_be_saved_is_not_written_over():
    with temp_home() as h:
        paths = [write(os.path.join(linux.apps_dir(), n), f"Name={n}\n") for n in linux.desktop_files({})]
        real, seen = linux.keep.keep, []

        def fails_the_second_time(*a):
            seen.append(a)
            if len(seen) == 2:
                raise OSError(28, "No space left on device")
            return real(*a)
        linux.keep.keep = fails_the_second_time
        try:
            linux.write_desktop(h.root, "/bin/cinder", {})
            raise AssertionError("went on")
        except OSError:
            pass
        finally:
            linux.keep.keep = real
        for p in paths:
            assert open(p).read() == f"Name={os.path.basename(p)}\n"


def test_a_program_of_the_users_called_cinder_is_saved():
    for own in "#!/bin/sh\n# a render tool\n", "#!/bin/sh\npython3 patcher/linux.py --install\n":
        with temp_home() as h:
            launcher = write(os.path.join(h.home, ".local", "bin", "cinder"), own, 0o755)
            conf = {"python": "p", "cli": "c", "phoenix": "x", "runtime": "r", "version": "1"}
            for _ in range(2):
                with contextlib.redirect_stderr(io.StringIO()):
                    linux.write_launcher(conf, h.root)
            assert linux.is_our_launcher(launcher)
            assert os.listdir(os.path.join(h.root, "backup", "bin")) == ["cinder"]
            assert open(os.path.join(h.root, "backup", "bin", "cinder")).read() == own


def quiet_uninstall(h, purge):
    """(exit message or None, what it logged)"""
    err, code = io.StringIO(), None
    with contextlib.redirect_stderr(err):
        try:
            linux.uninstall(h.root, purge=purge, force=True)
        except SystemExit as e:
            code = str(e.code)
    return code, err.getvalue()


def test_the_backup_of_an_older_desktop_id_survives():
    """The id was changed while something of the user's was in the old entry's place: the backup of the old
    id is still in backup/ and linux.json only knows the new one."""
    for purge in (False, True):
        with temp_home() as h:
            write(os.path.join(h.root, "linux.json"), record(h.root, desktop_id="new.id"))
            write(os.path.join(linux.apps_dir(), "new.id.desktop"), linux.MARK + "\n")
            personal = write(os.path.join(linux.apps_dir(), "old.id.desktop"), "Name=Newer\n")
            saved = write(os.path.join(h.root, "backup", "applications", "old.id.desktop"), "[Desktop Entry]\nName=Mine\n")
            code, _ = quiet_uninstall(h, purge)
            assert "not uninstalled yet" in code and open(saved).read() == "[Desktop Entry]\nName=Mine\n" and open(personal).read() == "Name=Newer\n"
            os.remove(personal)
            assert quiet_uninstall(h, purge)[0] is None
            assert open(personal).read() == "[Desktop Entry]\nName=Mine\n"


def test_a_record_cut_short_is_known_as_cinders():
    from unittest.mock import patch
    with temp_home() as h:
        with patch.object(linux.os, "replace", side_effect=KeyboardInterrupt), patch.object(linux.os, "unlink"):
            try:
                linux.save_conf(h.root, {})
            except KeyboardInterrupt:
                pass
        assert len(os.listdir(h.root)) == 1, os.listdir(h.root)
        code, _ = quiet_uninstall(h, purge=True)
        assert code is None and not os.path.exists(h.root)


def a_launcher(root):
    """What `cinder` is after an install with this data folder."""
    conf = dict.fromkeys(("python", "cli", "phoenix", "runtime"), "/x")
    with tempfile.TemporaryDirectory() as t, contextlib.redirect_stderr(io.StringIO()):
        launcher = os.path.join(t, "cinder")
        linux.write_launcher({**conf, "launcher": launcher}, root)
        return open(launcher).read()


# What can be the `cinder` that an uninstall finds: its text, and whether it goes (linux.json names it, linux.json is lost).
LAUNCHERS = {
    "this install's": (lambda h: a_launcher(h.root), (True, True)),
    "another install's": (lambda h: a_launcher(other_install(h)), (False, False)),
    "from before the folder was moved": (lambda h: a_launcher(os.path.join(h.home, "old place")), (True, False)),
    "another program": (lambda h: "#!/usr/bin/python3\nfrom cinderclient import shell\n", (False, False)),
    "a script that installs Cinder": (lambda h: f"#!/bin/sh\n# mine\ndata={h.root}\npython3 patcher/linux.py --install\n", (False, False)),
}


def other_install(h):
    return os.path.dirname(write(os.path.join(h.home, "it's another", "linux.json"), '{"phoenix": "/x"}'))


def test_uninstall_deletes_only_the_command_of_its_own_install():
    """Found by linux.json (--bindir), in its usual place or on PATH once linux.json is lost. A file on PATH with that name
    can be anybody's, and there can be a second Cinder."""
    for what, (text, goes) in LAUNCHERS.items():
        for where in "usual place", "--bindir":
            for lost in (False, True):
                with temp_home() as h:
                    launcher = os.path.join(h.home, *([".local", "bin"] if where == "usual place" else ["tools"]), "cinder")
                    write(launcher, text(h), 0o755)
                    first = write(os.path.join(h.home, "first", "cinder"), "#!/bin/sh\n# a render tool\n", 0o755)
                    os.environ["PATH"] = os.pathsep.join(os.path.dirname(p) for p in (first, launcher))
                    write(os.path.join(h.root, "settings.json"), "{}")
                    write(os.path.join(h.root, linux.MARKER), "")
                    if not lost:
                        write(os.path.join(h.root, "linux.json"), json.dumps({"version": "1", "launcher": launcher}))
                    before = open(launcher).read()
                    code, said = quiet_uninstall(h, purge=False)
                    case = (what, where, "lost" if lost else "recorded")
                    assert code is None and os.path.isfile(first), case
                    assert os.path.exists(launcher) != goes[lost], case
                    assert goes[lost] or open(launcher).read() == before, case
                    if what == "another install's" and not lost:
                        assert f"{launcher} starts the Cinder in {other_install(h)}" in said, said


def test_only_what_cinder_makes_is_deleted():
    """In a folder shared with other things, also with --purge; links go themselves, not what they point at."""
    with temp_home() as h:
        for f in ("app/patcher/linux.py", "runtime/patch-source.txt", "settings.json", "userplugins/a/index.js", "vpcore.log",
                  "linux.json", "notes.txt", "keys/secret", "venv/mine.txt", "backup/unknown/x"):
            write(os.path.join(h.root, *f.split("/")), "x" if f != "linux.json" else "{}")
        outside = write(os.path.join(h.home, "themes-elsewhere", "a.css"), "x")
        if os.name != "nt":
            os.symlink(os.path.dirname(outside), os.path.join(h.root, "themes"))
        code, said = quiet_uninstall(h, purge=True)
        assert code is None and sorted(os.listdir(h.root)) == [linux.MARKER, "backup", "keys", "notes.txt", "venv"]
        assert "backup, keys, notes.txt, venv" in said
        assert os.path.isfile(outside) and os.path.isfile(os.path.join(h.root, "backup", "unknown", "x"))


def test_an_undo_list_cut_short_goes():
    from unittest.mock import patch
    for purge in (False, True):
        with temp_home() as h:
            write(os.path.join(h.root, "linux.json"), record(h.root))
            write(os.path.join(h.root, "installer-undo.new"), "remove\t/x")
            with patch.object(linux.os, "replace", side_effect=KeyboardInterrupt), patch.object(linux.os, "remove", side_effect=KeyboardInterrupt), \
                    contextlib.suppress(KeyboardInterrupt):   # (killed: it doesn't clean up either)
                linux.put_file(os.path.join(h.root, "installer-undo"), "remove\t/x\tcinder-install\n")
            write(os.path.join(h.root, ".installer-undo.mine.cinder-new"), "mine")
            assert len(os.listdir(h.root)) == 4, os.listdir(h.root)
            assert quiet_uninstall(h, purge)[0] is None
            assert sorted(os.listdir(h.root)) == [linux.MARKER, ".installer-undo.mine.cinder-new"], (purge, os.listdir(h.root))


def test_the_downloaded_maps_go():
    """Under the names Cinder gives them. Other files in that folder, and a link in its place, stay."""
    import mapapply
    name = mapapply.map_name({"channel": "stable", "platform": "linux", "arch": "x64", "build": "2.0.101989"})
    for purge in (False, True):
        with temp_home() as h:
            write(os.path.join(h.root, "linux.json"), record(h.root))
            maps = os.path.join(h.root, "maps")
            write(os.path.join(maps, name), "{}")
            write(os.path.join(maps, "tmpab12cd_3"), "{")
            assert quiet_uninstall(h, purge)[0] is None
            assert not os.path.lexists(maps), purge
        with temp_home() as h:
            write(os.path.join(h.root, "linux.json"), record(h.root))
            maps = os.path.join(h.root, "maps")
            theirs = ["Town.json", "my-map.json", "notes.txt", "tmpab12cd_3.txt"]
            for n in (name, *theirs):
                write(os.path.join(maps, n), "")
            code, said = quiet_uninstall(h, purge)
            assert code is None and sorted(os.listdir(maps)) == theirs and os.path.join("maps", "notes.txt") in said, (purge, said)
        with temp_home() as h:
            write(os.path.join(h.root, "linux.json"), record(h.root))
            write(os.path.join(h.home, "elsewhere", name), "{}")
            try:
                os.symlink(os.path.join(h.home, "elsewhere"), os.path.join(h.root, "maps"))
            except OSError:     # (Windows without the right to make links)
                continue
            quiet_uninstall(h, purge)
            assert os.path.isfile(os.path.join(h.home, "elsewhere", name)) and os.path.islink(os.path.join(h.root, "maps"))


def test_only_cinders_own_unfinished_backups_are_deleted():
    """A copy that was cut short (keep.PART) goes, under the names Cinder uses. Any other file that ends like that
    is somebody's, in a folder of theirs, in Cinder's, and behind a link."""
    for purge in (False, True):
        for linked in (False, True) if os.name != "nt" else (False,):
            with temp_home() as h:
                write(os.path.join(h.root, "linux.json"), record(h.root, desktop_id="my.id"))
                write(os.path.join(h.root, "settings.json"), "{}")
                backup = os.path.join(h.root, "backup")
                cinders = [os.path.join(backup, *n.split("/")) for n in
                           ("bin/cinder.part", "bin/discord.part", "applications/my.id.desktop.part", "applications/my.id.url-handler.desktop.part",
                            "bin/cinder.0a1b2c3d.part", "applications/my.id.desktop.0a1b2c3d.part")]
                theirs = [os.path.join(backup, *n.split("/")) for n in
                          ("films/holiday.part", "films/holiday.txt", "films/cinder.part", "bin/tool.part", "bin/cinder.mine.part", "applications/notes.part",
                           "applications/other.id.desktop.part", "cinder.part")]
                if linked:   # Cinder's names, but the folder is elsewhere
                    away = [write(os.path.join(h.home, "elsewhere", n), "mine") for n in ("cinder.part", "discord.part")]
                    os.makedirs(backup)
                    os.symlink(os.path.dirname(away[0]), os.path.join(backup, "bin"))
                    cinders, theirs = [p for p in cinders if os.sep + "bin" + os.sep not in p], [p for p in theirs if os.sep + "bin" + os.sep not in p] + away
                for p in cinders + theirs:
                    write(p, "mine")
                assert quiet_uninstall(h, purge)[0] is None
                assert [p for p in cinders if os.path.lexists(p)] == [] and [p for p in theirs if not os.path.isfile(p)] == [], (purge, linked)


def test_only_saved_menu_entries_go_back():
    """What else is in backup/applications is somebody's: it is neither moved nor deleted, and the log names it."""
    for lost in (False, True):
        for purge in (False, True):
            with temp_home() as h:
                write(os.path.join(h.root, linux.MARKER), "")
                write(os.path.join(h.root, "linux.json"), "{" if lost else record(h.root, desktop_id="my.id"))
                folder = os.path.join(h.root, "backup", "applications")
                entry = "[Desktop Entry]\nName=Mine\n"
                saved = [write(os.path.join(folder, n), entry) for n in ("my.id.desktop", "older.id.desktop", "older.id.url-handler.desktop")]
                theirs = [write(os.path.join(folder, *n.split("/")), text) for n, text in (
                    ("notes.txt", "mine"), ("notes", entry), ("letter.desktop", "Dear Alice,\n"), ("my.id.desktop.kept-1", entry),
                    ("a folder.desktop/x", "mine"), ("films/a.desktop", entry))]
                code, said = quiet_uninstall(h, purge)
                assert code is None, code
                assert [p for p in saved if os.path.lexists(p)] == [] and [p for p in theirs if not os.path.isfile(p)] == [], (lost, purge)
                assert sorted(os.listdir(linux.apps_dir())) == sorted(os.path.basename(p) for p in saved)
                assert "still in" in said and os.path.join("backup", "applications", "notes.txt") in said


def test_nothing_is_moved_or_deleted_behind_a_link():
    """backup, or a folder in it, is a link to somebody else's folder: everything in there stays, also what has a name
    of Cinder's. When it can be the user's own from before Cinder, that is said, and a second try finishes once the
    folder itself is there."""
    if os.name == "nt":
        return   # (links: posix)
    entry = "[Desktop Entry]\nName=Mine\n"
    files = {"bin/discord": "# mine\n", "bin/cinder": "# mine\n", "bin/discord.part": "x", "bin/cinder.part": "x",
             "applications/my.id.desktop": entry, "applications/older.id.desktop": entry, "applications/my.id.desktop.part": "x"}
    for linked in ("backup", "backup/bin", "backup/applications"):
        for purge in (False, True):
            with temp_home() as h:
                write(os.path.join(h.root, "linux.json"), record(h.root, desktop_id="my.id"))
                write(os.path.join(h.root, "settings.json"), "{}")
                away = os.path.join(h.home, "elsewhere")
                sub = linked[len("backup/"):]
                behind = {n[len(sub) + 1:] if sub else n: text for n, text in files.items() if n.startswith(sub)}
                for n, text in behind.items():
                    write(os.path.join(away, *n.split("/")), text)
                link = os.path.join(h.root, *linked.split("/"))
                os.makedirs(os.path.dirname(link), exist_ok=True)
                os.symlink(away, link)
                bindir, apps = os.path.join(h.home, ".local", "bin"), linux.apps_dir()
                code, said = quiet_uninstall(h, purge)
                for n, text in behind.items():
                    assert open(os.path.join(away, *n.split("/"))).read() == text, (linked, purge, n)
                assert not [p for d in (bindir, apps) if os.path.isdir(d) for p in os.listdir(d)], (linked, purge)
                assert f"{link} is a link" in said, said
                if linked != "backup/bin":
                    assert "not uninstalled yet" in code, code
                os.remove(link)   # what the message says
                shutil.copytree(away, link)
                quiet_uninstall(h, purge)
                want = {}
                if linked != "backup/applications":
                    want.update({os.path.join(bindir, n): "# mine\n" for n in ("discord", "cinder")})
                if linked != "backup/bin":
                    want.update({os.path.join(apps, n): entry for n in ("my.id.desktop", "older.id.desktop")})
                for p, text in want.items():
                    assert open(p).read() == text, (linked, purge, p)
                for n, text in behind.items():
                    assert open(os.path.join(away, *n.split("/"))).read() == text, (linked, purge, n)


def test_nothing_is_saved_behind_a_link():
    """The other way round: an install that would have to save the user's own there changes nothing."""
    if os.name == "nt":
        return   # (links: posix)
    for linked in ("backup", "backup/bin", "backup/applications"):
        with temp_home() as h:
            away = os.path.join(h.home, "elsewhere")
            os.makedirs(away)
            link = os.path.join(h.root, *linked.split("/"))
            os.makedirs(os.path.dirname(link), exist_ok=True)
            os.symlink(away, link)
            cmd = write(os.path.join(h.home, ".local", "bin", "cinder"), "# mine\n")
            entry = write(os.path.join(linux.apps_dir(), "com.discord.libdiscord.desktop"), "[Desktop Entry]\n")
            conf = {"python": "p", "cli": "c", "phoenix": "x", "runtime": "r", "version": "1"}
            for sub, save, path in (("bin", lambda: linux.write_launcher(conf, h.root), cmd),
                                    ("applications", lambda: linux.write_desktop(h.root, cmd, conf), entry)):
                if linked not in ("backup", f"backup/{sub}"):
                    continue
                was = open(path).read()
                try:
                    save()
                except OSError as e:
                    assert f"{link} is a link" in str(e)
                else:
                    raise AssertionError((linked, sub))
                assert open(path).read() == was and os.listdir(away) == []


def test_a_folder_in_place_of_a_backup_is_not_moved():
    """Cinder saves files and links."""
    with temp_home() as h:
        write(os.path.join(h.root, linux.MARKER), "")
        inside = [write(os.path.join(h.root, "backup", "bin", n, "x"), "mine") for n in ("discord", "cinder")]
        _, said = quiet_uninstall(h, purge=True)
        assert all(os.path.isfile(p) for p in inside) and said.count("is not a file") == 2, said
        assert not os.path.exists(os.path.join(h.home, ".local", "bin", "discord"))
        assert not os.path.exists(os.path.join(h.home, ".local", "bin", "cinder"))


def test_a_desktop_id_with_a_path_touches_nothing():
    with temp_home() as h:
        mine = write(os.path.join(h.home, "docs", "mine.desktop"), "[Desktop Entry]\nExec=/x/cinder %U\n")
        for i in (mine[:-len(".desktop")], "../../../docs/mine"):
            write(os.path.join(h.root, "linux.json"), json.dumps({"desktop_id": i}))
            assert linux.desktop_files(linux.load_conf(h.root)) == ()
            assert quiet_uninstall(h, purge=True)[0] is None and os.path.isfile(mine)


def test_somebody_elses_entry_for_a_cinder_stays():
    """linux.json is gone, so every menu entry is looked at: one that starts another program called cinder is not Cinder's."""
    with temp_home() as h:
        apps = linux.apps_dir()
        mine = write(os.path.join(apps, "render.desktop"), '[Desktop Entry]\nExec="/opt/render/cinder" %U\n')
        ours = write(os.path.join(apps, "old.id.desktop"), f'[Desktop Entry]\nExec="{linux.launcher_path()}" %U\n')
        write(os.path.join(h.root, linux.MARKER), "")
        write(os.path.join(h.root, "settings.json"), "{}")
        assert quiet_uninstall(h, purge=False)[0] is None
        assert os.path.isfile(mine) and not os.path.exists(ours)


def test_a_custom_folder_with_other_things_is_not_taken():
    """An install into another program's folder would use its themes, and --purge would delete them later."""
    if os.name != "posix":
        return
    with temp_home() as h:
        h.root = os.environ["CINDER_DATA_DIR"] = os.path.join(h.home, "other program")
        os.mkdir(h.root, 0o700)
        theme = write(os.path.join(h.root, "themes", "mine.css"), "mine")
        said = refused(fake_install, h, False)
        assert "holds other files" in said and os.listdir(h.root) == ["themes"], said
        subprocess.run(["sh", "-c", said.split("\n")[-1]], check=True, timeout=30)      # (the user says it is Cinder's)
        with contextlib.redirect_stderr(io.StringIO()):
            fake_install(h, checkout=False)
            assert linux.uninstall(h.root, purge=False, force=True) == 0
            assert sorted(os.listdir(h.root)) == [linux.MARKER, "themes"] and os.path.isfile(theme)
            fake_install(h, checkout=False)                  # only settings are left: still Cinder's
            assert linux.uninstall(h.root, purge=False, force=True) == 0
            assert linux.uninstall(h.root, purge=True, force=True) == 0
        assert not os.path.exists(h.root)


def test_the_installer_does_not_touch_another_programs_folder():
    """Private and the user's own, but not Cinder's: also an uninstall takes no install.sh or paused from it."""
    if not sys.platform.startswith("linux"):
        return
    for linked in (False, True):
        with temp_home() as h:
            real = os.path.join(h.home, "other")
            for n in ("install.sh", "paused", "settings.json", "themes/a.css"):
                write(os.path.join(real, *n.split("/")), "mine")
            os.chmod(real, 0o700)
            launcher = write(os.path.join(h.home, ".local", "bin", "cinder"), "# linux.py --install\n", 0o755)
            env = {"CINDER_DATA_DIR": real}
            if linked:                                       # the default folder is a link to it
                os.rmdir(h.root)
                os.symlink(real, h.root)
                env = {}
            for args in (("--yes",), ("--update", "--yes"), ("--uninstall", "--yes"), ("--uninstall", "--purge", "--yes")):
                rc, said = installer(h, *args, **env)
                assert rc == 1 and "holds other files" in said and "install.log" not in said, (args, said)
                assert sorted(os.listdir(real)) == ["install.sh", "paused", "settings.json", "themes"], args
            assert os.path.isfile(launcher)


def everything(top):
    """{path: content, or where a link leads} of all files, and the modes of the folders."""
    out = {}
    for d, dirs, files in os.walk(top):
        out[d] = os.stat(d).st_mode
        for p in (os.path.join(d, n) for n in files + [x for x in dirs if os.path.islink(os.path.join(d, x))]):
            out[p] = os.readlink(p) if os.path.islink(p) else open(p, "rb").read()
    return out


def test_an_uninstall_without_a_proof_changes_nothing_at_all():
    """Another program's folder with a backup/ like Cinder's: nothing leaves it, and the Cinder elsewhere stays whole."""
    for purge in (False, True):
        with temp_home() as h:
            other = os.path.join(h.home, "dotfiles")
            for n in ("notes.txt", "settings.json", "linux.json", "backup/bin/discord", "backup/bin/cinder", "backup/applications/foo.desktop",
                      f"backup/applications/{linux.DEFAULT_DESKTOP_ID}.desktop", "backup/bin/x.part"):
                write(os.path.join(other, *n.split("/")), "mine")
            conf = json.loads(record(h.root, python="p"))
            with contextlib.redirect_stderr(io.StringIO()):
                linux.write_desktop(h.root, linux.write_launcher(conf, h.root), conf)
            before = everything(h.home)
            h.root = other
            err = io.StringIO()
            with contextlib.redirect_stderr(err):
                assert linux.uninstall(other, purge=purge, force=True) == 1
            assert everything(h.home) == before and "nothing else was changed" in err.getvalue() and "touch -- " in err.getvalue()


def test_the_programs_themselves_leave_a_foreign_folder_alone():
    """linux.py and install.sh as they are started, with CINDER_DATA_DIR on somebody else's private folder: a backup in it is not
    "put back", and another program's linux.json proves nothing. Every file stays where it is, and nothing new appears."""
    if not sys.platform.startswith("linux"):
        return
    backup = {"notes.txt": "notes", "backup/applications/foo.desktop": "[Desktop Entry]\n", "backup/bin/discord": "mine", "backup/bin/cinder": "mine"}
    config = {"settings.json": "{}", "themes/dark.css": "x"}
    theirs = {"phoenix": "/px", "python": "/py", "cli": "/elsewhere/app/patcher/linux.py", "runtime": "/elsewhere/app/libcinder.so"}
    for files in (backup, {**config, "linux.json": '{"wm": "sway"}'}, {**config, "linux.json": json.dumps(theirs)}, {**backup, "linux.json": '{"wm": "sway"}'}):
        for purge in ((), ("--purge",)):
            with temp_home() as h:
                folder = os.path.join(h.home, "theirs")
                for n, text in files.items():
                    write(os.path.join(folder, *n.split("/")), text)
                os.chmod(folder, 0o700)
                for d in (".local/bin", ".local/share/applications", "no release"):
                    os.makedirs(os.path.join(h.home, *d.split("/")), exist_ok=True)
                before = everything(h.home)
                r = subprocess.run([sys.executable, os.path.join(PATCHER, "linux.py"), "--uninstall", *purge], capture_output=True, text=True, timeout=60,
                                   env={"HOME": h.home, "PATH": os.environ["PATH"], "CINDER_DATA_DIR": folder, "PYTHONDONTWRITEBYTECODE": "1"})
                assert r.returncode == 1 and "nothing else was changed" in r.stderr and "restored" not in r.stderr, (files, r)
                assert everything(h.home) == before, (files, purge, r)
                rc, said = installer(h, "--uninstall", "--yes", *purge, CINDER_DATA_DIR=folder)
                assert rc == 1 and "holds other files" in said and {k: v for k, v in everything(h.home).items() if k != h.home} == \
                    {k: v for k, v in before.items() if k != h.home}, (files, purge, said)


def test_another_program_in_the_default_folder_is_left_alone():
    """~/.local/share/cinder of a program that isn't this one. The same from a checkout, from a bundle and with install.sh."""
    if not sys.platform.startswith("linux"):
        return
    for mode in (0o700, 0o755):
        with temp_home() as h:
            for n, text in (("linux.json", '{"wm": "sway"}'), ("install.conf", "version=3.1\n"), ("install.sh", "#!/bin/sh\n"), ("paused", "x"),
                            ("install.log", "log"), ("settings.json", '{"plugins": {"blur": {"enabled": true}}}'), ("themes/a.css", "x"),
                            ("vpcore.log", "x"), ("backup/bin/cinder", "x")):
                write(os.path.join(h.root, *n.split("/")), text)
            os.chmod(h.root, mode)
            before = everything(h.root)
            for checkout in (False, True):
                said = refused(fake_install, h, checkout)
                assert "holds other files" in said and "CINDER_DATA_DIR" in said and everything(h.root) == before, (mode, said)
            for option in ("--uninstall", "--purge"):
                try:
                    with contextlib.redirect_stderr(io.StringIO()):
                        assert run_main(option) == 1
                except SystemExit as e:
                    assert "holds other files" in str(e.code)
                assert everything(h.root) == before, (mode, option)
            for args in (("--yes",), ("--update", "--yes"), ("--uninstall", "--yes"), ("--uninstall", "--purge", "--yes")):
                rc, said = installer(h, *args)
                assert rc == 1 and "holds other files" in said and "CINDER_DATA_DIR" in said and everything(h.root) == before, (mode, args, said)
            os.environ["CINDER_DATA_DIR"] = h.root = os.path.join(h.home, "another")   # the way out
            with contextlib.redirect_stderr(io.StringIO()):
                fake_install(h, checkout=False)


def test_an_older_cinder_in_the_default_folder_is_known_by_its_files():
    """No marker: installs up to now had none. Each of these alone, as an install or an uninstall that kept the settings left it."""
    if not sys.platform.startswith("linux"):
        return
    settings = json.dumps({"plugins": {"Cinder": {"welcomeSeen": True}}})
    checked = json.dumps({"schema": 1, "state": "idle", "mode": "notify", "current": "0.15.0", "checked": "2026-01-01T00:00:00Z", "checked_at": 1767225600.0})
    for name, text in (("linux.json", None), ("install.sh", INSTALLER), ("settings.json", settings), ("update.json", checked),
                       *((n, "12:00:00.000 js: ready\n12:00:00.001 vpcore loaded: pid=4711 exe_base=0x1\n") for n in ("vpcore.log", "cindercore.log"))):
        for mode in (0o700, 0o755):
            with temp_home() as h:
                write(os.path.join(h.root, name), text or record(h.root, dev=False, installed=1))
                write(os.path.join(h.root, "themes", "a.css"), "x")
                os.chmod(h.root, mode)
                assert linux.proof(h.root), name
                os.environ["CINDER_INSTALLER"] = "1"                # (else the uninstall is install.sh's)
                rc, said = installer(h, "--yes")                    # (it goes on until there is no release)
                assert "holds other files" not in said and "not yours" not in said, (name, said)
                assert linux.proof(h.root), (name, os.listdir(h.root), said)
                with contextlib.redirect_stderr(io.StringIO()):
                    fake_install(h, checkout=False)
                    assert linux.uninstall(h.root, purge=True, force=True) == 0
                assert [n for n in os.listdir(h.root) if n not in ("install.sh", linux.MARKER)] == [] if os.path.isdir(h.root) else True, os.listdir(h.root)
    with temp_home() as h:                                          # the same files in a folder of another name prove nothing
        for name, text in (("install.sh", INSTALLER), ("settings.json", settings), ("vpcore.log", "vpcore loaded: pid=1\n")):
            write(os.path.join(h.home, "Downloads", name), text)
        assert not linux.is_cinders(os.path.join(h.home, "Downloads"))
    for text in ("{}", '{"schema": 1, "state": "idle"}', '{"schema": "1", "state": "idle", "mode": "auto", "current": "1", "checked_at": 1}',
                 '{"schema": 1, "state": 2, "mode": "auto", "current": "1", "checked_at": 1}', "[]"):
        with temp_home() as h:                                      # another program's update.json
            write(os.path.join(h.root, "update.json"), text)
            assert not linux.is_cinders(h.root) and "holds other files" in installer(h, "--yes")[1], text


SETTINGS_WRITER = """// settings.json as core/settings.cpp writes it: at the first start, and after the welcome window
#include <cstdarg>
#include <chrono>
#include <cstdlib>
#include <fstream>
#include <iterator>
#include <string>
#include <thread>
#include "core/settings.h"
nlohmann::json cinder_default_settings() { return {{"plugins", nlohmann::json::object()}}; }   // (no plugin is registered yet)
void vp_log(const char*, ...) {}
int main(int argc, char** argv) {
    std::string seen;
    cinder_settings_init(argv[1]);
    if (argc > 2) cinder_setting_set("Cinder", "welcomeSeen", nlohmann::json::parse("true"));
    for (int i = 0; i < 200; i++) {   // (another thread writes it)
        std::ifstream f(argv[1]);
        seen.assign(std::istreambuf_iterator<char>(f), {});
        if (seen.find(argc > 2 ? "welcomeSeen" : "plugins") != std::string::npos) std::_Exit(0);
        std::this_thread::sleep_for(std::chrono::milliseconds(50));
    }
    std::_Exit(1);
}
"""


def test_settings_that_cinder_really_wrote():
    """The first settings.json is {"plugins": {}}: it proves nothing, and the message says how to go on. With one of Cinder's
    own settings in it it does. Another program's "plugins" never do."""
    if not sys.platform.startswith("linux"):
        return
    if not shutil.which("g++"):
        raise unittest.SkipTest("no g++")
    runtime = os.path.join(os.path.dirname(PATCHER), "runtime")
    with temp_home() as h:
        source, program = write(os.path.join(h.home, "writer.cpp"), SETTINGS_WRITER), os.path.join(h.home, "writer")
        subprocess.run(["g++", "-std=c++20", "-O1", "-pthread", "-ffunction-sections", "-Wl,--gc-sections", "-I.", "-Ithird_party/json",
                        "-Iplatform/linux/include", source, "core/settings.cpp", "platform/linux/platform_linux.cpp", "-o", program],
                       cwd=runtime, check=True, timeout=600)
        os.chmod(h.root, 0o700)
        path = os.path.join(h.root, "settings.json")
        for more, ours in (([], False), (["welcomeSeen"], True)):
            subprocess.run([program, path, *more], check=True, timeout=60)
            with open(path) as f:
                assert ("Cinder" in json.load(f)["plugins"]) == ours
            rc, said = installer(h, "--yes")
            assert linux.is_cinders(h.root) == ours and ("holds other files" not in said) == ours, said
            assert ours or "settings that an older Cinder left there" in said and "touch -- " in said, said
            for n in os.listdir(h.root):
                if n != "settings.json":
                    os.remove(os.path.join(h.root, n))
        for text in ({"Cinder": True}, {"Cinder": {}}, {"Cinder": {"welcomeSeen": "yes"}}, {"Cinder": {"loadingQuotes": 1}}, {"MessageLogger": {"enabled": True}}, []):
            write(path, json.dumps({"plugins": text}))
            assert not linux.is_cinders(h.root) and "holds other files" in installer(h, "--yes")[1], text


def test_a_purge_that_could_not_finish_still_knows_the_folder():
    """What proved the folder goes first. The second try has to know it all the same."""
    from unittest import mock
    if not sys.platform.startswith("linux"):
        return
    checked = json.dumps({"schema": 1, "state": "idle", "mode": "notify", "current": "0.15.0", "checked_at": 1767225600.0})
    for name, text in (("update.json", checked), ("updates/0.15.0/bundle/patcher/linux.py", "x"), ("vpcore.log", "vpcore loaded: pid=1\n")):
        with temp_home() as h:
            write(os.path.join(h.root, *name.split("/")), text)
            theme = write(os.path.join(h.root, "themes", "a.css"), "x")
            with mock.patch.object(linux, "mounted_in", lambda p: p == os.path.join(h.root, "themes")), contextlib.redirect_stderr(io.StringIO()):
                assert linux.uninstall(h.root, purge=True, force=True) == 1
            assert os.path.isfile(theme) and not os.path.exists(os.path.join(h.root, *name.split("/"))) and linux.proof(h.root), name
            with contextlib.redirect_stderr(io.StringIO()):
                assert linux.uninstall(h.root, purge=True, force=True) == 0
            assert not os.path.exists(h.root), name


def test_an_uninstall_that_left_a_file_of_the_users_can_be_repeated_and_installed_over():
    """A whole install with files of the user's in its folder. The uninstall leaves them, and after it the folder is still
    known: a second uninstall, install.sh and a new install go on, and the files stay."""
    if not sys.platform.startswith("linux"):
        return
    for purge in (False, True):
        with temp_home() as h:
            with contextlib.redirect_stderr(io.StringIO()):
                fake_install(h, checkout=False)
            theirs = [write(os.path.join(h.root, *n.split("/")), "mine") for n in ("notes.txt", "runtime/song.mp3")]
            for again in range(2):
                with contextlib.redirect_stderr(io.StringIO()):
                    for _ in range(2):
                        assert linux.uninstall(h.root, purge=purge, force=True) == 0, (purge, again)
                        assert sorted(os.listdir(h.root)) == [linux.MARKER, "notes.txt", "runtime"] and linux.proof(h.root), os.listdir(h.root)
                for args in (("--uninstall", "--yes"), ("--uninstall", "--purge", "--yes")):
                    rc, said = installer(h, *args)
                    assert rc == 0 and "Nothing to do" in said, (args, said)
                rc, said = installer(h, "--yes")                    # (it goes on until there is no release)
                assert "holds other files" not in said, said
                for name in ("install.log", "progress.txt", "progress-detail.txt"):     # (what these runs wrote)
                    with contextlib.suppress(FileNotFoundError):
                        os.remove(os.path.join(h.root, name))
                assert [open(p).read() for p in theirs] == ["mine", "mine"]
                with contextlib.redirect_stderr(io.StringIO()):
                    fake_install(h, checkout=False)
            for p in theirs:
                os.remove(p)
            with contextlib.redirect_stderr(io.StringIO()):
                assert linux.uninstall(h.root, purge=True, force=True) == 0
            assert not os.path.exists(h.root)                       # (without them nothing is left)


def test_a_shell_without_patterns_sees_the_files_too():
    """bash takes noglob from an exported SHELLOPTS."""
    if not sys.platform.startswith("linux") or not shutil.which("bash"):
        return
    script = os.path.join(os.path.dirname(PATCHER), "install", "install.sh")
    with temp_home() as h:
        notes = write(os.path.join(h.root, "notes.txt"), "mine")
        r = subprocess.run([shutil.which("bash") or "bash", script, "--yes"], stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60,
                           env={"HOME": h.home, "PATH": os.environ["PATH"], "TMPDIR": h.home, "SHELLOPTS": "noglob", "CINDER_ALLOW_LOCAL": "1",
                                "CINDER_BASE_URL": os.path.join(h.home, "no release")})
        said = r.stdout + r.stderr
        assert r.returncode == 1 and "holds other files" in said and "--purge deletes them: touch -- " in said, said
        assert os.listdir(h.root) == ["notes.txt"] and os.path.isfile(notes)


def test_a_command_of_a_cinder_that_is_gone_stops_nothing():
    """`cinder` is for Y, and the menu entry too or not. Only the entry stops an uninstall of X, when Y really holds a Cinder
    or its disk may only be away. The command alone stops nothing, and it stays in those cases."""
    if not sys.platform.startswith("linux"):
        return
    for kind, there in (("there", True), ("empty", False), ("log", False), ("gone", False), ("link", True), ("disk", True)):
        for with_entry in (False, True):
            stops = with_entry and there
            with temp_home() as h, tempfile.TemporaryDirectory() as tmp:   # (tmp: a dry run writes its log there)
                x, y = h.root, os.path.join(h.home, "media", "disk", "cinder data")
                with contextlib.redirect_stderr(io.StringIO()):
                    fake_install(h, checkout=False)
                conf = linux.load_conf(x)
                launcher = os.path.join(h.home, "bin", "cinder") if with_entry else linux.launcher_path()
                y_conf = {**json.loads(record(y)), "launcher": launcher, "desktop_id": "com.discord.libdiscord"}
                with contextlib.redirect_stderr(io.StringIO()):
                    linux.write_launcher(y_conf, y)
                    if with_entry:
                        conf["desktop_id"] = "com.discord.libdiscord"
                        linux.save_conf(x, conf)
                        write(os.path.join(linux.apps_dir(), "com.discord.libdiscord.desktop"), f'[Desktop Entry]\n{linux.MARK}\nExec="{launcher}" %U\n')
                write(os.path.join(h.home, ".local", "bin", "discord"), "#!/bin/sh\n# cinder-install\n")
                os.makedirs(os.path.dirname(y) if kind != "disk" else os.path.dirname(os.path.dirname(y)))
                if kind == "there":
                    write(y_conf["cli"], "")
                elif kind == "empty":
                    os.mkdir(y)
                elif kind == "log":
                    write(os.path.join(y, "install.log"), "no network")
                elif kind == "gone":
                    write(os.path.join(os.path.dirname(y), "other"), "")
                elif kind == "link":
                    os.symlink("/nowhere/at all", y)
                os.makedirs(os.path.join(h.home, "no release"), exist_ok=True)
                before = everything(h.home)
                why = linux.other_install(x, linux.load_conf(x))
                assert bool(why) == stops, (kind, with_entry, why)
                for more in (("--dry-run",), ()):
                    rc, said = installer(h, "--uninstall", "--yes", *more, CINDER_DATA_DIR=x, TMPDIR=tmp)
                    assert ("belongs to the Cinder in" in said) == stops, (kind, with_entry, said)
                    if stops:
                        assert rc == 1 and everything(h.home) == before and ("Dry run" in said) == bool(more), (kind, said)
                        assert (f"CINDER_DATA_DIR='{x}' " in said) == (kind == "there") and ("disk connected" in said) == (kind != "there"), said
                assert stops or rc == 0 and not os.path.exists(os.path.join(x, "app")), (kind, said)
                assert with_entry or os.path.exists(launcher) == there, (kind, said)


def test_an_entry_of_another_cinder_is_found_under_every_name():
    """X's record names the entry, or the user's own one with that name is saved in X, or X's record is lost."""
    if not sys.platform.startswith("linux"):
        return
    for name, how in (("my.id.desktop", "id"), ("my.id.url-handler.desktop", "id"), ("discord.desktop", "saved"), ("discord.desktop", "lost"),
                      ("discord.desktop", "none"), ("my.id.url-handler.desktop", "links off"),
                      (linux.linux_desktop.HANDLER, "links on"), (linux.linux_desktop.HANDLER, "next to it")):
        with temp_home() as h:
            x, y = h.root, os.path.join(h.home, "another")
            write(os.path.join(x, "app", "patcher", "linux.py"), "")
            write(os.path.join(x, linux.MARKER), "")
            if how != "lost":
                more = {"links off": {"links": False}, "links on": {"links": True, "desktop_id": "none"}, "next to it": {"desktop_id": "none"}}
                write(os.path.join(x, "linux.json"), record(x, **{"desktop_id": "my.id", **more.get(how, {})}))
            other = how not in ("none", "links off", "next to it")   # (X would remove an entry of that name)
            if how == "saved":
                write(os.path.join(x, "backup", "applications", name), "[Desktop Entry]\nName=Mine\n")
            launcher = os.path.join(h.home, "tools", "cinder")
            with contextlib.redirect_stderr(io.StringIO()):
                linux.write_launcher({**json.loads(record(y)), "launcher": launcher}, y)
            write(os.path.join(y, "app", "patcher", "linux.py"), "")
            write(os.path.join(y, "linux.json"), record(y))
            entry = write(os.path.join(linux.apps_dir(), name), f'[Desktop Entry]\n{linux.MARK}\nExec="{launcher}" %U\n')
            why = linux.other_install(x, linux.load_conf(x))
            assert (f"{entry} belongs to the Cinder in {y}" in (why or "")) == other, (name, how, why)
            rc, said = installer(h, "--uninstall", "--yes", "--dry-run", CINDER_DATA_DIR=x)
            assert ("belongs to the Cinder in" in said) == other and rc == other, (name, how, said)
            # (Discord's own package has discord.desktop: the record then names it, and linux.py's desktop_files does)
            if how == "none":
                write(os.path.join(x, "linux.json"), record(x, desktop_id="my.id", menu_entry=name))
                rc, said = installer(h, "--uninstall", "--yes", "--dry-run", CINDER_DATA_DIR=x)
                assert rc == 1 and f"belongs to the Cinder in {y}" in said, said


def test_the_script_finds_the_command_as_linux_py_does():
    """own_command of install.sh and lost_launcher here, for every kind of `cinder` on PATH and in its usual place."""
    if not sys.platform.startswith("linux"):
        return
    script = os.path.join(os.path.dirname(PATCHER), "install", "install.sh")
    for what, (text, _) in LAUNCHERS.items():
        for where in (".local", "bin"), ("tools",):
            with temp_home() as h:
                launcher = write(os.path.join(h.home, *where, "cinder"), text(h), 0o755)
                path = os.pathsep.join((os.path.join(h.home, "none"), "tools", os.path.dirname(launcher), os.environ["PATH"]))
                with open(script, encoding="utf-8") as f:
                    lib = write(os.path.join(h.home, "lib.sh"), "".join(f.read().splitlines(True)[:-1]))
                r = subprocess.run([shutil.which("sh") or "sh", "-c", '. "$1"; home=$HOME bindir=$HOME/.local/bin; own_command "$2"; echo; '
                                    'launcher_of "$3" "$2" && echo own; launcher_of "$3" "$2" 1 && echo recorded; :', "sh", lib, h.root, launcher],
                                   env={"HOME": h.home, "PATH": path}, capture_output=True, text=True, timeout=60)
                os.environ["PATH"] = path
                want = [linux.lost_launcher(h.root)] + ["own"] * linux.is_launcher_of(launcher, h.root) + \
                    ["recorded"] * linux.is_launcher_of(launcher, h.root, recorded=True)
                assert r.stdout.splitlines() == want and not r.stderr, (what, where, r, want)


def test_the_installer_stops_before_a_data_folder_it_cannot_use():
    """The default folder is a link to a disk that is away, a file, or cannot be listed: nothing is changed first."""
    if not sys.platform.startswith("linux") or os.geteuid() == 0:
        return
    for kind, words in (("link", "Is its disk connected"), ("file", "is not a folder"), ("closed", "cannot be read")):
        with temp_home() as h:
            os.rmdir(h.root)
            if kind == "link":
                os.symlink(os.path.join(h.home, "disk", "cinder"), h.root)
            elif kind == "file":
                write(h.root, "mine")
            else:
                write(os.path.join(h.root, "notes"), "mine")
                os.chmod(h.root, 0o300)
            discord = write(os.path.join(h.home, ".local", "bin", "discord"), "#!/bin/sh\n# cinder-install\n")
            write(os.path.join(h.home, ".local", "bin", "cinder"), "#!/bin/sh\n# linux.py --install\n")
            for args in (("--yes",), ("--update", "--yes"), ("--uninstall", "--yes"), ("--uninstall", "--purge", "--yes")):
                rc, said = installer(h, *args)
                assert rc == 1 and words in said and "Nothing was changed" in said and os.path.isfile(discord), (kind, args, said)
            if kind == "closed":
                code, said = quiet_uninstall(h, purge=True)         # (linux.py on its own: a `touch` would not help here)
                assert code is None and "cannot be read" in said and "touch -- " not in said and "nothing else was changed" in said, said
                os.chmod(h.root, 0o700)


def test_a_cinder_installed_with_sudo_can_be_removed():
    """In root's own home an uninstall goes on, an install doesn't. In the user's home the message names the way out."""
    if not sys.platform.startswith("linux") or os.geteuid() == 0:
        return
    from unittest import mock
    real = os.stat
    roots = lambda *tops: lambda p, *a, **k: (types.SimpleNamespace(st_uid=0, st_mode=real(p, *a, **k).st_mode)   # noqa: E731
                                              if p in tops else real(p, *a, **k))
    with temp_home() as h:
        for n in ("libcinder.so", "VERSION"):
            write(os.path.join(h.root, "app", n), "")
        for by in ("SUDO_USER", "DOAS_USER", "PKEXEC_UID"):
            with mock.patch.object(linux.os, "geteuid", lambda: 0), mock.patch.object(linux.os, "stat", roots(h.home)), \
                    mock.patch.dict(os.environ, {by: "1000"}):
                linux.refuse_sudo(install=False)
                assert "without sudo" in refused(linux.refuse_sudo, True), by
        with mock.patch.object(linux.os, "stat", roots(h.root)):
            assert f"sudo chown -R -- {os.getuid()}:{os.getgid()} {h.root}" in (linux.folder_problem(h.root) or "")
        shared = os.path.join(h.home, "shared")
        write(os.path.join(shared, "x"), "")
        with mock.patch.object(linux.os, "stat", roots(shared)):
            assert "chown" not in (linux.folder_problem(shared) or "chown")      # (a folder of the system's, by mistake)
        link = os.path.join(h.home, "data", "cinder")               # (the default folder is a link to a new disk of root's)
        os.makedirs(os.path.dirname(link))
        os.symlink(shared, link)
        with mock.patch.object(linux.os, "stat", roots(link)), mock.patch.dict(os.environ, {"XDG_DATA_HOME": os.path.dirname(link)}):
            assert linux.default_data_dir() == link and "chown" not in (linux.folder_problem(link) or "chown")
        # the script: `id` and `stat` say what they would say there
        shims = os.path.join(h.home, "shims")
        write(os.path.join(shims, "id"), "#!/bin/sh\necho ${SHIM_ID:-1000}\n", 0o755)
        write(os.path.join(shims, "stat"), "#!/bin/sh\ncase $2 in %u) echo 0 ;; *) echo 0:700 ;; esac\n", 0o755)
        path = shims + os.pathsep + os.environ["PATH"]
        for args, stops in ((("--uninstall", "--dry-run", "--yes"), False), (("--yes",), True), (("--update", "--yes"), True)):
            for by in ("SUDO_USER", "DOAS_USER", "PKEXEC_UID"):
                rc, said = installer(h, *args, PATH=path, SHIM_ID="0", **{by: "1000"})
                assert ("without sudo" in said) == stops and (rc == 0) != stops, (by, args, said)
        rc, said = installer(h, "--uninstall", "--yes", PATH=path)
        assert rc == 1 and f"sudo chown -R -- 1000:1000 '{h.root}'" in said, said
        rc, said = installer(h, "--uninstall", "--yes", PATH=path, CINDER_DATA_DIR=shared)
        assert rc == 1 and "chown" not in said, said
        rc, said = installer(h, "--uninstall", "--yes", PATH=path, XDG_DATA_HOME=os.path.dirname(link))
        assert rc == 1 and "chown" not in said and "not yours" in said, said


def test_a_purge_of_one_folder_leaves_another_install_whole():
    """X's launcher, and its menu entries or not, were taken over by an install into Y."""
    if not sys.platform.startswith("linux"):
        return
    for lost, entry in ((False, False), (False, True), (True, False), (True, True)):
        with temp_home() as h:
            x = h.root
            with contextlib.redirect_stderr(io.StringIO()):
                fake_install(h, checkout=False)
                y = os.path.join(h.home, "it's another")
                h.root = os.environ["CINDER_DATA_DIR"] = y
                fake_install(h, checkout=False)
            for d in (x, y):
                write(os.path.join(d, "settings.json"), "{}")
            os.chmod(y, 0o700)
            if lost:
                shutil.rmtree(os.path.join(x, "app"))
                os.remove(os.path.join(x, "linux.json"))
            if entry:
                for d in (x, y):
                    if os.path.exists(os.path.join(d, "linux.json")):
                        linux.save_conf(d, {**linux.load_conf(d), "desktop_id": "com.discord.libdiscord"})
                write(os.path.join(linux.apps_dir(), "com.discord.libdiscord.desktop"), f'[Desktop Entry]\n{linux.MARK}\nExec="{linux.launcher_path()}" %U\n')
            before = everything(h.home)
            if not entry:                    # nothing of Y's would go: X goes, and Y is as it was
                rc, said = quiet_uninstall(types.SimpleNamespace(root=x), purge=True) if lost else installer(h, "--uninstall", "--purge", "--yes", CINDER_DATA_DIR=x)
                after, theirs = everything(h.home), (y, linux.launcher_path())
                assert not rc and not os.path.exists(os.path.join(x, "settings.json")) and not os.path.exists(os.path.join(x, "app")), said
                assert {k: v for k, v in after.items() if k.startswith(theirs)} == {k: v for k, v in before.items() if k.startswith(theirs)}, said
                continue
            code, _ = quiet_uninstall(types.SimpleNamespace(root=x), purge=True)
            assert f"belongs to the Cinder in {y}" in (code or ""), code
            assert everything(h.home) == before
            rc, said = installer(h, "--uninstall", "--purge", "--yes", CINDER_DATA_DIR=x)
            assert rc == 1 and "belongs to the Cinder in" in said, said
            assert {k: v for k, v in everything(h.home).items() if "/no release" not in k and k != h.home} == \
                {k: v for k, v in before.items() if k != h.home}
            assert quiet_uninstall(types.SimpleNamespace(root=y), purge=True)[0] is None and not os.path.exists(y)
            assert quiet_uninstall(types.SimpleNamespace(root=x), purge=True)[0] is None and not os.path.exists(x)


def test_an_uninstall_leaves_the_discord_command_of_another_cinder():
    """X and Y each have a `cinder` of their own. The `discord` or the "Cinder" entry of install.sh starts one of them, also
    when the other one's list names it, and goes with that one only. By linux.py and by install.sh."""
    if not sys.platform.startswith("linux"):
        return
    for by_script in (False, True):
        for noted in (False, True):
            for entry in (False, True):
                with temp_home() as h:
                    x, y = h.root, os.path.join(h.home, "it's another")
                    with contextlib.redirect_stderr(io.StringIO()):
                        for d, tools in (x, "tools"), (y, "it's bin"):
                            h.root = os.environ["CINDER_DATA_DIR"] = d
                            fake_install(h, checkout=False)
                            conf = {**linux.load_conf(d), "launcher": os.path.join(h.home, tools, "cinder")}
                            linux.save_conf(d, conf)
                            launcher = linux.write_launcher(conf, d)
                    os.chmod(y, 0o700)
                    if entry:   # (as linux_mode of install.sh writes them)
                        path, mark, text = os.path.join(linux.apps_dir(), "dev.inimi.Cinder.desktop"), "X-Cinder=true", f'[Desktop Entry]\nExec="{launcher}" %U\nX-Cinder=true\n'
                    else:
                        path, mark = os.path.join(h.home, ".local", "bin", "discord"), "cinder-install"
                        text = "#!/bin/sh\n# cinder-install: x\nexec '" + launcher.replace("'", "'\\''") + "' \"$@\"\n"
                    write(path, text, 0o755)
                    for d in (x, y):
                        write(os.path.join(d, "installer-undo"), f"remove\t{path}\t{mark}\n" if noted else "")
                    for d, stays in (x, True), (y, False):
                        if by_script:
                            rc, said = installer(h, "--uninstall", "--yes", CINDER_DATA_DIR=d)
                        else:
                            rc, said = quiet_uninstall(types.SimpleNamespace(root=d), purge=False)
                        assert not rc and not os.path.exists(os.path.join(d, "app")), (by_script, noted, entry, said)
                        assert os.path.exists(path) == stays, (by_script, noted, entry, d, said)


def test_the_users_own_discord_is_kept_while_another_cinder_uses_the_command():
    """X saved the user's own `discord`, then Y took the command over. Without X, Y's command still works, and the user's
    own waits in X's folder, also with --purge, until Y is gone and X's uninstall is run again. By linux.py and install.sh."""
    if not sys.platform.startswith("linux"):
        return
    own = "#!/bin/sh\necho mine\n"
    for by_script in (False, True):
        for purge in (False, True):
            with temp_home() as h:
                x, y = h.root, os.path.join(h.home, "it's another")
                with contextlib.redirect_stderr(io.StringIO()):
                    for d, tools in (x, "tools"), (y, "it's bin"):
                        h.root = os.environ["CINDER_DATA_DIR"] = d
                        fake_install(h, checkout=False)
                        conf = {**linux.load_conf(d), "launcher": os.path.join(h.home, tools, "cinder")}
                        linux.save_conf(d, conf)
                        launcher = linux.write_launcher(conf, d)
                os.chmod(y, 0o700)
                cmd, saved = os.path.join(h.home, ".local", "bin", "discord"), os.path.join(x, "backup", "bin", "discord")
                ys = "#!/bin/sh\n# cinder-install: x\nexec '" + launcher.replace("'", "'\\''") + "' \"$@\"\n"
                write(cmd, ys, 0o755)
                write(saved, own, 0o755)
                write(os.path.join(x, "installer-undo"), f"restore\t{saved}\t{cmd}\nremove\t{cmd}\tcinder-install\n")
                write(os.path.join(y, "installer-undo"), f"remove\t{cmd}\tcinder-install\n")

                def remove(d):
                    if by_script:
                        return installer(h, "--uninstall", "--yes", *(["--purge"] if purge else []), CINDER_DATA_DIR=d)[1]
                    return quiet_uninstall(types.SimpleNamespace(root=d), purge=purge)[1]

                said = remove(x)
                assert linux.content(cmd) == ys and linux.content(saved) == own, (by_script, purge, said)
                assert f"another Cinder uses {cmd} now" in said and f"your own is kept as {saved}" in said, (by_script, purge, said)
                assert "move it away" not in said and "or delete" not in said, (by_script, purge, said)
                said = remove(y)
                assert not os.path.lexists(cmd) and linux.content(saved) == own, (by_script, purge, said)
                said = remove(x)
                assert linux.content(cmd) == own and not os.path.lexists(saved), (by_script, purge, said)


def test_an_uninstall_cleans_up_a_discord_command_that_is_nobodys():
    """The Cinder that it starts is gone, or it doesn't say which one it starts: then it goes, as it always did."""
    if not sys.platform.startswith("linux"):
        return
    for by_script in (False, True):
        for entry in (False, True):
            for gone in (False, True):
                with temp_home() as h:
                    x, launcher = h.root, os.path.join(h.home, "tools", "cinder")
                    with contextlib.redirect_stderr(io.StringIO()):
                        h.root = os.environ["CINDER_DATA_DIR"] = os.path.join(h.home, "gone")
                        fake_install(h, checkout=False)
                        linux.write_launcher({**linux.load_conf(h.root), "launcher": launcher}, h.root)
                        shutil.rmtree(h.root)
                        h.root = os.environ["CINDER_DATA_DIR"] = x
                        fake_install(h, checkout=False)
                    if entry:
                        path = os.path.join(linux.apps_dir(), "dev.inimi.Cinder.desktop")
                        text = "[Desktop Entry]\n" + (f'Exec="{launcher}" %U\n' if gone else "") + "X-Cinder=true\n"
                    else:
                        path = os.path.join(h.home, ".local", "bin", "discord")
                        text = "#!/bin/sh\n# cinder-install\n" + (f"exec '{launcher}' \"$@\"\n" if gone else "")
                    write(path, text, 0o755)
                    if by_script:
                        rc, said = installer(h, "--uninstall", "--yes", CINDER_DATA_DIR=x)
                    else:
                        rc, said = quiet_uninstall(types.SimpleNamespace(root=x), purge=False)
                    assert not rc and not os.path.exists(path) and not os.path.exists(os.path.join(x, "app")), (by_script, entry, gone, said)


def test_sudo_is_refused_before_anything_is_written():
    if not sys.platform.startswith("linux") or os.geteuid() == 0:
        return
    from unittest import mock
    with temp_home() as h:
        shims = os.path.join(h.home, "shims")
        write(os.path.join(shims, "id"), "#!/bin/sh\necho 0\n", 0o755)          # root, as far as the script can see
        write(os.path.join(h.home, ".local", "bin", "discord"), "# cinder-install\n")
        os.makedirs(os.path.join(h.home, "no release"))
        before = everything(h.home)
        for more in ({"SUDO_USER": "alice"}, {"DOAS_USER": "alice"}, {"PKEXEC_UID": "1000"}, {}):          # ({}: a root shell with the user's HOME)
            for args in (("--yes",), ("--uninstall", "--purge", "--yes"), ("--check-update",)):
                rc, said = installer(h, *args, PATH=shims + os.pathsep + os.environ["PATH"], **more)
                assert rc == 1 and "without sudo" in said and everything(h.home) == before, (more, args, said)
            with mock.patch.object(linux.os, "geteuid", lambda: 0), mock.patch.dict(os.environ, more):
                for option in ("--install", "--uninstall", "--purge"):
                    assert "without sudo" in refused(run_main, option) and everything(h.home) == before, (more, option)


def test_with_a_lost_record_other_programs_entries_stay():
    """linux.json is broken, so every menu entry is looked at. One that starts some other `cinder` is not Cinder's."""
    with temp_home() as h:
        apps, own = linux.apps_dir(), linux.launcher_path()
        write(os.path.join(h.root, "linux.json"), '{"desktop_id": "my.disc')
        linux.mark(h.root)
        theirs = [write(os.path.join(apps, n + ".desktop"), f"[Desktop Entry]\nName=Render\n{line}\n") for n, line in (
            ("render", "Exec=/opt/cinder/cinder %U"), ("quoted", 'Exec="/opt/cinder/cinder" %U'), ("longer", f'Exec="{own}-too" %U'))]
        ours = [write(os.path.join(apps, n + ".desktop"), text) for n, text in (
            ("marked", "[Desktop Entry]\n" + linux.MARK + "\n"), ("old", "[Desktop Entry]\nComment=Discord with Cinder\n"),
            ("runtime", f'[Desktop Entry]\nExec="{own}" %u\n'))]
        assert quiet_uninstall(h, purge=False)[0] is None
        assert all(os.path.isfile(p) for p in theirs) and not any(os.path.exists(p) for p in ours), os.listdir(apps)


def test_the_systems_home_folder_counts_too():
    if os.name != "posix":
        return
    import pwd
    from unittest import mock
    with temp_home() as h:
        real = h.home
        os.environ["HOME"] = "/"
        with mock.patch.object(pwd, "getpwuid", lambda uid: types.SimpleNamespace(pw_dir=real)):
            assert linux.unsafe_base(real) and linux.unsafe_base(os.path.dirname(real)) and not linux.unsafe_base(os.path.join(real, "x"))


def test_a_data_folder_that_cannot_be_cinders_is_refused():
    with temp_home() as h:
        mine = write(os.path.join(h.home, "app", "patcher", "linux.py"), "mine")
        for root in (h.home, os.path.dirname(h.home), os.path.abspath(os.sep), "", "relative"):
            with harmless.nothing_may_change():
                try:
                    linux.uninstall(root, purge=True, force=True)
                    raise AssertionError(root)
                except SystemExit as e:
                    assert "nothing was deleted" in str(e.code), (root, e.code)
        assert os.path.isfile(mine)


def test_a_line_the_installer_does_not_write_does_nothing():
    with temp_home() as h:
        doc = write(os.path.join(h.home, "doc.txt"), "a line with cinder-install and e\n")
        victim = write(os.path.join(h.home, "x.txt"), "mine\n")
        other = write(os.path.join(h.home, "other.desktop"), "X-Cinder=true\n")
        notes = write(os.path.join(h.root, "backup", "notes.txt"), "mine\n")
        lines = [f"remove\t{doc}\te", f"restore\t{victim}\t{h.home}/moved", f"restore\t{h.root}/backup/../../x\t{h.home}/y",
                 "remove\trelative\tcinder-install", "nonsense",
                 # the installer's marks and folder, but not what it writes with them
                 f"remove\t{doc}\tcinder-install", f"remove\t{other}\tX-Cinder=true",
                 f"restore\t{notes}\t{h.home}/discord", f"restore\t{h.root}/backup/bin/discord\t{h.home}/moved"]
        write(os.path.join(h.root, "installer-undo"), "".join(line + "\n" for line in lines))
        write(os.path.join(h.root, "install.sh"), "x")
        os.environ["CINDER_INSTALLER"] = "1"
        code, said = quiet_uninstall(h, purge=True)
        assert code is None and all(os.path.isfile(p) for p in (doc, victim, other, notes))
        assert sorted(os.listdir(h.home)) == [".local", "doc.txt", "other.desktop", "x.txt"]
        assert open(os.path.join(h.root, "installer-undo")).read().splitlines() == lines
        assert os.path.isfile(os.path.join(h.root, "install.sh")) and "not a line the installer writes" in said


def test_a_menu_entry_in_the_way_stops_the_uninstall():
    with temp_home() as h:
        apps = linux.apps_dir()
        name = linux.desktop_files({})[0]
        saved = write(os.path.join(h.root, "backup", "applications", name), "Name=Mine\n")
        path = write(os.path.join(apps, name), "Name=Newer\n")
        write(os.path.join(h.root, "settings.json"), "{}")
        write(os.path.join(h.root, "linux.json"), record(h.root))
        err = io.StringIO()
        try:
            with contextlib.redirect_stderr(err):
                linux.uninstall(h.root, purge=True, force=True)
            raise AssertionError("went on")
        except SystemExit as e:
            assert "not uninstalled yet" in str(e.code)
        assert "something else is there now" in err.getvalue()
        assert os.path.isfile(saved) and open(path).read() == "Name=Newer\n" and os.path.exists(os.path.join(h.root, "settings.json"))
        os.remove(saved)                                      # the user keeps the newer one
        with contextlib.redirect_stderr(io.StringIO()):
            linux.uninstall(h.root, purge=True, force=True)
        assert open(path).read() == "Name=Newer\n" and not os.path.exists(h.root)


def test_choose_phoenix_among_several():
    """The layouts of install/tests/make_fixtures.py several_phoenix, which run_sh.sh gives
    install.sh find_phoenix: both pick the same install (the newest binary by whole seconds, ties
    by path; before the search the installer's download folder and the last install)."""
    if os.name == "nt":
        return   # (POSIX paths and mtimes, as on Linux)
    sys.path.insert(0, os.path.join(os.path.dirname(PATCHER), "install", "tests"))
    import make_fixtures
    for how in (None, "owned", "last"):
        with temp_home() as h:
            want = make_fixtures.several_phoenix(h.home, how)
            got, _ = linux.choose_phoenix(None, h.root)
            assert got == os.path.join(os.path.realpath(h.home), want), (how, got, want)


def run_main(*argv) -> Any:
    """linux.main() with these arguments; an exec is caught and returned as ("exec", file, args, env)."""
    saved_argv, saved_exec = sys.argv, os.execvpe
    def fake_exec(file, args, env):
        raise StopIteration(("exec", file, args, env))
    sys.argv, os.execvpe = ["linux.py", *argv], fake_exec
    try:
        return linux.main()
    except StopIteration as e:
        return e.value
    finally:
        sys.argv, os.execvpe = saved_argv, saved_exec


def test_status_and_doctor_run_to_the_end():
    """Nothing else runs `cinder --doctor` here: a name left over from the Python scanner's packages
    made it end in a NameError on every install."""
    def printed(option):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            assert run_main(option) == 0
        return out.getvalue()

    running = linux.discord_running
    linux.discord_running = lambda phoenix: False   # it reads /proc, which macOS and Windows lack
    try:
        for checkout in (True, False):
            with temp_home() as h:
                fake_install(h, checkout)
                assert h.root in printed("--status")
                out = printed("--doctor")
                assert "ok    the scanner: " in out and f"ok    Discord (Phoenix): {h.home}" in out, out
        with temp_home() as h:   # nothing installed: it says what is missing
            linux.REPO = os.path.join(h.home, "nowhere")
            out = printed("--doctor")
            assert "MISS  the scanner: cinder-scan (reinstall Cinder)" in out and "MISS  Discord (Phoenix)" in out, out
    finally:
        linux.discord_running = running


def test_uninstall_hands_off_to_the_one_line_installer():
    """`cinder --uninstall` of a script install is install.sh --uninstall: it alone knows the Phoenix
    it downloaded (install.conf), which linux.py's own uninstall would leave behind with no record."""
    with temp_home() as h:
        one_line = write(os.path.join(h.root, "install.sh"), "#!/bin/sh\n")
        conf = write(os.path.join(h.root, "install.conf"), "version=0.9.0\ndiscord_build=2.0.1\n")
        r = run_main("--uninstall")
        assert r[0] == "exec" and r[2] == ["sh", one_line, "--uninstall"], r
        assert r[3]["CINDER_INSTALLER"] == "1" and r[3]["CINDER_DATA_DIR"] == h.root
        assert run_main("--purge")[2] == ["sh", one_line, "--uninstall", "--purge"]
        assert os.path.isfile(conf)
        # install.sh's own call (CINDER_INSTALLER set) does the work here, so it never comes back
        os.environ["CINDER_INSTALLER"] = "1"
        assert run_main("--uninstall", "--force") == 0
        assert os.path.isfile(conf) and os.path.isfile(one_line)   # install.sh removes them itself, after its last step


def test_the_users_cinder_can_be_a_link_or_a_folder():
    if os.name != "posix":
        return
    for kind in ("folder", "link to a folder", "dangling link"):
        with temp_home() as h:
            path, away = os.path.join(h.home, ".local", "bin", "cinder"), os.path.join(h.home, "render tool")
            write(os.path.join(path if kind == "folder" else away, "notes.txt"), "mine")
            if kind != "folder":
                os.makedirs(os.path.dirname(path))
                os.symlink(away if kind == "link to a folder" else away + "-gone", path)
            before = os.readlink(path) if os.path.islink(path) else None
            if kind == "folder":
                assert "is a folder" in refused(fake_install, h, False) and os.listdir(h.root) == []
                assert quiet_uninstall(h, purge=True)[0] is None and os.listdir(path) == ["notes.txt"]
                continue
            with contextlib.redirect_stderr(io.StringIO()):
                fake_install(h, checkout=False)
            assert linux.is_our_launcher(path) and os.listdir(away) == ["notes.txt"], kind
            assert quiet_uninstall(h, purge=True)[0] is None
            assert os.readlink(path) == before and os.listdir(away) == ["notes.txt"] and not os.path.exists(h.root), kind


def test_update_starts_only_cinders_install_sh():
    from unittest import mock

    class Started(Exception):
        pass
    with temp_home() as h:
        one_line = write(os.path.join(h.root, "install.sh"), "#!/bin/sh\n# another program's\n")
        with mock.patch.object(linux.os, "execvp", side_effect=Started) as started:
            said = refused(linux.update, h.root)
            assert "was not started" in said and "touch -- " in said and not started.called, said
            linux.mark(h.root)
            try:
                linux.update(h.root)
                raise AssertionError("not started")
            except Started:
                pass
            assert started.call_args.args == ("sh", ["sh", one_line, "--update"])


def test_uninstall_of_a_checkout_names_the_phoenix_it_leaves():
    """And install.sh, which can remove it, still knows of it (an install that stopped halfway has no install.sh of its own either)."""
    for how in ("--uninstall", "--purge"):
        with temp_home() as h:
            px = os.path.join(h.home, ".local", "opt", "cinder-phoenix")
            write(os.path.join(px, ".cinder-phoenix"), "2.0.1\nstable\n")
            write(os.path.join(h.root, "install.conf"), f"version=0.9.0\nphoenix_owned={px}\n")
            linux.save_conf(h.root, json.loads(record(h.root, source="/src/cinder")))
            err = io.StringIO()
            with contextlib.redirect_stderr(err):
                assert run_main(how) == 0
            said = err.getvalue()
            assert px in said and os.path.isdir(px) and linux.installer_uninstall(h.root) in said, said
            assert "Discord itself was never modified" in said and "Phoenix" not in said, said
            assert sorted(os.listdir(h.root)) == [linux.MARKER, "install.conf"], os.listdir(h.root)
            with open(os.path.join(h.root, "install.conf"), encoding="utf-8") as f:
                assert f.read() == f"phoenix_owned={px}\n"      # (no version: nothing takes it for an installed Cinder)


def test_the_command_that_removes_the_rest():
    with temp_home():
        usual = linux.installer_uninstall(linux.default_data_dir())
        assert usual.endswith("/install.sh | sh -s -- --uninstall") and "CINDER_DATA_DIR" not in usual
        assert linux.installer_uninstall("/srv/my data").endswith("/install.sh | CINDER_DATA_DIR='/srv/my data' sh -s -- --uninstall")


def refused(f, *a):
    """The message f(*a) stops with, which the user sees as it is: no traceback."""
    try:
        f(*a)
    except SystemExit as e:
        assert isinstance(e.code, str) and e.code.startswith("cinder: "), e.code
        return e.code
    raise AssertionError("not refused")


def test_private_directory_and_settings():
    if os.name != "posix":
        return
    with temp_home() as h:
        os.chmod(h.root, 0o755)
        linux.private_root(h.root)
        linux.save_conf(h.root, {})
        assert os.stat(h.root).st_mode & 0o777 == 0o700
        assert os.stat(os.path.join(h.root, "linux.json")).st_mode & 0o777 == 0o600
        custom = os.path.join(h.home, "shared")
        os.mkdir(custom)
        os.chmod(custom, 0o755)
        assert "chmod 700 -- " in refused(linux.private_root, custom)
        assert os.stat(custom).st_mode & 0o777 == 0o755


def test_shared_override_rejected_before_installer_handoff():
    if os.name != "posix":
        return
    from unittest.mock import patch
    with temp_home() as h:
        custom = os.path.join(h.home, "shared")
        os.mkdir(custom)
        os.chmod(custom, 0o755)
        os.environ["CINDER_DATA_DIR"] = custom
        with patch.object(linux, "load_conf", side_effect=AssertionError("read settings before checking permissions")):
            for option in ("--update", "--uninstall", "--purge"):
                assert "chmod 700 -- " in refused(run_main, option), option
        assert os.stat(custom).st_mode & 0o777 == 0o755
        assert not os.listdir(custom)


def test_status_explains_custom_folder_permissions_without_changing_them():
    if os.name != "posix":
        return
    import shlex
    with temp_home() as h:
        root = os.path.join(h.home, "Cinder's data $HOME")
        os.mkdir(root)
        os.chmod(root, 0o755)
        os.environ["CINDER_DATA_DIR"] = root
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            assert run_main("--status") == 1
        assert "chmod 700 -- " + shlex.quote(root) in out.getvalue()
        assert "shared" in out.getvalue() and "CINDER_DATA_DIR" in out.getvalue()
        assert os.stat(root).st_mode & 0o777 == 0o755 and not os.listdir(root)


def test_launcher_explains_why_discord_opens_without_cinder():
    if os.name != "posix":
        return
    import shlex
    with temp_home() as h:
        root = os.path.join(h.home, "Cinder's data $HOME")
        os.mkdir(root)
        os.chmod(root, 0o755)
        # Stand-ins for Linux stat, the notification service and both commands.
        write(os.path.join(h.home, "stat"), '#!/bin/sh\n[ "$1" = -c ] && exec id -u\necho "$(id -u):755"\n', 0o755)
        write(os.path.join(h.home, "notify-send"), '#!/bin/sh\necho "$*"\n', 0o755)
        bin = write(os.path.join(h.home, "discord"), '#!/bin/sh\necho "Discord $*"\n', 0o755)
        cli = write(os.path.join(h.home, "cli"), '#!/bin/sh\necho "cli $*"\n', 0o755)
        conf = {"python": "/bin/sh", "cli": cli, "phoenix": bin, "runtime": "/missing",
                "launcher": os.path.join(h.home, "<b> & c", "cinder")}
        script = linux.write_launcher(conf, root)
        env = dict(os.environ, PATH=h.home + os.pathsep + os.environ["PATH"])
        out = subprocess.run(["sh", script, "link"], capture_output=True, text=True, env=env)
        assert out.returncode == 0 and "Discord link" in out.stdout
        assert "private" in out.stdout and "&lt;b&gt; &amp; c/cinder' --status" in out.stdout and "chmod 700 -- " in out.stderr
        status = subprocess.run(["sh", script, "--status"], capture_output=True, text=True, env=env)
        assert status.returncode == 1 and not status.stdout and status.stderr == out.stderr
        assert shlex.split(status.stderr.splitlines()[1]) == ["chmod", "700", "--", root]
        # A link must never get a chmod command to copy, even if the target is ours.
        moved = root + ".real"
        os.rename(root, moved)
        os.symlink(moved, root)
        status = subprocess.run(["sh", script, "--status"], capture_output=True, text=True, env=env)
        assert status.returncode == 1 and "chmod" not in status.stderr and "reinstall" in status.stderr
        private = '#!/bin/sh\n[ "$1" = -c ] && exec id -u\necho "$(id -u):700"\n'
        # It is followed when it leads to a private folder, but not when somebody else made it.
        write(os.path.join(h.home, "stat"), private, 0o755)
        ok = subprocess.run(["sh", script, "--status"], capture_output=True, text=True, env=env)
        assert ok.returncode == 0 and ok.stdout.strip() == "cli --status" and not ok.stderr
        write(os.path.join(h.home, "stat"), private.replace("exec id -u", "echo 12345 && exit"), 0o755)
        status = subprocess.run(["sh", script, "--status"], capture_output=True, text=True, env=env)
        assert status.returncode == 1 and "you own" in status.stderr
        # Its disk is not there: said, and Discord still starts.
        os.rename(moved, moved + ".away")
        out = subprocess.run(["sh", script, "link"], capture_output=True, text=True, env=env)
        assert out.returncode == 0 and "Discord link" in out.stdout and "Is its disk connected" in out.stderr
        os.rename(moved + ".away", root + ".back")
        os.unlink(root)
        os.rename(root + ".back", root)
        write(os.path.join(h.home, "stat"), private, 0o755)
        ok = subprocess.run(["sh", script, "--status"], capture_output=True, text=True, env=env)
        assert ok.returncode == 0 and ok.stdout.strip() == "cli --status" and not ok.stderr
        # (the launcher makes one folder in it, private too)
        assert os.stat(root).st_mode & 0o777 == 0o755 and os.listdir(root) == ["runtime"]
        assert mode_of(os.path.join(root, "runtime")) == 0o700 and not os.listdir(os.path.join(root, "runtime"))


def linked_folder(h, mode, custom=False):
    """Cinder's data folder as a link to one on "another disk"."""
    real = os.path.join(h.home, "disk", "cinder data")
    os.makedirs(real)
    os.chmod(real, mode)
    if custom:
        h.root = os.environ["CINDER_DATA_DIR"] = os.path.join(h.home, "linked")
    else:
        os.rmdir(h.root)
    os.symlink(real, h.root)
    return real


def mode_of(path):
    return os.stat(path).st_mode & 0o777


def test_install_into_a_linked_data_folder():
    if os.name != "posix":
        return
    for custom, mode in ((False, 0o755), (False, 0o700), (True, 0o700)):
        with temp_home() as h:
            real = linked_folder(h, mode, custom)
            write(os.path.join(real, "install.log"), "the installer was here first")
            with contextlib.redirect_stderr(io.StringIO()):
                fake_install(h, checkout=False)
            assert os.path.islink(h.root) and os.path.isfile(os.path.join(real, "linux.json"))
            assert mode_of(real) == 0o700 and linux.folder_problem(h.root) is None


def test_a_linked_data_folder_from_before_becomes_private():
    if os.name != "posix":
        return
    with temp_home() as h:
        real = linked_folder(h, 0o755)
        write(os.path.join(real, "linux.json"), record(h.root))
        write(os.path.join(real, "settings.json"), "{}")
        linux.private_root(h.root)
        assert mode_of(real) == 0o700


def test_a_link_to_an_unrelated_or_missing_folder_is_refused():
    if os.name != "posix":
        return
    for custom in (False, True):
        with temp_home() as h:
            real = linked_folder(h, 0o755, custom)
            write(os.path.join(real, "holiday.jpg"), "")
            said = refused(linux.private_root, h.root)
            assert "is a link to a folder that others can open" in said and "chmod" not in said
            assert mode_of(real) == 0o755 and os.listdir(real) == ["holiday.jpg"]
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                assert run_main("--status") == 1
            assert "is a link to a folder that others can open" in out.getvalue()
            os.rename(real, real + ".away")
            for option in ("--uninstall", "--update"):
                assert "Is its disk connected" in refused(run_main, option)
            assert not os.path.exists(real)


def installer(h, *args, **env):
    """install.sh itself, without a release to install and without the network."""
    script = os.path.join(os.path.dirname(PATCHER), "install", "install.sh")
    os.makedirs(os.path.join(h.home, "no release"), exist_ok=True)   # (a folder without a manifest: it stops there)
    env = {"HOME": h.home, "PATH": os.environ["PATH"], "TMPDIR": h.home, "CINDER_ALLOW_LOCAL": "1",
           "CINDER_BASE_URL": os.path.join(h.home, "no release"), **env}
    r = subprocess.run([shutil.which("sh"), script, *args], env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60)
    return r.returncode, r.stdout + r.stderr


def test_a_script_that_cinder_becomes_can_get_a_sigpipe():
    """Python ignores that signal. A script it becomes would too, and "tr ... | head" in install.sh said "Broken pipe"."""
    if not sys.platform.startswith("linux"):
        return
    shows = "#!/bin/sh\necho \"$*\"; grep SigIgn /proc/self/status\n"
    for source, option, given in ((False, "--update", "--update"), (False, "--uninstall", "--uninstall"), (True, "--update", "")):
        with temp_home() as h:
            checkout = os.path.join(h.home, "checkout")
            write(os.path.join(*((checkout, "install-linux.sh") if source else (h.root, "install.sh"))), shows)
            write(os.path.join(h.home, "bin", "git"), "#!/bin/sh\n", 0o755)
            linux.save_conf(h.root, json.loads(record(h.root, **({"source": checkout} if source else {}))))
            r = subprocess.run([sys.executable, os.path.join(PATCHER, "linux.py"), option], stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60,
                               env={"HOME": h.home, "CINDER_DATA_DIR": h.root, "PATH": os.path.join(h.home, "bin") + ":/usr/bin:/bin"})
            said = re.fullmatch(r"(.*)\nSigIgn:\s*([0-9a-f]+)\n", r.stdout)
            assert r.returncode == 0 and said and said[1] == given and not int(said[2], 16) & 1 << signal.SIGPIPE - 1, r


def test_the_installer_leaves_a_refused_data_folder_untouched():
    if not sys.platform.startswith("linux"):
        return
    with temp_home() as h:
        shared, linked = os.path.join(h.home, "shared"), os.path.join(h.home, "linked")
        write(os.path.join(shared, "notes.txt"), "not Cinder's")
        marker = write(os.path.join(shared, ".brotli-venv", "marker"), "")
        os.chmod(shared, 0o755)
        os.symlink(shared, linked)
        before = os.stat(shared)
        for folder in (shared, shared + "/", linked, h.home, "shared"):
            for args in (("--yes",), ("--update", "--yes"), ("--uninstall", "--purge", "--yes"), ("--check-update",)):
                rc, said = installer(h, *args, CINDER_DATA_DIR=folder)
                assert rc == 1 and "CINDER_DATA_DIR" in said and "install.log" not in said, (folder, args, said)
                assert sorted(os.listdir(shared)) == [".brotli-venv", "notes.txt"] and os.path.isfile(marker), (folder, args)
        after = os.stat(shared)
        assert (after.st_mode, after.st_mtime_ns) == (before.st_mode, before.st_mtime_ns)
        assert not os.path.exists(os.path.join(h.home, "install.log"))


def test_the_installer_keeps_its_log_private():
    if not sys.platform.startswith("linux"):
        return
    saved = os.umask(0o022)
    try:
        with temp_home() as h:      # the default folder, with a log others can read from an older installer
            log = write(os.path.join(h.root, "install.log"), "===== 2026-12-22T12:00:00  install.sh --yes  (ok)\nolder\n", 0o644)
            rc, said = installer(h, "--yes")
            text = open(log).read()
            assert rc == 1 and mode_of(log) == 0o600 and "older" not in text and "install.sh --yes  (failed)" in text, (said, text)
        with temp_home() as h:      # a new custom folder
            for n, end in enumerate(("", "/", "//", "/.", "/./")):     # however it is written
                root = os.path.join(h.home, f"new{n}", "cinder")
                rc, said = installer(h, "--yes", CINDER_DATA_DIR=root + end)
                assert rc == 1 and mode_of(root) == 0o700 and mode_of(os.path.join(root, "install.log")) == 0o600, said
                root = os.path.join(h.home, f"newer{n}", "cinder")      # and for linux.py by itself
                os.environ["CINDER_DATA_DIR"] = root + end
                assert linux.data_dir() == root
                linux.private_root(linux.data_dir())
                assert mode_of(root) == 0o700
        with temp_home() as h:      # the default folder is a link to one others can open
            real = linked_folder(h, 0o755)
            write(os.path.join(real, "notes.txt"), "not Cinder's")
            marker = write(os.path.join(real, ".brotli-venv", "marker"), "")
            for args in (("--yes",), ("--update", "--yes")):
                rc, said = installer(h, *args)
                assert rc == 1 and "install.log" not in said, said
                assert sorted(os.listdir(real)) == [".brotli-venv", "notes.txt"] and os.path.isfile(marker), args
    finally:
        os.umask(saved)


BROTLI_RUN = """
want() { sed -n "/^$1() {/,/^}/p" "$SCRIPT"; }
for f in brotli_venv remove_brotli_venv brotli_python; do eval "$(want $f)"; done
py_has_brotli() { return 1; }
phoenix_home() { printf '%s' "$APPS/cinder-phoenix"; }
python3() { [ "$STOP" = venv ] && return 1; mkdir -p "$4/bin" && printf '#!/bin/sh\\n[ "$STOP" != pip ]\\n' >"$4/bin/python" && chmod +x "$4/bin/python"; }
dry_run= state_dir=$APPS/data
remove_brotli_venv; ls -A "$APPS" >"$work/before"
py=$(brotli_python) && [ -x "$py" ] && echo made
cat "$work/brotli-venv.made" 2>/dev/null || echo none
remove_brotli_venv
ls -A "$APPS" >"$work/after"; cmp "$work/before" "$work/after" && echo clean
echo "$OTHER" >"$work/brotli-venv.made"; remove_brotli_venv
"""


def test_the_installer_removes_only_the_brotli_folder_it_made():
    if not sys.platform.startswith("linux"):
        return
    script = os.path.join(os.path.dirname(PATCHER), "install", "install.sh")
    seen = set()
    for stop in ("", "", "venv", "pip"):
        with temp_home() as h:
            apps, work = os.path.join(h.home, "app s"), os.path.join(h.home, "work")
            os.makedirs(work)
            kept = [write(os.path.join(apps, *p), "") for p in ((".cinder-brotli.abcdef", "marker"), (".brotli-venv", "marker"),
                                                                ("data", ".brotli-venv", "marker"))]
            r = subprocess.run(["sh", "-c", BROTLI_RUN], capture_output=True, text=True, timeout=30, env=dict(
                os.environ, SCRIPT=script, APPS=apps, work=work, STOP=stop, OTHER=os.path.join(apps, "data")))
            out = r.stdout.splitlines()
            assert ("made" in out) == (not stop) and out[-1] == "clean", (stop, r)
            made = os.path.relpath(next(ln for ln in out if ln.startswith("/")), apps)
            assert made.startswith(".cinder-brotli.") and made not in seen, (stop, made)
            seen.add(made)
            assert all(os.path.isfile(k) for k in kept), (stop, kept)


PLANTED = """
want() { sed -n "/^$1() {/,/^}/p" "$SCRIPT"; }
for f in py_has_brotli json_last_phoenix pf_missing full_disk; do eval "$(want $f)"; done
eval "$(sed -n "/^PY_UNBROTLI='/,/'$/p" "$SCRIPT")"
need() { command -v "$1" >/dev/null; }; needs_brotli_venv() { true; }; room() { echo 9999; }; tilde() { echo "$1"; }
os=linux dry_run= state_dir=$PWD work=$PWD log=$PWD/log
py_has_brotli; json_last_phoenix; pf_missing; full_disk 1; python3 -c "$PY_UNBROTLI" </dev/null
python3 -I -m venv --without-pip "$PWD/made"
"""


def test_no_python_module_comes_from_the_folder_it_is_started_in():
    """Somebody else's json.py in /tmp or in Downloads must not run when Cinder is installed from there."""
    if not sys.platform.startswith("linux"):
        return
    import linux_discord
    install = os.path.join(os.path.dirname(PATCHER), "install", "install.sh")
    with temp_home() as h:
        here, ran = os.path.join(h.home, "Downloads"), os.path.join(h.home, "ran")
        for name in ("argparse", "brotli", "ensurepip", "json", "locale", "pip", "ssl", "venv"):
            write(os.path.join(here, name + ".py"), f"open({ran!r}, 'a').write({name!r} + ' ')\n")
        write(os.path.join(here, "linux.json"), '{"phoenix": "/a\\\\b"}\n')
        write(os.path.join(here, "log"), "one\ntwo\n")
        subprocess.run([sys.executable, "-c", "import json"], cwd=here, capture_output=True, timeout=30)
        assert os.path.isfile(ran)           # (a plain -c does take it)
        os.remove(ran)
        subprocess.run(["sh", "-c", PLANTED], cwd=here, capture_output=True, timeout=60, env=dict(os.environ, SCRIPT=install))
        assert not os.path.exists(ran), open(ran).read()
        was, quiet = os.getcwd(), linux_discord._quiet
        os.chdir(here)
        try:
            linux.linux_start.lasting_python()
            linux_discord._quiet = lambda cmd, timeout=None: quiet(cmd, timeout) if "pip" not in cmd else 1
            with unittest.mock.patch.object(shutil, "which", lambda name: None), contextlib.suppress(OSError):
                subprocess.run(linux_discord.decoder(os.path.join(h.home, "Discord")), stdin=subprocess.DEVNULL, capture_output=True, timeout=30)
        finally:
            os.chdir(was)
            linux_discord._quiet = quiet
        assert not os.path.exists(ran), open(ran).read()


def test_every_python_call_leaves_out_the_current_folder():
    """python3 -c and -m look there first: each has -I, or takes the folder out itself (brotli's, for pip's --user modules)."""
    repo = os.path.dirname(PATCHER)
    for name in ("install-linux.sh", "install/install.sh", "patcher/linux_discord.py", "patcher/linux_start.py"):
        with open(os.path.join(repo, name), encoding="utf-8") as f:
            for line in f:
                if line.lstrip().startswith(("#", '"""')) or "sys.path[:] =" in line or "IMPORT_BROTLI" in line or "PY_UNBROTLI" in line:
                    continue
                assert not re.search(r"""(python3|_py"|executable,|SYSTEM_PYTHON,|\[py,) "?-[cm]\b""", line), (name, line)


def test_purge_does_not_delete_through_a_link():
    if os.name != "posix":
        return
    with temp_home() as h:
        real = linked_folder(h, 0o700)
        with contextlib.redirect_stderr(io.StringIO()):
            fake_install(h, checkout=True)
        write(os.path.join(real, "settings.json"), "{}")
        before, saved = sorted(os.listdir(real)), linux.discord_running
        linux.discord_running = lambda p: False
        try:
            said = refused(run_main, "--purge")
            assert "Nothing was removed" in said and os.path.realpath(real) in said, said
            assert sorted(os.listdir(real)) == before and os.path.islink(h.root)
            os.environ["CINDER_DATA_DIR"] = h.root + "/"      # (with the slash it no longer looks like a link)
            assert "Nothing was removed" in refused(run_main, "--purge")
            with contextlib.redirect_stderr(io.StringIO()):
                assert run_main("--uninstall") == 0
        finally:
            linux.discord_running = saved
        assert os.path.isfile(os.path.join(real, "settings.json")) and os.path.islink(h.root)
        assert not os.path.exists(os.path.join(real, "linux.json"))


def test_purge_says_so_when_something_stays():
    from unittest.mock import patch
    with temp_home() as h:
        write(os.path.join(h.root, linux.MARKER), "")
        settings, remove = write(os.path.join(h.root, "settings.json"), "{}"), os.remove

        def held(path, *a, **k):
            if os.path.abspath(path) == os.path.abspath(settings):
                raise PermissionError(13, "Permission denied", path)
            return remove(path, *a, **k)
        err = io.StringIO()
        with patch.object(linux.os, "remove", held), contextlib.redirect_stderr(err):
            assert linux.uninstall(h.root, purge=True, force=True) == 1
        assert os.path.isfile(settings)
        said = err.getvalue()
        assert f"not completely uninstalled: settings.json in {h.root}" in said and f"removed {h.root}" not in said, said


def discord_in(h, *where, owned=True):
    """Discord's app somewhere in the data folder, written down as the downloaded one or as the user's own."""
    app = os.path.join(h.root, *where)
    phx = write(os.path.join(app, "bin", "discord-phoenix"), ELF, 0o755)
    write(os.path.join(app, "discord-packaging.json"), "{}")
    if owned:
        write(os.path.join(app, ".cinder-phoenix"), "1\nstable\n")
        write(os.path.join(h.root, "install.conf"), f"discord_build=1\nphoenix={phx}\nphoenix_owned={app}\n")
    write(os.path.join(h.root, "linux.json"), record(h.root, phoenix=phx))
    return app


def test_a_purge_keeps_discords_app_and_says_so():
    """It can be in a folder that --purge deletes whole. What else is in there goes."""
    for owned in (True, False):
        for where in (("userplugins", "Discord"), ("themes", "a", "b"), ("themes",), ("venv", "Discord"), ("venv.cinder-removing", "x")):
            with temp_home() as h:
                write(os.path.join(h.root, "themes", "mine.css"), "")
                write(os.path.join(h.root, "userplugins", "mine.lua"), "")
                write(os.path.join(h.root, "userplugins", "one", "two.lua"), "")
                old_venv(h.root)
                app = discord_in(h, *where, owned=owned)
                os.environ["CINDER_INSTALLER"] = "1"
                code, said = quiet_uninstall(h, purge=True)
                assert os.path.isfile(os.path.join(app, "bin", "discord-phoenix")), (where, owned, said)
                assert "Discord's app is in there" in said, (where, owned, said)
                assert not code, (where, code, said)
                top = os.path.join(h.root, where[0])
                assert where == ("themes",) or os.listdir(top) == list(where[1:2]), (where, os.listdir(top))
                rest = {n for n in ("themes", "userplugins", "venv", "venv.cinder-removing") if n != where[0]}
                assert not rest & set(os.listdir(h.root)), (where, os.listdir(h.root))


def another_discord(h):
    """The records of a later install, with a Discord somewhere else: the one before is written down nowhere."""
    app = os.path.join(h.home, "opt", "other")
    phx = write(os.path.join(app, "bin", "discord-phoenix"), ELF, 0o755)
    write(os.path.join(app, "discord-packaging.json"), "{}")
    write(os.path.join(app, ".cinder-phoenix"), "2\nstable\n")
    write(os.path.join(h.root, "install.conf"), f"discord_build=2\nphoenix={phx}\nphoenix_owned={app}\n")
    write(os.path.join(h.root, "linux.json"), record(h.root, phoenix=phx))


def test_a_purge_keeps_a_discord_that_an_earlier_uninstall_kept():
    """That uninstall deleted the records. The installer's marker in the app is all that tells."""
    for where in (("userplugins", "Discord"), ("themes", "a", "b"), ("themes",), ("venv", "Discord"), ("venv.cinder-removing", "x")):
        with temp_home() as h:
            write(os.path.join(h.root, "themes", "mine.css"), "")
            write(os.path.join(h.root, "userplugins", "mine.lua"), "")
            old_venv(h.root)
            app = discord_in(h, *where)
            another_discord(h)
            os.environ["CINDER_INSTALLER"] = "1"
            code, said = quiet_uninstall(h, purge=True)
            assert os.path.isfile(os.path.join(app, "bin", "discord-phoenix")), (where, said)
            assert "Discord's app is in there" in said and not code, (where, code, said)
            assert where == ("themes",) or os.listdir(os.path.join(h.root, where[0])) == list(where[1:2]), (where, said)
            rest = {n for n in ("themes", "userplugins", "venv", "venv.cinder-removing") if n != where[0]}
            assert not rest & set(os.listdir(h.root)), (where, os.listdir(h.root))


def test_a_purge_keeps_what_was_left_of_a_discord():
    """The files of the user's that an earlier uninstall found in the downloaded app (install.sh, kept_phoenix)."""
    with temp_home() as h:
        write(os.path.join(h.root, "userplugins", "mine.lua"), "")
        notes = write(os.path.join(h.root, "userplugins", "Discord", "notes.txt"), "mine")
        write(os.path.join(h.root, "userplugins", "Discord", ".cinder-keep"), "")
        another_discord(h)
        os.environ["CINDER_INSTALLER"] = "1"
        code, said = quiet_uninstall(h, purge=True)
        assert not code and os.path.isfile(notes) and os.listdir(os.path.join(h.root, "userplugins")) == ["Discord"], (code, said)


def test_the_installer_keeps_a_discord_that_an_earlier_uninstall_kept():
    if not sys.platform.startswith("linux"):
        return
    for where in (("venv.cinder-removing", "x"), ("userplugins", "Discord")):
        with temp_home() as h:
            fake_install(h, checkout=False)
            app = discord_in(h, *where)
            another_discord(h)
            code, said = installer(h, "--uninstall", "--purge", "--yes", "--keep-phoenix", CINDER_TEST_HOME=h.home)
            assert code == 0 and os.path.isfile(os.path.join(app, "bin", "discord-phoenix")), (where, code, said)


def test_an_install_keeps_discords_app_in_the_old_venv():
    with temp_home() as h:
        old_venv(h.root)
        app = discord_in(h, "venv", "Discord")
        fake_install(h, checkout=False)
        assert os.path.isfile(os.path.join(app, "bin", "discord-phoenix")) and os.listdir(os.path.join(h.root, "venv")) == ["Discord"]


def test_the_installer_keeps_discords_app_in_a_folder_of_cinders():
    """install.sh --uninstall --purge --keep-phoenix, with a venv that an earlier try left half deleted."""
    if not sys.platform.startswith("linux"):
        return
    for where in (("venv.cinder-removing", "x"), ("userplugins", "Discord")):
        with temp_home() as h:
            fake_install(h, checkout=False)
            app = discord_in(h, *where)
            write(os.path.join(h.root, "venv.cinder-removing", "lib", "old.py"), "")
            code, said = installer(h, "--uninstall", "--purge", "--yes", "--keep-phoenix", CINDER_TEST_HOME=h.home)
            assert code == 0 and os.path.isfile(os.path.join(app, "bin", "discord-phoenix")), (where, code, said)
            assert not os.path.exists(os.path.join(h.root, "venv.cinder-removing", "lib")), (where, said)


def test_the_root_and_the_home_folder_are_never_the_data_folder():
    from unittest.mock import patch

    def touched(*a, **k):
        raise AssertionError(f"touched {a}")
    with temp_home() as h:
        write(os.path.join(h.home, "photo.jpg"), "")
        top = os.path.abspath(os.sep)
        for bad in (top, h.home, os.path.dirname(h.home), os.path.join(h.home, "x", os.pardir), "", ".", "data"):
            assert linux.unsafe_base(bad), bad
        assert linux.unsafe_base(h.root) is None and linux.unsafe_base(h.home + "-too") is None
        # (nothing here may delete or write, should the check ever be lost)
        with patch.multiple(linux.shutil, rmtree=touched), patch.multiple(linux.os, remove=touched, makedirs=touched, replace=touched):
            for bad in (h.home, h.home + "/", "data"):
                os.environ["CINDER_DATA_DIR"] = bad
                for option in ("--install", "--uninstall", "--purge", "--update", "--status", "--rescan", "--scan-only", "--relink"):
                    assert "CINDER_DATA_DIR has to be" in refused(run_main, option), (bad, option)
                assert "CINDER_DATA_DIR has to be" in refused(linux.uninstall, bad, True, True)
        assert os.path.isfile(os.path.join(h.home, "photo.jpg"))


def test_install_refuses_a_shared_folder_without_a_traceback():
    if os.name != "posix":
        return
    with temp_home() as h:
        h.root = os.environ["CINDER_DATA_DIR"] = os.path.join(h.home, "shared")
        os.mkdir(h.root)
        os.chmod(h.root, 0o755)
        assert "chmod 700 -- " in refused(fake_install, h, False)
        assert not os.listdir(h.root) and mode_of(h.root) == 0o755
        os.rmdir(h.root)
        write(h.root, "a file")
        assert "cannot use the data folder" in refused(fake_install, h, False)


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            try:
                fn()
                print("ok", name)
            except unittest.SkipTest as e:
                print("skip", name, e)
