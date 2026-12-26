"""linux.py --install copies the patcher into <data>/app (copy_app) and the launcher runs that copy.
The copy carries the scanner (cinder-scan) next to patcher/, and the copied linux.py has to start on
its own. Run with `python -m pytest patcher/tests` or
`python patcher/tests/test_app_copy.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import contextlib, os, shutil, subprocess, sys, tempfile
from unittest import mock

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import linux  # noqa: E402


@contextlib.contextmanager
def copied():
    root = tempfile.mkdtemp(prefix="cinder-app-test-")
    try:
        runtime = os.path.join(root, "libcinder.so")
        with open(runtime, "wb") as f:
            f.write(b"\x7fELF")
        scanner = os.path.join(root, "cinder-scan")
        with open(scanner, "wb") as f:
            f.write(b"\x7fELF scanner")
        yield linux.copy_app(root, runtime, scanner)
    finally:
        shutil.rmtree(root, ignore_errors=True)


def test_the_copied_patcher_starts():
    with copied() as app:
        assert os.path.isfile(os.path.join(app, linux.SCANNER))
        r = subprocess.run([sys.executable, os.path.join(app, "patcher", "linux.py"), "--help"],
                           capture_output=True, text=True, timeout=60)
        assert r.returncode == 0, r.stderr


def test_the_copy_knows_its_version_for_maps_that_need_a_newer_cinder():
    """From the file copy_app writes. A checkout's may have a commit or nothing useful in it: it counts as the floor."""
    floor = "0.96.0"
    ask = "import mapapply; print(*mapapply._client_version(), sep='.')"
    for version, known in (("1.1.0+abc1234", "1.1.0"), ("12.3.4", "12.3.4"), ("0.0.0+abc1234", floor), ("3f3e5e4-dirty", floor), ("unknown", floor)):
        with mock.patch.object(linux, "git_version", lambda src, v=version: v), copied() as app:
            def asked(folder=os.path.join(app, "patcher")):
                return subprocess.run([sys.executable, "-c", ask], cwd=folder, capture_output=True, text=True, timeout=60, check=True).stdout.strip()
            assert asked() == known, version
            os.unlink(os.path.join(app, "VERSION"))
            assert asked() == floor


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
