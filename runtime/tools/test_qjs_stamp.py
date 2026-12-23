"""Tests for runtime/tools/qjs_stamp.py: when the QuickJS objects a build reuses must be built again,
and the commit header. A small git repository stands in for the submodule; nothing is compiled.

    python -m pytest -q runtime/tools/test_qjs_stamp.py
"""
import io, os, subprocess, sys

import pytest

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


def built(objdir, ext=".obj"):
    """Objects as a build leaves them."""
    objdir.mkdir(exist_ok=True)
    for n in ("quickjs", "libregexp", "libunicode", "dtoa"):
        (objdir / f"{n}{ext}").write_bytes(b"obj")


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
        if not qjs_stamp.check(objdir, CL, FLAGS, src):
            built(objdir)
            assert qjs_stamp.write(objdir, CL, FLAGS, src)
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
    assert not qjs_stamp.check(objdir, CL, FLAGS, src)
    built(objdir)
    qjs_stamp.write(str(objdir), CL, FLAGS, str(src))
    assert qjs_stamp.check(str(objdir), CL, FLAGS, str(src))
    (src / "quickjs.c").write_text("int other;\n")
    assert not qjs_stamp.check(str(objdir), CL, FLAGS, str(src)), "the sources' hash sees a change without git"


def test_current(tmp_path):
    src, objdir = fake_quickjs(tmp_path), tmp_path / "qjs"
    assert not qjs_stamp.current(str(objdir), str(src)), "no stamp"
    assert not qjs_stamp.check(objdir, CL, FLAGS, src)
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
    for f in src.glob("*.[ch]"):
        (nogit / f.name).write_text(f.read_text())
    assert not qjs_stamp.write_header(str(h), str(nogit))
    assert h.read_text() == before
    # the hash of the sources, which bytecode depends on, is always of these sources
    (nogit / "quickjs.c").write_text("int js;\n")
    assert qjs_stamp.write_header(str(h), str(nogit))
    assert f'"{head(src)}-dirty"' in h.read_text()
    assert f'#define CINDER_QJS_SOURCES "{qjs_stamp.sources_hash(str(nogit))}"' in h.read_text()
    assert head(src) not in qjs_stamp.header_text(src, "unknown")
    fresh = tmp_path / "gen2" / "qjs_commit.h"
    assert qjs_stamp.write_header(str(fresh), str(nogit))
    assert '"unknown"' in fresh.read_text()


def test_cli(tmp_path):
    src, objdir = fake_quickjs(tmp_path), tmp_path / "qjs"
    run = lambda *a: qjs_stamp.main([*a, "--ext", ".obj", "--src", str(src)])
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
    assert not qjs_stamp.check(objdir, CL, FLAGS, src)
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
    assert not qjs_stamp.check(objdir, CL, FLAGS, src)
    built(objdir)
    assert qjs_stamp.write(str(objdir), CL, FLAGS, str(src))
    (objdir / "dtoa.obj").unlink()
    assert not qjs_stamp.check(str(objdir), CL, FLAGS, str(src), io.StringIO())
    assert not (objdir / "stamp.txt").exists() and not (objdir / "quickjs.obj").exists()
    # write refuses while one is missing: the build fails instead of stamping half a build
    (objdir / "quickjs.obj").write_bytes(b"obj")
    assert not qjs_stamp.write(str(objdir), CL, FLAGS, str(src))
    assert not (objdir / "stamp.txt").exists()
    assert qjs_stamp.main(["write", str(objdir), "--ext", ".obj", "--compiler", "definitely-not-a-compiler", "--flags", FLAGS,
                           "--src", str(src)]) == 2


@pytest.mark.parametrize("ext,other", [(".o", ".obj"), (".obj", ".o")])
@pytest.mark.parametrize("case", ["missing", "mixed", "empty", "truncated", "replaced", "extra", "legacy"])
def test_object_cache_integrity(tmp_path, ext, other, case):
    src, objdir = fake_quickjs(tmp_path), tmp_path / "qjs"
    assert not qjs_stamp.check(objdir, CL, FLAGS, src, ext=ext)
    built(objdir, ext)
    stamp = objdir / "stamp.txt"
    (objdir / "keep.log").write_text("unrelated")
    assert qjs_stamp.write(objdir, CL, FLAGS, src, ext=ext)
    assert qjs_stamp.current(objdir, src, ext=ext)
    assert qjs_stamp.check(objdir, CL, FLAGS, src, ext=ext)
    obj = objdir / ("dtoa" + ext)
    if case == "missing":
        obj.unlink()
    elif case == "mixed":
        obj.rename(obj.with_suffix(other))
    elif case == "empty":
        obj.write_bytes(b"")
    elif case == "truncated":
        obj.write_bytes(b"ob")
    elif case == "replaced":
        obj.write_bytes(b"xyz")  # same size
    elif case == "extra":
        (objdir / ("old" + ext)).write_bytes(b"obj")
    elif case == "legacy":
        stamp.write_text(stamp.read_text().split("objects ")[0])

    before = stamp.read_bytes()
    assert not qjs_stamp.current(objdir, src, ext=ext)
    assert stamp.read_bytes() == before, "the smoke check must leave the cache alone"
    assert not qjs_stamp.check(objdir, CL, FLAGS, src, ext=ext)
    assert set(objdir.iterdir()) == {objdir / "keep.log", objdir / qjs_stamp.PENDING}


@pytest.mark.parametrize("ext,other", [(".o", ".obj"), (".obj", ".o")])
def test_stamp_requires_target_objects(tmp_path, ext, other):
    src, objdir = fake_quickjs(tmp_path), tmp_path / "qjs"
    stamp = objdir / "stamp.txt"

    def run(action, target):
        return qjs_stamp.main([action, str(objdir), "--ext", target, "--src", str(src),
                               "--compiler", "definitely-not-a-compiler", "--flags", FLAGS])

    assert run("check", ext) == 1
    built(objdir, ext)
    assert run("write", ext) == run("current", ext) == run("check", ext) == 0
    assert run("current", other) == 2
    assert run("write", other) == 2
    assert not stamp.exists()
    assert run("check", other) == 1
    built(objdir, ext)
    obj = objdir / ("dtoa" + ext)
    obj.write_bytes(b"")
    assert run("write", ext) == 2
    obj.rename(obj.with_suffix(other))
    assert run("write", ext) == 2
    built(objdir, ext)
    assert run("write", ext) == 2, "leftover object from another target"
    assert not stamp.exists()


def test_cleanup_failure_stops_the_build(tmp_path, monkeypatch):
    src, objdir = fake_quickjs(tmp_path), tmp_path / "qjs"
    assert not qjs_stamp.check(objdir, CL, FLAGS, src)
    built(objdir)
    assert qjs_stamp.write(objdir, CL, FLAGS, src)
    (objdir / "dtoa.obj").unlink()
    remove = os.remove

    def locked(path):
        if path.endswith(".obj"):
            raise PermissionError("locked object")
        remove(path)

    monkeypatch.setattr(os, "remove", locked)
    assert qjs_stamp.main(["check", str(objdir), "--ext", ".obj", "--src", str(src),
                           "--compiler", "definitely-not-a-compiler"]) == 2
    assert not (objdir / "stamp.txt").exists()


@pytest.mark.parametrize("ext", [".obj", ".o"])
@pytest.mark.parametrize("change", ["header", "commit", "compiler", "flags"])
def test_inputs_change_during_compile(tmp_path, ext, change):
    """The compiler read the old inputs. A post-build stamp must never bless them as new."""
    src, objdir = fake_quickjs(tmp_path), tmp_path / "qjs"
    if change == "header":
        (src / "quickjs.h").write_text("#define V 2\n")  # already dirty
    assert not qjs_stamp.check(objdir, CL, FLAGS, src, ext=ext)
    built(objdir, ext)
    compiler, flags = CL, FLAGS
    if change == "header":
        (src / "quickjs.h").write_text("#define V 3\n")
    elif change == "commit":
        git(src, "commit", "--allow-empty", "-qm", "different revision, same sources")
    elif change == "compiler":
        compiler += ".1"
    else:
        flags += " /DX"
    assert not qjs_stamp.write(objdir, compiler, flags, src, ext=ext)
    assert not (objdir / "stamp.txt").exists()
    assert not qjs_stamp.current(objdir, src, ext=ext)
    assert not qjs_stamp.check(objdir, compiler, flags, src, ext=ext)
    built(objdir, ext)
    assert qjs_stamp.write(objdir, compiler, flags, src, ext=ext)
    assert qjs_stamp.check(objdir, compiler, flags, src, ext=ext)


@pytest.mark.parametrize("name", ["CL", "_CL_", "INCLUDE"])
def test_msvc_environment_invalidates_objects(tmp_path, monkeypatch, name):
    src, objdir = fake_quickjs(tmp_path), tmp_path / "qjs"
    monkeypatch.delenv(name, raising=False)
    assert not qjs_stamp.check(objdir, CL, FLAGS, src)
    built(objdir)
    assert qjs_stamp.write(objdir, CL, FLAGS, src)
    monkeypatch.setenv(name, "private compiler input")
    out = io.StringIO()
    assert not qjs_stamp.check(objdir, CL, FLAGS, src, out)
    assert "private compiler input" not in out.getvalue()
    built(objdir)
    monkeypatch.delenv(name)
    assert not qjs_stamp.write(objdir, CL, FLAGS, src)
    assert not (objdir / "stamp.txt").exists()


def test_write_requires_a_fresh_snapshot(tmp_path):
    src, objdir = fake_quickjs(tmp_path), tmp_path / "qjs"
    built(objdir)
    assert not qjs_stamp.write(objdir, CL, FLAGS, src)
    assert not qjs_stamp.check(objdir, CL, FLAGS, src)
    built(objdir)
    assert qjs_stamp.write(objdir, CL, FLAGS, src)
    (objdir / "dtoa.obj").write_bytes(b"other")
    assert not qjs_stamp.write(objdir, CL, FLAGS, src)
    assert not qjs_stamp.current(objdir, src)


def test_cli_rejects_changed_inputs_across_processes(tmp_path):
    src, objdir = fake_quickjs(tmp_path), tmp_path / "objects with spaces"

    def run(action):
        return subprocess.run([sys.executable, qjs_stamp.__file__, action, str(objdir), "--src", str(src),
                               "--ext", ".o", "--compiler", "definitely-not-a-compiler", "--flags=-O2"],
                              capture_output=True, text=True)

    assert run("check").returncode == 1
    built(objdir, ".o")
    git(src, "commit", "--allow-empty", "-qm", "move submodule")
    result = run("write")
    assert result.returncode == 2 and "inputs changed" in result.stderr
    assert run("current").returncode == 2
    assert run("check").returncode == 1
    built(objdir, ".o")
    assert run("write").returncode == run("current").returncode == run("check").returncode == 0


def test_mac_objects_ignore_msvc_options(tmp_path, monkeypatch):
    src, objdir = fake_quickjs(tmp_path), tmp_path / "qjs"
    assert not qjs_stamp.check(objdir, "clang", "-O2", src, ext=".o")
    built(objdir, ".o")
    monkeypatch.setenv("INCLUDE", "unused MSVC path")
    assert qjs_stamp.write(objdir, "clang", "-O2", src, ext=".o")
    monkeypatch.setenv("CL", "/DX")
    assert qjs_stamp.check(objdir, "clang", "-O2", src, ext=".o")


@pytest.mark.parametrize("ext", [".obj", ".o"])
def test_header_after_a_commit_change(tmp_path, ext):
    src, objdir = fake_quickjs(tmp_path), tmp_path / "qjs"
    h = tmp_path / "generated.h"
    args = ["header", str(h), "--objects", str(objdir), "--ext", ext, "--src", str(src)]
    assert not qjs_stamp.check(objdir, CL, FLAGS, src, ext=ext)
    built(objdir, ext)
    assert qjs_stamp.write(objdir, CL, FLAGS, src, ext=ext)
    assert qjs_stamp.main(args) == 0
    before = h.read_text()
    assert head(src) in before
    git(src, "commit", "--allow-empty", "-qm", "changed after compilation")
    assert qjs_stamp.main(args) == 2
    assert h.read_text() == before
    assert head(src) not in qjs_stamp.header_text(src, "unknown")
