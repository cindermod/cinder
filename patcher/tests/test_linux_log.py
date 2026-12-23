"""launcher.log on Linux doesn't grow forever: `buildinfo.py FOLDER` (what the launcher script writes it with) puts a full
one aside as launcher.log.1.

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_linux_log.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, subprocess, sys, tempfile

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import buildinfo  # noqa: E402


def say(home, text):
    subprocess.run([sys.executable, os.path.join(PATCHER, "buildinfo.py"), home], input=text, text=True, check=True, timeout=30)


def read(home, name):
    with open(os.path.join(home, name), encoding="utf-8") as f:
        return f.read()


def test_a_full_log_is_put_aside_once():
    with tempfile.TemporaryDirectory() as home:
        say(home, "cinder: first\n")
        with open(os.path.join(home, "launcher.log"), "a", encoding="utf-8") as f:
            f.write("cinder: x\n" * (buildinfo.LOG_MAX // 10))
        for n in range(3):
            say(home, f"cinder: line {n}\n")
        assert read(home, "launcher.log") == buildinfo.LOG_FIRST + "".join(f"cinder: line {n}\n" for n in range(3))
        assert read(home, "launcher.log.1").startswith(buildinfo.LOG_FIRST + "cinder: first\n")
        assert sorted(os.listdir(home)) == ["launcher.log", "launcher.log.1"]


def test_somebodys_file_with_that_name_stays():
    with tempfile.TemporaryDirectory() as home:
        say(home, "cinder: first\n")
        with open(os.path.join(home, "launcher.log"), "a", encoding="utf-8") as f:
            f.write("cinder: x\n" * (buildinfo.LOG_MAX // 10))
        with open(os.path.join(home, "launcher.log.1"), "w", encoding="utf-8") as f:
            f.write("my own letter\n")
        say(home, "cinder: next\n")
        assert read(home, "launcher.log.1") == "my own letter\n"
        assert read(home, "launcher.log") == buildinfo.LOG_FIRST + "cinder: next\n"


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
