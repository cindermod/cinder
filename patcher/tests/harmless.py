"""For tests of the checks that keep an uninstall away from the user's own folders. Such a test hands the
code a real root, a home folder or a folder above one. It has to stay harmless on the day the check is broken."""
import contextlib, os, shutil, subprocess, sys
from unittest import mock

_CALLS = {os: ("remove", "unlink", "rmdir", "removedirs", "rename", "renames", "replace", "truncate", "chmod", "mkdir", "makedirs",
               "symlink", "link", "system", "execv", "execve", "execvp", "execvpe"),
          shutil: ("rmtree", "move", "copy", "copy2", "copyfile", "copytree"),
          subprocess: ("run", "call", "check_call", "check_output", "Popen")}


@contextlib.contextmanager
def nothing_may_change():
    """Everything that deletes, moves, writes a folder or starts a program is replaced by something that only
    notes the call and fails. Noted as well, because the code under test may catch the failure."""
    called = []

    def stand_in(name):
        def refuse(*a, **k):
            called.append(f"{name}{a}")
            raise AssertionError(f"the check let {name}{a} through")
        return refuse
    with contextlib.ExitStack() as stack:
        for module, names in _CALLS.items():
            for name in names:
                if hasattr(module, name):
                    stack.enter_context(mock.patch.object(module, name, stand_in(f"{module.__name__}.{name}")))
        yield called
    assert not called, called


def linux_code_only():
    """At the top of a file that tests Linux code: none of it runs elsewhere. On Windows a path such as "/" is the
    root of whatever drive the test was started on, and a Mac has neither /proc nor the stat and flock of Linux."""
    if sys.platform.startswith("linux"):
        return
    if "pytest" in sys.modules:
        import pytest
        pytest.skip("Linux code", allow_module_level=True)
    print("skipped: Linux code")
    sys.exit(0)
