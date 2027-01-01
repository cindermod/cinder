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
    for name in ("crash.txt", "cindercore.log", "vpcore.log", "launcher.log", "update.log", "install.log"):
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
        "Last install: rolled-back"]
    assert set(opened) == {"health.json", "update.json"}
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


def test_facts_are_only_fixed_words(tmp_path):
    """The caller's word counts for nothing: render has its own list, for each line."""
    plain = report.render(tmp_path, "Linux", checks={"Scanner": True})
    assert report.render(tmp_path, "Linux", checks={"Scanner": True}, facts={NOTE: "yes", "Session": None}) == plain
    for value in (*PRIVATE, NOTE, "yes\n", "yes\n" + NOTE, "x11 " + NOTE, "２.４２", "", True, 7, [NOTE], {NOTE: "yes"}):
        text = report.render(tmp_path, "Linux", checks={"Scanner": True}, facts=dict.fromkeys(report.LINUX_FACTS, value))
        extra = [line for line in text.splitlines() if line not in plain.splitlines()]
        assert extra == [f"{name}: unknown" for name in report.LINUX_FACTS], value
    good = {"Starts with Cinder": "no (crashes)", "Crashes in a row": "3",
            "Last crash": "SIGSEGV in Discord, Cinder in the calls before it, main thread, the start before", "Symbols": "own scan, cached", "This Discord ends": "in 9 days",
            "Session": "wayland", "glibc": "2.42", "Distribution": "Pop!_OS", "Desktop": "KDE Plasma"}
    assert list(good) == list(report.LINUX_FACTS)
    text = report.render(tmp_path, "Linux", checks={"Scanner": True}, facts=good)
    assert text.splitlines()[4:] == [f"{name}: {value}" for name, value in good.items()] + ["Scanner: pass"]


def test_unavailable_records_are_optional(tmp_path, monkeypatch):
    monkeypatch.setattr(report.platform, "machine", lambda: "aarch64")
    baseline = report.render(tmp_path, "Linux", checks={})
    assert "Linux (arm64)" in baseline
    path = tmp_path / "health.json"
    for body in (b"[]", b"null", b"{", b"\xff", b"[" * 2000, b'{"entries":null}',
                 b'{"entries":[]}' + b" " * report._LIMIT):
        path.write_bytes(body)
        assert report.render(tmp_path, "Linux", checks={}) == baseline
    path.unlink()
    path.mkdir()
    assert report.render(tmp_path, "Linux", checks={}) == baseline


def test_health_link_is_not_read(tmp_path):
    put(tmp_path, "other", {"entries": [{"kind": "hook", "ok": False}]})
    try:
        (tmp_path / "health.json").symlink_to(tmp_path / "other")
    except OSError:
        pytest.skip("symlink creation unavailable")
    assert "Runtime hook" not in report.render(tmp_path, "Linux", checks={})


@pytest.mark.parametrize("error,expected", [
    ("could not read the release manifest: <urlopen error [Errno 101] Network is unreachable>", "Update check: failed (offline)"),
    ("Cinder could not check for updates.\n<urlopen error [Errno 101] Network is unreachable>", "Update check: failed (offline)"),
    ("Cinder could not check for updates.\n" + report.net.UNTRUSTED, "Update check: failed (certificate not trusted)"),
    ("download failed: " + report.net.UNTRUSTED, "Update download: failed (certificate not trusted)"),
    ("Cinder could not check for updates.\n" + NOTE, "Update check: failed"),
    ("download failed: offline", "Update download: failed (offline)"),
    ("offline", "Update: failed (offline)"),
    ("could not read the release manifest: HTTP Error 404: " + NOTE, "Update check: failed (HTTP 404)"),
    ("download failed: HTTP 503 " + NOTE, "Update download: failed (HTTP 503)"),
    ("HTTP Error 429: " + NOTE, "Update: failed (HTTP 429)"),
    ("HTTP Error 40123: " + NOTE, "Update: failed"),
    ("HTTP ２００", "Update: failed"),
    ("download failed: " + NOTE, "Update download: failed"),
    ("could not read the release manifest: timed out", "Update check: failed"),
    ("https://private.invalid/offline/HTTP 503", "Update: failed"),
    ({"message": NOTE}, "Update: failed"),
])
def test_failure_reason_uses_only_fixed_categories(tmp_path, error, expected):
    baseline = report.render(tmp_path, "Windows", checks={})
    put(tmp_path, "update.json", {"state": "failed", "error": error, "url": NOTE})
    assert report.render(tmp_path, "Windows", checks={}) == baseline + "\n" + expected


def test_unverified_offsets_are_separate_from_failures(tmp_path):
    put(tmp_path, "health.json", {"entries": [
        {"kind": "offsets", "name": NOTE, "ok": False, "why": "struct offsets checked on 2.0.101989 only"},
        {"kind": "offsets", "ok": False, "why": NOTE},
        {"kind": "hook", "ok": False, "why": NOTE}]})
    text = report.render(tmp_path, "Linux", checks={})
    assert "Runtime offsets: 0 passed, 1 failed, 1 unverified" in text
    assert "Runtime hook: 0 passed, 1 failed" in text and NOTE not in text


def test_unverified_offsets_alone_are_not_a_failure(tmp_path):
    put(tmp_path, "health.json", {"entries": [
        {"kind": "offsets", "ok": False, "why": "struct offsets checked on 2.0.101989 only"}]})
    text = report.render(tmp_path, "Windows", checks={})
    assert "Runtime offsets: 1 unverified" in text and "failed" not in text


def test_parts_by_known_names_and_plugins_only_as_numbers(tmp_path):
    put(tmp_path, "health.json", {
        "features": {"toast": {"state": "yes"}, "keys": {"state": "no", "why": NOTE}, "text.dmRow": {"state": "missing", "why": NOTE},
                     "hook.PrivatePerson42": {"state": "missing"}, NOTE: {"state": "no"}, "modal": {"state": NOTE}, "notice": NOTE},
        "plugins": [{"name": "PrivatePerson42", "on": True, "off": NOTE}, {"name": "Translate", "on": False, "off": NOTE},
                    {"name": NOTE, "on": True, "lacks": NOTE}, {"name": "A", "off": ["x"]}, NOTE]})
    result = report.render(tmp_path, "Linux", checks={})
    assert result.splitlines()[4:] == [
        "Runtime parts working: 1", "Runtime parts not in this version of Discord: 2 (text.dmRow)",
        "Runtime parts not on this system yet: 2 (keys)", "Cinder's plugins here: 2 can do nothing, 1 work in part"]


def test_no_numbers_of_plugins_after_a_start_with_them_off(tmp_path):
    put(tmp_path, "health.json", {"safe": True, "plugins": [{"name": "Translate", "on": False, "off": NOTE}]})
    assert report.render(tmp_path, "Linux", checks={}).splitlines()[-1] == "Cinder's plugins here: not known, the last start with Cinder had plugins off"


@pytest.mark.parametrize("value", [None, [], NOTE, 1, {NOTE: NOTE}])
def test_parts_of_a_wrong_shape(tmp_path, value):
    put(tmp_path, "health.json", {"features": value, "plugins": value})
    assert "PrivatePerson42" not in report.render(tmp_path, "Linux", checks={})


@pytest.mark.parametrize("release, said", [("2.0.20261217224052.105", "2.0.20261217224052.105"), (NOTE, "unknown"), (None, "unknown")])
def test_linux_has_discords_release_number(tmp_path, release, said):
    put(tmp_path, "health.json", {"build": "linux-0123456789ab", "release": release, "entries": []})
    assert "Last runtime build: " + said in report.render(tmp_path, "Linux", checks={}).splitlines()


def test_the_names_of_the_parts_are_the_runtimes():
    text = (PATCHER.parent / "runtime" / "js" / "cinder.js").read_text(encoding="utf-8")
    table = text[text.index("const FEATURES"):]
    names = re.findall(r'^        \["([\w.]+)", ', table[:table.index("\n    ]")], re.MULTILINE)
    assert tuple(names) == report._FEATURES


def test_channel_has_its_own_updates_and_shared_health(tmp_path):
    other = tmp_path / "ptb"
    other.mkdir()
    put(tmp_path, "settings.json", {"plugins": {"Translate": {"enabled": True}}})
    put(other, "settings.json", {"plugins": {"NoTrack": {"enabled": True}}})
    put(tmp_path, "health.json", {"build": "2.0.9", "entries": []})
    put(other, "update.json", {"state": "failed", "error": NOTE})
    text = report.render(other, "Windows", checks={}, runtime_root=tmp_path)
    assert "Update: failed" in text and "Last runtime build: 2.0.9" in text
    assert "Translate" not in text and "NoTrack" not in text


def test_linux_release_number(tmp_path):
    text = report.render(tmp_path, "Linux", checks={}, build="2.0.20261217224052.105")
    assert "Discord: 2.0.20261217224052.105" in text
