"""`cinder --status` on what the last start said about the plugins (health.json, runtime/core/health.h). Made-up reports."""
import contextlib
import io
import json
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import linux  # noqa: E402
import linux_features  # noqa: E402

KEYS = "Does nothing on Linux yet. Missing: keyboard shortcuts"
HEALTH = {
    "build": "linux-0123456789ab", "off": 0,
    "entries": [{"kind": "hook", "name": "gateway_on_message", "ok": True}],
    "features": {"keys": {"state": "no", "why": "nothing for it on this platform yet"}, "toast": {"state": "yes"},
                 "text.dmRow": {"state": "missing", "why": "not found: dm_row_build"}},
    "plugins": [
        {"name": "QuickReply", "on": True, "off": KEYS + linux_features.LATER},
        {"name": "PinDMs", "on": False, "off": "Does nothing on Linux yet: Cinder can't change this part of Discord"},
        {"name": "oneko", "on": False, "off": "x"},
        {"name": "ServerInfo", "on": True, "lacks": "Not available on Linux yet: pictures\nNot available on Linux yet: the bar\n"
                                                    "Doesn't work with this version of Discord: what it changes inside Discord"},
        {"name": "CallTimer", "on": False, "lacks": "Not available on Linux yet: x"}]}


def printed(tmp_path, health, log=""):
    if health is not None:
        (tmp_path / "health.json").write_text(json.dumps(health), encoding="utf-8")
    (tmp_path / "cindercore.log").write_text("12:00:00.000 vpcore loaded: pid=1\n" + log, encoding="utf-8")
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        linux.print_health(str(tmp_path))
    return out.getvalue()


LOG = "12:00:00.001 PinDMs: off (not found on this build)\n"


def test_the_plugins_that_are_on_come_first_with_the_reason(tmp_path):
    out = printed(tmp_path, HEALTH, LOG)
    assert [line.strip() for line in out.splitlines()[1:]] == [
        "plugins    Switched on, but they can't do anything here. They start by themselves once Cinder can do it:",
        "QuickReply: " + KEYS,
        "Switched on, and working in part:",
        "ServerInfo: Not available on Linux yet: pictures; the bar; Doesn't work with this version of Discord: what it changes inside Discord",
        "Not switched on, and can't do anything here (2): oneko, PinDMs",
        "Not switched on, and would work in part (1): CallTimer",
        "Parts that Cinder has for this system, but not for this version of Discord:",
        "text.dmRow: not found: dm_row_build"]


def test_everything_works(tmp_path):
    out = printed(tmp_path, {**HEALTH, "features": {"toast": {"state": "yes"}}, "plugins": []}, LOG)
    assert out.splitlines()[1:] == ["  plugins    every plugin has all it needs"]


def test_after_a_start_with_plugins_off_there_is_no_list(tmp_path):
    out = printed(tmp_path, {**HEALTH, "safe": True}, LOG)
    assert out.splitlines()[1:] == [f"  plugins    {linux_features.SAFE}"]
    assert "last start with Cinder " in out


@pytest.mark.parametrize("plugins", [None, {}, "x", 1])
def test_a_runtime_that_does_not_say_it_the_log_as_before(tmp_path, plugins):
    health = {k: v for k, v in HEALTH.items() if k not in ("plugins", "features")}
    if plugins is not None:
        health["plugins"] = plugins
    out = printed(tmp_path, health, LOG)
    assert "1 parts off at the last start (cindercore.log):" in out and "PinDMs: off (not found on this build)" in out


def test_no_report_yet(tmp_path):
    out = printed(tmp_path, None, LOG)
    assert "no report yet" in out and "PinDMs: off" in out


def test_entries_of_a_wrong_shape_are_left_out():
    bad = [None, 1, {}, {"name": "A"}, {"name": 1, "off": "x"}, {"name": "B", "off": 1}, {"name": "C", "on": "yes", "off": "x"}]
    assert linux_features.status_lines({"plugins": bad, "features": {"a": None, "b": {"state": "missing"}, "c": {"state": 1}}}) == [
        "Not switched on, and can't do anything here (1): C",
        "Parts that Cinder has for this system, but not for this version of Discord:", "  b: "]
    assert linux_features.status_lines(None) is None and linux_features.status_lines([]) is None


def test_the_map_for_the_runtime_names_what_was_looked_for(tmp_path):
    import cinder_symbols
    phoenix = tmp_path / "discord-phoenix"
    phoenix.write_bytes(b"\x7fELF no release number")
    names = cinder_symbols.declared("l")
    m = {"version": "linux-0123456789ab", "symbols": {names[0]: {"rva": 1, "head": "55"}}, "fields": {}}
    made = linux.for_runtime(m, str(phoenix))
    assert made["not_found"] == sorted(set(names) - {names[0]}) and {k: made[k] for k in m} == m and "not_found" not in m
    assert "release" not in made and "release" not in linux.for_runtime(m, str(tmp_path / "gone"))


def test_discords_release_number_goes_beside_the_name_of_the_map(tmp_path):
    phoenix = tmp_path / "discord-phoenix"
    phoenix.write_bytes(b"\x7fELF..discord-desktop-phoenix@2.0.20261217224052.105\0..")
    made = linux.for_runtime({"version": "linux-0123456789ab", "symbols": {}, "fields": {}}, str(phoenix))
    assert (made["version"], made["release"]) == ("linux-0123456789ab", "2.0.20261217224052.105")
    assert "last start" in printed(tmp_path, HEALTH) and " on linux-0123456789ab: " in printed(tmp_path, HEALTH)
    assert " on 2.0.20261217224052.105: " in printed(tmp_path, {**HEALTH, "release": made["release"]})
