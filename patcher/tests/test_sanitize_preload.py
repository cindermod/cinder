"""A runtime built with CINDER_SANITIZE=address (runtime/build.sh) needs libasan first in LD_PRELOAD.

linux.py's write_preload finds libasan in the runtime's dependencies and the launcher puts it before
libcinder.so. Checked with real libraries: a one-function .so built plain and with -fsanitize=address,
and a launcher that starts a stand-in Phoenix which reports its LD_PRELOAD. Needs gcc with libasan
(skipped without). Run with `python -m pytest patcher/tests` or `python patcher/tests/test_sanitize_preload.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import atexit, contextlib, io, os, shutil, subprocess, sys, tempfile, unittest
from unittest import mock

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import linux  # noqa: E402


def tmpdir(prefix):
    d = tempfile.mkdtemp(prefix=prefix)
    atexit.register(shutil.rmtree, d, True)
    return d


_libs = {}


def libs():
    """{"plain": path, "asan": path} of two one-function shared libraries, built once."""
    if not _libs:
        if sys.platform != "linux" or not shutil.which("gcc") or not shutil.which("ldd"):
            raise unittest.SkipTest("needs Linux with gcc and ldd")
        d = tmpdir("cinder-san-test-")
        src = os.path.join(d, "lib.c")
        with open(src, "w") as f:
            f.write("int cinder_probe(void) { return 1; }\n")
        for name, flags in (("plain", []), ("asan", ["-fsanitize=address"])):
            out = os.path.join(d, f"{name}.so")
            r = subprocess.run(["gcc", "-shared", "-fPIC", *flags, src, "-o", out], capture_output=True, text=True)
            if r.returncode:
                raise unittest.SkipTest(f"gcc {' '.join(flags)} failed (no libasan?): {r.stderr.strip()[:200]}")
            _libs[name] = out
    return _libs


def test_asan_runtime_gets_libasan_first():
    rt = tmpdir("cinder-rt-")
    linux.write_preload(rt, libs()["asan"])
    text = open(os.path.join(rt, "preload")).read()
    path = text.rstrip("\n").rstrip(":")
    assert text.endswith(":\n") and os.path.basename(path).startswith("libasan.so") and os.path.isfile(path), text


def test_plain_runtime_has_no_preload_and_removes_an_old_one():
    rt = tmpdir("cinder-rt-")
    linux.write_preload(rt, libs()["asan"])
    linux.write_preload(rt, libs()["plain"])
    assert not os.path.exists(os.path.join(rt, "preload"))


def launch(runtime):
    """Writes a launcher for `runtime` with the scan already done (stamp current) and starts it;
    the stand-in Phoenix prints its LD_PRELOAD. Returns (exit code, output)."""
    root = tmpdir("cinder-data-")
    phoenix = os.path.join(root, "Discord")
    with open(phoenix, "w") as f:
        f.write('#!/bin/sh\necho "preload=$LD_PRELOAD"\n')
    os.chmod(phoenix, 0o755)
    rt = os.path.join(root, "runtime")
    os.makedirs(rt)
    shutil.copy2(runtime, os.path.join(rt, "libcinder.so"))
    linux.write_preload(rt, os.path.join(rt, "libcinder.so"))
    with open(os.path.join(rt, "stamp"), "w") as f:
        f.write(linux.stamp(phoenix, runtime))
    conf = {"launcher": os.path.join(root, "cinder"), "python": sys.executable, "cli": "/nonexistent/linux.py",
            "phoenix": phoenix, "runtime": runtime, "desktop_id": "none"}
    launcher = linux.write_launcher(conf, root)
    env = {k: v for k, v in os.environ.items() if k != "LD_PRELOAD"}
    env["ASAN_OPTIONS"] = "detect_leaks=0"   # the stand-in is /bin/sh, whose own leaks are not ours
    r = subprocess.run([launcher], capture_output=True, text=True, env=env, timeout=60)
    return r.returncode, r.stdout + r.stderr, rt


def test_launcher_starts_an_asan_runtime_with_libasan_first():
    code, out, rt = launch(libs()["asan"])
    assert code == 0, out
    preload = out.strip().split("preload=", 1)[1].split(":")
    assert os.path.basename(preload[0]).startswith("libasan.so"), out
    assert preload[1] == os.path.join(rt, "libcinder.so"), out


def test_linux_py_started_directly_puts_libasan_first_too():
    """Without the launcher, as the live rig starts it."""
    for which, first in (("asan", "libasan.so"), ("plain", "libcinder.so")):
        root = tmpdir("cinder-data-")
        so = os.path.join(root, "runtime", "libcinder.so")
        os.makedirs(os.path.dirname(so))
        linux.write_preload(os.path.dirname(so), libs()[which])
        got = {}

        def execve(path, args, env):
            got.update(env)
        argv = ["linux.py", "--phoenix", "/bin/true", "--runtime", libs()[which]]
        with mock.patch.object(linux, "prepare", lambda *a: so), mock.patch.object(os, "execve", execve), mock.patch.object(sys, "argv", argv), \
                mock.patch.dict(os.environ, {"CINDER_DATA_DIR": root, "LD_PRELOAD": "/their.so"}), contextlib.redirect_stderr(io.StringIO()):
            linux.main()
        parts = got["LD_PRELOAD"].split(":")
        assert os.path.basename(parts[0]).startswith(first) and parts[-2:] == [so, "/their.so"], (which, parts)


def test_without_the_preload_asan_refuses_to_start():
    """What the preload is for: the same runtime with only itself in LD_PRELOAD does not start."""
    env = dict(os.environ, LD_PRELOAD=libs()["asan"], ASAN_OPTIONS="detect_leaks=0")
    r = subprocess.run(["/bin/sh", "-c", "true"], capture_output=True, text=True, env=env, timeout=60)
    assert r.returncode != 0 and "ASan runtime does not come first" in r.stderr, r.stderr


def test_launcher_starts_a_plain_runtime_alone():
    code, out, rt = launch(libs()["plain"])
    assert code == 0, out
    assert out.strip() == f"preload={os.path.join(rt, 'libcinder.so')}", out


if __name__ == "__main__":  # minimal runner when pytest is not installed
    failed = 0
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print(f"ok    {name}")
            except unittest.SkipTest as e:
                print(f"skip  {name}: {e}")
            except AssertionError as e:
                failed += 1
                print(f"FAIL  {name}: {e}")
    sys.exit(1 if failed else 0)
