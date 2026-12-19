"""linux.py with the official Discord app's per-user Phoenix (~/.config/discord/phoenix-<ver>), on the
layout of install/tests/make_fixtures.py official_discord, in a temp home (test_linux_install's
temp_home: HOME, XDG_* and CINDER_DATA_DIR point into a temp folder; Discord's real files and any
running Discord are never looked at, processes are faked through linux.proc_exes).

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_linux_official.py`.
"""
import contextlib, io, json, os, shutil, subprocess, sys, types

HERE = os.path.dirname(os.path.abspath(__file__))
PATCHER = os.path.dirname(HERE)
sys.path.insert(0, PATCHER)
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(os.path.dirname(PATCHER), "install", "tests"))
import linux  # noqa: E402
import make_fixtures  # noqa: E402
from make_fixtures import OFFICIAL_NEW, OFFICIAL_OLD  # noqa: E402
from test_linux_install import ELF, run_main, temp_home, write  # noqa: E402

ELECTRON = "the official Discord app is set to the Electron client; Cinder needs Phoenix"


@contextlib.contextmanager
def official(**kw):
    """A temp home with the official app's layout: (h, {version: real binary path})."""
    saved = linux.PHOENIX_LOG
    with temp_home() as h:
        # (expanded at import, from the real home)
        linux.PHOENIX_LOG = os.path.join(h.home, ".local", "state", "discord-phoenix", "logs", "discord-desktop.log")
        try:
            bins = make_fixtures.official_discord(h.home, **kw)
            yield h, {v: os.path.realpath(os.path.join(h.home, p)) for v, p in bins.items()}
        finally:
            linux.PHOENIX_LOG = saved


@contextlib.contextmanager
def running(*exes):
    """linux.proc_exes reports these binaries as running Discord processes."""
    saved = linux.proc_exes
    linux.proc_exes = lambda: set(exes)
    try:
        yield
    finally:
        linux.proc_exes = saved


def exits(fn, *a):
    """The message fn(*a) exits with (it must exit)."""
    try:
        with contextlib.redirect_stderr(io.StringIO()):
            fn(*a)
    except SystemExit as e:
        return str(e.code)
    raise AssertionError(f"{fn.__name__} did not exit")


def test_discovery_takes_the_build_phoenix_toml_names():
    """No --phoenix and no earlier install: the search finds the official app's build for the next
    start. Its old build stays out although its binary is newer, and the Electron app (app-<ver>,
    the Discord link to it) is no Phoenix."""
    with official(mtimes={OFFICIAL_OLD: 4_000_000_200, OFFICIAL_NEW: 4_000_000_100}) as (h, b):
        assert linux.official_present() and linux.official_selected()
        assert linux.find_phoenix() == [b[OFFICIAL_NEW]]
        assert linux.choose_phoenix(None, h.root) == (b[OFFICIAL_NEW], "search")
        # the binary, not the Discord wrapper discord-packaging.json names (runtime_executable)
        assert b[OFFICIAL_NEW].endswith(os.path.join(f"phoenix-{OFFICIAL_NEW}", "bin", "discord-phoenix"))
        assert linux.official_version(b[OFFICIAL_NEW]) == OFFICIAL_NEW
        assert not linux.is_official(os.path.join(h.home, ".config", "discord", "app-1.0.176", "Discord"))
        assert not linux.is_official(os.path.join(h.home, ".config", "discord", f"phoenix-{OFFICIAL_NEW}"))


def test_follows_phoenix_toml_from_the_last_install():
    """linux.json names the old build (an update keeps its folder, so it still exists): the launcher
    moves to the build phoenix.toml names, and back if phoenix.toml goes back."""
    with official() as (h, b):
        linux.save_conf(h.root, {"phoenix": b[OFFICIAL_OLD]})
        assert linux.choose_phoenix(None, h.root) == (b[OFFICIAL_NEW], "official")
        linux.save_conf(h.root, {"phoenix": b[OFFICIAL_NEW]})
        assert linux.choose_phoenix(None, h.root) == (b[OFFICIAL_NEW], "last install")
        write(linux.official_state(), f'next = "{OFFICIAL_OLD}"\n')
        assert linux.choose_phoenix(None, h.root) == (b[OFFICIAL_OLD], "official")
        # --phoenix naming an official build: the one for the next start, too
        write(linux.official_state(), f'next = "{OFFICIAL_NEW}"\n')
        assert linux.choose_phoenix(os.path.dirname(os.path.dirname(b[OFFICIAL_OLD])), h.root) == \
            (b[OFFICIAL_NEW], "--phoenix")


def test_missing_or_garbled_phoenix_toml():
    """Without a usable phoenix.toml the newest complete build counts, by version (2.0.101989 after
    2.0.99999, though it sorts before it as text): no crash on bytes that are not UTF-8, no folder
    outside ~/.config/discord, no half-unpacked build."""
    for nxt in (None, b"\xff\xfe\x00garbage\n[[[", b'next = "../../../tmp/x"\n', b'next = ""\n',
                b'next = "2.0.123456"\n', b'nxt = "2.0.99999"\n'):
        with official(nxt=nxt) as (h, b):
            assert linux.official_phoenix() == b[OFFICIAL_NEW], nxt
            linux.save_conf(h.root, {"phoenix": b[OFFICIAL_OLD]})
            assert linux.choose_phoenix(None, h.root)[0] == b[OFFICIAL_NEW], nxt
    with official() as (h, b):
        # the build phoenix.toml names is still unpacking (no binary yet): the newest complete one
        write(linux.official_state(), 'next = "2.0.200000"\n')
        os.makedirs(os.path.join(h.home, ".config", "discord", "phoenix-2.0.200000", "lib"))
        assert linux.official_phoenix() == b[OFFICIAL_NEW]
        # a stand-in that is no ELF does not count either
        write(os.path.join(h.home, ".config", "discord", "phoenix-2.0.300000", "bin", "discord-phoenix"), "#!/bin/sh\n", 0o755)
        assert linux.official_phoenix() == b[OFFICIAL_NEW]


def test_electron_selected_says_so():
    """launcher_settings.toml without distribution = "phoenix" (or no such file): the official
    launcher runs the Electron app. With no other Phoenix the search says that, instead of "no
    Phoenix found"; an install on one of the official builds stops with the same words."""
    for distribution in (None, "electron"):
        with official(distribution=distribution) as (h, b):
            assert not linux.official_selected()
            assert linux.find_phoenix() == []
            msg = exits(linux.choose_phoenix, None, h.root)
            assert ELECTRON in msg and linux.official_settings() in msg, msg
            a = types.SimpleNamespace(runtime=write(os.path.join(h.home, "libcinder.so"), ELF),
                                      phoenix=b[OFFICIAL_NEW], dev=True, desktop_id="none", bindir=None)
            assert ELECTRON in exits(linux.install, a, h.root)
            assert not os.path.exists(os.path.join(h.root, "linux.json"))
    with official() as (h, b):
        os.remove(linux.official_settings())
        assert ELECTRON in exits(linux.choose_phoenix, None, h.root)
        # another Phoenix the user has is still found
        other = write(os.path.join(h.home, "Applications", "phx", "bin", "discord-phoenix"), ELF, 0o755)
        write(os.path.join(h.home, "Applications", "phx", "discord-packaging.json"), "{}")
        assert linux.choose_phoenix(None, h.root) == (os.path.realpath(other), "search")
    # A ~/.config/discord of the Electron app alone (no launcher files) is not the official app.
    with temp_home() as h:
        write(os.path.join(h.home, ".config", "discord", "settings.json"), "{}")
        assert "no Phoenix install found" in exits(linux.choose_phoenix, None, h.root)
    # single quotes and a comment are TOML too
    with official(distribution=None) as (h, b):
        write(linux.official_settings(), "distribution = 'phoenix'   # chosen in the app\n")
        assert linux.official_selected()


def scan_only(h):
    """main --scan-only with prepare stubbed: (return code, the binary prepare got)."""
    seen = []
    saved = linux.prepare
    linux.prepare = lambda phoenix, runtime, root, rescan=False: seen.append(phoenix) or "so"
    try:
        with contextlib.redirect_stderr(io.StringIO()) as err:
            rc = run_main("--scan-only")
    finally:
        linux.prepare = saved
    return rc, seen, err.getvalue()


def installed(h, phoenix):
    """linux.json and the launcher as an install on phoenix leaves them (no scan)."""
    conf = {"phoenix": phoenix, "python": sys.executable, "cli": os.path.join(PATCHER, "linux.py"),
            "runtime": write(os.path.join(h.home, "app", "libcinder.so"), ELF), "version": "0.9.0",
            "desktop_id": "none", "launcher": os.path.join(h.home, ".local", "bin", "cinder")}
    linux.save_conf(h.root, conf)
    return linux.write_launcher(conf, h.root)


def test_update_pending_window():
    """The official app updated while Discord ran: phoenix.toml names the new build, the old one
    still runs (starts in between hand off to it). The launcher moves to and scans the new build for
    the next start, leaves the old folder alone, and status, doctor and uninstall still see the
    running old build and name it as such."""
    with official() as (h, b):
        launcher = installed(h, b[OFFICIAL_OLD])
        before = sorted(os.walk(os.path.dirname(os.path.dirname(b[OFFICIAL_OLD]))))
        with running(b[OFFICIAL_OLD]):
            # before the next start: status names the running build and the update waiting
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                linux.status(h.root)
            text = out.getvalue()
            assert f"update installed: {OFFICIAL_NEW}" in text, text
            assert "running    yes\n" in text, text
            assert text.count("\n  scan       ") == 1, text
            # the next start (the launcher's slow path): the launcher is rewritten for the new build and
            # runs again, which scans it
            rc, seen, err = scan_only(h)
            assert rc == linux.EXIT_RELOCATED and seen == [], (rc, seen)
            assert "Discord updated (install-state/phoenix.toml)" in err
            assert scan_only(h)[:2] == (0, [b[OFFICIAL_NEW]])
            assert linux.load_conf(h.root)["phoenix"] == b[OFFICIAL_NEW]
            body = open(launcher).read()
            assert f"bin={b[OFFICIAL_NEW]}\n" in body and f"state={linux.official_state()}\n" in body
            # the old build's folder is untouched
            assert sorted(os.walk(os.path.dirname(os.path.dirname(b[OFFICIAL_OLD])))) == before
            # status: the build for the next start, and the old one running
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                linux.status(h.root)
            text = out.getvalue()
            assert "(from the next start)" in text, text
            assert f"running    yes, the older build {OFFICIAL_OLD} " in text, text
            assert "update installed" not in text, text
            assert text.count("\n  scan       ") == 1 and "official Discord app's Phoenix" in text, text
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                linux.doctor(h.root)
            assert f"running: the older build {OFFICIAL_OLD}" in out.getvalue(), out.getvalue()
            # Phoenix's log says the build expired: that is the running old build's run
            log = write(linux.PHOENIX_LOG, '{"step":"logging"}\nThis build has expired\n')
            t = os.path.getmtime(b[OFFICIAL_NEW]) + 100
            os.utime(log, (t, t))
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                linux.status(h.root)
                linux.doctor(h.root)
            text = out.getvalue()
            assert "EXPIRED" not in text and "MISS  Discord" not in text, text
            assert "the running older build says it has expired" in text, text
            assert f"running: the older build {OFFICIAL_OLD} " in text and "(it says it has expired)" in text, text
            os.remove(log)
            # uninstall waits for the running old build too
            assert "quit Discord first" in exits(linux.uninstall, h.root, False, False)
        with running():
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                linux.status(h.root)
            assert "running    no\n" in out.getvalue() and "(from the next start)" not in out.getvalue()
        with running(b[OFFICIAL_NEW]):
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                linux.status(h.root)
            assert "running    yes\n" in out.getvalue()
            assert linux.running_phoenix(b[OFFICIAL_NEW]) == b[OFFICIAL_NEW]
        # a Phoenix that is not the official app's: only its own binary counts
        other = os.path.realpath(write(os.path.join(h.home, "Applications", "phx", "bin", "discord-phoenix"), ELF, 0o755))
        with running(b[OFFICIAL_OLD]):
            assert linux.running_phoenix(other) is None


def test_launcher_rechecks_when_phoenix_toml_changes():
    """The launcher's stamp includes phoenix.toml ($state): unchanged, it execs straight away;
    rewritten by an update, or gone, it runs the scan first. linux.stamp writes what the shell
    compares, also for a phoenix.toml that is missing."""
    if os.name == "nt" or not shutil.which("true") or not shutil.which("stat"):
        return
    with official() as (h, b):
        # a binary that runs: the launcher really execs it
        for v in b:
            os.remove(b[v])
            shutil.copy2(os.path.realpath(shutil.which("true")), b[v])
        marker = os.path.join(h.home, "scanned")
        py = write(os.path.join(h.home, "py"), f'#!/bin/sh\necho "$@" >>{marker}\n', 0o755)
        conf = {"phoenix": b[OFFICIAL_NEW], "python": py, "cli": "cli", "version": "0.9.0", "desktop_id": "none",
                "runtime": write(os.path.join(h.home, "app", "libcinder.so"), ELF),
                "launcher": os.path.join(h.home, ".local", "bin", "cinder")}
        launcher = linux.write_launcher(conf, h.root)
        assert f"state={linux.official_state()}\n" in open(launcher).read()
        rt = os.path.join(h.root, "runtime")
        write(os.path.join(rt, "libcinder.so"), ELF)

        def start():
            if os.path.exists(marker):
                os.remove(marker)
            r = subprocess.run(["sh", launcher], capture_output=True, text=True, cwd=h.home,
                               env=dict(os.environ, PATH="/usr/bin:/bin"))
            assert r.returncode == 0, r
            return open(marker).read().split() if os.path.exists(marker) else None

        write(os.path.join(rt, "stamp"), linux.stamp(b[OFFICIAL_NEW], conf["runtime"]))
        assert linux.stamp(b[OFFICIAL_NEW], conf["runtime"]).count("|") == 2
        assert start() is None                       # fast path
        write(linux.official_state(), f'next = "{OFFICIAL_NEW}"\n# rewritten by an update\n')
        assert start() == ["cli", "--scan-only"]     # re-check
        write(os.path.join(rt, "stamp"), linux.stamp(b[OFFICIAL_NEW], conf["runtime"]))
        assert start() is None
        os.remove(linux.official_state())
        assert start() == ["cli", "--scan-only"]
        write(os.path.join(rt, "stamp"), linux.stamp(b[OFFICIAL_NEW], conf["runtime"]))
        assert start() is None                       # the same text for a missing file
        # a Phoenix of another kind: nothing more to watch
        other = write(os.path.join(h.home, "Applications", "phx", "bin", "discord-phoenix"), ELF, 0o755)
        assert linux.phoenix_watch(other) == "" and linux.stamp(other, conf["runtime"]).count("|") == 1
        assert "state=''\n" in open(linux.write_launcher(dict(conf, phoenix=other), h.root)).read()


def test_paused_new_build_is_not_scanned():
    """An official update to a build no Cinder release supports: install.sh --check-update (which
    follows phoenix.toml as linux.py does) paused Cinder for the NEW binary. The launcher, still
    written for the old build, runs linux.py --scan-only, which rewrites it for the new build and
    has it run again before any scan; the rewritten launcher sees the pause and starts the new
    build without Cinder. Runs the real launcher and linux.py (no scan can happen: there is no
    scanner here)."""
    if os.name == "nt" or not shutil.which("true") or not shutil.which("stat"):
        return
    with official(nxt=OFFICIAL_OLD) as (h, b):
        for v in b:
            os.remove(b[v])
            shutil.copy2(os.path.realpath(shutil.which("true")), b[v])
        launcher = installed(h, b[OFFICIAL_OLD])
        conf = linux.load_conf(h.root)
        write(os.path.join(h.root, "runtime", "libcinder.so"), ELF)
        old_stamp = linux.stamp(b[OFFICIAL_OLD], conf["runtime"])
        write(os.path.join(h.root, "runtime", "stamp"), old_stamp)
        # the update, and the pause install.sh pause_for writes for it (build, then the binary's stat)
        write(linux.official_state(), f'next = "{OFFICIAL_NEW}"\n')
        st = os.stat(b[OFFICIAL_NEW])
        write(os.path.join(h.root, "paused"), f"2.0.20261217224052.105\n{st.st_size} {int(st.st_mtime)} {st.st_ino}\n")
        r = subprocess.run(["sh", launcher], capture_output=True, text=True, cwd=h.home,
                           env=dict(os.environ, PATH="/usr/bin:/bin", CINDERLAUNCH_CHECKED="1"))
        assert r.returncode == 0, r
        assert linux.load_conf(h.root)["phoenix"] == b[OFFICIAL_NEW]
        assert f"bin={b[OFFICIAL_NEW]}\n" in open(launcher).read()
        assert "Discord updated (install-state/phoenix.toml)" in open(os.path.join(h.root, "launcher.log")).read()
        assert not os.path.exists(os.path.join(h.root, "symbols-cache.json"))   # nothing scanned
        assert open(os.path.join(h.root, "runtime", "stamp")).read() == old_stamp


def test_reads_but_never_writes_discords_files():
    """Discovery, status and the launcher's scan leave ~/.config/discord exactly as it was."""
    with official() as (h, b):
        cfg = os.path.join(h.home, ".config", "discord")

        def snapshot():
            out = {}
            for d, dirs, files in os.walk(cfg):
                for f in dirs + files:
                    p = os.path.join(d, f)
                    st = os.lstat(p)
                    out[p] = (st.st_mode, st.st_size, st.st_mtime_ns)
            return out
        before = snapshot()
        installed(h, b[OFFICIAL_OLD])
        with running(b[OFFICIAL_OLD]), contextlib.redirect_stdout(io.StringIO()):
            scan_only(h)
            linux.status(h.root)
            linux.doctor(h.root)
        assert snapshot() == before


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
