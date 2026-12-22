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
import hashlib, json, os, re, sys
args = sys.argv[1:]
dep = args[args.index("/sourceDependencies") + 1]
obj = next(a[3:] for a in args if a.startswith("/Fo"))
src = args[-1]
inc = [a[2:] for a in args if a.startswith("/I")]
with open(os.environ["FAKE_CL_LOG"], "a") as f:
    f.write(src + "\n")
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
with open(dep, "w") as f:
    json.dump({"Version": "1.2", "Data": {"Source": os.path.abspath(src), "Includes": seen}}, f)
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
    monkeypatch.setenv("FAKE_CL_LOG", str(log))
    monkeypatch.delenv("CINDER_JOBS", raising=False)
    cl = f'"{sys.executable}" "{fake}"'

    def build(dev=True, flags="/O2", jobs=2):
        log.write_text("")
        args = ["--root", str(root), "--cl", cl, "--obj", os.path.join("out", "obj"),
                "--rsp", os.path.join("out", "obj", "objs.rsp"), "--flags", flags, "--jobs", str(jobs),
                os.path.join("core", "*.cpp"), os.path.join("ui", "*.cpp")]
        code = cl_build.main((["--dev"] if dev else []) + args)
        compiled = sorted(os.path.basename(l) for l in log.read_text().splitlines())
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
    code, compiled = tree()
    assert (code, compiled) == (1, ["a.cpp"])
    assert not (tree.root / "out" / "obj" / "core" / "a.obj").exists()
    (tree.root / "core" / "inner.h").write_text("#define INNER 1\n")
    assert tree() == (0, ["a.cpp"])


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
