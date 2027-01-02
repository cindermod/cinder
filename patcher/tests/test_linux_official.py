"""linux_official.py and linux.py with the Phoenix that Discord's own package keeps in ~/.config/discord, on the layout of
install/tests/make_fixtures.py official_discord in a temp home. Discord's updates are played: another build in
phoenix.toml, a copy that is not complete, a folder that is deleted. Running programs are faked (linux.proc_exes).

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_linux_official.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import contextlib, io, os, shutil, subprocess, sys, tempfile, types, unittest, unittest.mock

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
PATCHER = os.path.dirname(HERE)
for p in (PATCHER, HERE, os.path.join(os.path.dirname(PATCHER), "install", "tests")):
    sys.path.insert(0, p)
import linux  # noqa: E402
import linux_official as lo  # noqa: E402
import make_fixtures  # noqa: E402
from make_fixtures import OFFICIAL_NEW as NEW, OFFICIAL_OLD as OLD, elf  # noqa: E402
from linux_home import ELF, temp_home, write  # noqa: E402
from test_linux_install import run_main  # noqa: E402

pytestmark = pytest.mark.skipif(os.name != "posix", reason="Discord's Linux package, with Linux paths")
runs_launcher = unittest.skipIf(sys.platform != "linux", "Linux only: the shell launcher")
NEWER = "2.0.102170"


@contextlib.contextmanager
def official(*exes, **kw):
    """A temp home with the package's layout (kw: official_discord's) and with these programs running: (h, {build: binary})."""
    saved = linux.PHOENIX_LOG, linux.proc_exes, lo.PROGRAMS
    with temp_home() as h:
        h.exes = set(exes)
        h.cfg = os.path.realpath(os.path.join(h.home, ".config", kw.get("folder", "discord")))
        os.environ["XDG_DATA_DIRS"] = h.share = os.path.join(h.home, "usr", "share")
        linux.PHOENIX_LOG = os.path.join(h.home, "log")   # (worked out at import, from the real home)
        linux.proc_exes = lambda: h.exes
        lo.PROGRAMS = os.path.join(h.home, "usr", "bin")
        try:
            bins = make_fixtures.official_discord(h.home, **kw)
            yield h, {v: os.path.realpath(p if os.path.isabs(p) else os.path.join(h.home, p)) for v, p in bins.items()}
        finally:
            linux.PHOENIX_LOG, linux.proc_exes, lo.PROGRAMS = saved


def names(h, version, text=None):
    """phoenix.toml names this build, as after an update."""
    write(lo.state_file(h.cfg), text if text is not None else f'next = "{version}"\n')


def add(h, version, whole=True):
    d = os.path.join(h.cfg, "phoenix-" + version)
    write(os.path.join(d, "discord-packaging.json"), "{}")
    return write(os.path.join(d, "bin", "discord-phoenix"), elf(version, whole), 0o755)


def picks(h, arg=None):
    return linux.choose_phoenix(arg, h.root)


def exits(fn, *a):
    try:
        with contextlib.redirect_stderr(io.StringIO()):
            fn(*a)
    except SystemExit as e:
        return str(e.code)
    raise AssertionError("it went on")


def printed(fn, *a):
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        fn(*a)
    return out.getvalue()


def installed(h, phoenix, **conf):
    """linux.json and the launcher as an install on phoenix leaves them (no scan)."""
    conf = {"phoenix": phoenix, "python": sys.executable, "cli": os.path.join(PATCHER, "linux.py"), "version": "0.9.0",
            "runtime": write(os.path.join(h.home, "app", "libcinder.so"), ELF), "desktop_id": "none",
            "launcher": os.path.join(h.home, ".local", "bin", "cinder"), **conf}
    linux.save_conf(h.root, conf)
    return linux.write_launcher(conf, h.root)


def scan_only(h):
    """(exit code, the Phoenix that was scanned, what it said), with a stand-in for the scan."""
    seen, saved = [], linux.prepare
    linux.prepare = lambda phoenix, *a, **k: seen.append(phoenix) or "so"
    try:
        with contextlib.redirect_stderr(io.StringIO()) as err:
            rc = run_main("--scan-only")
    finally:
        linux.prepare = saved
    return rc, seen, err.getvalue()


# ---- which build

def test_the_layouts_that_install_sh_gets():
    """official_phoenix's homes, which run_sh.sh gives to install.sh: both pick the same Phoenix."""
    for how in make_fixtures.OFFICIAL:
        with temp_home() as h:
            want = make_fixtures.official_phoenix(h.home, how)
            got, _ = picks(h)
            assert got == os.path.join(os.path.realpath(h.home), want), (how, got, want)


def test_the_build_phoenix_toml_names():
    with official() as (h, b):
        assert picks(h) == (b[NEW], "Discord's own package") and lo.version(b[NEW]) == NEW
        # the program itself, not the wrapper script that discord-packaging.json names
        assert b[NEW].endswith(os.path.join("phoenix-" + NEW, "bin", "discord-phoenix"))
        names(h, OLD)   # Discord went back
        assert picks(h)[0] == b[OLD]
        for line, want in ((f"  next\t=  \"{NEW}\"   # comment\r\n", NEW), (f'last = "{NEW}"\nnext = "{OLD}"\n', OLD),
                           (f'next = "{OLD}"\nnext = "{NEW}"\n', OLD)):
            names(h, "", line)
            assert lo.named(h.cfg) == want, line


def test_an_unusable_phoenix_toml_leaves_the_newest_complete_build():
    """By version (2.0.101989 is after 2.0.99999), and never a path out of Discord's folder."""
    for nxt in (None, b"\xff\xfe\0garbage\n[[[", b'next = "../../../tmp/x"\n', b'next = ""\n', b'next = "2..5"\n',
                b'next = "2.0.123456"\n', b'nxt = "2.0.99999"\n', b""):
        with official(nxt=nxt) as (h, b):
            assert picks(h)[0] == b[NEW], nxt
            linux.save_conf(h.root, {"phoenix": b[OLD]})
            assert picks(h) == (b[NEW], "last install"), nxt


def test_a_build_that_is_not_complete_is_left_alone():
    with official() as (h, b):
        names(h, NEWER)
        os.makedirs(os.path.join(h.cfg, "phoenix-" + NEWER, "bin"))
        assert picks(h)[0] == b[NEW]                      # the folder and nothing else
        exe = add(h, NEWER, whole=False)
        assert picks(h)[0] == b[NEW]                      # a program without its end
        write(exe, "")
        assert picks(h)[0] == b[NEW]
        write(exe, elf(NEWER))
        assert picks(h)[0] == os.path.realpath(exe)       # now it is all there
        os.remove(os.path.join(h.cfg, "phoenix-" + NEWER, "discord-packaging.json"))
        assert picks(h)[0] == b[NEW]


def test_nothing_is_complete_yet():
    """It says to start Discord, not that there is none, and takes another Phoenix when there is one."""
    with official(versions=(), half=(NEW,)) as (h, b):
        assert "has not finished downloading" in exits(picks, h)
        other = write(os.path.join(h.home, "Applications", "phx", "bin", "discord-phoenix"), ELF, 0o755)
        write(os.path.join(h.home, "Applications", "phx", "discord-packaging.json"), "{}")
        assert picks(h) == (os.path.realpath(other), "search")
    with official(versions=(), distribution=None) as (h, b):   # the regular app alone
        assert "Could not find Discord's new desktop app" in exits(picks, h)


def test_the_regular_app_is_selected():
    """Then Phoenix isn't what the user runs, and it isn't taken by itself. Asked for, or installed on before, it is."""
    for distribution in (None, "electron"):
        with official(distribution=distribution) as (h, b):
            assert "Could not find" in exits(picks, h)
            assert picks(h, h.cfg) == (b[NEW], "--phoenix")
            linux.save_conf(h.root, {"phoenix": b[OLD]})
            assert picks(h) == (b[NEW], "last install")
            assert any("regular app" in x and lo.settings_file(h.cfg) in x for x in lo.notes(b[NEW]))
    with official() as (h, b):
        # (as Discord's launcher reads them: single quotes and a line in a [table] don't count there)
        for text, want in (('distribution = "phoenix"   # chosen\n', True), ('distribution="phoenix"\r\n', True),
                           ('a = 1\n# b\n distribution = "phoenix"', True), ('distribution = "phoenix"\n[x]\n', True),
                           ('distribution = "phoenix-old"\n', False), ('# distribution = "phoenix"\n', False),
                           ("distribution = 'phoenix'\n", False), ('[x]\ndistribution = "phoenix"\n', False)):
            write(lo.settings_file(h.cfg), text)
            assert lo.selected(h.cfg) == want, text


def test_a_path_in_discords_folder_stands_for_the_next_build():
    with official() as (h, b):
        for path in (h.cfg, os.path.join(h.cfg, "phoenix-" + OLD), b[OLD], os.path.join(h.cfg, "phoenix-2.0.5", "gone")):
            assert picks(h, path) == (b[NEW], "--phoenix"), path
        os.environ["CINDER_PHOENIX"] = b[OLD]
        assert picks(h) == (b[NEW], "$CINDER_PHOENIX")
        del os.environ["CINDER_PHOENIX"]
        linux.save_conf(h.root, {"phoenix": b[OLD]})
        shutil.rmtree(os.path.join(h.cfg, "phoenix-" + OLD))   # Discord cleaned up
        assert picks(h) == (b[NEW], "last install")
        # a folder of that name anywhere else is not Discord's
        away = os.path.join(h.home, "Applications", "phoenix-2.0.5")
        exe = write(os.path.join(away, "bin", "discord-phoenix"), ELF, 0o755)
        write(os.path.join(away, "discord-packaging.json"), "{}")
        assert picks(h, away) == (os.path.realpath(exe), "--phoenix")
        assert lo.where(exe) is None and lo.stamp(exe) == "" and lo.notes(exe) == []
        assert exits(picks, h, os.path.join(h.cfg, "app-1.0.176")).startswith("cinder: there is no Discord app that Cinder can use in ")


def test_several_channels():
    """Each keeps to its own folder; without an install the first one that runs Phoenix."""
    with official() as (h, b):
        canary = {v: os.path.realpath(os.path.join(h.home, p)) for v, p in
                  make_fixtures.official_discord(h.home, folder="discordcanary", nxt=OLD).items()}
        assert picks(h)[0] == b[NEW]
        linux.save_conf(h.root, {"phoenix": canary[NEW]})
        assert picks(h) == (canary[OLD], "last install")
        assert (lo.package(b[NEW]), lo.package(canary[OLD])) == ("discord", "discord-canary")
        h.exes = {b[NEW]}   # the other channel runs: not this one
        assert linux.discord_running(canary[OLD]) is None and linux.discord_running(b[OLD]) == b[NEW]
        shutil.rmtree(os.path.join(h.home, ".config", "discordcanary"))   # that channel was removed
        assert picks(h) == (b[NEW], "Discord's own package")


def test_another_config_folder():
    """XDG_CONFIG_HOME moves Discord's folder too. One set only for the install: the recorded build keeps working without
    it, and the launcher then doesn't look for a newer one (nor scan at every start, waiting for one)."""
    with official() as (h, b):
        conf = os.path.join(h.home, "conf")
        shutil.move(os.path.dirname(h.cfg), conf)
        new = os.path.realpath(os.path.join(conf, "discord", "phoenix-" + NEW, "bin", "discord-phoenix"))
        assert "Could not find" in exits(picks, h)
        os.environ["XDG_CONFIG_HOME"] = conf
        assert picks(h) == (new, "Discord's own package")
        linux.save_conf(h.root, {"phoenix": new.replace(NEW, OLD)})
        assert picks(h) == (new, "last install") and lo.package(new) == "discord"
        launcher = installed(h, new)
        watched = f"\nofficial={linux.shlex.quote(os.path.join(os.path.realpath(conf), 'discord'))} "
        assert watched in open(launcher).read() and scan_only(h)[:2] == (0, [new])
        del os.environ["XDG_CONFIG_HOME"]
        assert scan_only(h)[:2] == (linux.EXIT_RELOCATED, []) and "\nofficial='' " in open(launcher).read()
        assert scan_only(h)[:2] == (0, [new]) and lo.stamp(new) == ""
        os.environ["XDG_CONFIG_HOME"] = conf
        assert scan_only(h)[:2] == (linux.EXIT_RELOCATED, []) and watched in open(launcher).read()


# ---- an update

def test_an_update_while_discord_runs():
    """The old build runs on. The next start goes to the new one, which is scanned only after the launcher has looked
    whether Cinder is paused for it. Until then status, doctor and uninstall still see that Discord runs."""
    with official(nxt=OLD) as (h, b):
        launcher = installed(h, b[OLD])
        assert picks(h)[0] == b[OLD]
        h.exes = {b[OLD]}
        names(h, NEW)
        text = printed(linux.status, h.root)
        assert f"update installed: Discord {NEW} goes in at the next start" in text and "running    yes\n" in text, text
        rc, seen, said = scan_only(h)
        assert (rc, seen) == (linux.EXIT_RELOCATED, []) and f"Discord updated itself: now {NEW}" in said
        assert scan_only(h)[:2] == (0, [b[NEW]])
        assert linux.load_conf(h.root)["phoenix"] == b[NEW] and f"bin={linux.shlex.quote(b[NEW])}\n" in open(launcher).read()
        text = printed(linux.status, h.root)
        assert f"running    yes, still Discord {OLD}: close Discord to go to {NEW}" in text, text
        assert f"Discord build {NEW} (" in text and "update installed" not in text, text
        assert f"kept up to date ({h.cfg})" in text.replace("keeps it up", "kept up") and h.cfg in printed(linux.doctor, h.root)
        # Discord deletes the old folder while that build still runs
        shutil.rmtree(os.path.join(h.cfg, "phoenix-" + OLD))
        assert linux.discord_running(b[NEW]) == b[OLD]
        assert "Discord is open. Quit it completely" in exits(linux.uninstall, h.root, False, False)
        h.exes = {b[NEW]}
        assert "running    yes\n" in printed(linux.status, h.root)
        with unittest.mock.patch.object(linux.linux_start, "open_without_cinder", return_value="1 2"):
            assert "running    yes, without Cinder\n" in printed(linux.status, h.root)
        h.exes = set()
        assert "running    no\n" in printed(linux.status, h.root)
        linux.uninstall(h.root, False, False)


def test_an_uninstall_while_discord_runs():
    """In a terminal install.sh asks whether to close Discord. Without one, or when it isn't there, linux.py stops as before."""
    def handed():
        with unittest.mock.patch.object(os, "execvpe", side_effect=lambda file, args, env: sys.exit(" ".join(args[1:]))):
            return exits(linux.uninstall, h.root, False, False)
    with official() as (h, b):
        installed(h, b[NEW])
        h.exes = {b[NEW]}
        with unittest.mock.patch.object(linux, "has_terminal", return_value=True):
            assert "Discord is open. Quit it completely" in handed()
            script = write(os.path.join(h.root, "install.sh"), "")
            assert handed() == f"{script} --uninstall"
        with unittest.mock.patch.object(linux, "has_terminal", return_value=False):
            assert "Discord is open. Quit it completely" in handed()
        h.exes = set()
        assert handed() == f"{script} --uninstall"


def test_an_update_when_cinder_phoenix_names_discords_folder():
    """$CINDER_PHOENIX set for good is no choice of the old build: else the launcher starts that one, with the map of the
    new one. One that names another Discord leaves the install as it is."""
    with official(nxt=OLD) as (h, b):
        installed(h, b[OLD])
        os.environ["CINDER_PHOENIX"] = h.cfg
        names(h, NEW)
        rc, seen, said = scan_only(h)
        assert (rc, seen, linux.load_conf(h.root)["phoenix"]) == (linux.EXIT_RELOCATED, [], b[NEW]), (rc, seen, said)
        assert scan_only(h)[:2] == (0, [b[NEW]])
        other = write(os.path.join(h.home, "phx", "bin", "discord-phoenix"), ELF, 0o755)
        os.environ["CINDER_PHOENIX"] = other
        assert scan_only(h)[:2] == (0, [os.path.realpath(other)]) and linux.load_conf(h.root)["phoenix"] == b[NEW]


def test_it_never_ends():
    """Discord ends a loose copy 14 days after it was built, and one in its own package's folder never. "This build has
    expired" in the log, which all copies write to, is about another one."""
    with official() as (h, b):
        write(linux.PHOENIX_LOG, '{"step":"logging"}\nThis build has expired\n')
        installed(h, b[NEW])
        text = printed(linux.status, h.root) + printed(linux.doctor, h.root)
        assert "expired" not in text.lower() and "ok    Discord (Phoenix)" in text and "keeps it up to date" in text, text
        loose = write(os.path.join(h.home, "phx", "bin", "discord-phoenix"), ELF, 0o755)
        os.utime(loose, (1_700_000_000, 1_700_000_000))
        assert linux.phoenix_expired(loose)


def test_discord_can_not_update_it():
    """Without its installer.db Discord turns its updates off. Then Cinder doesn't say that Discord keeps it up to date."""
    with official() as (h, b):
        db = os.path.join(h.cfg, "installer.db")
        assert any("keeps it up to date" in x for x in lo.notes(b[NEW]))
        for broken in (lambda: write(db, "not a database"), lambda: os.remove(db)):
            broken()
            said = lo.notes(b[NEW])
            assert not any("keeps it up to date" in x for x in said) and any("installer.db" in x for x in said), said


def test_no_build_is_left():
    with official() as (h, b):
        installed(h, b[NEW])
        for v in b:
            shutil.rmtree(os.path.join(h.cfg, "phoenix-" + v))
        assert "no complete build is there" in printed(linux.status, h.root)
        assert "no complete build is there" in printed(linux.doctor, h.root)
        assert "has not finished downloading" in exits(picks, h)


# ---- the launcher

def launcher_home(h, b):
    """The launcher on b[NEW] with a stand-in linux.py, which notes that it was asked; every Phoenix says which it is."""
    program = '#!/bin/sh\necho "$0 $*" >>"%s"\n' % os.path.join(h.home, "ran")
    conf = {"python": write(os.path.join(h.home, "py"), '#!/bin/sh\ncase "$*" in *--scan-only*) echo x >>"%s" ;; esac\n'
                            % os.path.join(h.home, "asked"), 0o755), "cli": "cli"}
    write(os.path.join(h.root, "runtime", "libcinder.so"), ELF)
    write(os.path.join(h.root, "runtime", "vp-symbols.json"), "{}")
    os.chmod(h.root, 0o700)
    return types.SimpleNamespace(program=program, launcher=installed(h, b[NEW], **conf),
                                 runtime=linux.load_conf(h.root)["runtime"])


def start(h, launcher, *args):
    """(what ran, how often linux.py was asked)."""
    for f in ("ran", "asked"):
        with contextlib.suppress(OSError):
            os.remove(os.path.join(h.home, f))
    r = subprocess.run(["sh", launcher, *args], capture_output=True, text=True, cwd=h.home, timeout=60,
                       env=dict(os.environ, PATH="/usr/bin:/bin"))
    read = [open(p).read().split("\n")[:-1] if os.path.exists(p) else [] for p in (os.path.join(h.home, f) for f in ("ran", "asked"))]
    return read[0], len(read[1]), r


@contextlib.contextmanager
def programs():
    """Builds that run: official()'s stand-ins are no real programs. An ELF check that takes these too."""
    saved = lo.whole
    lo.whole = lambda path: saved(path) or (os.path.isfile(path) and open(path, "rb").read(2) == b"#!")
    try:
        yield
    finally:
        lo.whole = saved


@runs_launcher
def test_the_launcher_asks_again_when_discord_updated():
    """Its fast path compares the same text that linux.stamp writes, so an update, a copy that got complete and a
    phoenix.toml that is gone each cost one look, and nothing else does."""
    with official() as (h, b), programs():
        s = launcher_home(h, b)
        for v in b:
            write(b[v], s.program, 0o755)

        def scanned():
            write(os.path.join(h.root, "runtime", "stamp"), linux.stamp(b[NEW], s.runtime))

        def fast(want):
            ran, asked, r = start(h, s.launcher, "--url", "discord://-/channels/@me")
            assert ran == [f"{b[NEW]} --url discord://-/channels/@me"] and asked == (0 if want else 1), (want, ran, asked, r)
        fast(False)
        scanned()
        fast(True)
        names(h, NEW, f'# written again\nnext = "{NEW}"\n')
        fast(True)                    # the same build: nothing to look at
        names(h, NEWER)
        fast(False)                   # an update, still being copied
        scanned()
        fast(True)
        exe = add(h, NEWER, whole=False)
        fast(False)
        scanned()
        fast(True)
        write(exe, elf(NEWER))
        os.utime(exe, (1_700_000_000, 1_700_000_000))
        fast(False)                   # complete
        scanned()                     # (it came while linux.py was scanning the old one)
        assert linux.stamp(b[NEW], s.runtime).endswith("|updated")
        fast(False)
        os.remove(lo.state_file(h.cfg))
        shutil.rmtree(os.path.join(h.cfg, "phoenix-" + NEWER))
        fast(False)
        scanned()
        fast(True)
        names(h, "", b"\xff\xfe[[\n")
        fast(True)                    # still no build named
    with official() as (h, b):
        # any other Phoenix: two parts, and no look at Discord's folder
        other = write(os.path.join(h.home, "phx", "bin", "discord-phoenix"), ELF, 0o755)
        assert linux.stamp(other, other).count("|") == 1 and "official=''" in open(installed(h, other)).read()


@runs_launcher
def test_a_new_build_that_cinder_is_paused_for_is_not_scanned():
    """The real launcher and the real linux.py (there is no scanner here, so a scan would fail loudly)."""
    with official(nxt=OLD) as (h, b):
        os.chmod(h.root, 0o700)
        launcher = installed(h, b[OLD])
        write(os.path.join(h.root, "runtime", "libcinder.so"), ELF)
        write(os.path.join(h.root, "runtime", "vp-symbols.json"), "{}")
        before = write(os.path.join(h.root, "runtime", "stamp"), linux.stamp(b[OLD], linux.load_conf(h.root)["runtime"]))
        old_stamp = open(before).read()
        names(h, NEW)
        # a program that starts, and is an ELF file with its end
        exe = shutil.copy2(os.path.realpath(shutil.which("true") or "/bin/true"), b[NEW])
        assert lo.whole(exe)
        st = os.stat(exe)
        write(os.path.join(h.root, "paused"), f"2.0.1\n{st.st_size} {int(st.st_mtime)} {st.st_ino}\n")   # install.sh's
        r = start(h, launcher)[2]
        assert r.returncode == 0, r
        assert linux.load_conf(h.root)["phoenix"] == b[NEW]
        said = open(os.path.join(h.root, "launcher.log")).read()
        assert f"Discord updated itself: now {NEW}" in said and "could not" not in said.lower(), said
        assert open(before).read() == old_stamp and not os.path.exists(os.path.join(h.root, "launcher-state.json"))


@runs_launcher
def test_the_packages_command_when_every_build_is_gone():
    """Discord's own launcher downloads one then. Also from the branch where Cinder's folder is not private, in which
    nothing writes this script anew."""
    with official() as (h, b):
        command = write(os.path.join(lo.PROGRAMS, "discord"), "", 0o755)
        s = launcher_home(h, b)
        write(command, s.program, 0o755)
        for v in b:
            shutil.rmtree(os.path.join(h.cfg, "phoenix-" + v))
        write(os.path.join(h.home, "py"), "#!/bin/sh\nexit 1\n", 0o755)   # linux.py finds no Phoenix
        assert start(h, s.launcher, "discord://-/a")[0] == [command + " discord://-/a"]
        write(os.path.join(h.root, "paused"), "x\n\n")
        assert start(h, s.launcher)[0] == [command + " "]
        away = os.path.join(h.home, "data")
        shutil.move(h.root, away)
        os.chmod(away, 0o755)
        os.symlink(away, h.root)
        ran, asked, r = start(h, s.launcher)
        assert ran == [command + " "] and asked == 0 and r.stderr, r
        os.remove(command)
        assert start(h, s.launcher)[2].returncode != 0


# ---- the menu

def test_one_discord_in_the_menu():
    """The package has a menu entry: Cinder's takes its name, so that it covers it, and its icon. The package's is
    back once Cinder's goes."""
    with official() as (h, b):
        theirs = write(os.path.join(h.share, "applications", "discord.desktop"),
                       "[Desktop Entry]\nName=Discord\nStartupWMClass=discord\nExec=/usr/bin/discord\nIcon=discord\n")
        text = open(theirs).read()
        linux.REPO = os.path.join(h.home, "bundle")
        write(os.path.join(linux.REPO, "VERSION"), "0.9.0+test\n")
        write(os.path.join(linux.REPO, linux.SCANNER), ELF, 0o755)
        a = types.SimpleNamespace(runtime=write(os.path.join(h.home, "libcinder.so"), ELF), phoenix=None, dev=False,
                                  desktop_id=None, bindir=None)

        def install():
            with contextlib.redirect_stderr(io.StringIO()) as err:
                assert linux.install(a, h.root) == 0
            return sorted(os.listdir(linux.apps_dir())), err.getvalue()
        url = linux.DEFAULT_DESKTOP_ID + ".url-handler.desktop"
        # Cinder was installed before Discord's package had an entry
        os.rename(theirs, theirs + ".away")
        assert install()[0] == [linux.DEFAULT_DESKTOP_ID + ".desktop", url]
        os.rename(theirs + ".away", theirs)
        entries, said = install()
        assert entries == [url, "discord.desktop"] and h.cfg in said, (entries, said)
        ours = open(os.path.join(linux.apps_dir(), "discord.desktop")).read()
        assert "\nIcon=discord\n" in ours and "\nStartupWMClass=discord\n" in ours   # (its windows' class)
        assert linux.launcher_path(linux.load_conf(h.root)) in ours and linux.MARK in ours
        assert linux.uninstall(h.root, False, False) in (0, None)
        assert os.listdir(linux.apps_dir()) == [] and open(theirs).read() == text
        # the user's own entry of that name comes back, and --desktop-id none leaves the menu alone
        mine = write(os.path.join(linux.apps_dir(), "discord.desktop"), "[Desktop Entry]\nName=Mine\n")
        install()
        assert linux.MARK in open(mine).read()
        a.desktop_id = "none"
        login = write(os.path.join(linux.linux_desktop.config_dir(), "autostart", "discord.desktop"),
                      f'Exec="{linux.launcher_path()}"\nX-Cinder-Exec=/usr/share/discord/discord\n')
        assert install()[0] == ["discord.desktop"] and "Name=Mine" in open(mine).read()
        assert open(login).read() == "Exec=/usr/share/discord/discord\n"


def test_the_start_at_login_is_discords_again():
    """While Cinder runs, that entry opens Cinder's launcher (runtime/platform/linux/autostart.cpp)."""
    with official() as (h, b):
        apps = os.path.join(linux.linux_desktop.config_dir(), "autostart")
        launcher, restore, there = installed(h, b[NEW]), linux.restore_autostart, []
        theirs = "/usr/share/discord/discord --start-minimized"
        entry = "[Desktop Entry]\nExec=%s\nIcon=discord\n"
        cinder = f"""/bin/sh -c "[ -x '{launcher}' ] && exec '{launcher}' --start-minimized; exec '/usr/share/discord/discord' --start-minimized\""""
        ours = write(os.path.join(apps, "discord.desktop"), entry % f"{cinder}\nX-Cinder-Exec={theirs}")
        os.chmod(ours, 0o600)
        # the user's own line, written since: it stays, and only Cinder's note goes
        changed = write(os.path.join(apps, "discord-ptb.desktop"), entry % f"/usr/bin/firefox\nX-Cinder-Exec={theirs}")
        kept = write(os.path.join(h.root + "-dotfiles", "d.desktop"), entry % f'"{launcher}"\nX-Cinder-Exec={theirs}')
        link = os.path.join(apps, "discord-canary.desktop")   # (made a link after Cinder changed it)
        os.symlink(kept, link)
        other = write(os.path.join(apps, "other.desktop"), "[Desktop Entry]\nExec=/usr/bin/other\n")
        # (only once the launcher is gone: a Discord that still runs points the entry at it again until then)
        linux.restore_autostart = lambda which, *more: there.append(os.path.lexists(launcher)) or restore(which, *more)
        try:
            with contextlib.redirect_stderr(io.StringIO()):
                linux.uninstall(h.root, False, False)
        finally:
            linux.restore_autostart = restore
        assert there == [False]
        assert open(ours).read() == entry % theirs and os.stat(ours).st_mode & 0o777 == 0o600
        assert open(changed).read() == entry % "/usr/bin/firefox"
        assert os.path.islink(link) and open(kept).read() == entry % theirs
        assert open(other).read() == "[Desktop Entry]\nExec=/usr/bin/other\n" and len(os.listdir(apps)) == 4


def test_discords_files_are_only_read():
    with official() as (h, b):
        def snapshot():
            return {p: (st.st_mode, st.st_size, st.st_mtime_ns) for d, dirs, files in os.walk(h.cfg)
                    for p in (os.path.join(d, f) for f in dirs + files) for st in [os.lstat(p)]}
        before = snapshot()
        installed(h, b[OLD])
        h.exes = {b[OLD]}
        scan_only(h)
        printed(linux.status, h.root), printed(linux.doctor, h.root)
        h.exes = set()
        linux.uninstall(h.root, True, False)
        assert snapshot() == before and not os.path.exists(h.root)


@runs_launcher
def test_the_programs_that_run_now():
    """proc_exes on this machine, with a program whose file is deleted while it runs."""
    with tempfile.TemporaryDirectory() as t:
        exe = shutil.copy2(os.path.realpath(shutil.which("sleep") or "/bin/sleep"), os.path.join(os.path.realpath(t), "sleep"))
        with subprocess.Popen([exe, "60"]) as p:
            try:
                assert exe in linux.proc_exes() and os.path.realpath(sys.executable) in linux.proc_exes()
                os.remove(exe)
                assert exe in linux.proc_exes()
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
