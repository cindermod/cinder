"""Installing and uninstalling on Linux where every step that changes something on disk fails once (see faults.py).

After each failure all of the user's own files still exist whole, at their place or in backup/, with their modes;
"uninstalled" is only said when that is so; and the next uninstall finishes. Temp folders only.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import harmless  # noqa: E402
harmless.linux_code_only()     # before anything else of this file
import contextlib, io, json, os, re, stat, subprocess, sys
from unittest import mock

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import faults  # noqa: E402
import test_linux_install as t  # noqa: E402

linux = t.linux
needs_proc = pytest.mark.skipif(os.name == "nt", reason="the uninstall looks through /proc")
OWN = {".local/bin/cinder": ("#!/bin/sh\n# a render tool\n", 0o700), ".local/bin/discord": ("#!/bin/sh\n# mine\n", 0o750)}


def own_files():
    return {**OWN, **{f".local/share/applications/{n}": (f"[Desktop Entry]\nName=mine {n}\n", 0o600) for n in linux.desktop_files({})}}


def users_files(h):
    for path, (text, mode) in own_files().items():
        t.write(os.path.join(h.home, path), text, mode)


def install(h):
    """What linux.py --install and linux_mode of install.sh make (the part after copying the app)."""
    for name in ("app/patcher/linux.py", "app/patcher/keep.py", "app/patcher/buildinfo.py", "app/patcher/fields.py",
                 "app/patcher/__pycache__/fields.cpython-312.opt-1.pyc",
                 "app/patcher/__pycache__/keep.cpython-312.pyc", "app/VERSION", "app/cinder-scan", "app/libcinder.so",
                 "app.prev/patcher/linux.py", "app.prev/patcher/net_probe.py", "app.prev/libcinder.so", "updates/0.9.0/staged.json",
                 "updates/0.9.0/bundle/libcinder.so", "update.json", "update.json.ab_d3fgh.tmp", "linux.json.prev", "launcher.json",
                 *(f"runtime/{n}" for n in linux.RUNTIME_FILES if not n.endswith(".new"))):
        t.write(os.path.join(h.root, *name.split("/")), "x")
    # app.prev has its own list, with lines nobody may follow; app has none (as before there was one)
    t.write(os.path.join(h.root, "app.prev", "cinder-modules.txt"), "linux.py\nnet_probe.py\n../../settings.py\n/etc/x.py\n")
    t.write(os.path.join(h.root, "settings.json"), "{}")
    conf = {"python": "p", "cli": os.path.join(h.root, "app", "patcher", "linux.py"), "phoenix": "x",
            "runtime": os.path.join(h.root, "app", "libcinder.so"), "version": "1", "source": "s",
            "icon": linux.linux_desktop.put_icon(linux.put_file)}
    linux.save_conf(h.root, conf)
    linux.write_desktop(h.root, linux.write_launcher(conf, h.root), conf)
    cmd = os.path.join(h.home, ".local", "bin", "discord")
    saved = os.path.join(h.root, "backup", "bin", "discord")
    with open(cmd) as f:
        ours = "cinder-install" in f.read()
    if not ours:
        linux.keep.keep(cmd, os.path.dirname(saved), "discord")
    t.write(os.path.join(h.root, "installer-undo"), f"restore\t{saved}\t{cmd}\nremove\t{cmd}\tcinder-install\n")
    linux.put_file(cmd, "#!/bin/sh\n# cinder-install\n", 0o755)


def uninstall(h, purge=True):
    """(0, 1 or None for an exit with a message; what it logged)"""
    err, rc = io.StringIO(), None
    # (no install.sh here, so nothing is handed over to it: that would end this process)
    with contextlib.redirect_stderr(err), mock.patch.object(os, "execvpe", side_effect=AssertionError("exec")):
        try:
            rc = linux.uninstall(h.root, purge=purge, force=True)
        except SystemExit:
            pass
    return rc, err.getvalue()


def same(path, text, mode):
    if not os.path.isfile(path):
        return False
    with open(path, errors="replace") as f:
        return f.read() == text and (os.name == "nt" or stat.S_IMODE(os.stat(path).st_mode) == mode)


def check(h, where, done=False, clean=False):
    """done: the user's own files are in their place and no file of Cinder's is left. clean: no empty folder either."""
    for path, (text, mode) in own_files().items():
        name = os.path.basename(path)
        at = [os.path.join(h.home, path)] + ([] if done else
                                            [os.path.join(h.root, "backup", d, name) for d in ("bin", "applications")])
        assert any(same(p, text, mode) for p in at), (where, path, [p for p in at if os.path.lexists(p)])
    if done:
        left = [os.path.join(d, n) for d, dirs, files in os.walk(h.root) for n in files + (dirs if clean else [])]
        assert left == [], (where, left)
        for folder in (".local/bin", ".local/share/applications"):
            # (killed, or with nothing on the disk to be changed any more: its unfinished copy can stay, under a
            # name of its own)
            extra = [n for n in os.listdir(os.path.join(h.home, folder)) if f"{folder}/{n}" not in own_files()
                     and not (where.startswith(("killed", "rest")) and n.endswith(".cinder-new"))]
            assert extra == [], (where, extra)


def every_step(before, scenario, after):
    with t.temp_home() as h:
        before(h)
        steps = faults.count(h.home, lambda: scenario(h))
        after(h, "no failure", 0)
    assert len(steps) > 10, steps
    wrong = []   # all of them, not only the first
    for mode in faults.MODES:
        for n, step in enumerate(steps, 1):
            if mode == "half" and not step.startswith("write "):
                continue
            with t.temp_home() as h:
                before(h)
                rc = None
                with faults.Faults(h.home, n, mode) as f:
                    try:
                        rc = scenario(h)
                    except OSError:
                        rc = 1   # reported
                assert f.hit, (mode, n, step)
                try:
                    after(h, f"{mode}, step {n}: {step}", rc)
                except (AssertionError, OSError) as e:
                    wrong.append(f"{mode}, step {n}: {step}: {type(e).__name__} {str(e)[:400]}")
    assert not wrong, f"{len(wrong)} of {len(steps)} steps in {len(faults.MODES)} ways:\n" + "\n".join(wrong)
    return steps


@needs_proc
def test_every_step_of_an_install():
    def after(h, where, rc):
        check(h, where)
        install(h)                 # the second try
        check(h, where + ", installed again")
        rc, said = uninstall(h)
        assert rc == 0, (where, said)
        check(h, where + ", uninstalled", done=True, clean=True)

    def scenario(h):
        with contextlib.redirect_stderr(io.StringIO()):
            install(h)
    every_step(users_files, scenario, after)


@needs_proc
def test_every_step_of_an_uninstall():
    def before(h):
        users_files(h)
        with contextlib.redirect_stderr(io.StringIO()):
            install(h)

    def after(h, where, got):
        rc, said = got if isinstance(got, tuple) else (got, "")
        if rc == 0:                # it says it is done: then it is (what is left of a killed run is not asked)
            check(h, where, done=True)
        check(h, where)
        for _ in range(2):         # the next tries; the installer's own copies are the installer's to remove
            rc, said = uninstall(h)
        assert rc == 0, (where, said)
        check(h, where + ", afterwards", done=True, clean=True)
    every_step(before, lambda h: uninstall(h), lambda h, where, got: after(h, where, got))


def test_every_step_of_an_uninstall_that_keeps_the_settings():
    """A later --purge finishes it. Only when the proof could not be written does it ask first."""
    def before(h):
        users_files(h)
        with contextlib.redirect_stderr(io.StringIO()):
            install(h)

    def after(h, where, got):
        check(h, where)
        settings = os.path.join(h.root, "settings.json")
        assert os.path.isfile(settings), where
        for _ in range(2):
            rc, said = uninstall(h)
        if rc:
            assert "touch -- " in said and os.path.isfile(settings), (where, rc, said)
            linux.mark(h.root)
            for _ in range(2):
                rc, said = uninstall(h)
        assert rc == 0, (where, said)
        check(h, where + ", purged", done=True, clean=True)
    every_step(before, lambda h: uninstall(h, purge=False), after)


THEIRS = ("app/patcher/my_notes.py", "app/patcher/__pycache__/my_notes.cpython-312.pyc", "app.prev/patcher/fields.py",
          "app/patcher/__pycache__/keep.cpython-notes.pyc", "app/patcher/__pycache__/keep.pyc",
          "launcher.log/child.txt", "health.json/child.txt", "update-request.json.mine", "app/notes.txt", "app/patcher/mine.txt", "app/patcher/__pycache__/x.txt", "runtime/a song.mp3", "runtime/say.hello", "runtime/more/b.txt",
          "app.prev/patcher/also mine.txt", "updates/a list.txt", "updates/0.9.0 notes/c.txt")


def test_the_known_modules_are_the_ones_shipped():
    assert linux.MODULE_LIST == "cinder-modules.txt"
    here = {n[:-3] for n in os.listdir(t.PATCHER) if n.endswith(".py")} | {"updater"}
    assert here <= linux.MODULES, sorted(here - linux.MODULES)


def test_what_is_deleted_last_starts_on_its_own():
    """An uninstall that stopped halfway leaves linux.py with the modules it needs for the second try."""
    with t.temp_home() as h:
        for name in linux.APP_LAST:
            if name.endswith(".py"):
                with open(os.path.join(t.PATCHER, os.path.basename(name)), encoding="utf-8") as f:
                    t.write(os.path.join(h.home, "x", name), f.read().encode())
        r = subprocess.run([sys.executable, os.path.join(h.home, "x", "patcher", "linux.py"), "--help"], capture_output=True, text=True, timeout=60)
        assert r.returncode == 0 and "--uninstall" in r.stdout, r.stderr


def test_install_sh_knows_what_is_deleted_last():
    """By these files it knows a folder of Cinder's, and it deletes them itself once linux.py is gone."""
    with open(os.path.join(os.path.dirname(t.PATCHER), "install", "install.sh"), encoding="utf-8") as f:
        lists = [set(m.split()) for m in re.findall(r"for \w+ in (patcher/[^;]*); do", f.read())]
    want = set(linux.APP_LAST) - {"patcher/linux.py", "libcinder.so"}
    assert len(lists) == 2 and all(want <= names for names in lists), lists


def test_the_app_lists_its_modules():
    with t.temp_home() as h:
        with contextlib.redirect_stderr(io.StringIO()):
            t.fake_install(h, checkout=False)
        app = os.path.join(h.root, "app")
        there = {n[:-3] for n in os.listdir(os.path.join(app, "patcher")) if n.endswith(".py")}
        assert there and linux.our_modules(app) == there
        mine = t.write(os.path.join(app, "patcher", "my_notes.py"), "mine")
        assert mine not in linux.our_files(app) and os.path.join(app, "patcher", "linux.py") in linux.our_files(app)


@needs_proc
def test_a_name_from_mktemp_is_known_too():
    """What a killed launcher or install.sh leaves in Cinder's folder. Read from both, so that a new one is seen here."""
    with open(os.path.join(t.PATCHER, "linux.py"), encoding="utf-8") as f:
        assert re.findall(r'mktemp "\$rt/([^"]+)"', f.read()) == ["say.XXXXXX"]
    with open(os.path.join(os.path.dirname(t.PATCHER), "install", "install.sh"), encoding="utf-8") as f:
        sh = f.read()
    assert re.findall(r'mktemp "\$\(dirname "\$1"\)/([^"]+)', sh) == [".log.XXXXXX", ".$(basename ", ".$(basename "]
    beside = re.findall(r'write_file "\$state_dir/([^"]+)"', sh)
    assert beside == ["update-request.json"]
    whole = re.findall(r'put_whole "([^"]+)"', sh)
    assert whole == ["$conf", "$state_dir/install.sh"]
    ours = ["runtime/say.aB3xYz", ".log.aB3xYz", *(f".{n}.aB3xYz" for n in (*beside, "install.conf", "install.sh"))]
    theirs = [".log.my notes", ".log.aB3xYz.txt", "runtime/say.hello"]
    with t.temp_home() as h:
        users_files(h)
        with contextlib.redirect_stderr(io.StringIO()):
            install(h)
        for name in ours + theirs:
            t.write(os.path.join(h.root, *name.split("/")), "x")
        rc, said = uninstall(h, purge=False)
        assert rc == 0, said
        there = [n for n in ours + theirs if os.path.exists(os.path.join(h.root, *n.split("/")))]
        assert there == theirs, there


@needs_proc
def test_only_names_that_are_exactly_cinders_are_deleted():
    """Each name that Cinder puts something changing into, and the closest ones somebody could give a file."""
    hexes = "0123456789abcdef" * 2
    ours = ("launcher.json.tmp", "launcher.json.ab_d3fgh.tmp", "update.json.ab_d3fgh.tmp", "update-request.json.tmp",
            "update-request.json.ab_d3fgh.tmp", f"update-request.json.1700000000.{hexes}.taking", "symbols-cache.json.new",
            "phoenix-hash.json.new", "launcher-state.json.new", "install.conf.tmp", "install.sh.tmp", ".log.aB3xY9", ".update-request.json.aB3xY9",
            "linux.json.ab_d3fgh.tmp", "launcher.json.tmp.aB3xY9", "update-request.json.tmp.aB3xY9", ".symbols-cache.json.ab_d3fgh.cinder-new",
            ".phoenix-hash.json.ab_d3fgh.cinder-new", ".launcher-state.json.ab_d3fgh.cinder-new", ".install.conf.ab_d3fgh.cinder-new",
            ".install.sh.ab_d3fgh.cinder-new", ".linux.json.prev.ab_d3fgh.cinder-new", ".install.conf.aB3xY9", ".install.sh.aB3xY9")
    data = ("settings.json", "settings.json.tmp", "settings.json.damaged-1700000000123-0", "settings.json.damaged-1700000000123-12",
            "settings.json.last-good.json", "settings.json.last-good.json.tmp", "user-plugins.json", "user-plugins.json.tmp", "user-plugins-running.json", "user-plugins.json.tmp.aB3xY9", "datastore.json.tmp", "datastore.json.bad-1700000000", "msglog.jsonl", "msglog.jsonl.old", "notification-log.json.tmp",
            "health.json.tmp", "settings.json.tmp.aB3xY9", "datastore.json.tmp.aB3xY9", "notification-log.json.tmp.aB3xY9",
            "health.json.tmp.aB3xY9", "cindercore.log.1", "vpcore.log.1", "launcher.log.1", "install.log.1",
            "import-vencord.read.json", "cinder-settings-before-import-1700000000.json", "cinder-settings-before-import-1700000000-12.json",
            "cinder-settings-before-import-1700000000.json.tmp", "cinder-settings-before-import-1700000000.json.tmp.aB3xY9", "cinder-settings-before-import-1700000000-12.json.tmp.aB3xY9")
    theirs = ("launcher.json.mine.tmp", "launcher.json.my-notes.tmp", "launcher.json.bak", "update.json.old copy.tmp",
              "update-request.json.mine.taking", f"update-request.json.170000000.{hexes}.taking", "symbols-cache.json.old",
              ".symbols-cache.json.mine.cinder-new", ".log.my-log", ".log.a.b.cd", ".log.123456.txt", ".log.aB3xY", ".log.\u00e5\u00e4\u00f6\u00e5\u00e4\u00f6",
              ".update-request.json.my-own", "user-plugins.json.bak", "user-plugins.json.mine", "settings.json.bak", "settings.json.tmp.mine", "linux.json.mine.tmp", "settings.json.mine", "settings.json.damaged-mine",
              "settings.json.damaged-1700000000-0", "settings.json.damaged-1700000000123-100", "settings.json.last-good.json.mine", "datastore.json.bak", "datastore.json.bad-mine",
              "datastore.json.bad-17000000001", "msglog.jsonl.mine", "msglog.jsonl.old.mine", "notification-log.json.mine", "cindercore.log.user", "cindercore.log.10", "vpcore.log.mine", "vpcore.log.10",
              "launcher.log.mine", "install.log.mine", "cinder-settings-before-import-mine.json",
              "cinder-settings-before-import-1700000000.json.bak", "cinder-settings-before-import-1700000000-100.json",
              "cinder-settings-before-import-mine.json.tmp.aB3xY9", "cinder-settings-before-import-1700000000.json.tmp.bak",
              "cinder-settings-before-import-1700000000.json.tmp.my-own", "cinder-settings-before-import-1700000000-100.json.tmp.aB3xY9")
    for purge in (False, True):
        with t.temp_home() as h:
            users_files(h)
            with contextlib.redirect_stderr(io.StringIO()):
                install(h)
            for name in ours + data + theirs:
                t.write(os.path.join(h.root, name), "x")
            rc, said = uninstall(h, purge=purge)
            assert rc == 0, said
            there = {n for n in ours + data + theirs if os.path.exists(os.path.join(h.root, n))}
            assert there == set(theirs if purge else data + theirs), there ^ set(theirs if purge else data + theirs)


def test_a_file_beside_the_users_own_is_never_written_over():
    """The names the temporary files had: somebody can have them."""
    with t.temp_home() as h:
        path = t.write(os.path.join(h.home, ".local", "bin", "discord"), "old")
        taken = [t.write(path + end, "mine") for end in (".new", ".cinder-new")]
        linux.put_file(path, "new", 0o755)
        saved = t.write(os.path.join(h.root, "backup", "bin", "discord"), "own")
        os.remove(path)
        real = os.rename

        def other_disk(a, b):
            if a == saved:
                raise OSError(18, "Invalid cross-device link")
            return real(a, b)
        with mock.patch.object(os, "rename", other_disk), contextlib.redirect_stderr(io.StringIO()):
            linux.give_back(saved, path, "there")
        assert open(path).read() == "own" and not os.path.exists(saved)
        assert [open(p).read() for p in taken] == ["mine", "mine"]
        assert sorted(os.listdir(os.path.dirname(path))) == ["discord", "discord.cinder-new", "discord.new"]


EMPTY = ("app/empty", "app/patcher/empty", "app.old/unrelated/deep", "app.failed/patcher/empty", "runtime/empty",
         "updates/empty", "backup/mine", "backup/bin/empty")


@needs_proc
def test_an_empty_folder_of_the_users_stays():
    """Also in a folder that has one of Cinder's names and nothing of Cinder's in it."""
    with t.temp_home() as h:
        users_files(h)
        with contextlib.redirect_stderr(io.StringIO()):
            install(h)
        for name in EMPTY:
            os.makedirs(os.path.join(h.root, *name.split("/")))
        for _ in range(2):
            rc, said = uninstall(h)
            assert rc == 0, said
            folders = {os.path.relpath(os.path.join(d, n), h.root).replace(os.sep, "/") for d, dirs, _ in os.walk(h.root) for n in dirs}
            assert set(EMPTY) <= folders, set(EMPTY) - folders
            assert not [f for d, _, files in os.walk(h.root) for f in files]
            assert os.path.join("app", "patcher", "empty") in said, said


@needs_proc
def test_the_last_report_survives_what_it_cannot_read():
    """A folder that goes away, or that cannot be read, when the uninstall says at its end what is left."""
    real = os.scandir
    for error, said_so in ((PermissionError(13, "Permission denied"), True), (FileNotFoundError(2, "No such file"), False)):
        with t.temp_home() as h:
            users_files(h)
            with contextlib.redirect_stderr(io.StringIO()):
                install(h)
            private = os.path.dirname(t.write(os.path.join(h.root, "runtime", "private", "a.txt"), "theirs", 0o644))
            t.write(os.path.join(h.root, "app", "notes.txt"), "theirs", 0o644)

            def scandir(path="."):
                if path == private:
                    raise type(error)(*error.args, private)
                return real(path)
            with mock.patch.object(os, "scandir", scandir):
                rc, said = uninstall(h)
            assert rc == 0 and os.path.join("app", "notes.txt") in said, said
            assert (os.path.join("runtime", "private") + " (could not look into it)" in said) == said_so, said
            assert os.path.isfile(os.path.join(private, "a.txt"))


@needs_proc
def test_the_marks_of_a_first_start_that_failed_go_too():
    """runtime has nothing else then. A file beside them stays, and without an install they are somebody's."""
    for marks in (linux.START_MARKS, *((m,) for m in linux.START_MARKS)):
        for theirs in ((), ("notes.txt",)):
            for installed in (True, False):
                with t.temp_home() as h:
                    if installed:
                        linux.save_conf(h.root, {**json.loads(t.record(h.root)), "version": "1", "source": "s"})
                    for n in (*marks, *theirs):
                        t.write(os.path.join(h.root, "runtime", n), "x")
                    rc, said = uninstall(h, purge=False)
                    d = os.path.join(h.root, "runtime")
                    left = sorted(os.listdir(d)) if os.path.isdir(d) else None
                    want = sorted(theirs) or None if installed else sorted((*marks, *theirs))
                    assert rc == (0 if installed else 1) and left == want, (marks, theirs, installed, left, said)


@needs_proc
def test_a_file_of_the_users_in_app_or_runtime_stays():
    """In its place, under the folder's own name, whatever step fails; and the log names it. However often it is repeated, the
    uninstall finishes: the folder stays known as Cinder's as long as a file is left in it."""
    def before(h):
        users_files(h)
        with contextlib.redirect_stderr(io.StringIO()):
            install(h)
        for name in THEIRS:
            t.write(os.path.join(h.root, *name.split("/")), "theirs", 0o644)
        if os.name != "nt":
            os.symlink(os.path.join(h.home, ".local"), os.path.join(h.root, "runtime", "link"))

    def after(h, where, got):
        for _ in range(3):
            for name in THEIRS:
                assert same(os.path.join(h.root, *name.split("/")), "theirs", 0o644), (where, name)
            check(h, where)
            rc, said = uninstall(h)
        assert rc == 0, (where, said)
        named = [n.split("/")[0] if n.endswith("child.txt") else n for n in THEIRS if n != "update-request.json.mine"]
        assert sum(os.path.join(*n.split("/")) in said for n in named) >= min(10, len(named)), (where, said)
        left = sorted(os.path.relpath(os.path.join(d, n), h.root).replace(os.sep, "/") for d, dirs, files in os.walk(h.root)
                      for n in files + [x for x in dirs if os.path.islink(os.path.join(d, x))])
        assert left == sorted([linux.MARKER, *THEIRS] + (["runtime/link"] if os.name != "nt" else [])), (where, left)
    every_step(before, lambda h: uninstall(h), after)


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
