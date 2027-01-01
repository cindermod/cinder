"""linux.py and the launcher when the Discord that Cinder was installed for is gone: they go by themselves only to the copy
the installer downloaded and to Discord's own package. One that only the search found is named, and `cinder --phoenix`
takes it for good. In a temp home, with stand-ins for the scan and for Discord.

Run with `python -m pytest patcher/tests/test_linux_found.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import contextlib, io, json, os, runpy, shlex, shutil, signal, subprocess, sys, types

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
for p in (os.path.dirname(HERE), HERE, os.path.join(os.path.dirname(os.path.dirname(HERE)), "install", "tests")):
    sys.path.insert(0, p)
import buildinfo  # noqa: E402
import linux  # noqa: E402
import linux_discord  # noqa: E402
import linux_needs  # noqa: E402
import linux_official as lo  # noqa: E402
from make_fixtures import OFFICIAL_NEW as NEW, OFFICIAL_OLD as OLD, elf  # noqa: E402
from test_linux_install import ELF, run_main, temp_home, write  # noqa: E402
from test_linux_official import add, exits, installed, names, official, printed, runs_launcher, scan_only, start  # noqa: E402

pytestmark = pytest.mark.skipif(os.name != "posix", reason="Discord for Linux, with Linux paths")
LATE = 4_000_000_000    # newer than any Discord in this computer's own /opt, which is searched too


def discord(folder, program="bin/discord-phoenix", data=ELF, late=0, **packaging):
    exe = write(os.path.join(folder, program), data, 0o755)
    os.utime(exe, (LATE + late, LATE + late))
    write(os.path.join(folder, "discord-packaging.json"), json.dumps(packaging))
    return os.path.realpath(exe)


def records(h):
    """linux.json and the launcher."""
    return [open(p).read() for p in (os.path.join(h.root, "linux.json"), os.path.join(h.home, ".local", "bin", "cinder"))]


@pytest.fixture
def notices(monkeypatch):
    said = []
    monkeypatch.setattr(linux, "notify", lambda title, body: said.append(body))
    return said


def test_one_that_was_found_is_named_and_not_used(notices):
    with temp_home() as h:
        gone = os.path.join(h.home, "Applications", "discord", "bin", "discord-phoenix")
        installed(h, gone)
        folder = os.path.join(h.home, "Downloads", "my discord")
        discord(folder)
        before = records(h)
        rc, seen, said = scan_only(h)
        want = "Discord is not where it was (~/Applications/discord/bin/discord-phoenix). " \
               "Found one in ~/Downloads/my discord. To use it: ~/.local/bin/cinder --phoenix ~/'Downloads/my discord'"
        assert (rc, seen) == (linux.EXIT_FOUND, []) and want in said, said
        assert len(notices) == 1 and want in notices[0], notices
        assert records(h) == before


def test_the_command_in_the_log_works(monkeypatch):
    """launcher.log has no user names in its paths. A folder outside of the home is written out."""
    monkeypatch.setenv("HOME", "/home/alice")
    for path, short in (("/home/alice/Downloads/it's/phx", """~/'Downloads/it'"'"'s/phx'"""), ("/opt/my discord", "'/opt/my discord'")):
        text = buildinfo.clean_log(linux.found_text(path, {"phoenix": "/home/alice/gone", "launcher": "/home/alice/bin/cinder"}))
        assert text.endswith(f"To use it: ~/bin/cinder --phoenix {short}") and "(~/gone)" in text, text


def test_cinder_phoenix_takes_it_for_good(monkeypatch, notices):
    with temp_home() as h:
        launcher = installed(h, "/gone/bin/discord-phoenix", version="0.9.0")
        exe = discord(os.path.join(h.home, "Downloads", "phx"))
        discord(os.path.join(h.home, "opt", "newer"), late=9)
        started = []

        def execv(program, args):
            assert signal.getsignal(signal.SIGPIPE) is signal.SIG_DFL   # (Python ignores it, and the launcher would too)
            started.append((program, args))
            raise StopIteration
        monkeypatch.setattr(os, "execv", execv)
        run_main("--phoenix", os.path.join(h.home, "Downloads", "phx"), "discord://x")
        assert started == [(launcher, [launcher, "discord://x"])] and signal.getsignal(signal.SIGPIPE) is signal.SIG_IGN
        conf = linux.load_conf(h.root)
        assert conf["phoenix"] == exe and conf["version"] == "0.9.0" and f"bin={shlex.quote(exe)}\n" in open(launcher).read()
        assert scan_only(h)[:2] == (0, [exe]) and not notices


def test_a_look_at_another_one_is_not_a_choice(monkeypatch):
    """--scan-only and --rescan with --phoenix leave the install as it is."""
    with temp_home() as h:
        installed(h, discord(os.path.join(h.home, "phx")))
        other = discord(os.path.join(h.home, "other"))
        before, seen = records(h), []
        monkeypatch.setattr(linux, "prepare", lambda phoenix, *a, **k: seen.append(phoenix) or "so")
        for option in ("--scan-only", "--rescan"):
            assert run_main(option, "--phoenix", other) == 0
        assert seen == [other, other] and records(h) == before


def test_the_recorded_one_stays(notices):
    """In a folder like ~/Downloads, with newer ones in the searched folders."""
    with temp_home() as h:
        exe = discord(os.path.join(h.home, "Downloads", "phx"))
        for name in ("Applications/newer", "Downloads/newer"):
            discord(os.path.join(h.home, name), late=9)
        installed(h, exe)
        before = records(h)
        assert scan_only(h)[:2] == (0, [exe]) and records(h) == before and not notices


def test_the_recorded_one_has_another_program_name(notices):
    """Discord unpacked again into the same folder, where its program is called something else by now: no question."""
    with temp_home() as h:
        exe = discord(os.path.join(h.home, "my apps", "phx"))
        discord(os.path.join(h.home, "Downloads", "newer"), late=9)
        for was in ("bin/DiscordDevelopment", "usr/bin/old", "old"):
            launcher = installed(h, os.path.join(h.home, "my apps", "phx", *was.split("/")))
            assert scan_only(h)[:2] == (linux.EXIT_RELOCATED, []) and linux.load_conf(h.root)["phoenix"] == exe, was
            assert f"bin={shlex.quote(exe)}\n" in open(launcher).read() and not notices, was


def test_cinders_own_copy_is_followed(notices):
    """The one the installer downloaded, when it is in another folder than before. Only with the installer's marker, and only
    the one that install.conf names."""
    with temp_home() as h:
        discord(os.path.join(h.home, "Downloads", "phx"), late=9)
        for place in ("elsewhere/Discord", ".local/opt/cinder-phoenix"):
            own = os.path.join(h.home, *place.split("/"))
            exe = discord(own)
            installed(h, "/gone/bin/discord-phoenix")
            write(os.path.join(h.root, "install.conf"), f"phoenix=/gone/bin/discord-phoenix\nphoenix_owned={own}\n")
            assert scan_only(h)[:2] == (linux.EXIT_FOUND, []), place
            write(os.path.join(own, ".cinder-phoenix"), "2.0.100\npinned\n")
            assert scan_only(h)[:2] == (linux.EXIT_RELOCATED, []) and linux.load_conf(h.root)["phoenix"] == exe, place
            assert scan_only(h)[:2] == (0, [exe]), place
            shutil.rmtree(own)
        assert len(notices) == 2
        # the marker without an app beside it says nothing about an app in a folder further up
        write(os.path.join(h.home, ".local", "opt", "cinder-phoenix", ".cinder-phoenix"), "2.0.100\npinned\n")
        installed(h, "/gone/bin/discord-phoenix")
        discord(h.home, late=10)
        assert scan_only(h)[:2] == (linux.EXIT_FOUND, [])


def test_cinders_own_folder_without_a_record(monkeypatch, notices):
    """Installed by an earlier Cinder, whose install.conf doesn't name the copy it downloaded: one notice, and after its
    command that copy is Cinder's own again. When linux.json still names the program there is no notice."""
    with temp_home() as h:
        own = os.path.join(h.home, ".local", "opt", "cinder-phoenix")
        exe = discord(own)
        write(os.path.join(own, ".cinder-phoenix"), "2.0.100\npinned\n")
        discord(os.path.join(h.home, "Downloads", "phx"), late=9)
        conf = write(os.path.join(h.root, "install.conf"), "version=0.9.0\nphoenix=/gone/bin/discord-phoenix\n")
        installed(h, exe)
        assert scan_only(h)[:2] == (0, [exe]) and not notices
        installed(h, "/gone/bin/discord-phoenix", version="0.9.0")
        before = records(h)
        assert scan_only(h)[:2] == (linux.EXIT_FOUND, []) and records(h) == before
        assert len(notices) == 1 and notices[0].endswith("--phoenix ~/.local/opt/cinder-phoenix"), notices

        def execv(*args):
            raise StopIteration
        monkeypatch.setattr(os, "execv", execv)
        run_main("--phoenix", own)
        assert linux.owned_phoenix(h.root) == own and linux_discord.own_folder(h.root, linux, exe) == own
        assert open(conf).read().startswith("version=0.9.0\n") and scan_only(h)[:2] == (0, [exe]) and len(notices) == 1
        # another place is recorded already: it stays
        write(conf, f"phoenix_owned={own}\n")
        run_main("--phoenix", os.path.join(h.home, "Downloads", "phx"))
        assert linux.owned_phoenix(h.root) == own


def test_discords_own_package_is_followed(notices):
    with official(nxt=OLD) as (h, b):
        discord(os.path.join(h.home, "Downloads", "phx"), late=9)
        installed(h, "/gone/bin/discord-phoenix")
        assert scan_only(h)[:2] == (linux.EXIT_RELOCATED, []) and linux.load_conf(h.root)["phoenix"] == b[OLD]
        names(h, NEW)   # an update, and the old folder is gone
        shutil.rmtree(os.path.dirname(os.path.dirname(b[OLD])))
        assert scan_only(h)[:2] == (linux.EXIT_RELOCATED, []) and linux.load_conf(h.root)["phoenix"] == b[NEW]
        assert scan_only(h)[:2] == (0, [b[NEW]]) and not notices
        newer = os.path.realpath(add(h, "2.0.102170"))
        names(h, "2.0.102170")
        assert scan_only(h)[:2] == (linux.EXIT_RELOCATED, []) and linux.load_conf(h.root)["phoenix"] == newer and not notices


def test_only_discords_own_folder_is_followed_to_a_newer_build(notices):
    """The layout of Discord's own package in another folder: the recorded build stays, and the launcher doesn't look for
    another one. The search names the newest one like any other (install.sh: test_found_discord.py)."""
    with official(nxt=NEW) as (h, b):
        os.makedirs(os.path.join(h.home, "Downloads"))
        copy = shutil.move(h.cfg, os.path.join(h.home, "Downloads", "copy"))
        old, new = (os.path.realpath(os.path.join(copy, "phoenix-" + v, lo.BINARY)) for v in (OLD, NEW))
        for exe, late in ((old, 0), (new, 9)):
            os.utime(exe, (LATE + late, LATE + late))
        launcher = installed(h, old)
        before = records(h)
        assert scan_only(h)[:2] == (0, [old]) and records(h) == before and not notices
        assert "\nofficial=''" in open(launcher).read() and lo.stamp(old) == "" and lo.notes(old) == []
        assert linux.choose_phoenix(os.path.dirname(os.path.dirname(old)), h.root) == (old, "--phoenix")
        installed(h, "/gone/bin/discord-phoenix")
        rc, _, said = scan_only(h)
        assert rc == linux.EXIT_FOUND and said.endswith(f" --phoenix ~/Downloads/copy/phoenix-{NEW}\n") and len(notices) == 1, said


def test_a_link_is_named_by_the_folder_it_leads_to(notices):
    with temp_home() as h:
        folder = os.path.join(h.home, "disk", "apps", "phx")
        exe = discord(folder)
        os.makedirs(os.path.join(h.home, "Downloads"))
        os.symlink(folder, os.path.join(h.home, "Downloads", "phx"))
        installed(h, "/gone/bin/discord-phoenix")
        rc, _, said = scan_only(h)
        want = "Found one in ~/disk/apps/phx. To use it: ~/.local/bin/cinder --phoenix ~/disk/apps/phx"
        assert rc == linux.EXIT_FOUND and want in said and want in notices[0] and "Downloads" not in said, said
        assert linux.choose_phoenix(None, h.root) == (exe, "search")


def test_control_characters_in_a_folders_name(monkeypatch, notices):
    """The search leaves such a folder out. A named one is used, and shown with \\x1b for that character."""
    for name in ("a\033[1mb", "a\nb", "a\tb", "a\x7fb", "a\x9bb"):
        with temp_home() as h:
            folder = os.path.join(h.home, "Downloads", name)
            exe = discord(folder, late=9)
            os.makedirs(os.path.join(h.home, "opt"))
            os.symlink(folder, os.path.join(h.home, "opt", "link"))   # (by where it leads to)
            assert "Could not find" in exits(linux.choose_phoenix, None, h.root)
            other = discord(os.path.join(h.home, "Applications", "Büro (1)"))
            assert linux.choose_phoenix(None, h.root) == (other, "search")

            def execv(*args):
                raise StopIteration
            monkeypatch.setattr(os, "execv", execv)
            monkeypatch.setattr(linux_needs, "runs_programs", lambda folder: False)   # (it names the folder then)
            installed(h, other)
            with contextlib.redirect_stderr(io.StringIO()) as err:
                run_main("--phoenix", folder)
            shown = "Downloads/a" + "\\x%02x" % ord(name[1]) + name[2:]
            assert linux.load_conf(h.root)["phoenix"] == exe
            out = [err.getvalue(), printed(linux.status, h.root), printed(linux.doctor, h.root), exits(run_main, "--phoenix", folder + "/x")]
            os.remove(exe)
            out += [printed(linux.doctor, h.root), linux.found_text(other, linux.load_conf(h.root))]
            for text in out:
                assert shown in text and name not in text, text


def test_a_notifications_text(monkeypatch):
    """Many desktops read it as markup."""
    said, icons = [], []
    monkeypatch.setattr(shutil, "which", lambda name: name)
    monkeypatch.setattr(subprocess, "call", lambda args, **k: said.append(args[-1]) or icons.append(args[args.index("-i") + 1]) or 0)
    notify = runpy.run_path(linux.__file__)["notify"]      # (other test files silence linux.notify for the whole run)
    notify("Title", linux.found_text("/opt/a <b>b</b> & c", {}, "cinder"))
    linux_discord.tell("Title", "a <b>b</b> & c")
    assert said == ["Found one in /opt/a &lt;b&gt;b&lt;/b&gt; &amp; c. To use it: cinder --phoenix '/opt/a &lt;b&gt;b&lt;/b&gt; &amp; c'",
                    "a &lt;b&gt;b&lt;/b&gt; &amp; c"]
    assert icons == [linux.linux_desktop.NAME] * 2


def test_a_build_of_discords_package_is_in_its_folder(notices):
    """A program that leads out of its build's folder is left out there too. A build's folder can be on another disk."""
    with official() as (h, b):
        away = discord(os.path.join(h.home, "away"), "real", elf(NEW))
        os.remove(b[NEW])
        os.symlink(away, b[NEW])
        assert linux.choose_phoenix(None, h.root) == (b[OLD], "Discord's own package")
        folder = os.path.join(h.cfg, "phoenix-" + OLD)
        os.symlink(shutil.move(folder, os.path.join(h.home, "disk")), folder)
        assert lo.current(h.cfg) == os.path.realpath(os.path.join(h.home, "disk", lo.BINARY))


def test_an_install_asks_for_the_name(monkeypatch):
    """linux.py --install (install-linux.sh, which looks before it builds)."""
    with temp_home() as h:
        folder = os.path.join(h.home, "Applications", "phx")
        exe = discord(folder)
        linux.REPO = os.path.join(h.home, "src")
        script = write(os.path.join(linux.REPO, "install-linux.sh"), "#!/bin/sh\n")
        a = types.SimpleNamespace(runtime=write(os.path.join(h.home, "libcinder.so"), ELF), phoenix=None, dev=True, desktop_id="none", bindir=None)
        want = f"To use it: {script} --phoenix ~/Applications/phx"
        assert want in exits(linux.install, a, h.root) and want in exits(run_main, "--check-phoenix", "--dev")
        assert os.listdir(h.root) == []
        assert run_main("--check-phoenix", "--phoenix", folder) == 0 and linux.choose_for_install(folder, h.root) == (exe, "--phoenix")
        linux.save_conf(h.root, {"phoenix": exe})
        assert run_main("--check-phoenix") == 0


def test_the_program_is_in_its_folder():
    """discord-packaging.json's path, and the usual names, with links resolved (install.sh: test_found_discord.py)."""
    with temp_home() as h:
        away = discord(os.path.join(h.home, "away"), "real")
        app = os.path.join(h.home, "app")
        os.makedirs(os.path.join(app, "bin"))

        def program(path):
            write(os.path.join(app, "discord-packaging.json"), json.dumps({"runtime_executable": path}))
            return linux.phoenix_binary(app)
        for path in ("../away/real", "bin/../../away/real", away, "a\0b"):
            assert program(path) is None, path
        os.symlink(away, os.path.join(app, "bin", "discord-phoenix"))
        assert program("bin/discord-phoenix") is None and program("") is None
        exe = discord(app, "lib/real")
        os.symlink("lib/real", os.path.join(app, "run"))
        assert program("run") == exe
        os.symlink(app, os.path.join(h.home, "link"))
        assert linux.phoenix_binary(os.path.join(h.home, "link")) == exe


@runs_launcher
def test_the_launcher(monkeypatch):
    """The real launcher with a stand-in for linux.py, for what linux.py does (above) and what the user sees."""
    with official() as (h, b):
        py = write(os.path.join(h.home, "py"), """#!/bin/sh
case "$*" in
   "cli --phoenix"*) echo "$*" >>"%s" ;;
   *--scan-only*) echo "Found one in a folder. To use it: a command" >&2; exit %d ;;
esac
""" % (os.path.join(h.home, "ran"), linux.EXIT_FOUND), 0o755)
        write(os.path.join(h.root, "runtime", "libcinder.so"), ELF)
        write(os.path.join(h.root, "runtime", "vp-symbols.json"), "{}")
        os.chmod(h.root, 0o700)
        launcher = installed(h, os.path.join(h.home, "gone", "bin", "discord-phoenix"), python=py, cli="cli")
        ran, _, r = start(h, launcher)
        assert (ran, r.returncode) == ([], 1) and "Found one in a folder. To use it: a command" in r.stderr, r
        for args in (("--phoenix", "/x y"), ("--phoenix=/x y",)):
            assert start(h, launcher, *args)[0] == ["cli " + " ".join(args)]
        # Discord's own package without a build left: its launcher downloads one again
        program = write(os.path.join(lo.PROGRAMS, "discord"), '#!/bin/sh\necho "$0 $*" >>"%s"\n' % os.path.join(h.home, "ran"), 0o755)
        gone = b[NEW]
        launcher = installed(h, gone, python=py, cli="cli")
        shutil.rmtree(os.path.dirname(os.path.dirname(gone)))
        assert start(h, launcher, "discord://x")[0] == [program + " discord://x"]


@runs_launcher
def test_nothing_of_it_runs_before_the_choice():
    """The real launcher and the real linux.py, with a shell as Discord."""
    with temp_home() as h:
        launcher = installed(h, os.path.join(h.home, "gone", "bin", "discord-phoenix"), version="0.9.0")
        os.chmod(h.root, 0o700)
        write(os.path.join(h.root, "discord.json"), "{}")   # (just looked: no look for a newer Discord)
        folder = os.path.join(h.home, "Downloads", "my discord")
        exe = discord(folder, data=open("/bin/sh", "rb").read())
        said, ran = os.path.join(h.home, "said"), os.path.join(h.home, "ran")
        write(os.path.join(h.home, "tools", "notify-send"), f'#!/bin/sh\necho "$*" >>"{said}"\n', 0o755)
        env = dict(os.environ, PATH=os.path.join(h.home, "tools") + ":/usr/bin:/bin")

        def start(*args):
            return subprocess.run(["sh", launcher, *args], env=env, cwd=h.home, capture_output=True, text=True, timeout=120)
        before = records(h)
        for _ in range(2):
            r = start("-c", f'echo ran >>"{ran}"')
            assert r.returncode == 1 and not os.path.exists(ran) and records(h) == before, r
        command = "~/.local/bin/cinder --phoenix ~/'Downloads/my discord'"
        assert command in r.stderr and command in open(said).read(), r
        # the command that it names, typed as it is
        r = subprocess.run(["sh", "-c", f"{command} -- -c 'echo ran >>\"{ran}\"'"], env=env, cwd=h.home, capture_output=True, text=True, timeout=120)
        assert open(ran).read() == "ran\n" and linux.load_conf(h.root)["phoenix"] == exe, r
        os.remove(said)
        start("-c", f'echo again >>"{ran}"')
        assert open(ran).read() == "ran\nagain\n" and (not os.path.exists(said) or "Which Discord" not in open(said).read())


if __name__ == "__main__":
    sys.exit(pytest.main([__file__]))
