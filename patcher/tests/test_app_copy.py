"""linux.py --install copies the patcher into <data>/app (copy_app) and the launcher runs that copy.
The copy carries the scanner (cinder-scan) next to patcher/, and the copied linux.py has to start on
its own. Run with `python -m pytest patcher/tests` or
`python patcher/tests/test_app_copy.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, shutil, subprocess, sys, tempfile

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import linux  # noqa: E402


def test_the_copied_patcher_starts():
    root = tempfile.mkdtemp(prefix="cinder-app-test-")
    try:
        runtime = os.path.join(root, "libcinder.so")
        with open(runtime, "wb") as f:
            f.write(b"\x7fELF")
        scanner = os.path.join(root, "cinder-scan")
        with open(scanner, "wb") as f:
            f.write(b"\x7fELF scanner")
        app = linux.copy_app(root, runtime, scanner)
        assert os.path.isfile(os.path.join(app, linux.SCANNER))
        r = subprocess.run([sys.executable, os.path.join(app, "patcher", "linux.py"), "--help"],
                           capture_output=True, text=True, timeout=60)
        assert r.returncode == 0, r.stderr
        for name in ("LICENSE", "THIRD_PARTY_NOTICES.md"):    # an uninstall deletes them too
            assert os.path.getsize(os.path.join(app, name)) and os.path.join(app, name) in linux.our_files(app)
    finally:
        shutil.rmtree(root, ignore_errors=True)


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
