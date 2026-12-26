"""A made-up home folder and a made-up install in it, for the tests of linux.py. HOME, XDG_* and CINDER_DATA_DIR point into
a temporary folder, and no helper program runs. No tests in here."""
import contextlib, os, subprocess, sys, tempfile, types, unittest

if os.name != "posix":     # on Windows a path such as "/" is the root of whatever drive the test was started on (harmless.py)
    raise unittest.SkipTest("Linux code")

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import linux  # noqa: E402

ELF = b"\x7fELF" + b"\0" * 60


@contextlib.contextmanager
def temp_home():
    """A temp home with Cinder's data folder; the environment and linux.REPO come back after."""
    saved_env, saved_repo, saved_call = dict(os.environ), linux.REPO, subprocess.call
    with tempfile.TemporaryDirectory() as t:
        os.environ["HOME"] = os.environ["USERPROFILE"] = t   # (expanduser reads USERPROFILE on Windows)
        for k in ("XDG_DATA_HOME", "XDG_CONFIG_HOME", "CINDER_PHOENIX", "CINDER_INSTALLER", "CINDER_SCAN"):
            os.environ.pop(k, None)
        root = os.path.join(t, ".local", "share", "cinder")
        os.environ["CINDER_DATA_DIR"] = root
        os.makedirs(root)
        calls = []
        subprocess.call = lambda cmd, *a, **k: calls.append(cmd) or 0   # no scan, no xdg-mime
        try:
            yield types.SimpleNamespace(home=t, root=root, calls=calls)
        finally:
            os.environ.clear()
            os.environ.update(saved_env)
            linux.REPO, subprocess.call = saved_repo, saved_call


def write(path, text, mode=None):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb" if isinstance(text, bytes) else "w") as f:
        f.write(text)
    if mode:
        os.chmod(path, mode)
    return path


def fake_install(h, checkout, desktop_id="none"):
    """linux.install() from a checkout (install-linux.sh next to it) or a release bundle."""
    repo = os.path.join(h.home, "src" if checkout else "bundle")
    write(os.path.join(repo, "VERSION"), "0.9.0+test\n")
    if checkout:
        write(os.path.join(repo, "install-linux.sh"), "#!/bin/sh\n")
    linux.REPO = repo
    phx = write(os.path.join(h.home, "phoenix", "bin", "discord-phoenix"), ELF, 0o755)
    write(os.path.join(h.home, "phoenix", "discord-packaging.json"), "{}")
    runtime = write(os.path.join(h.home, "libcinder.so"), ELF)
    if checkout:   # (--dev: a scanner of the developer's choosing)
        os.environ["CINDER_SCAN"] = write(os.path.join(h.home, "cinder-scan"), ELF, 0o755)
    else:          # the bundle's
        write(os.path.join(repo, linux.SCANNER), ELF, 0o755)
    a = types.SimpleNamespace(runtime=runtime, phoenix=phx, dev=checkout, desktop_id=desktop_id, bindir=None)
    assert linux.install(a, h.root) == 0
