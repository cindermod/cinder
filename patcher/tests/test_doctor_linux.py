"""Linux's share path must finish before launching anything or printing ordinary diagnostics."""
import builtins
import json
import os
from pathlib import Path
import sys

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import linux  # noqa: E402
import support_report  # noqa: E402


@pytest.fixture
def home(tmp_path, monkeypatch):
    root = tmp_path / "private-home"
    root.mkdir(mode=0o700)
    user = tmp_path / "private-user"   # (the home folder itself is refused as a data folder)
    user.mkdir(mode=0o700)
    monkeypatch.setenv("CINDER_DATA_DIR", str(root))
    monkeypatch.setenv("HOME", str(user))
    monkeypatch.setenv("WAYLAND_DISPLAY", "private-display")
    monkeypatch.setenv("XDG_DATA_DIRS", str(tmp_path / "private-share"))
    monkeypatch.setattr(linux, "scanner_runnable", lambda: False)
    monkeypatch.setattr(linux.shutil, "which",
                        lambda p, path=None: "/private/bin/" + p if p in ("wl-copy", "kdialog", "xdg-open") else None)
    return root


def invoke(monkeypatch, capsys, *args):
    monkeypatch.setattr(sys, "argv", ["private/launcher", *args])
    code = linux.main()
    out, err = capsys.readouterr()
    assert "private" not in out + err
    return code, out, err


def forbid(*args, **kwargs):
    pytest.fail("share ran an external command or an ordinary launcher action")


def no_actions(monkeypatch):
    for name in ("update", "install", "uninstall", "choose_phoenix", "doctor", "status",
                 "prepare", "print_health", "phoenix_expired", "phoenix_sha256",
                 "phoenix_release", "runtime_load_problem", "discord_running"):
        monkeypatch.setattr(linux, name, forbid)
    monkeypatch.setattr(linux.subprocess, "Popen", forbid)
    for name in ("execve", "execvp", "execvpe"):
        monkeypatch.setattr(os, name, forbid)


def test_reports_are_identical_and_read_only(home, monkeypatch, capsys):
    for name in ("launcher", "phoenix", "runtime"):
        (home / name).write_text("private file content")
    conf = {name: str(home / name) for name in ("launcher", "phoenix", "runtime")}
    conf["version"] = "0.60.3+1291f79"
    (home / "linux.json").write_text(json.dumps(conf))
    (home / "install.conf").write_text("discord_build=private\ndiscord_build=2.0.101989\n")
    (home / "health.json").write_text(json.dumps({"entries": [
        {"kind": "hook", "name": "private name", "ok": False, "why": "private failure"}]}))
    for name in ("cindercore.log", "vpcore.log", "launcher.log", "symbols-cache.json"):
        (home / name).write_text("private log")
    before = {p: p.read_bytes() for p in home.iterdir()}
    real_open = builtins.open

    def records_only(path, *args, **kwargs):
        if Path(path).parent == home:
            assert Path(path).name in {"linux.json", "install.conf", "health.json", "update.json"}
        return real_open(path, *args, **kwargs)

    monkeypatch.setattr(builtins, "open", records_only)
    no_actions(monkeypatch)
    code, text, err = invoke(monkeypatch, capsys, "--doctor", "--share", "--", "private argument")
    assert code == 0 and err == ""
    assert invoke(monkeypatch, capsys, "--status", "--share") == (0, text, "")
    assert invoke(monkeypatch, capsys, "--share", "--doctor") == (0, text, "")
    assert "System: Linux" in text
    assert {"Cinder: 0.60.3+1291f79", "Discord: 2.0.101989", "Launcher: pass", "Discord found: pass",
            "Runtime found: pass", "Scanner: fail", "Notifications: fail",
            "Dialogs: pass", "Open links: pass"} <= set(text.splitlines())
    assert "Clipboard" not in text   # copying needs no program: it is Phoenix's own
    assert {p: p.read_bytes() for p in home.iterdir()} == before


@pytest.mark.parametrize("data", [b"", b"\xff", b"[]", b"{bad private json",
                                  b'{"version":"private","launcher":12,"runtime":true,"phoenix":["private"]}'])
def test_bad_records_are_private(home, monkeypatch, capsys, data):
    (home / "linux.json").write_bytes(data)
    (home / "install.conf").write_text("discord_build=2.0.101989 private\n")
    no_actions(monkeypatch)
    code, text, err = invoke(monkeypatch, capsys, "--status", "--share")
    assert code == 0 and err == ""
    assert {"Discord: unknown", "Cinder: unknown", "Discord found: fail",
            "Runtime found: fail", "Launcher: fail"} <= set(text.splitlines())


def test_only_regular_bounded_installer_records(home, monkeypatch, capsys):
    no_actions(monkeypatch)
    record = home / "install.conf"
    record.write_text("version=0.60.3+1291f79\ndiscord_build=2.0.20261217224052.105\n")
    code, text, err = invoke(monkeypatch, capsys, "--doctor", "--share")
    assert code == 0 and not err
    assert "Discord: 2.0.20261217224052.105" in text and "Cinder: 0.60.3+1291f79" in text
    record.write_text("discord_build=2.0.101989\n" + "x" * 65536)
    assert "Discord: unknown" in invoke(monkeypatch, capsys, "--doctor", "--share")[1]
    record.unlink()
    record.mkdir()
    assert "Discord: unknown" in invoke(monkeypatch, capsys, "--doctor", "--share")[1]


@pytest.mark.skipif(os.name == "nt", reason="XDG_DATA_DIRS is split at every colon, and a path on Windows has one")
def test_dialogs_of_the_desktop_portal(home, tmp_path, monkeypatch, capsys):
    """With a portal that has file dialogs no program is missing; one without them doesn't count."""
    no_actions(monkeypatch)
    monkeypatch.setattr(linux.shutil, "which", lambda p: None)
    portals = tmp_path / "private-share" / "xdg-desktop-portal" / "portals"
    portals.mkdir(parents=True)
    (portals / "wlr.portal").write_text("[portal]\nInterfaces=org.freedesktop.impl.portal.Screenshot;\n")
    assert "Dialogs: fail" in invoke(monkeypatch, capsys, "--doctor", "--share")[1]
    (portals / "gtk.portal").write_text("[portal]\nInterfaces=org.freedesktop.impl.portal.FileChooser;\n")
    assert "Dialogs: pass" in invoke(monkeypatch, capsys, "--doctor", "--share")[1]


def test_checkout_ignores_stale_installer_record(home, monkeypatch, capsys):
    (home / "linux.json").write_text('{"source":"/private/src","version":"0.60.3+1291f79 (dev)"}')
    (home / "install.conf").write_text("discord_build=2.0.101989\n")
    code, text, err = invoke(monkeypatch, capsys, "--doctor", "--share")
    assert code == 0 and not err
    assert {"Cinder: 0.60.3+1291f79", "Discord: unknown", "Dialogs: pass"} <= set(text.splitlines())


@pytest.mark.skipif(os.name == "nt", reason="Linux folders and owners")
def test_the_version_is_of_the_discord_that_cinder_starts(home, monkeypatch, capsys):
    """Its folder says it; the installer's record can be about another one, or from before an update."""
    monkeypatch.setenv("XDG_CONFIG_HOME", str(home / "config"))
    own, discords, other = (home / d / "bin/discord-phoenix" for d in ("app", "config/discord/phoenix-2.0.102204", "other"))
    for program in (own, discords, other):
        program.parent.mkdir(parents=True)
        program.write_text("")
    marker, listed = home / "app/.cinder-phoenix", home / "app/.cinder-phoenix-files"
    marker.write_text("2.0.102204\npinned\n")
    listed.write_text("4294967295 0 ./bin/discord-phoenix\ndir ./bin\n")
    no_actions(monkeypatch)

    def version(phoenix, record="", **conf):
        (home / "linux.json").write_text(json.dumps({"phoenix": str(phoenix), **conf}))
        (home / "install.conf").write_text(f"discord_build=2.0.101989\n{record}")
        code, text, err = invoke(monkeypatch, capsys, "--doctor", "--share")
        assert code == 0 and not err
        return next(line for line in text.splitlines() if line.startswith("Discord: "))[9:]

    before = f"phoenix={home}/config/discord/phoenix-2.0.101989/bin/discord-phoenix\n"
    assert version(own) == version(own, before) == version(own, source="/private/src") == "2.0.102204"
    assert version(discords, before) == "2.0.102204"
    assert version(other, f"phoenix={other}\n") == "2.0.101989"   # (the installer looked at that one)
    (home / "link").symlink_to(home / "other")
    assert version(other, f"phoenix={home}/link/bin/discord-phoenix\n") == "2.0.101989"   # (the same one)
    assert version(other, before) == "unknown"
    recorded = f"phoenix={own}\n"
    own.write_text("another Discord, put there by hand")
    assert version(own, recorded) == version(own, before) == "unknown"
    own.write_text("")
    assert version(own, recorded) == "2.0.102204"
    listed.unlink()
    assert version(own, recorded) == "unknown"
    listed.write_text("4294967295 0 ./bin/discord-phoenix\n")
    marker.write_text("private 2.0.102204\n")
    assert version(own, before) == "unknown"


@pytest.mark.parametrize("args", [("--share",), ("--share=private",), ("--update", "--share"),
                                  ("--update-now", "--share"), ("--updates", "--share"),
                                  ("--install", "--doctor", "--share"), ("--purge", "--share"),
                                  ("--share", "--status", "--phoenix", "/private/file"),
                                  ("--help", "--share"), ("--doctor", "--share", "--private")])
def test_bad_combinations_are_inert(home, monkeypatch, capsys, args):
    no_actions(monkeypatch)
    code, text, err = invoke(monkeypatch, capsys, *args)
    assert code == 2 and not text and "--doctor --share" in err
    assert not list(home.iterdir())


def test_share_never_prints_exception_text(home, monkeypatch, capsys):
    def broken(*args, **kwargs):
        raise OSError("private file cannot be read")

    monkeypatch.setattr(support_report, "render", broken)
    code, text, err = invoke(monkeypatch, capsys, "--doctor", "--share")
    assert code == 1 and not text and err and "Traceback" not in err


@pytest.mark.parametrize("action", ["status", "doctor"])
def test_normal_diagnostics_still_run(home, monkeypatch, capsys, action):
    import ctypes.util
    monkeypatch.setattr(ctypes.util, "find_library", lambda name: None)
    monkeypatch.setattr(linux, "scanner_binary", lambda: None)
    monkeypatch.setattr(linux, "install_hint", lambda missing: "")
    monkeypatch.setattr(sys, "argv", ["linux.py", "--" + action])
    assert linux.main() == (1 if action == "status" else 0)
    text, err = capsys.readouterr()
    assert not err and text.startswith("Cinder is not installed" if action == "status" else "Cinder doctor")
    assert text.count("--doctor --share") == 1
    assert "Nothing is sent" in text


def test_after_separator_args_belong_to_discord(home, monkeypatch):
    runtime = home / "runtime"
    runtime.touch()
    monkeypatch.setattr(sys, "argv", ["linux.py", "--runtime", str(runtime), "--", "--share", "--update"])
    monkeypatch.setattr(linux, "choose_phoenix", lambda *args: ("fake-app", "last install"))
    monkeypatch.setattr(linux, "prepare", lambda *args: str(runtime))
    monkeypatch.setattr(linux.linux_start, "preload_path", lambda so: so)   # (this test runs on Windows too, where every path has a colon)
    monkeypatch.setattr(linux, "update", forbid)
    monkeypatch.setattr(linux, "share_report", forbid)
    calls = []
    monkeypatch.setattr(os, "execve", lambda program, args, env: calls.append(args))
    linux.main()
    assert calls == [["fake-app", "--share", "--update"]]


def test_shell_routes_share_before_automatic_work():
    # The generated shell wrapper also has a fast path that never calls Python.
    route = linux.LAUNCHER.index("--share|--share=*")
    assert linux.LAUNCHER.index("--) break") < route < linux.LAUNCHER.index("--check-update")
    assert 'exec "$py" "$cli" "$@"' in linux.LAUNCHER[route:].splitlines()[0]


def test_health_reads_the_old_log_only_without_a_new_one(tmp_path, capsys):
    """An update leaves vpcore.log (the log's name before 1.0.0) where it is: it is read while there is no cindercore.log."""
    root = tmp_path / "data"
    root.mkdir()
    start = linux.buildinfo.LOG_FIRST + "12:00:01.000 vpcore loaded: pid=1\n"
    (root / "vpcore.log").write_text(start + "12:00:01.250 the old part: off on this build\n")
    linux.print_health(str(root))
    out = capsys.readouterr().out
    assert "the old part: off" in out and "(vpcore.log)" in out
    (root / "cindercore.log").write_text(start + "12:00:01.250 the new part: off on this build\n")
    linux.print_health(str(root))
    out = capsys.readouterr().out
    assert "the new part: off" in out and "the old part" not in out and "(cindercore.log)" in out
