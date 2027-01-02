"""The launcher starts every program by its full path. Nothing starts here: subprocess is a stand-in, and the rest reads the source."""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import ast
import ntpath
import os
import posixpath
import sys
from pathlib import Path

import pytest

LAUNCHER = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(LAUNCHER))
import cinder  # noqa: E402

SYSTEM = r"W:\Windows\System32"
POWERSHELL = SYSTEM + r"\WindowsPowerShell\v1.0\powershell.exe"
STARTS = {"run", "call", "Popen", "check_call", "check_output", "runner", "_run", "patient_call", "start_detached"}


@pytest.fixture
def started(tmp_path, monkeypatch):
    """Every start as (command, environment)."""
    seen = []

    def start(cmd, **kw):
        seen.append((cmd, kw["env"]))
        return 0
    monkeypatch.setattr(cinder.subprocess, "run", start)
    monkeypatch.setattr(cinder.subprocess, "call", start)
    monkeypatch.setattr(cinder, "patient_call", lambda cmd, env: start(cmd, env=env))
    monkeypatch.setattr(cinder, "system_folder", lambda: SYSTEM, raising=False)
    monkeypatch.setattr(cinder, "programs_dir", lambda: str(tmp_path))
    monkeypatch.setattr(cinder, "shortcut_spec", lambda out: ("target", "args", "folder"))
    monkeypatch.setattr(cinder, "CINDER_HOME", str(tmp_path))
    monkeypatch.setattr(cinder.buildinfo, "FROZEN", True)
    monkeypatch.setenv("PSModulePath", "another PowerShell's")
    monkeypatch.setenv("SystemRoot", r"E:\not\Windows")     # (what the environment says doesn't count)
    (tmp_path / "install.ps1").write_text("#")
    return seen


def start_all(tmp_path):
    script = str(tmp_path / "install.ps1")
    return [cinder.install_shortcut(str(tmp_path), str(tmp_path)), cinder.retry_shortcut(True), cinder.check_update(script),
            cinder.check_update(script, opens=True), cinder.check_update(script, look="late")]


def test_powershell_starts_by_its_full_path(started, tmp_path):
    start_all(tmp_path)
    assert [cmd[0] for cmd, _ in started] == [POWERSHELL] * 5
    assert not [k for _, env in started for k in env if k.upper() == "PSMODULEPATH"]
    assert os.environ["PSModulePath"] == "another PowerShell's"     # (only the program that starts goes without it)
    (_, first), (_, again), (_, check), (_, opens), (_, late) = started
    assert first["CINDER_TARGET"] == "target" and again["CINDER_TARGET"] == sys.executable
    assert "CINDER_OPENS_DISCORD" not in check and opens["CINDER_OPENS_DISCORD"] == "1" and late["CINDER_NEWER_DISCORD"] == "late"


def test_without_windows_answer_nothing_starts(started, tmp_path, monkeypatch):
    """As without a PowerShell: an error, or what the caller makes of one. Never a name alone."""
    def no_answer():
        raise OSError("no answer")
    monkeypatch.setattr(cinder, "system_folder", no_answer)
    with pytest.raises(OSError):
        cinder.install_shortcut(str(tmp_path), str(tmp_path))
    assert cinder.retry_shortcut(True) is None
    assert cinder.check_update(str(tmp_path / "install.ps1")) is None
    assert started == []


def test_windows_says_where_it_is():
    if sys.platform != "win32":
        with pytest.raises(OSError):
            cinder.system_folder()
        return
    assert ntpath.isabs(cinder.system_folder()) and os.path.isfile(cinder.powershell({})[0])


def bare(source):
    """The lines that start a program by its name alone: a command in a list or as text, in a start or ready for one."""
    def name(node):
        text = node.value if isinstance(node, ast.Constant) else None
        return isinstance(text, str) and not (ntpath.splitdrive(text)[0] or posixpath.isabs(text))
    found = set()
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, (ast.List, ast.Tuple)) and len(node.elts) > 1:     # ["powershell", "-File", x]
            program, option = (e.value if isinstance(e, ast.Constant) and isinstance(e.value, str) else "" for e in node.elts[:2])
            if name(node.elts[0]) and option[:1] in ("-", "/") and program[:1] not in ("-", "/", "", "+"):
                found.add(node.lineno)
        if not isinstance(node, ast.Call):
            continue
        called = node.func.attr if isinstance(node.func, ast.Attribute) else getattr(node.func, "id", "")
        if called in ("system", "startfile", "popen") and isinstance(node.func, ast.Attribute) and getattr(node.func.value, "id", "") == "os":
            found.add(node.lineno)
        if called in STARTS and node.args:
            first = node.args[0]
            text = isinstance(node.func, ast.Attribute) or called in ("Popen", "start_detached")   # (shortcut.py's call("Load") is none)
            if text and name(first) or isinstance(first, (ast.List, ast.Tuple)) and first.elts and name(first.elts[0]):
                found.add(node.lineno)
            if any(k.arg == "shell" for k in node.keywords):
                found.add(node.lineno)
    return sorted(found)


def test_no_program_starts_by_its_name_alone():
    assert {p.name: lines for p in sorted(LAUNCHER.glob("*.py")) if (lines := bare(p.read_text(encoding="utf-8")))} == {}


@pytest.mark.parametrize("line, wrong", [
    ('subprocess.run(["taskkill"])', True), ('subprocess.Popen("explorer")', True), ('cmd = ["powershell", "-File", x]', True),
    ('subprocess.call(x, shell=True)', True), ('os.startfile(x)', True), ('subprocess.run([exe, "-File"])', False),
    ('subprocess.run(["/usr/bin/open", "-R", x])', False), (r'subprocess.run(["C:\\x\\y.exe", "-a"])', False)])
def test_such_a_start_is_noticed(line, wrong):
    assert bare(line) == ([1] if wrong else [])


if __name__ == "__main__":
    sys.exit(pytest.main([__file__, "-q"]))
