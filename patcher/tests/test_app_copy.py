"""linux.py --install copies the patcher into <data>/app (copy_app) and the launcher runs that copy.
linux.py reads its scanner packages from requirements-scan.txt when it loads, so the copy must carry
the file: the copied linux.py has to start. Run with `python -m pytest patcher/tests` or
`python patcher/tests/test_app_copy.py`.
"""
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
        app = linux.copy_app(root, runtime)
        assert os.path.isfile(os.path.join(app, "patcher", "requirements-scan.txt"))
        r = subprocess.run([sys.executable, os.path.join(app, "patcher", "linux.py"), "--help"],
                           capture_output=True, text=True, timeout=60)
        assert r.returncode == 0, r.stderr
    finally:
        shutil.rmtree(root, ignore_errors=True)


def test_scan_packages_are_importable_names():
    """ensure_scan_python checks a Python with `import <each name>`."""
    assert linux.SCAN_PACKAGES and all(n.isidentifier() for n in linux.SCAN_PACKAGES), linux.SCAN_PACKAGES
    assert linux.SCAN_IMPORTS == "import " + ", ".join(linux.SCAN_PACKAGES)


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
