"""Linux's share path must finish before launching anything or printing ordinary diagnostics."""
import builtins
import json
import os
from pathlib import Path
import sys
import time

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
            assert Path(path).name in {"linux.json", "install.conf", "health.json", "update.json", "launcher-state.json",
                                       "discord.json", "paused"}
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


@pytest.fixture
def ready(home, tmp_path, monkeypatch):
    """An install whose next start is with Cinder. (runtime is the folder here, so the library lies beside the data folder.)"""
    if os.name != "posix":
        pytest.skip("the launcher's stamp")
    no_actions(monkeypatch)
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "private-config"))
    for name in ("cinder", "discord-phoenix", "libcinder.so"):
        (tmp_path / name).write_text("private file content")
    conf = {"launcher": str(tmp_path / "cinder"), "phoenix": str(tmp_path / "discord-phoenix"), "runtime": str(tmp_path / "libcinder.so")}
    (home / "linux.json").write_text(json.dumps(conf))
    (home / "runtime").mkdir()
    (home / "runtime" / "libcinder.so").write_text("private")
    (home / "runtime" / "vp-symbols.json").write_text("private")
    key = linux.stamp(conf["phoenix"], conf["runtime"])
    (home / "runtime" / "stamp").write_text(key)
    return home, conf, key


def share(monkeypatch, capsys):
    """The report as {name: answer}."""
    code, text, err = invoke(monkeypatch, capsys, "--doctor", "--share")
    assert code == 0 and not err
    return dict(line.split(": ", 1) for line in text.splitlines()[1:])


def test_it_says_if_discord_starts_with_cinder_and_why_not(ready, monkeypatch, capsys):
    """Everything is there and every check passes, and Cinder can be off all the same."""
    home, conf, key = ready

    def said():
        capsys.readouterr()   # (what the helpers wrote into the log)
        report = share(monkeypatch, capsys)
        assert all(report[name] == "pass" for name in ("Launcher", "Discord found", "Runtime found"))
        return report["Starts with Cinder"], report["Crashes in a row"]
    assert said() == ("yes", "0")
    linux.save_state(str(home), {"crashes": {key: {"count": 1, "at": 5}, "an older one": {"count": 7}}})
    assert said() == ("yes", "1")
    # as the launcher's own helpers leave it behind
    root, tell = str(home), lambda *_: None
    assert linux.exited(root, key, 139, 3, tell) == linux.EXIT_SAFE and said() == ("yes", "2")
    assert linux.exited(root, key, 139, 3, tell, safe=True) == linux.EXIT_STOCK and said() == ("no (crashes)", "3")
    linux.save_state(root, {})
    os.remove(home / "runtime" / linux.STOCK)
    linux.scan_failed(root, key, "private reason")
    assert said() == ("yes", "0")
    linux.scan_failed(root, key, "private reason")
    assert said() == ("no (failed scan)", "0")
    (home / "paused").write_text(f"private build\n{key.split('|')[0]}\n")
    assert said()[0] == "no (paused for this Discord)"
    # all three were about another Discord or Cinder: the launcher passes over them
    (home / "paused").write_text("2.0.1\n1 2 3\n")
    linux.write_stock(root, "1 2 3|4 5 6", "Discord closed 3 times")
    assert said()[0] == "yes"
    (home / "runtime" / "stamp").write_text("1 2 3|4 5 6")
    assert said()[0] == "no (not ready for this Discord yet)"
    (home / "runtime" / "stamp.retry").write_text(key)   # (it scans once more, and starts with Cinder)
    assert said()[0] == "yes"
    os.remove(home / "runtime" / "libcinder.so")
    assert said()[0] == "no (not ready for this Discord yet)"
    home.chmod(0o755)
    assert said()[0] == "no (its data folder can't be used)"
    home.chmod(0o700)
    linux.save_state(root, {"crashes": {key: {"count": 2}}})
    os.remove(conf["runtime"])
    report = share(monkeypatch, capsys)
    assert (report["Starts with Cinder"], report["Crashes in a row"]) == ("no (files are missing)", "unknown")
    (home / "linux.json").write_text("{private")
    report = share(monkeypatch, capsys)
    assert (report["Starts with Cinder"], report["Crashes in a row"]) == ("unknown", "unknown")   # (never 0 for what it can't tell)


def test_the_last_crash_is_only_its_kind(ready, monkeypatch, capsys):
    """Whose code it was in and which signal, from the lines that runtime/platform/linux/crash_trace.cpp writes. Never the
    place, an address, or the name of another file."""
    source = (Path(__file__).resolve().parents[2] / "runtime/platform/linux/crash_trace.cpp").read_text(encoding="utf-8")
    for words in ('put(" crash? ")', 'put(" at ")', '" main thread" : " another thread"', 'put(" tid=")', '"  stack["', 'put("] ")', '" (Discord stopped itself)"'):
        assert words in source
    log, older = ready[0] / "cindercore.log", ready[0] / "cindercore.log.1"
    first = "Cinder's log. Ids are numbered in the order they come.\n"
    start = "10:00:00.000 start: Cinder 1.1.0 (1a2b3c4d), 2026-12-27\n"

    def said(text, before=None):
        log.write_text(first + text, encoding="utf-8")
        older.unlink(missing_ok=True)
        if before is not None:
            older.write_text(first + before, encoding="utf-8")
        return share(monkeypatch, capsys).get("Last crash")

    def crash(at, what="SIGSEGV", thread="main thread", more=""):
        return f"10:00:01.234 crash? {what} at {at} {thread} tid=4242\n10:00:01.234 crash?   reading: 0x18\n{more}"
    calls = "".join(f"10:00:01.234 crash?   stack[{i}] {m}\n" for i, m in enumerate(("discord-phoenix+0x1f00", "libcinder.so+0x99", "libc.so.6+0x1")))

    assert "Last crash" not in share(monkeypatch, capsys)   # (no log)
    assert said(start) == "none in the log"
    assert said(start + crash("discord-phoenix+0x1f85f0b")) == "SIGSEGV in Discord, main thread, the last start"
    assert said(start + crash("discord-phoenix+0x1f85f0b", more=calls) + start) == \
        "SIGSEGV in Discord, Cinder in the calls before it, main thread, the start before"
    assert said(start + crash("libcinder.so+0x10", "SIGABRT (Discord stopped itself)", "another thread", calls) + start * 3) == \
        "SIGABRT in Cinder, another thread, 3 starts ago"
    assert said(crash("libprivate-name.so.1+0x10", "SIGILL")) == "SIGILL in another file, main thread, the last start"
    for place in ("0x0", "code in no file", "not readable", "?"):
        assert said(crash(place, "SIGBUS")) == "SIGBUS in no known file, main thread, the last start"
    # Discord's own handler ends it with the signal once more, with Cinder's handler among the calls: not what happened
    again = crash("libc.so.6+0x134c4d", "SIGSEGV (Discord stopped itself)", more=calls)
    assert said(start + crash("discord-phoenix+0x1", "SIGSEGV (sent by another program)") + again) == "SIGSEGV in Discord, main thread, the last start"
    assert said(start + crash("discord-phoenix+0x1") + again * 2 + start) == "SIGSEGV in Discord, main thread, the start before"
    # ... also when Discord did stop itself, which is the same signal twice
    abort = crash("libc.so.6+0xa3d7d", "SIGABRT (Discord stopped itself)", "another thread")
    abort_again = crash("libc.so.6+0x134c4d", "SIGABRT (Discord stopped itself)", "another thread", calls)
    assert said(start + abort + abort_again + start) == "SIGABRT in another file, another thread, the start before"
    assert said(abort_again, start + abort) == "SIGABRT in another file, another thread, the last start"   # (the log was cut between them)
    assert said(start + crash("libcinder.so+0x1") + start + again) == \
        "SIGSEGV in another file, Cinder in the calls before it, main thread, the last start"
    # the newest one counts, also when it is in the older half of the log
    assert said(crash("libcinder.so+0x1") + start + crash("discord-phoenix+0x1")) == "SIGSEGV in Discord, main thread, the last start"
    assert said(start, start + crash("libcinder.so+0x1")) == "SIGSEGV in Cinder, main thread, the start before"
    # what only looks like one
    for line in ("10:00:01.234 [private] says crash? SIGSEGV at libcinder.so+0x1 main thread tid=1\n", "crash? SIGSEGV at x+0x1 main thread tid=1\n",
                 "10:00:01.234 crash? SIGPRIVATE at x+0x1 main thread tid=1\n", "10:00:01.234 crash? SIGSEGV at " + "x" * 200 + "+0x1 main thread tid=1\n"):
        assert said(line) == "none in the log"
    log.unlink()
    log.symlink_to(ready[1]["phoenix"])   # (nothing is read through a link)
    assert share(monkeypatch, capsys)["Last crash"] == "unknown"


def test_it_says_where_the_symbols_come_from(ready, monkeypatch, capsys):
    source = ready[0] / "runtime" / "patch-source.txt"
    assert "Symbols" not in share(monkeypatch, capsys)
    stale = {"not_looked_for": ["private"], "scan_failed": {"why": "private reason"}}
    for line, want in ((linux.map_line({}, True, "validated"), "signed map"), (linux.map_line({}, True, "saved earlier"), "signed map, cached"),
                       (linux.map_line(stale, True, "validated"), "signed map, older than this Cinder"),
                       (linux.map_line(stale, True, "saved earlier"), "signed map, cached, older than this Cinder"),
                       (f"{linux.FROM_SCAN} ({linux.NO_MAP})", "own scan"), (f"{linux.FROM_SCAN} ({linux.NO_MAP}; saved earlier)", "own scan, cached"),
                       ("private text", "unknown")):
        source.write_text(line + "\n")
        assert share(monkeypatch, capsys)["Symbols"] == want, line


def test_it_says_when_this_discord_ends_only_if_that_is_known(ready, monkeypatch, capsys):
    import linux_discord
    home, conf, _ = ready
    monkeypatch.setattr(linux_discord, "build_time", forbid)   # (it would read all of Discord)
    assert "This Discord ends" not in share(monkeypatch, capsys)
    record = {"stat": linux_discord._stat_key(conf["phoenix"])}
    now = int(time.time())
    for built, want in ((now - 5 * 86400, "in 9 days"), (now - 20 * 86400, "it has ended"), (0, None), ("private", None)):
        (home / "discord.json").write_text(json.dumps({"binary": {**record, "built": built}}))
        assert share(monkeypatch, capsys).get("This Discord ends") == want, built
    (home / "discord.json").write_text(json.dumps({"binary": {"stat": ["/private", 1, 2, 3], "built": now}}))   # another Discord's
    assert "This Discord ends" not in share(monkeypatch, capsys)
    own = home.parent / "discord" / "phoenix-2.0.1" / "bin" / "discord-phoenix"
    own.parent.mkdir(parents=True)
    own.write_text("private")
    (home / "linux.json").write_text(json.dumps({**conf, "phoenix": str(own)}))
    assert share(monkeypatch, capsys)["This Discord ends"] == "never"


HOSTILE = ["private", "private\nCinder: private", "GNOME\nprivate", "x11 private", "../private", "\udcff private", "$(private)", "ubuntu private"]


@pytest.mark.parametrize("value", HOSTILE)
def test_the_system_is_only_named_from_a_list(home, tmp_path, monkeypatch, capsys, value):
    import linux_report
    no_actions(monkeypatch)
    release = tmp_path / "os-release"
    monkeypatch.setattr(linux_report, "OS_RELEASE", (str(release),))
    monkeypatch.setattr(os, "confstr", lambda name: "glibc " + value, raising=False)
    for name in ("XDG_SESSION_TYPE", "XDG_CURRENT_DESKTOP", "DISPLAY", "HOSTNAME", "USER", "DESKTOP_SESSION"):
        monkeypatch.setenv(name, value)
    monkeypatch.delenv("WAYLAND_DISPLAY")
    release.write_bytes(f'NAME="{value}"\nPRETTY_NAME="{value}"\nID="{value}"\nHOME_URL="{value}"\n'.encode(errors="surrogateescape"))
    report = share(monkeypatch, capsys)
    assert (report["Session"], report["glibc"], report["Distribution"], report["Desktop"]) == ("x11", "unknown", "other", "other")
    assert report["Cinder"] == "unknown"
    release.unlink()
    monkeypatch.delenv("DISPLAY")
    report = share(monkeypatch, capsys)
    assert (report["Session"], report["Distribution"]) == ("other", "other")


def test_the_system_as_it_is_usually_written(home, tmp_path, monkeypatch, capsys):
    import linux_report
    no_actions(monkeypatch)
    release = tmp_path / "os-release"
    monkeypatch.setattr(linux_report, "OS_RELEASE", (str(tmp_path / "none"), str(release)))
    for session, wayland, version, line, names, want in (
            ("wayland", "wayland-0", "glibc 2.42", "ID=arch", "KDE", ("wayland", "2.42", "Arch Linux", "KDE Plasma")),
            ("x11", "", "glibc 2.35", 'ID="ubuntu"\nID_LIKE=debian', "ubuntu:GNOME", ("x11", "2.35", "Ubuntu", "GNOME")),
            ("tty", "wayland-1", "", "ID='opensuse-tumbleweed'", "Hyprland", ("wayland", "unknown", "openSUSE Tumbleweed", "Hyprland"))):
        monkeypatch.setenv("XDG_SESSION_TYPE", session)
        monkeypatch.setenv("WAYLAND_DISPLAY", wayland)
        monkeypatch.setenv("XDG_CURRENT_DESKTOP", names)
        monkeypatch.setattr(os, "confstr", lambda name, version=version: version, raising=False)
        release.write_text(f"NAME=x\n{line}\n")
        report = share(monkeypatch, capsys)
        assert tuple(report[name] for name in ("Session", "glibc", "Distribution", "Desktop")) == want


def test_one_answer_that_fails_leaves_the_others(home, monkeypatch, capsys):
    import linux_report

    def broken(*_):
        raise RuntimeError("private")
    monkeypatch.setattr(linux_report, "starts", broken)
    monkeypatch.setattr(linux_report, "glibc", broken)
    report = share(monkeypatch, capsys)
    assert report["Starts with Cinder"] == report["glibc"] == "unknown" and report["Session"] == "wayland"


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
