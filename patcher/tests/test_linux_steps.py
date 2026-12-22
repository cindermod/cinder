"""Installing and uninstalling on Linux where every step that changes something on disk fails once (see faults.py).

After each failure all of the user's own files still exist whole, at their place or in backup/, with their modes;
"uninstalled" is only said when that is so; and the next uninstall finishes. Temp folders only.
"""
import contextlib, io, os, stat, sys
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import faults  # noqa: E402
import test_linux_install as t  # noqa: E402

linux = t.linux
OWN = {".local/bin/cinder": ("#!/bin/sh\n# a render tool\n", 0o700), ".local/bin/discord": ("#!/bin/sh\n# mine\n", 0o750)}


def own_files():
    return {**OWN, **{f".local/share/applications/{n}": (f"[Desktop Entry]\nName=mine {n}\n", 0o600) for n in linux.desktop_files({})}}


def setup(h):
    for path, (text, mode) in own_files().items():
        t.write(os.path.join(h.home, path), text, mode)


def install(h):
    """What linux.py --install and linux_mode of install.sh make (the part after copying the app)."""
    t.write(os.path.join(h.root, "app", "patcher", "linux.py"), "x")
    t.write(os.path.join(h.root, "settings.json"), "{}")
    conf = {"python": "p", "cli": "c", "phoenix": "x", "runtime": "r", "version": "1", "source": "s"}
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
            extra = [n for n in os.listdir(os.path.join(h.home, folder)) if f"{folder}/{n}" not in own_files()]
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
    every_step(setup, scenario, after)


def test_every_step_of_an_uninstall():
    def before(h):
        setup(h)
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


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
