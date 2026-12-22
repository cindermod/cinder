"""Privacy contract for the Windows, Linux and macOS support report. Synthetic inputs only."""
import builtins
import json
import os
from pathlib import Path
import re
import sys

import pytest

PATCHER = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PATCHER))
import support_report as report  # noqa: E402

PRIVATE = (r"C:\Users\PrivatePerson42\AppData", "/home/PrivatePerson42/secret", "PrivatePerson42",
           "secret DM body", "https://private.invalid/?key=sentinel", "Authorization: Bearer SECRET")
NOTE = "\n".join(PRIVATE)


def put(folder, name, data):
    (folder / name).write_text(json.dumps(data), encoding="utf-8-sig")


@pytest.mark.parametrize("system", ["Windows", "Linux", "macOS"])
def test_failed_update_and_crash_share_only_known_fields(tmp_path, monkeypatch, capsys, system):
    root = tmp_path / "PrivatePerson42"
    root.mkdir()
    monkeypatch.setattr(report.platform, "machine", lambda: "AMD64")
    put(root, "settings.json", {"plugins": {
        "Translate": {"enabled": True, "key": NOTE}, "NoTrack": {"enabled": False},
        "Settings": {"enabled": NOTE}, "Updater": {"enabled": 1},
        "PrivatePerson42": {"enabled": True}, NOTE: {"enabled": True}}})
    put(root, "health.json", {"build": "phoenix-2.0.101989", "entries": [
        {"kind": "hook", "name": NOTE, "ok": False, "why": NOTE},
        {"kind": "hook", "ok": True}, {"kind": "hook", "ok": 1},
        {"kind": NOTE, "ok": False}, NOTE]})
    put(root, "update.json", {"state": "failed", "error": NOTE, "base_url": NOTE,
                              "last": {"result": "rolled-back", "error": NOTE}})
    put(root, "launcher-state.json", {"crashes": {NOTE: {"count": 2, "message": NOTE}}})
    for name in ("crash.txt", "vpcore.log", "launcher.log", "update.log", "install.log"):
        (root / name).write_text(NOTE, encoding="utf-8")
    opened = []
    real_open = builtins.open

    def track(path, *args, **kwargs):
        opened.append(os.path.basename(path))
        return real_open(path, *args, **kwargs)

    monkeypatch.setattr(builtins, "open", track)
    result = report.render(root, system, version="0.60.3+1291f79", build="2.0.101989", checks={
        NOTE: True, "Runtime found": False, "Discord found": True, "Launcher": NOTE})
    assert result.splitlines() == [
        "Cinder support report", f"System: {system} (x86_64)", "Cinder: 0.60.3+1291f79",
        "Discord: 2.0.101989", "Discord found: pass", "Runtime found: fail", "Launcher: unknown",
        "Last runtime build: 2.0.101989", "Runtime hook: 1 passed, 1 failed", "Update: failed",
        "Last install: rolled-back", "Plugins configured enabled: Translate",
        "Plugins configured disabled: NoTrack"]
    assert set(opened) == {"health.json", "settings.json", "update.json"}
    assert capsys.readouterr() == ("", "")


@pytest.mark.parametrize("value", [*PRIVATE, NOTE, "0.60.3+PrivatePerson42", "0.60.3\nsecret", "0.60.3\n",
                                   "123456789012345678", "１２.０.３", {}, [NOTE], 123, False, None])
def test_untrusted_fields_cannot_supply_text(tmp_path, monkeypatch, value):
    monkeypatch.setattr(report.platform, "machine", lambda: "PrivatePerson42")
    put(tmp_path, "health.json", {"build": value, "entries": [None, {"ok": value}]})
    put(tmp_path, "settings.json", {"plugins": {"Translate": value}})
    put(tmp_path, "update.json", {"state": value, "last": {"result": value}})
    assert report.render(tmp_path, value, version=value, build=value, checks={}) == (
        "Cinder support report\nSystem: unknown (unknown)\nCinder: unknown\nDiscord: unknown\n"
        "Last runtime build: unknown")


def test_unavailable_records_are_optional(tmp_path, monkeypatch):
    monkeypatch.setattr(report.platform, "machine", lambda: "aarch64")
    baseline = report.render(tmp_path, "Linux", checks={})
    assert "Linux (arm64)" in baseline
    path = tmp_path / "settings.json"
    for body in (b"[]", b"null", b"{", b"\xff", b"[" * 2000, b'{"plugins":[]}',
                 b'{"plugins":{"Translate":{"enabled":true}}}' + b" " * report._LIMIT):
        path.write_bytes(body)
        assert report.render(tmp_path, "Linux", checks={}) == baseline
    path.unlink()
    path.mkdir()
    assert report.render(tmp_path, "Linux", checks={}) == baseline


def test_settings_link_is_not_read(tmp_path):
    put(tmp_path, "other", {"plugins": {"Translate": {"enabled": True}}})
    try:
        (tmp_path / "settings.json").symlink_to(tmp_path / "other")
    except OSError:
        pytest.skip("symlink creation unavailable")
    assert "Translate" not in report.render(tmp_path, "Linux", checks={})


def test_allowlisted_names_are_builtins():
    # Keep unknown/new plugins private until explicitly added. Never populate this list at runtime.
    names = set()
    for entry in (PATCHER.parent / "runtime" / "plugins").glob("*/index.*"):
        if entry.suffix in (".tsx", ".ts", ".js", ".jsx"):
            names.update(re.findall(r"""definePlugin\(\{\s*(?://[^\n]*\n\s*)*name:\s*["']([^"']+)["']""",
                                    entry.read_text(encoding="utf-8")))
    assert set(report._PLUGINS) <= names
    assert len(report._PLUGINS) == len(set(report._PLUGINS))


def test_channel_has_its_own_updates_and_shared_settings(tmp_path):
    other = tmp_path / "ptb"
    other.mkdir()
    put(tmp_path, "settings.json", {"plugins": {"Translate": {"enabled": True}}})
    put(other, "settings.json", {"plugins": {"NoTrack": {"enabled": True}}})
    put(other, "update.json", {"state": "failed", "error": NOTE})
    text = report.render(other, "Windows", checks={}, runtime_root=tmp_path)
    assert "Update: failed" in text and "Translate" in text and "NoTrack" not in text


def test_linux_release_number(tmp_path):
    text = report.render(tmp_path, "Linux", checks={}, build="2.0.20261217224052.105")
    assert "Discord: 2.0.20261217224052.105" in text
