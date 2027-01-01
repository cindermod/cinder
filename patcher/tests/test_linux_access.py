"""`cinder --app-access on|off` and what `cinder --status` says about Discord's "No Access" page (linux_access.py), and that
cinder-scan looks for the same experiments as the Windows patcher."""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import json
import os
import re
import stat
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import test_linux_install as t  # noqa: E402

linux = t.linux
import linux_access  # noqa: E402
REPO = os.path.dirname(t.PATCHER)
ENTRY = {"kind": "access", "name": "app_access", "ok": True}


def record(root, **more):
    (root / "linux.json").write_text(json.dumps({"cli": "x", **more}), encoding="utf-8")


def saved(root):
    return json.loads((root / "launcher.json").read_text(encoding="utf-8"))


def test_on_unless_the_user_said_no(tmp_path):
    assert linux_access.chosen(str(tmp_path)) is True                      # no launcher.json
    for text, on in (('{"updates": "off"}', True), ('{"app_access": true}', True), ('{"app_access": false}', False),
                     ('{"app_access": "no"}', None), ("[]", None), ('{"app_access": fal', None)):
        (tmp_path / "launcher.json").write_text(text, encoding="utf-8")
        assert linux_access.chosen(str(tmp_path)) is on, text
    (tmp_path / "launcher.json").unlink()
    (tmp_path / "launcher.json").symlink_to(tmp_path / "gone")
    assert linux_access.chosen(str(tmp_path)) is None


def test_the_command_keeps_the_other_settings(tmp_path, monkeypatch, capsys):
    record(tmp_path, phoenix="/x")
    monkeypatch.setattr(linux, "discord_running", lambda ph: None)
    (tmp_path / "launcher.json").write_text('{"updates": "off"}', encoding="utf-8")
    assert linux_access.choose(str(tmp_path), False, linux) == 0
    assert saved(tmp_path) == {"updates": "off", "app_access": False} and linux_access.chosen(str(tmp_path)) is False
    assert capsys.readouterr().out == "Cinder leaves Discord's \"No Access\" page as it is.\n"
    monkeypatch.setattr(linux, "discord_running", lambda ph: ph)
    assert linux_access.choose(str(tmp_path), True, linux) == 0
    assert saved(tmp_path) == {"updates": "off", "app_access": True}
    assert "quit it and start it again" in capsys.readouterr().out
    assert stat.S_IMODE((tmp_path / "launcher.json").stat().st_mode) & 0o077 == 0


def test_a_damaged_file_never_turns_updates_to_automatic(tmp_path, monkeypatch):
    record(tmp_path)
    monkeypatch.setattr(linux, "discord_running", lambda ph: None)
    (tmp_path / "launcher.json").write_text('{"updates": "of', encoding="utf-8")
    linux_access.choose(str(tmp_path), False, linux)
    assert saved(tmp_path) == {"updates": "notify", "app_access": False}


def test_nothing_to_change_without_an_install(tmp_path):
    with pytest.raises(SystemExit, match="not installed"):
        linux_access.choose(str(tmp_path), False, linux)
    assert not (tmp_path / "launcher.json").exists()


def test_status_says_whether_it_is_open(tmp_path, capsys):
    def line(health, settings=None):
        for name, text in (("health.json", health and json.dumps(health)), ("launcher.json", settings)):
            (tmp_path / name).unlink(missing_ok=True)
            if text:
                (tmp_path / name).write_text(text, encoding="utf-8")
        return linux_access.status_line(str(tmp_path))
    assert line(None).startswith("Cinder lets you in from the next start on") and line({"entries": []}) == line(None)
    assert line({"entries": [ENTRY]}).startswith("open: ")
    assert "as you chose" in line({"entries": [ENTRY]}, '{"app_access": false}')
    assert "can't be read" in line({"entries": [ENTRY]}, "{")
    why = "Cinder can't find the place on this version of Discord"
    assert line({"entries": [{**ENTRY, "ok": False, "why": why}]}) == f"Discord's page stays: {why}"
    linux.print_health(str(tmp_path))   # not among the parts that failed: it has that line of its own
    out = capsys.readouterr().out
    assert "0 lookups or hooks failed" in out and "off: access" not in out


def test_the_same_experiments_and_bytes_as_on_windows():
    phxpatch = pytest.importorskip("phxpatch")
    with open(os.path.join(REPO, "scanner", "src", "finders", "gate.rs"), encoding="utf-8") as f:
        body = f.read().split("pub const EXPERIMENTS", 1)[1].split("];", 1)[0]
    assert re.findall(r'"([^"]+)"', body) == phxpatch.APP_ACCESS_EXPERIMENTS
    with open(os.path.join(REPO, "runtime", "core", "app_access.h"), encoding="utf-8") as f:
        text = f.read()
    for name, want in (("kAsks", phxpatch.ACCESS_STOCK), ("kYes", phxpatch.ACCESS_OPEN)):
        found = re.search(rf"{name}\[3\] = {{([^}}]+)}}", text)
        assert found and bytes(int(x, 16) for x in found[1].split(",")) == want
