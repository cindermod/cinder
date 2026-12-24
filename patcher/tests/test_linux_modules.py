"""The Linux app leaves out the Windows and macOS finders (linux.NOT_LINUX), and never a module that
linux.py can import. Run with `python -m pytest patcher/tests` or
`python patcher/tests/test_linux_modules.py`.
"""
import ast, os, shutil, subprocess, sys, tempfile

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import linux  # noqa: E402


def imports(name):
    """The patcher modules `name` imports anywhere, inside functions too."""
    with open(os.path.join(PATCHER, name), encoding="utf-8") as f:
        tree = ast.parse(f.read())
    found = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            found |= {a.name for a in node.names}
        elif isinstance(node, ast.ImportFrom) and node.module:
            found.add(node.module)
    return {m + ".py" for m in found if os.path.isfile(os.path.join(PATCHER, m + ".py"))}


def test_the_app_has_every_module_linux_py_can_import():
    need, todo = set(), ["linux.py"]
    while todo:
        name = todo.pop()
        if name not in need:
            need.add(name)
            todo += imports(name)
    assert need <= set(linux.app_modules()), f"in NOT_LINUX but imported: {need - set(linux.app_modules())}"


def test_the_left_out_modules_exist():
    assert not [n for n in linux.NOT_LINUX if not os.path.isfile(os.path.join(PATCHER, n))]


def test_a_windows_finder_change_does_not_rescan_and_a_linux_change_does():
    saved = linux.HERE
    with tempfile.TemporaryDirectory() as t:
        for name in os.listdir(PATCHER):
            if name.endswith(".py"):
                shutil.copy2(os.path.join(PATCHER, name), t)
        try:
            linux.HERE = t
            before = linux.modules_hash()
            with open(os.path.join(t, "phxpatch.py"), "a") as f:
                f.write("# changed\n")
            assert linux.modules_hash() == before
            with open(os.path.join(t, "mapapply.py"), "a") as f:
                f.write("# changed\n")
            assert linux.modules_hash() != before
        finally:
            linux.HERE = saved


def test_the_app_modules_import_on_their_own():
    with tempfile.TemporaryDirectory() as t:
        for name in linux.app_modules():
            shutil.copy2(os.path.join(PATCHER, name), t)
        # linux_update.py's shared half, which copy_app and the bundle put next to it
        shutil.copy2(os.path.join(os.path.dirname(PATCHER), "launcher", "updater.py"), t)
        code = "import sys; sys.path.insert(0, sys.argv[1]); " + "; ".join(
            f"import {n[:-3]}" for n in linux.app_modules())
        r = subprocess.run([sys.executable, "-I", "-c", code, t], capture_output=True, text=True, timeout=60)
        assert r.returncode == 0, r.stderr


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
