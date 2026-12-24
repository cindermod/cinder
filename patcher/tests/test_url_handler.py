"""linux.py's discord:// handler registration (write_desktop) in a home with no config folder yet.

xdg-utils 1.2.1's `xdg-mime default` sets nothing and leaves an empty mimeapps.list.new when
~/.config is missing, so write_desktop has to create it first. The stand-in xdg-mime here records
whether the folder existed when it ran.

Linux only: the stand-in is a shell script, and linux.py's desktop entries are Linux's. On other
systems each test returns at once.

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_url_handler.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import harmless  # noqa: E402
harmless.linux_code_only()     # before anything else of this file
import os, stat, sys, tempfile

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import linux  # noqa: E402

KEYS = ("HOME", "PATH", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "CINDER_DATA_DIR")


def _run(use_xdg_config_home):
    with tempfile.TemporaryDirectory() as d:
        home = os.path.join(d, "home")
        os.makedirs(home)
        bin_ = os.path.join(d, "bin")
        os.makedirs(bin_)
        record = os.path.join(d, "record")
        cfg = os.path.join(d, "cfg") if use_xdg_config_home else os.path.join(home, ".config")
        stub = os.path.join(bin_, "xdg-mime")
        with open(stub, "w") as f:
            f.write(f'#!/bin/sh\n[ -d "{cfg}" ] && r=has-config || r=no-config\necho "$r $*" >> "{record}"\n')
        os.chmod(stub, os.stat(stub).st_mode | stat.S_IEXEC)
        saved = {k: os.environ.get(k) for k in KEYS}
        os.environ.update(HOME=home, PATH=bin_ + os.pathsep + "/usr/bin:/bin",
                          XDG_DATA_HOME=os.path.join(home, ".local", "share"))
        os.environ.pop("CINDER_DATA_DIR", None)
        if use_xdg_config_home:
            os.environ["XDG_CONFIG_HOME"] = cfg
        else:
            os.environ.pop("XDG_CONFIG_HOME", None)
        try:
            root = os.path.join(home, "data")
            os.makedirs(root)
            linux.write_desktop(root, os.path.join(home, ".local", "bin", "cinder"), {})
        finally:
            for k, v in saved.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v
        with open(record) as f:
            return f.read().split("\n")[0], os.path.isdir(cfg)


def test_config_folder_exists_before_xdg_mime():
    if os.name != "posix":
        return
    line, made = _run(False)
    assert line.startswith("has-config default ") and line.endswith(" x-scheme-handler/discord"), line
    assert made


def test_xdg_config_home_is_respected():
    if os.name != "posix":
        return
    line, made = _run(True)
    assert line.startswith("has-config "), line
    assert made


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok   ", name)
