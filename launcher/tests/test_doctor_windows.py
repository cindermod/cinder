"""Read-only Windows diagnostics with fake files, including a windowed frozen launcher."""
import json
import os
import sys
from unittest import mock

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import cinder  # noqa: E402
import support_report  # noqa: E402

SECRET = "private-user-8675309"


@pytest.fixture
def local(tmp_path, monkeypatch):
    folder = tmp_path / SECRET
    # use_channel() changes these globals. Restore them along with the command mocks.
    for name in ("CHANNEL", "CINDER_HOME", "DEFAULT_OUT", "LOG_PATH", "PROGRESS_PATH", "DETAIL_PATH",
                 "CONFIG_PATH", "RECORD_PATH", "STATE_PATH", "DISCORD_SOURCE", "LNK_NAME"):
        monkeypatch.setattr(cinder, name, getattr(cinder, name))
    monkeypatch.setattr(cinder, "LOCAL", str(folder))
    monkeypatch.setattr(cinder.buildinfo, "DEFAULT_SOURCE", str(folder / "Discord"))
    monkeypatch.setattr(cinder.buildinfo, "DEFAULT_RUNTIME", str(folder / "runtime.dll"))
    monkeypatch.setattr(cinder.buildinfo, "FROZEN", False)
    monkeypatch.setattr(cinder.updater, "display_version", lambda paths: None)
    blocked = []
    for name in ("setup_logging", "watch", "apply_update", "installing_now", "launch", "install_shortcut",
                 "single_instance", "start_detached", "run_patcher", "update_state", "expand_brotli_cli", "message_box"):
        fn = mock.Mock(name=name, side_effect=AssertionError(name))
        blocked.append(fn)
        monkeypatch.setattr(cinder, name, fn)
    yield folder
    for fn in blocked:
        fn.assert_not_called()


def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def shared(capsys, *args):
    assert cinder.main(["--doctor", "--share", *args]) == 0
    out, err = capsys.readouterr()
    assert not err and SECRET not in out
    assert "System: Windows" in out and "--doctor" not in out
    return out


def test_shared_report_honours_channel_and_pin_without_starting_or_writing(local, capsys, monkeypatch):
    home = local / "Cinder" / "ptb"
    source = local / "custom"
    write(home / "app" / "version.txt", "0.60.3+1291f79")
    write(home / "launcher.json", json.dumps({"source": str(source), "pin": "phoenix-2.0.1",
                                             "paused": "2.0.1", "extra": SECRET}))
    write(home / "launcher.log", SECRET)
    write(home / "update.json", json.dumps({"state": "failed", "error": SECRET}))
    write(home.parent / "update.json", '{"state":"idle"}')
    write(home.parent / "settings.json", json.dumps({"plugins": {"ClearURLs": {"enabled": True}, SECRET: {"enabled": True}}}))
    write(home.parent / "health.json", '{"build":"2.0.7","entries":[]}')
    write(home / "settings.json", '{"plugins":{"ClearURLs":{"enabled":false}}}')
    write(local / "runtime.dll", "fake runtime")
    for v in ("2.0.1", "2.0.2"):
        write(source / ("phoenix-" + v) / "DiscordPTB.exe", "fake")
    monkeypatch.setattr(cinder, "check_build", lambda *a, **k: None)
    before = {p: p.read_bytes() for p in local.rglob("*") if p.is_file()}
    out = shared(capsys, "--channel", "ptb", "--watch", "--retry", "--apply-update", SECRET,
                 "--install-shortcut", "--", "--channel", "canary", SECRET)
    assert "Discord: 2.0.1" in out and "Cinder: 0.60.3+1291f79" in out
    assert "Launcher active: fail" in out and "Build ready: pass" in out
    assert "Runtime found: pass" in out and "Launcher config readable: pass" in out
    assert "Update: failed" in out and "Last runtime build: 2.0.7" in out
    assert "ClearURLs" not in out and "Plugins configured" not in out
    assert {p: p.read_bytes() for p in local.rglob("*") if p.is_file()} == before


def test_missing_install_and_local_hint(local, capsys):
    out = shared(capsys)
    assert "Discord found: fail" in out and "Launcher active: unknown" in out
    assert "Build ready: unknown" in out and "Launcher config readable: unknown" in out
    assert cinder.main(["--doctor"]) == 0
    out, err = capsys.readouterr()
    assert not err and str(local) in out and out.count("--doctor --share") == 1
    assert "Nothing is sent" in out
    assert not local.exists()


def test_damaged_records_and_private_paths(local, capsys):
    home = local / "Cinder"
    write(home / "app" / "version.txt", "1.2.3+" + SECRET)
    write(home / "launcher.json", '{"secret":"' + SECRET)
    write(local / "Discord" / "phoenix-2.0.9" / "Discord.exe", "fake")
    out = shared(capsys)
    assert "Cinder: unknown" in out and "Launcher config readable: fail" in out
    assert "Launcher active: unknown" in out
    write(home / "launcher.json", "{}")
    write(home / "builds" / "phoenix-2.0.9" / "build.json", json.dumps({"status": SECRET}))
    out = shared(capsys)
    assert "Build ready: fail" in out and "Launcher active: pass" in out


@pytest.mark.parametrize("args", [
    ["--share"], ["--doctor", "--share=" + SECRET], ["--share", "--", "--doctor"], ["--share", "--doctor", "--channel", SECRET],
    ["--doctor", "--share", "--help"], ["--doctor", "--share", "--keep", SECRET],
    ["--doctor", "--share", "--unknown", SECRET], ["--expand-brotli", SECRET, "--share"],
])
def test_bad_arguments_are_private_and_never_launch(local, capsys, args):
    assert cinder.main(args) == 2
    out, err = capsys.readouterr()
    assert not err and SECRET not in out and "Usage:" in out


def test_no_console_gets_only_the_requested_report(local, monkeypatch):
    dialog = mock.Mock()
    monkeypatch.setattr(sys, "stdout", None)
    monkeypatch.setattr(sys, "stderr", None)
    monkeypatch.setattr(cinder, "message_box", dialog)
    assert cinder.main(["--share"]) == 2
    dialog.assert_not_called()
    assert cinder.main(["--doctor", "--share", "--source", str(local)]) == 0
    dialog.assert_called_once()
    text, flags = dialog.call_args.args
    assert SECRET not in text and "System: Windows" in text and "Ctrl+C" in text
    assert flags == cinder.MB_OK | cinder.MB_ICONINFORMATION


def test_non_regular_config_is_not_opened(local, capsys, monkeypatch):
    cfg = local / "Cinder" / "launcher.json"
    cfg.mkdir(parents=True)
    original = open

    def checked(path, *args, **kwargs):
        assert str(path) != str(cfg)
        return original(path, *args, **kwargs)

    monkeypatch.setattr("builtins.open", checked)
    assert "Launcher config readable: fail" in shared(capsys)


def test_reporting_exception_does_not_leak(local, monkeypatch, capsys):
    monkeypatch.setattr(support_report, "render", mock.Mock(side_effect=RuntimeError(SECRET)))
    assert cinder.main(["--doctor", "--share", "--source", str(local)]) == 1
    out, err = capsys.readouterr()
    assert not err and SECRET not in out and "could not prepare" in out


def test_everything_after_separator_still_goes_to_discord(local, monkeypatch):
    launch = mock.Mock(side_effect=lambda a: setattr(a, "started", None) or 0)
    monkeypatch.setattr(cinder, "setup_logging", lambda: None)
    monkeypatch.setattr(cinder, "single_instance", mock.MagicMock())
    monkeypatch.setattr(cinder, "launch", launch)
    monkeypatch.setattr(cinder, "show_notes", lambda a: None)
    assert cinder.main(["--build-only", "--", "--doctor", "--share", SECRET]) == 0
    assert launch.call_args.args[0].discord_args == ["--doctor", "--share", SECRET]
