"""Read-only macOS doctor tests. All app folders and state are temporary."""
import os
import plistlib
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import cinder_mac as cm  # noqa: E402
import support_report  # noqa: E402


@pytest.fixture
def home(tmp_path, monkeypatch):
    root = tmp_path / "private-user"
    root.mkdir()
    for key, rel in (("CINDER_HOME", "."), ("DEFAULT_OUT", "builds"), ("DEFAULT_SOURCE", "discord"),
                     ("DEFAULT_RUNTIME", "runtime"), ("LOG_PATH", "launcher.log"), ("PAUSED_PATH", "paused")):
        monkeypatch.setattr(cm, key, str(root / rel))
    monkeypatch.setattr(cm, "STOCK_HOSTS", ())
    monkeypatch.setattr(cm.takeover, "INSTALLED_APP", str(root / "Cinder.app"))
    monkeypatch.setenv("CINDER_TEST_VALUE", "private-env")

    def unexpected(*args, **kwargs):
        pytest.fail("doctor invoked a launcher or GUI action")

    for name in ("setup_logging", "launch", "wait_blocked", "ask", "check_update", "single_instance"):
        monkeypatch.setattr(cm, name, unexpected)
    for name in ("watch", "takeover_on", "takeover_off", "takeover_status"):
        monkeypatch.setattr(cm.takeover, name, unexpected)
    return root


def installed(home):
    for base in ("discord", "builds"):
        binary = home / base / "phoenix-2.0.101989" / cm.APP / cm.BINARY
        binary.parent.mkdir(parents=True)
        binary.touch()
    (home / "runtime").touch()
    info = home / "Cinder.app" / "Contents" / "Info.plist"
    info.parent.mkdir(parents=True)
    info.write_bytes(plistlib.dumps({"CFBundleShortVersionString": "0.60.3+3f115bb"}))
    return info


def test_share_read_only(home, capsys):
    installed(home)
    (home / "settings.json").write_text('{"plugins":{"private-plugin":{"enabled":true}}}')
    (home / "launcher.log").write_text("private-log")
    (home / "paused").write_text("2.0.101989\n")
    files = {f: f.read_bytes() for f in home.rglob("*") if f.is_file()}
    args = ["--doctor", "--share", "discord://private-invite", "--stock", "--redirect-watch",
            "--takeover", "on", "--build-only", "--", "--private-argument"]
    assert cm.main(args) == 0
    out, err = capsys.readouterr()
    assert "private" not in out and not err
    assert "System: macOS" in out and "Discord: 2.0.101989" in out and "Cinder: 0.60.3+3f115bb" in out
    assert "Launcher active: fail" in out and "Prepared copy present: pass" in out
    assert "Runtime found: pass" in out and "Discord found: pass" in out
    assert files == {f: f.read_bytes() for f in home.rglob("*") if f.is_file()}


def test_local_missing_and_forwarded_flags(home, capsys):
    assert cm.main(["--doctor", "--", "--share"]) == 0
    out, err = capsys.readouterr()
    assert str(home) in out and out.count("--doctor --share") == 1 and not err
    assert "Nothing is sent" in out
    assert cm.main(["--doctor", "--share"]) == 0
    out, err = capsys.readouterr()
    assert "Discord found: fail" in out and "Runtime found: fail" in out
    assert "Launcher active: unknown" in out and "Prepared copy present: unknown" in out
    assert not list(home.iterdir()) and "private" not in out and not err
    args = cm.parse_args(["--", "--doctor", "--share"])
    assert not args.doctor and not args.share and args.discord_args == ["--doctor", "--share"]


@pytest.mark.parametrize("args", [["--share"], ["--share", "--", "--doctor"],
                                   ["--share=private-flag"], ["--doctor", "--share=private-flag"],
                                   ["--doctor", "--share", "--keep", "private-number"],
                                   ["--doctor", "--share", "--help"]])
def test_bad_arguments_are_private(home, capsys, args):
    assert cm.main(args) == 2
    assert capsys.readouterr() == ("Usage: cinder --doctor [--share]\n", "")


def test_damaged_and_blocked_data(home, capsys, monkeypatch):
    info = installed(home)
    info.write_bytes(plistlib.dumps({"CFBundleShortVersionString": "private-version"}))
    (home / "paused").write_bytes(b"private-state\xff")
    (home / "health.json").write_text("private-invalid")
    assert cm.main(["--share", "--doctor"]) == 0
    out, err = capsys.readouterr()
    assert "private" not in out and "Cinder: unknown" in out and "Launcher active: unknown" in out and not err

    def blocked(*args):
        raise cm.Blocked("private-path")

    monkeypatch.setattr(cm, "find_source", blocked)
    assert cm.main(["--share", "--doctor"]) == 0
    out, err = capsys.readouterr()
    assert "private" not in out and "Discord found: unknown" in out and not err

    def broken(*args, **kwargs):
        raise ValueError("private-error")

    monkeypatch.setattr(support_report, "render", broken)
    assert cm.main(["--share", "--doctor"]) == 1
    assert capsys.readouterr() == ("Cinder could not prepare a diagnostic report.\n", "")


def test_windowed_output(home, monkeypatch, capfd):
    installed(home)
    with monkeypatch.context() as patch:
        patch.setattr(sys, "stdout", None)
        assert cm.main(["--doctor", "--share"]) == 0
    out, err = capfd.readouterr()
    assert "Launcher active: pass" in out and "private" not in out and not err
