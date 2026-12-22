"""Tests for runtime/tools/qjs_stamp.py: when the QuickJS objects a build reuses must be built again,
and the commit header. A small git repository stands in for the submodule; nothing is compiled.

    python -m pytest -q runtime/tools/test_qjs_stamp.py
"""
import io, os, subprocess, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import qjs_stamp  # noqa: E402

CL = "cl.exe Microsoft (R) C/C++ Optimizing Compiler Version 19.50"
FLAGS = "/O2 /MT /c /std:c11"


def git(cwd, *args):
    subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", *args],
                   cwd=cwd, check=True, capture_output=True)


def fake_quickjs(tmp_path):
    src = tmp_path / "quickjs"
    src.mkdir()
    (src / "quickjs.c").write_text("int js;\n")
    (src / "quickjs.h").write_text("#define V 1\n")
    git(src, "init", "-q")
    git(src, "add", ".")
    git(src, "commit", "-q", "-m", "one")
    return src


def built(objdir):
    """Objects as a build leaves them."""
    objdir.mkdir(exist_ok=True)
    for n in ("quickjs", "libregexp", "libunicode", "dtoa"):
        (objdir / f"{n}.obj").write_bytes(b"obj")


def head(src):
    return subprocess.run(["git", "rev-parse", "HEAD"], cwd=src, capture_output=True, text=True).stdout.strip()


def test_reuse_and_rebuild(tmp_path):
    src, objdir = fake_quickjs(tmp_path), tmp_path / "qjs"
    out = io.StringIO()
    assert not qjs_stamp.check(str(objdir), CL, FLAGS, str(src), out), "nothing built yet"
    assert out.getvalue() == "", "no objects: nothing to say"
    built(objdir)
    assert not qjs_stamp.check(str(objdir), CL, FLAGS, str(src), out), "objects from before stamps: rebuilt"
    assert "no stamp" in out.getvalue()
    assert not (objdir / "quickjs.obj").exists(), "the old objects are gone"

    built(objdir)
    qjs_stamp.write(str(objdir), CL, FLAGS, str(src))
    assert qjs_stamp.check(str(objdir), CL, FLAGS, str(src)), "same everything: reused"
    assert qjs_stamp.check(str(objdir), CL, " /O2  /MT /c /std:c11 ", str(src)), "only spaces differ: reused"

    def rebuilt(why, compiler=CL, flags=FLAGS):
        built(objdir)
        qjs_stamp.write(str(objdir), CL, FLAGS, str(src))
        why()
        out = io.StringIO()
        ok = qjs_stamp.check(str(objdir), compiler, flags, str(src), out)
        return ok, out.getvalue(), (objdir / "quickjs.obj").exists()

    # a submodule bump: another commit
    def bump():
        (src / "quickjs.c").write_text("int js2;\n")
        git(src, "commit", "-q", "-am", "two")
    ok, said, kept = rebuilt(bump)
    assert (ok, kept) == (False, False) and "the QuickJS commit changed" in said, said

    # a local change, not committed
    ok, said, kept = rebuilt(lambda: (src / "quickjs.h").write_text("#define V 2\n"))
    assert (ok, kept) == (False, False) and "QuickJS commit changed" in said and "-dirty" in said, said
    # ... and another local change on top: the commit says -dirty both times, the sources differ
    ok, said, kept = rebuilt(lambda: (src / "quickjs.h").write_text("#define V 3\n"))
    assert (ok, kept) == (False, False) and "the QuickJS sources (local changes) changed" in said, said
    git(src, "checkout", "-q", "--", ".")

    # another compiler (or version), other flags
    ok, said, kept = rebuilt(lambda: None, compiler="cl.exe Microsoft (R) C/C++ Optimizing Compiler Version 19.51")
    assert (ok, kept) == (False, False) and "the compiler changed" in said, said
    ok, said, kept = rebuilt(lambda: None, flags="/O1 /MT /c /std:c11")
    assert (ok, kept) == (False, False) and "the flags changed" in said, said


def test_without_git(tmp_path):
    src = tmp_path / "quickjs"
    src.mkdir()
    (src / "quickjs.c").write_text("int js;\n")
    objdir = tmp_path / "qjs"
    built(objdir)
    qjs_stamp.write(str(objdir), CL, FLAGS, str(src))
    assert qjs_stamp.check(str(objdir), CL, FLAGS, str(src))
    (src / "quickjs.c").write_text("int other;\n")
    assert not qjs_stamp.check(str(objdir), CL, FLAGS, str(src)), "the sources' hash sees a change without git"


def test_current(tmp_path):
    src, objdir = fake_quickjs(tmp_path), tmp_path / "qjs"
    assert not qjs_stamp.current(str(objdir), str(src)), "no stamp"
    built(objdir)
    qjs_stamp.write(str(objdir), CL, FLAGS, str(src))
    assert qjs_stamp.current(str(objdir), str(src))
    (src / "quickjs.c").write_text("int js2;\n")
    git(src, "commit", "-q", "-am", "two")
    assert not qjs_stamp.current(str(objdir), str(src)), "objects of another QuickJS"


def test_header(tmp_path):
    src = fake_quickjs(tmp_path)
    h = tmp_path / "gen" / "qjs_commit.h"
    assert qjs_stamp.write_header(str(h), str(src))
    assert f'#define CINDER_QJS_COMMIT "{head(src)}"' in h.read_text()
    assert not qjs_stamp.write_header(str(h), str(src)), "unchanged: not rewritten"
    (src / "quickjs.c").write_text("int changed;\n")
    assert qjs_stamp.write_header(str(h), str(src))
    assert f'"{head(src)}-dirty"' in h.read_text()
    # without git (the Linux release container's copy) the header written outside stays
    nogit = tmp_path / "copy"
    nogit.mkdir()
    (nogit / "quickjs.c").write_text("int js;\n")
    before = h.read_text()
    assert not qjs_stamp.write_header(str(h), str(nogit))
    assert h.read_text() == before
    fresh = tmp_path / "gen2" / "qjs_commit.h"
    assert qjs_stamp.write_header(str(fresh), str(nogit))
    assert '"unknown"' in fresh.read_text()


def test_cli(tmp_path):
    src, objdir = fake_quickjs(tmp_path), tmp_path / "qjs"
    run = lambda *a: qjs_stamp.main([*a, "--src", str(src)])
    assert run("check", str(objdir), "--compiler", "definitely-not-a-compiler", "--flags", FLAGS) == 1
    built(objdir)
    assert run("write", str(objdir), "--compiler", "definitely-not-a-compiler", "--flags", FLAGS) == 0
    assert run("check", str(objdir), "--compiler", "definitely-not-a-compiler", "--flags", FLAGS) == 0
    assert run("current", str(objdir)) == 0
    assert qjs_stamp.main(["header", str(tmp_path / "h.h"), "--src", str(tmp_path / "none")]) == 2, "no sources"


def test_a_compile_cut_short_is_built_again(tmp_path):
    """Interrupted after the first object (Ctrl+C, a crash): the next run compiles again, also when a
    stamp of an earlier good build were still there; and no stamp is written over missing objects."""
    src, objdir = fake_quickjs(tmp_path), tmp_path / "qjs"
    built(objdir)
    assert qjs_stamp.write(str(objdir), CL, FLAGS, str(src))
    assert qjs_stamp.check(str(objdir), CL, FLAGS, str(src))
    # check said rebuild (here: the flags), the compile stopped after quickjs.obj
    assert not qjs_stamp.check(str(objdir), CL, FLAGS + " /DX", str(src))
    assert not (objdir / "stamp.txt").exists(), "the stamp goes before the objects are built again"
    (objdir / "quickjs.obj").write_bytes(b"obj")
    out = io.StringIO()
    assert not qjs_stamp.check(str(objdir), CL, FLAGS + " /DX", str(src), out), "half the objects: compiled again"
    assert "objects missing: libregexp, libunicode, dtoa" in out.getvalue()
    # a stamp left with objects missing (deleted by hand, an older stamp tool) is not trusted either
    built(objdir)
    assert qjs_stamp.write(str(objdir), CL, FLAGS, str(src))
    (objdir / "dtoa.obj").unlink()
    assert not qjs_stamp.check(str(objdir), CL, FLAGS, str(src), io.StringIO())
    assert not (objdir / "stamp.txt").exists() and not (objdir / "quickjs.obj").exists()
    # write refuses while one is missing: the build fails instead of stamping half a build
    (objdir / "quickjs.obj").write_bytes(b"obj")
    assert not qjs_stamp.write(str(objdir), CL, FLAGS, str(src))
    assert not (objdir / "stamp.txt").exists()
    assert qjs_stamp.main(["write", str(objdir), "--compiler", "definitely-not-a-compiler", "--flags", FLAGS,
                           "--src", str(src)]) == 2
