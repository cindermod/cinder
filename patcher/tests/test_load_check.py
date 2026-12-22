"""linux.py's check that this system can load the runtime (runtime_load_problem), with a stand-in ldd.

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_load_check.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, stat, sys, tempfile, unittest

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import linux  # noqa: E402

# The stand-in ldd is a #! script, which Windows cannot start (a missing ldd reads as "loads fine").
runs_ldd = unittest.skipIf(os.name == "nt", "Linux only: the stand-in ldd is a #! script, which Windows cannot run")


def _with_ldd(output, fn):
    with tempfile.TemporaryDirectory() as d:
        return _run(d, output, fn)


def _run(d, output, fn):
    ldd = os.path.join(d, "ldd")
    with open(ldd, "w") as f:
        f.write("#!/bin/sh\ncat <<'X'\n" + output + "\nX\n")
    os.chmod(ldd, os.stat(ldd).st_mode | stat.S_IEXEC)
    old = os.environ["PATH"]
    os.environ["PATH"] = d + os.pathsep + old
    try:
        return fn()
    finally:
        os.environ["PATH"] = old


@runs_ldd
def test_a_newer_glibc_is_named():
    so = "/x/app/libcinder.so"
    out = (f"{so}: /usr/lib/x86_64-linux-gnu/libm.so.6: version `GLIBC_2.44' not found (required by {so})\n"
           f"{so}: /usr/lib/x86_64-linux-gnu/libm.so.6: version `GLIBC_2.44' not found (required by {so})\n"
           "\tlibstdc++.so.6 => /usr/lib/libstdc++.so.6 (0x0)")
    assert _with_ldd(out, lambda: linux.runtime_load_problem(so)) == "libm.so.6: version `GLIBC_2.44' not found"


@runs_ldd
def test_a_missing_library_is_named():
    out = "\tlibcurl.so.4 => not found\n\tlibc.so.6 => /usr/lib/libc.so.6 (0x0)"
    assert _with_ldd(out, lambda: linux.runtime_load_problem("/x/libcinder.so")) == "libcurl.so.4 => not found"


def test_a_loadable_runtime_passes():
    out = "\tlinux-vdso.so.1 (0x0)\n\tlibc.so.6 => /usr/lib/libc.so.6 (0x0)"
    assert _with_ldd(out, lambda: linux.runtime_load_problem("/x/libcinder.so")) is None


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            try:
                fn()
            except unittest.SkipTest as e:
                print("skipped", name, "-", e)
                continue
            print("ok", name)
