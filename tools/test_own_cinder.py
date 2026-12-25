"""No test reaches a Cinder that the person who runs the tests has installed: tools/testguard.py for the Python tests,
install/tests/own_home.sh for the shell ones. Here the tests are started as on such a PC. The person, the home folder and
the Cinder in it are made up, in this run's folder."""
import os
import re
import shutil
import subprocess
import sys

import pytest

import testguard

REPO = testguard.REPO
SHELL = os.path.join(REPO, "install", "tests")
pytestmark = pytest.mark.skipif(os.name != "posix" or not shutil.which("sh"), reason="the `cinder` command is a Linux one")
# As linux.py writes it. A program that starts it leaves a trace.
DECOY = """#!/bin/sh
# Discord (Phoenix) with Cinder 1.0.0. Written by `linux.py --install`; `cinder --help`.
data='{home}/.local/share/cinder'
echo "$0 $*" >>'{home}/started'
"""


@pytest.fixture
def person(tmp_path):
    """The home of somebody with Cinder installed: `cinder` in ~/.local/bin and, by --bindir, in a folder outside of
    the home. Both are first in PATH. At the end everything is as it was, and `cinder` was never started or read."""
    home, outside = tmp_path / "alice", tmp_path / "opt" / "bin"
    for folder in (home / ".local" / "bin", home / ".local" / "share" / "cinder", home / ".config", outside):
        folder.mkdir(parents=True)
    cinders = [home / ".local" / "bin" / "cinder", outside / "cinder"]
    for path in cinders:
        path.write_text(DECOY.format(home=home))
    (home / ".local" / "share" / "cinder" / "linux.json").write_text('{"launcher": "%s"}' % cinders[0])
    for path in (*cinders, home / ".local" / "bin" / "node", home / ".local" / "bin" / "notes", outside / "tool"):
        if path not in cinders:
            path.write_text("#!/bin/sh\necho made up\n")
        path.chmod(0o755)
    env = {k: v for k, v in os.environ.items() if k != "CINDER_TEST_DIR"}       # so the run makes a folder of its own
    env.update(HOME=str(home), PATH=os.pathsep.join([str(cinders[0].parent), str(outside), os.environ["PATH"]]),
               XDG_DATA_HOME=str(home / ".local" / "share"), XDG_CONFIG_HOME=str(home / ".config"), XDG_RUNTIME_DIR=str(home),
               DBUS_SESSION_BUS_ADDRESS="unix:path=/nonexistent", PYTHONPATH=os.path.join(REPO, "tools"))

    def everything():
        return {str(p): (p.lstat().st_mtime_ns, p.lstat().st_ino, p.read_bytes() if p.is_file() else None) for p in sorted(tmp_path.rglob("*"))
                if home in p.parents or outside in p.parents}
    before = everything()
    yield type("Person", (), {"home": home, "outside": outside, "cinders": cinders, "env": env, "tmp": tmp_path})
    assert everything() == before


def run(person, *command):
    r = subprocess.run([str(c) for c in command], cwd=person.tmp, env=person.env, stdin=subprocess.DEVNULL, capture_output=True, text=True)
    return r.returncode, r.stdout + r.stderr


def run_tests(person, *args):
    return run(person, sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", *args)


def guarded(person, code):
    """code in a Python of its own with the guard on."""
    return run(person, sys.executable, "-c", "import os, shutil, subprocess, testguard\ntestguard.start_alone()\n" + code)


@pytest.mark.skipif(sys.platform == "darwin", reason="those tests are for Linux")
def test_the_uninstall_tests_run_beside_an_installed_cinder(person):
    """The case that started this. These tests delete a `cinder` when they find one."""
    rc, said = run_tests(person, os.path.join(REPO, "patcher", "tests", "test_linux_install.py"), "-k", "uninstall or purge or cinder")
    assert rc == 0 and " passed" in said, said


def test_the_shell_tests_begin_and_end_with_it():
    """The first command that is not a check of the fixtures. (Each run has the decoy, so it is not started here: it takes a minute.)"""
    for name, first in ("run_sh.sh", "export CINDER_TEST_NO_TTY=1"), ("test_uninstall_keeps.sh", "fail=0"):
        with open(os.path.join(SHELL, name), encoding="utf-8") as f:
            text = f.read()
        assert 0 < text.find("\nown_home \"$") < text.find("\n" + first), name
        assert text.count("\nown_home_end || fail=$((fail + 1))\n") == 1, name


def test_a_decoy_is_out_of_reach_in_every_run():
    """This run's own, on any PC."""
    assert os.path.isfile(os.path.join(testguard.ROOT, "decoy", "cinder"))
    assert shutil.which("cinder") is None and subprocess.run(["sh", "-c", "command -v cinder"], capture_output=True).stdout == b""


# What a program of a test finds, and what the test itself does.
LOOK = """command -v cinder; command -v notes; command -v tool; command -v node; for d in $XDG_DATA_HOME $XDG_CONFIG_HOME; do echo "$d"; done
[ -z "$DBUS_SESSION_BUS_ADDRESS" ] || echo a desktop; find "$HOME" ~ -name '.*'; echo "$XDG_RUNTIME_DIR" """


def check_look(person, said):
    """Only the made-up node (in the home) and tool (beside a Cinder outside of it) are in reach, by links."""
    lines = said.split()
    assert [os.path.basename(x) for x in lines] == ["tool", "node", "runtime"], said
    assert not [x for x in lines if x.startswith((str(person.home), str(person.outside)))], said


def test_a_python_test_finds_nothing_of_the_persons(person):
    rc, said = guarded(person, f"assert shutil.which('cinder') is None\nsubprocess.run(['sh', '-c', {LOOK!r}])\n")
    assert rc == 0, said
    check_look(person, said)


def test_a_shell_test_finds_nothing_of_the_persons(person):
    rc, said = run(person, "sh", "-c", f'. "$1/own_home.sh"; own_home "$2/own"; {LOOK}; own_home_end', "sh", SHELL, person.tmp)
    assert rc == 0, said
    check_look(person, said)


@pytest.mark.parametrize("code", [
    "open(THEIRS)",
    "os.remove(THEIRS)",
    "subprocess.run([THEIRS, '--uninstall'])",
    "subprocess.run(['sh', THEIRS])",
    "subprocess.run(['true'], env=dict(os.environ, HOME=PERSON))",
    "subprocess.run(['true'], env=dict(os.environ, XDG_DATA_HOME=PERSON + '/.local/share'))",
    "subprocess.run(['true'], env=dict(os.environ, CINDER_DATA_DIR=PERSON + '/.local/share/cinder'))",
    "subprocess.run(['true'], env=dict(os.environ, PATH=PERSON + '/.local/bin:/usr/bin'))",
    "subprocess.run(['true'], env={'PATH': os.environ['PATH']})",
    "os.environ.update(HOME=PERSON); os.system('true')",
    "os.execve('/bin/sh', ['sh', '-c', 'true'], {'PATH': '/usr/bin'})",
    "os.posix_spawn('/bin/sh', ['sh', THEIRS], os.environ)",
])
def test_reaching_for_it_all_the_same_is_refused(person, code):
    """Also when the code under test catches the error."""
    code = f"PERSON = {str(person.home)!r}\nTHEIRS = PERSON + '/.local/bin/cinder'\ntry:\n    {code}\nexcept PermissionError:\n    print('went on')\n"
    rc, said = guarded(person, code)
    assert rc == 1 and "went on" in said and "refused, outside the tests' folder" in said, said


def test_a_change_that_nothing_stopped_fails_the_run(person):
    """What a program does that a test starts is out of the guard's sight."""
    theirs, before = person.cinders[0], person.cinders[0].stat()
    text = theirs.read_text()
    change = f"echo more >>'{theirs}'"
    test = person.tmp / "test_it.py"
    test.write_text(f"import os\n\ndef test_it():\n    assert os.system({change!r}) == 0\n")
    for name in ("conftest.py", "pytest.ini"):
        shutil.copyfile(os.path.join(REPO, name), person.tmp / name)
    runs = [run_tests(person, test), run(person, "sh", "-c", f'. "$1/own_home.sh"; own_home "$2/own"; {change}; own_home_end', "sh", SHELL, person.tmp)]
    theirs.write_text(text)
    os.utime(theirs, ns=(before.st_atime_ns, before.st_mtime_ns))
    assert "1 passed" in runs[0][1] and all(rc == 1 and str(theirs) in said and "changed" in said for rc, said in runs), runs


def test_both_lists_of_tools_are_the_same():
    with open(os.path.join(SHELL, "own_home.sh"), encoding="utf-8") as f:
        assert re.findall(r'^own_tools="([^"]*)"$', f.read(), re.M) == [" ".join(testguard.TOOLS)]
