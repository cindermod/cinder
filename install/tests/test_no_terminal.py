"""CINDER_TEST_NO_TTY: a dry run started from a terminal takes the defaults instead of waiting for an answer.
Runs only install.sh's ui_setup, in a terminal of its own.  python3 -m pytest install/tests/test_no_terminal.py
"""
import os
import shutil

import pytest

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "install.sh")
pytestmark = pytest.mark.skipif(os.name != "posix" or not shutil.which("sh"), reason="needs a Unix sh")


@pytest.mark.parametrize("dry_run,no_tty,asks", [("1", "", True), ("1", "1", False), ("", "1", True)])
def test_asks_in_a_terminal_only_when_it_may(tmp_path, dry_run, no_tty, asks):
    import pty
    with open(SCRIPT, encoding="utf-8") as f:
        text = f.read().rstrip("\n").rsplit("\n", 1)[0]     # (without the call that starts it)
    script = tmp_path / "run.sh"
    script.write_text(text + f"\nyes= verbose= dry_run={dry_run}\nui_setup\nprintf 'tty_in=[%s]\\n' \"$tty_in\"\n", newline="\n")
    pid, fd = pty.fork()
    if pid == 0:
        try:
            os.execve("/bin/sh", ["sh", str(script)], {"HOME": str(tmp_path), "PATH": "/usr/bin:/bin", "TERM": "dumb", "CINDER_TEST_NO_TTY": no_tty})
        finally:
            os._exit(127)
    out = b""
    try:
        while len(out) < 100_000:
            part = os.read(fd, 4096)
            if not part:
                break
            out += part
    except OSError:     # Linux: the other end is closed
        pass
    os.close(fd)
    assert os.waitpid(pid, 0)[1] == 0, out
    assert (b"tty_in=[1]" if asks else b"tty_in=[]") in out, out
