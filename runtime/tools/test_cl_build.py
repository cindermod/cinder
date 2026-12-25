"""Tests for runtime/tools/cl_build.py: which files build.cmd dev compiles again. A small stand-in for
cl (it follows #include "..." and writes /sourceDependencies like cl does) compiles a temporary
tree, so this runs without MSVC, also on Linux.

    python -m pytest -q runtime/tools/test_cl_build.py
"""
import json, os, sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cl_build  # noqa: E402

FAKE_CL = r'''
import hashlib, json, os, re, sys, tempfile
args = sys.argv[1:]
dep = args[args.index("/sourceDependencies") + 1]
obj = next(a[3:] for a in args if a.startswith("/Fo"))
src = args[-1]
inc = [a[2:] for a in args if a.startswith("/I")]
# a file each: on Windows, of two that append to one file at once, one can lose its line
with os.fdopen(tempfile.mkstemp(dir=os.environ["FAKE_CL_LOG"])[0], "w") as f:
    f.write(src + "\n")
oom = os.environ.get("FAKE_CL_OOM", "")   # a file that isn't there yet: the cl that makes it runs out of memory
if oom:
    try:   # of jobs running at once, one makes it (on Windows two can delete or rename the same file, and both hear that it worked)
        os.close(os.open(oom, os.O_CREAT | os.O_EXCL))
    except FileExistsError:
        pass
    else:
        print(f"{src}: fatal error C1060: compiler is out of heap space")
        sys.exit(2)
seen, h = [], hashlib.sha256()
def visit(path):
    with open(path) as f:
        text = f.read()
    h.update(text.encode())
    for name in re.findall(r'#include "([^"]+)"', text):
        for d in [os.path.dirname(path), *inc]:
            p = os.path.abspath(os.path.join(d, name))
            if os.path.isfile(p):
                break
        else:
            print(f"{path}: fatal error C1083: Cannot open include file: '{name}'")
            sys.exit(2)
        if p not in seen:
            seen.append(p)
            visit(p)
visit(src)
with open(obj, "w") as f:
    f.write(h.hexdigest())
mode = os.environ.get("FAKE_CL_DEP", "")   # "none": no dependency file; "broken": no Includes
if mode != "none":
    with open(dep, "w") as f:
        data = {"Source": os.path.abspath(src)} if mode == "broken" else {"Source": os.path.abspath(src), "Includes": seen}
        json.dump({"Version": "1.2", "Data": data}, f)
'''


@pytest.fixture
def tree(tmp_path, monkeypatch):
    root = tmp_path / "runtime"
    (root / "core").mkdir(parents=True)
    (root / "ui").mkdir()
    (root / "core" / "a.cpp").write_text('#include "outer.h"\nint a;\n')
    (root / "core" / "b.cpp").write_text('#include "direct.h"\nint b;\n')
    (root / "core" / "outer.h").write_text('#include "inner.h"\n')
    (root / "core" / "inner.h").write_text("#define INNER 1\n")
    (root / "core" / "direct.h").write_text("#define DIRECT 1\n")
    (root / "ui" / "c.cpp").write_text("int c;\n")
    fake = tmp_path / "fake_cl.py"
    fake.write_text(FAKE_CL)
    log = tmp_path / "cl.log"
    log.mkdir()
    monkeypatch.setenv("FAKE_CL_LOG", str(log))
    monkeypatch.delenv("CINDER_JOBS", raising=False)
    cl = f'"{sys.executable}" "{fake}"'

    def build(dev=True, flags="/O2", jobs=2):
        before = set(log.iterdir())
        args = ["--root", str(root), "--cl", cl, "--obj", os.path.join("out", "obj"),
                "--rsp", os.path.join("out", "obj", "objs.rsp"), "--flags", flags, "--jobs", str(jobs),
                os.path.join("core", "*.cpp"), os.path.join("ui", "*.cpp")]
        code = cl_build.main((["--dev"] if dev else []) + args)
        compiled = sorted(os.path.basename(l) for f in set(log.iterdir()) - before for l in f.read_text().splitlines())
        return code, compiled

    build.root = root
    cwd = os.getcwd()
    yield build
    os.chdir(cwd)


def objects(root):
    with open(root / "out" / "obj" / "objs.rsp") as f:
        return sorted(os.path.basename(l.strip().strip('"')) for l in f if l.strip())


def test_clean_build_compiles_everything_and_lists_the_objects(tree):
    assert tree(dev=False) == (0, ["a.cpp", "b.cpp", "c.cpp"])
    assert objects(tree.root) == ["a.obj", "b.obj", "c.obj"]
    assert tree(dev=False) == (0, ["a.cpp", "b.cpp", "c.cpp"])


def test_dev_build_with_no_change_compiles_nothing(tree):
    tree()
    assert tree() == (0, [])


def test_rewriting_a_file_with_the_same_content_compiles_nothing(tree):
    tree()
    p = tree.root / "core" / "direct.h"
    p.write_text(p.read_text())
    os.utime(p, None)
    assert tree() == (0, [])


def test_changed_source_compiles_only_it(tree):
    tree()
    (tree.root / "ui" / "c.cpp").write_text("int c2;\n")
    assert tree() == (0, ["c.cpp"])


def test_changed_header_compiles_its_includers(tree):
    tree()
    (tree.root / "core" / "direct.h").write_text("#define DIRECT 2\n")
    assert tree() == (0, ["b.cpp"])


def test_header_included_by_a_header(tree):
    tree()
    (tree.root / "core" / "inner.h").write_text("#define INNER 2\n")
    assert tree() == (0, ["a.cpp"])


def test_deleted_header_fails_instead_of_reusing_the_old_object(tree):
    tree()
    (tree.root / "core" / "inner.h").unlink()
    code, compiled = tree()      # a header disappeared: everything is compiled, a.cpp fails
    assert code == 1 and "a.cpp" in compiled
    assert not (tree.root / "out" / "obj" / "core" / "a.obj").exists()
    (tree.root / "core" / "inner.h").write_text("#define INNER 1\n")
    code, compiled = tree()
    assert code == 0 and "a.cpp" in compiled
    assert tree() == (0, [])


def test_deleted_source_drops_its_object(tree):
    tree()
    (tree.root / "ui" / "c.cpp").unlink()
    assert tree() == (0, [])
    assert objects(tree.root) == ["a.obj", "b.obj"]
    assert not (tree.root / "out" / "obj" / "ui" / "c.obj").exists()


def test_new_source_is_compiled(tree):
    tree()
    (tree.root / "ui" / "d.cpp").write_text('#include "../core/direct.h"\n')
    assert tree() == (0, ["d.cpp"])
    (tree.root / "core" / "direct.h").write_text("#define DIRECT 3\n")
    assert tree() == (0, ["b.cpp", "d.cpp"])


def test_other_flags_or_environment_compile_everything(tree, monkeypatch):
    tree()
    assert tree(flags="/Od") == (0, ["a.cpp", "b.cpp", "c.cpp"])
    assert tree(flags="/Od") == (0, [])
    monkeypatch.setenv("CINDER_MSVC_ARM64", "elsewhere")
    assert tree(flags="/Od") == (0, ["a.cpp", "b.cpp", "c.cpp"])
    monkeypatch.setenv("INCLUDE", "another sdk")
    assert tree(flags="/Od") == (0, ["a.cpp", "b.cpp", "c.cpp"])


def test_failed_file_is_compiled_again_next_time(tree):
    tree()
    (tree.root / "core" / "b.cpp").write_text('#include "nowhere.h"\n')
    assert tree() == (1, ["b.cpp"])
    assert tree() == (1, ["b.cpp"])
    (tree.root / "core" / "b.cpp").write_text("int b;\n")
    assert tree() == (0, ["b.cpp"])


def test_missing_dependency_list_means_compile_again(tree):
    tree()
    state = tree.root / "out" / "obj" / cl_build.STATE
    data = json.loads(state.read_text())
    data["objects"] = {}
    state.write_text(json.dumps(data))
    assert tree() == (0, ["a.cpp", "b.cpp", "c.cpp"])


def test_jobs(monkeypatch):
    assert cl_build.job_count(3, 10)[0] == 3
    monkeypatch.setenv("CINDER_JOBS", "5")
    assert cl_build.job_count(0, 10)[0] == 5
    monkeypatch.delenv("CINDER_JOBS")
    monkeypatch.setattr(cl_build, "free_mb", lambda: 768 + 2 * cl_build.MB_PER_JOB)
    monkeypatch.setattr(os, "cpu_count", lambda: 12)
    assert cl_build.job_count(0, 10)[0] == 2
    monkeypatch.setattr(cl_build, "free_mb", lambda: 100)
    assert cl_build.job_count(0, 10)[0] == 1
    monkeypatch.setattr(cl_build, "free_mb", lambda: None)
    assert cl_build.job_count(0, 3)[0] == 3


# --- review of #355: three ways an old object was reused

def test_interrupted_build_does_not_keep_an_object_of_other_sources(tree, monkeypatch):
    """Compile A, change b.cpp to B, stop the build after B's object is written (before its entry):
    back to A must compile b.cpp again, not take B's object for A's."""
    tree()
    b = tree.root / "core" / "b.cpp"
    a_text = b.read_text()
    b.write_text("int b_changed;\n")

    def stop(*_):
        raise KeyboardInterrupt
    monkeypatch.setattr(cl_build, "own_includes", stop)
    with pytest.raises(KeyboardInterrupt):
        tree()
    monkeypatch.undo()
    monkeypatch.setenv("FAKE_CL_LOG", str(tree.root.parent / "cl.log"))
    b.write_text(a_text)
    assert tree() == (0, ["b.cpp"])
    assert tree() == (0, [])


def test_object_changed_outside_the_build_is_compiled_again(tree):
    tree()
    (tree.root / "out" / "obj" / "core" / "b.obj").write_text("someone else's object")
    assert tree() == (0, ["b.cpp"])


def test_source_saved_while_it_compiles_gets_no_entry(tree, monkeypatch):
    """The compiler read the old text; the save lands before it returns. The new text must not be
    recorded for the old object, and the same for a header."""
    tree()
    run = cl_build.subprocess.run

    def save_during(path, text):
        def fake_run(*args, **kw):
            r = run(*args, **kw)
            path.write_text(text)
            return r
        return fake_run
    b = tree.root / "core" / "b.cpp"
    b.write_text('#include "direct.h"\nint b2;\n')
    monkeypatch.setattr(cl_build.subprocess, "run", save_during(b, '#include "direct.h"\nint b3;\n'))
    assert tree() == (0, ["b.cpp"])
    monkeypatch.setattr(cl_build.subprocess, "run", run)
    assert tree() == (0, ["b.cpp"])     # compiled again with the saved text
    assert tree() == (0, [])
    h = tree.root / "core" / "direct.h"
    (tree.root / "ui" / "c.cpp").write_text('#include "../core/direct.h"\n')
    monkeypatch.setattr(cl_build.subprocess, "run", save_during(h, "#define DIRECT 9\n"))
    assert tree() == (0, ["c.cpp"])
    monkeypatch.setattr(cl_build.subprocess, "run", run)
    assert tree() == (0, ["b.cpp", "c.cpp"])   # b.cpp: the header changed; c.cpp: saved during its compile
    assert tree() == (0, [])


def test_source_saved_during_the_first_build_gets_no_entry(tree, monkeypatch):
    """As above on a first build (nothing hashed yet): the later text must not be taken for the
    object the earlier one made."""
    run = cl_build.subprocess.run
    b = tree.root / "core" / "b.cpp"

    def fake_run(*args, **kw):
        r = run(*args, **kw)
        if "b.cpp" in args[0]:
            b.write_text('#include "direct.h"\nint b_saved;\n')
        return r
    monkeypatch.setattr(cl_build.subprocess, "run", fake_run)
    assert tree() == (0, ["a.cpp", "b.cpp", "c.cpp"])
    monkeypatch.setattr(cl_build.subprocess, "run", run)
    assert tree() == (0, ["b.cpp"])
    assert tree() == (0, [])


@pytest.mark.parametrize("mode", ["none", "broken"])
def test_compile_without_a_new_dependency_list_keeps_no_old_one(tree, monkeypatch, mode):
    """b.cpp gains a header and compiles, but no (or no usable) dependency file is written: the old
    .dep.json must not stand in for it, so editing the new header still rebuilds b.cpp."""
    (tree.root / "core" / "new.h").write_text("#define NEW 1\n")   # there from the start: no new name
    tree()
    (tree.root / "core" / "b.cpp").write_text('#include "direct.h"\n#include "new.h"\nint b;\n')
    monkeypatch.setenv("FAKE_CL_DEP", mode)
    assert tree() == (0, ["b.cpp"])
    assert not (tree.root / "out" / "obj" / "core" / "b.dep.json").exists() or mode == "broken"
    monkeypatch.delenv("FAKE_CL_DEP")
    assert tree() == (0, ["b.cpp"])     # no entry: compiled again, now with its list
    (tree.root / "core" / "new.h").write_text("#define NEW 2\n")
    assert tree() == (0, ["b.cpp"])
    assert tree() == (0, [])


def test_header_changed_during_a_compile_with_its_timestamp_kept(tree, monkeypatch):
    """The header's new content lands while cl runs, but its modification time is set back: the
    content decides, so the object (made from the old header) gets no entry."""
    tree()
    h = tree.root / "core" / "direct.h"
    (tree.root / "core" / "b.cpp").write_text('#include "direct.h"\nint b2;\n')
    run = cl_build.subprocess.run

    def fake_run(*args, **kw):
        r = run(*args, **kw)
        st = os.stat(h)
        h.write_text("#define DIRECT 7\n")
        os.utime(h, ns=(st.st_atime_ns, st.st_mtime_ns))
        return r
    monkeypatch.setattr(cl_build.subprocess, "run", fake_run)
    assert tree() == (0, ["b.cpp"])
    monkeypatch.setattr(cl_build.subprocess, "run", run)
    assert tree() == (0, ["b.cpp"])
    assert tree() == (0, [])


def test_new_header_that_shadows_one_found_through_an_include_folder(tree):
    """b.cpp includes "shadow.h", found in inc\\ through /I. A new core\\shadow.h next to b.cpp is
    found first from then on: no old dependency list knows it, so everything is compiled again."""
    flags = "/O2 /Iinc"
    (tree.root / "inc").mkdir()
    (tree.root / "inc" / "shadow.h").write_text("#define SHADOW 1\n")
    (tree.root / "core" / "b.cpp").write_text('#include "shadow.h"\nint b;\n')
    assert tree(flags=flags) == (0, ["a.cpp", "b.cpp", "c.cpp"])
    assert tree(flags=flags) == (0, [])
    (tree.root / "core" / "shadow.h").write_text("#define SHADOW 2\n")
    assert tree(flags=flags) == (0, ["a.cpp", "b.cpp", "c.cpp"])
    assert tree(flags=flags) == (0, [])
    (tree.root / "core" / "shadow.h").unlink()        # and back to inc\shadow.h
    assert tree(flags=flags) == (0, ["a.cpp", "b.cpp", "c.cpp"])
    assert tree(flags=flags) == (0, [])


def test_include_dirs():
    assert cl_build.include_dirs('/nologo /I. /Ithird_party\\json -I x /imsvc y') == [".", "third_party\\json", "x"]


def test_out_of_memory_is_compiled_again_alone(tree, monkeypatch):
    monkeypatch.setenv("FAKE_CL_OOM", str(tree.root.parent / "oom"))
    code, compiled = tree(dev=False)
    assert code == 0 and len(compiled) == 4 and set(compiled) == {"a.cpp", "b.cpp", "c.cpp"}
    assert objects(tree.root) == ["a.obj", "b.obj", "c.obj"]
    assert tree() == (0, [])


def test_out_of_memory_twice_fails(tree, monkeypatch):
    marker = tree.root.parent / "oom"
    monkeypatch.setenv("FAKE_CL_OOM", str(marker))
    run = cl_build.subprocess.run

    def always_oom(*args, **kw):
        marker.unlink(missing_ok=True)
        return run(*args, **kw)
    monkeypatch.setattr(cl_build.subprocess, "run", always_oom)
    code, _ = tree(dev=False, jobs=1)
    assert code == 1


def test_remove_if_there(tmp_path):
    p = tmp_path / "x.obj"
    p.write_text("")
    cl_build.remove_if_there(str(p))
    cl_build.remove_if_there(str(p))     # already gone: no error
    assert not p.exists()
