"""Cinder's icon, its window's menu entry, and who opens discord:// links on Linux (linux_desktop.py, and linux.py
around it), in a temp home with a stand-in for xdg-mime. install.sh's question about the links is here too.

Run with `python -m pytest patcher/tests/test_linux_desktop.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import contextlib
import io
import os
import re
import subprocess
import sys
import threading
import types

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import test_linux_install as t  # noqa: E402
sys.path.insert(0, os.path.join(os.path.dirname(t.PATCHER), "install", "tests"))
from make_fixtures import official_discord  # noqa: E402

linux, ld = t.linux, t.linux.linux_desktop
REPO = os.path.dirname(t.PATCHER)
pytestmark = pytest.mark.skipif(os.name != "posix" or sys.platform == "darwin", reason="about Linux, with its tools")
REAL_CALL = subprocess.call
DISCORD = "com.discord.libdiscord"
OTHER = "discord.desktop"
# As xdg-mime on a desktop it doesn't know: the first [Default Applications] line of mimeapps.list, else (as on
# most systems) the entry of another Discord in the system's own list.
XDG_MIME = """#!/bin/sh
list=${XDG_CONFIG_HOME:-$HOME/.config}/mimeapps.list
echo "$*" >>"$HOME/xdg-mime.log"
if [ "$1" = query ]; then
   got=$(awk -F= -v s="$3" '/^\\[/ { d = ($0 == "[Default Applications]") } d && $1 == s { split($2, a, ";"); print a[1]; exit }' "$list" 2>/dev/null)
   [ -n "$got" ] || got=$(cat "$HOME/system-default" 2>/dev/null)
   [ -z "$got" ] || echo "$got"
elif [ "$1" = default ]; then
   touch "$list"
   { awk -F= -v s="$3" -v n="$2" '
      /^\\[/ { d = ($0 == "[Default Applications]") } d && $1 == s { next } { print }
      $0 == "[Default Applications]" { print s "=" n; done = 1 }
      END { if (!done) print "[Default Applications]\\n" s "=" n }' "$list"; } >"$list.new" && mv "$list.new" "$list"
fi
"""


@pytest.fixture
def h(monkeypatch):
    with t.temp_home() as home:
        t.write(os.path.join(home.home, "bin", "xdg-mime"), XDG_MIME, 0o755)
        monkeypatch.setenv("PATH", os.path.join(home.home, "bin") + ":/usr/bin:/bin")
        monkeypatch.setenv("XDG_DATA_DIRS", os.path.join(home.home, "usr", "share"))

        def call(cmd, **k):
            if cmd[0] == "xdg-mime":
                return REAL_CALL(cmd, **k)
            home.calls.append(cmd)
            return 0
        setattr(subprocess, "call", call)   # (temp_home puts it back)
        yield home


def discords_package(h, monkeypatch):
    """Discord's own package with its menu entry, which opens the links until now. Its Phoenix."""
    monkeypatch.setattr(linux.linux_official, "PROGRAMS", os.path.join(h.home, "usr", "bin"))
    t.write(os.path.join(h.home, "usr", "share", "applications", OTHER),
            "[Desktop Entry]\nName=Discord\nStartupWMClass=discord\nExec=/usr/bin/discord\nIcon=discord\nMimeType=x-scheme-handler/discord;\n")
    t.write(os.path.join(h.home, "system-default"), OTHER)
    return max(official_discord(h.home).values())


def install(h, desktop_id, links=None, version="0.9.0+test", phoenix=None, bindir=None):
    bundle = os.path.join(h.home, "bundle")
    setattr(linux, "REPO", bundle)   # (temp_home puts it back)
    t.write(os.path.join(bundle, "VERSION"), version + "\n")
    t.write(os.path.join(bundle, linux.SCANNER), t.ELF, 0o755)
    t.write(os.path.join(h.home, "phoenix", "discord-packaging.json"), "{}")
    a = types.SimpleNamespace(runtime=t.write(os.path.join(h.home, "libcinder.so"), t.ELF), dev=False, bindir=bindir,
                              phoenix=phoenix or t.write(os.path.join(h.home, "phoenix", "bin", "discord-phoenix"), t.ELF, 0o755),
                              desktop_id=desktop_id, links=links)
    err = io.StringIO()
    with contextlib.redirect_stderr(err):
        assert linux.install(a, h.root) == 0
    return err.getvalue()


def uninstall(h):
    with contextlib.redirect_stderr(io.StringIO()):
        assert linux.uninstall(h.root, purge=True, force=True) == 0


def apps(h):
    d = linux.apps_dir()
    return sorted(n for n in os.listdir(d) if n.endswith(".desktop")) if os.path.isdir(d) else []


def entry(name):
    with open(os.path.join(linux.apps_dir(), name)) as f:
        return f.read()


def mimeapps(h, text=None):
    path = os.path.join(h.home, ".config", "mimeapps.list")
    if text is not None:
        t.write(path, text)
    return open(path, newline="").read() if os.path.exists(path) else ""


def launcher(h):
    with open(os.path.join(h.home, ".local", "bin", "cinder")) as f:
        return f.read()


# ------------------------------------------------------------------ the icon

def test_the_icon_is_the_one_of_cinder_setup():
    with open(os.path.join(REPO, "install", "linux-pkg", ld.NAME + ".svg"), encoding="utf-8") as f:
        assert f.read() == ld.ICON
    assert ld.MARK in ld.ICON


@pytest.mark.parametrize("desktop_id", ["none", DISCORD])
def test_the_icon_comes_and_goes(h, desktop_id):
    path = os.path.join(h.home, ".local/share/icons/hicolor/scalable/apps/dev.inimi.Cinder.svg")
    install(h, desktop_id)
    assert open(path).read() == ld.ICON and linux.load_conf(h.root)["icon"] == path
    assert not [c for c in h.calls if c[0] == "gtk-update-icon-cache"]   # (no cache: a first one is not made)
    install(h, desktop_id)
    uninstall(h)
    assert not os.path.exists(path)


def test_somebodys_own_icon_stays(h):
    path = t.write(ld.icon_path(), "<svg>mine</svg>")
    install(h, "none")
    assert linux.load_conf(h.root)["icon"] is None
    uninstall(h)
    assert open(path).read() == "<svg>mine</svg>"
    os.remove(path)
    target = t.write(os.path.join(h.home, "pictures", "ember.svg"), ld.ICON)
    os.symlink(target, path)
    install(h, "none")
    uninstall(h)
    assert os.path.islink(path) and os.path.exists(target)


def test_no_icon_is_no_reason_to_stop(h):
    t.write(os.path.join(h.home, ".local", "share", "icons"), "a file")
    said = install(h, "none")
    assert "could not write Cinder's icon" in said and linux.load_conf(h.root)["version"] == "0.9.0+test"
    uninstall(h)


def test_a_cache_that_is_there_is_renewed(h):
    t.write(os.path.join(ld.theme(), "icon-theme.cache"), "x")
    t.write(os.path.join(h.home, "bin", "gtk-update-icon-cache"), "#!/bin/sh\n", 0o755)
    install(h, "none")
    assert ["gtk-update-icon-cache", "-q", "-f", "-t", ld.theme()] in h.calls


@pytest.mark.parametrize("where", [None, "usr/share/icons/hicolor/256x256/apps/com.discord.libdiscord.png",
                                   ".local/share/icons/breeze/apps/48/com.discord.libdiscord.svg"])
def test_an_entry_in_discords_place_has_discords_icon_where_there_is_one(h, where):
    if where:
        t.write(os.path.join(h.home, where), "x")
    install(h, DISCORD)
    want = DISCORD if where else ld.NAME
    for name in (f"{DISCORD}.desktop", f"{DISCORD}.url-handler.desktop"):
        assert f"\nIcon={want}\n" in entry(name)
    assert f"\nStartupWMClass={DISCORD}\n" in entry(f"{DISCORD}.desktop")
    assert f"CINDER_DESKTOP_ID={DISCORD} CINDER_DESKTOP_ICON={want} " in launcher(h)


OLD_ENTRY = """[Desktop Entry]
Type=Application
Name=Cinder
Exec="/home/you/.local/bin/cinder" %U
Icon=com.discord.libdiscord
Categories=Network;InstantMessaging;
Terminal=false
X-Cinder=true
"""


def test_an_update_puts_the_first_releases_entry_right(h):
    path = t.write(os.path.join(linux.apps_dir(), ld.NAME + ".desktop"), OLD_ENTRY)
    install(h, "none")
    new = OLD_ENTRY.replace("Icon=com.discord.libdiscord\n", "Icon=dev.inimi.Cinder\nStartupWMClass=com.discord.libdiscord\n") + \
        ld.ACTIONS + ld.ACTION_GROUPS.format(launcher="/home/you/.local/bin/cinder")
    assert open(path).read() == new
    install(h, "none")
    assert open(path).read() == new
    mine = OLD_ENTRY.replace("X-Cinder=true\n", "")
    t.write(path, mine)
    install(h, "none")
    assert open(path).read() == mine


def test_the_runtime_writes_the_same_handler():
    """platform/linux/os.cpp restores the handler while Discord runs: byte for byte what linux.py wrote."""
    with open(os.path.join(REPO, "runtime", "platform", "linux", "os.cpp"), encoding="utf-8") as f:
        found = re.search(r"std::string want =\n(.*?);   // same bytes", f.read(), re.S)
    assert found
    cpp = found.group(1).replace("(g_desktop_icon.empty() ? g_desktop_id : g_desktop_icon)", "icon").replace("exec_path(launcher)", "start")
    out, i = "", 0
    for m in re.finditer(r'"((?:[^"\\]|\\.)*)"|\b(launcher|start|icon)\b', cpp):
        out += {"launcher": "/x/cinder", "start": "/x/cinder", "icon": "an.icon"}[m.group(2)] if m.group(2) else m.group(1).replace("\\n", "\n").replace('\\"', '"')
        i += 1
    assert i > 5 and out == linux.URL_HANDLER.format(launcher="/x/cinder", start="/x/cinder", icon="an.icon")


# ------------------------------------------------------------------ discord:// links

def test_a_path_is_quoted_only_where_it_has_to_be():
    """What the lists of plain characters here and in platform/linux/os.cpp hold is the same."""
    assert ld.exec_path("/home/you/.local/bin/cinder") == "/home/you/.local/bin/cinder"
    assert ld.exec_path("/home/you too/cinder") == '"/home/you too/cinder"'
    assert ld.exec_path("/home/you/\u00f6\u65e5/cinder") == "/home/you/\u00f6\u65e5/cinder"   # (as url_handler_test.cpp)
    with open(os.path.join(REPO, "runtime", "platform", "linux", "os.cpp"), encoding="utf-8") as f:
        plain = re.search(r'find_first_not_of\("([^"]+)"\)', f.read())
    assert plain and set(plain[1]) == {chr(c) for c in range(1, 128) if ld.exec_path(chr(c)) == chr(c)}


def test_next_to_another_discord_the_links_stay(h):
    t.write(os.path.join(h.home, "system-default"), OTHER)
    install(h, "none")
    assert apps(h) == [] and mimeapps(h) == ""
    assert "CINDER_DESKTOP_ID='' " in launcher(h)
    assert linux.relink(h.root, secs=0) == 0 and apps(h) == []
    assert ld.default_handler() == OTHER


def opened_at_login(h):
    """Discord without Cinder has made its entry for the login. Its text, and what is in it now."""
    path = os.path.join(h.home, ".config", "autostart", f"{DISCORD}.desktop")
    text = f"[Desktop Entry]\nType=Application\nExec={linux.load_conf(h.root)['phoenix']} --start-minimized\nName=Discord\n"
    t.write(path, text)

    def now():
        with open(path) as f:
            return f.read()
    return text, now


def test_an_uninstall_soon_after_a_start_without_cinder(h):
    """--relink runs for two minutes after such a start. What it puts back after the uninstall would stay for good."""
    install(h, DISCORD)
    os.remove(os.path.join(linux.apps_dir(), f"{DISCORD}.url-handler.desktop"))
    login, now = opened_at_login(h)
    naps = []

    def sleep(s):
        naps.append(s)
        if len(naps) == 1:
            assert f"{DISCORD}.url-handler.desktop" in apps(h) and "X-Cinder-Exec=" in now()
            uninstall(h)
    with contextlib.redirect_stderr(io.StringIO()):
        assert linux.relink(h.root, secs=10, sleep=sleep, clock=lambda: float(sum(naps))) == 0
    assert apps(h) == [] and now() == login and len(naps) == 1


def test_relink_waits_for_an_uninstall_that_is_at_it(h, monkeypatch):
    """The uninstall has deleted the entries, and the launcher and linux.json are still there."""
    install(h, DISCORD)
    login, now = opened_at_login(h)
    real, seen = linux.remove_desktop, []
    helper = threading.Thread(target=linux.relink, args=(h.root,), kwargs={"secs": 0}, daemon=True)

    def remove_desktop(*a, **k):
        left = real(*a, **k)
        helper.start()
        helper.join(1)
        seen.append((helper.is_alive(), apps(h), os.path.isfile(os.path.join(h.root, "linux.json")), "data=" in launcher(h)))
        return left
    monkeypatch.setattr(linux, "remove_desktop", remove_desktop)
    monkeypatch.setattr(sys, "argv", ["linux.py", "--uninstall", "--force"])
    with contextlib.redirect_stderr(io.StringIO()):
        assert linux.main() == 0
    helper.join(20)
    assert seen == [(True, [], True, True)] and not helper.is_alive()
    assert apps(h) == [] and now() == login


def test_links_for_an_install_next_to_another_discord(h):
    install(h, "none", links="on")
    assert apps(h) == [ld.HANDLER] and ld.default_handler() == ld.HANDLER
    text = entry(ld.HANDLER)
    assert "MimeType=x-scheme-handler/discord;" in text and f"Exec={h.home}/.local/bin/cinder %u\n" in text
    assert "Icon=dev.inimi.Cinder" in text and "NoDisplay=true" in text
    install(h, "none")   # (an update: the answer stays)
    assert apps(h) == [ld.HANDLER] and linux.load_conf(h.root)["links"] is True
    uninstall(h)
    assert apps(h) == [] and "discord" not in mimeapps(h)


LIST = """[Added Associations]\r
x-scheme-handler/discord=a.desktop;dev.inimi.Cinder.url-handler.desktop;b.desktop;\r
text/plain=mine.desktop;
# a remark; with x-scheme-handler/discord

[Default Applications]
text/html = firefox.desktop
x-scheme-handler/discord=dev.inimi.Cinder.url-handler.desktop
"""


def test_the_list_of_apps_keeps_its_other_bytes(h):
    mimeapps(h, LIST)
    os.chmod(os.path.join(h.home, ".config", "mimeapps.list"), 0o640)
    assert ld.drop(ld.HANDLER, linux.put_file) is True
    got = open(os.path.join(h.home, ".config", "mimeapps.list"), "rb").read().decode()
    assert got == LIST.replace("dev.inimi.Cinder.url-handler.desktop;b", "b", 1).replace("x-scheme-handler/discord=dev.inimi.Cinder.url-handler.desktop\n", "")
    assert os.stat(os.path.join(h.home, ".config", "mimeapps.list")).st_mode & 0o777 == 0o640
    before = os.stat(os.path.join(h.home, ".config", "mimeapps.list")).st_mtime_ns
    assert ld.drop(ld.HANDLER, linux.put_file) is False
    assert os.stat(os.path.join(h.home, ".config", "mimeapps.list")).st_mtime_ns == before


def test_a_linked_list_stays_a_link(h):
    real = t.write(os.path.join(h.home, "dots", "mimeapps.list"), f"[Default Applications]\n{ld.SCHEME}={ld.HANDLER};{OTHER};\n")
    os.makedirs(os.path.join(h.home, ".config"))
    os.symlink(real, os.path.join(h.home, ".config", "mimeapps.list"))
    assert ld.drop(ld.HANDLER, linux.put_file) is True
    assert os.path.islink(os.path.join(h.home, ".config", "mimeapps.list"))
    assert open(real).read() == f"[Default Applications]\n{ld.SCHEME}={OTHER};\n"


@pytest.mark.parametrize("desktop_id", ["none", DISCORD])
def test_who_had_the_links_gets_them_back(h, desktop_id):
    mimeapps(h, f"[Default Applications]\ntext/html=firefox.desktop\n{ld.SCHEME}={OTHER}\n")
    install(h, desktop_id, links="on")
    assert ld.default_handler() in apps(h) and linux.load_conf(h.root)["links_before"] == OTHER
    install(h, desktop_id)   # (Cinder's own is not noted as the one before)
    assert linux.load_conf(h.root)["links_before"] == OTHER
    uninstall(h)
    assert ld.default_handler() == OTHER and "Cinder" not in mimeapps(h) and "firefox.desktop" in mimeapps(h)


@pytest.mark.parametrize("again", ["install", "links on"])
@pytest.mark.parametrize("desktop_id", [DISCORD, "none"])
def test_who_had_the_links_gets_them_back_after_discord_wrote_its_own_handler(h, desktop_id, again):
    mimeapps(h, f"[Default Applications]\nx-scheme-handler/discord={OTHER}\n")
    install(h, desktop_id, links="on")
    t.write(os.path.join(linux.apps_dir(), f"{DISCORD}.url-handler.desktop"), "[Desktop Entry]\nName=Discord URL Handler\nExec=/opt/discord %u\n")
    ld.set_default(f"{DISCORD}.url-handler.desktop")   # as Discord does at every start
    if again == "install":
        install(h, desktop_id, links="on")
    else:
        assert linux.set_links(h.root, True) == 0
    assert linux.load_conf(h.root)["links_before"] == OTHER
    uninstall(h)
    assert ld.default_handler() == OTHER


def test_an_app_whose_program_is_in_quotes_gets_them_back(h):
    """xdg-mime 1.2.1 names another one then (here the system's)."""
    quoted = os.path.join(linux.apps_dir(), "vesktop.desktop")
    t.write(quoted, '[Desktop Entry]\nExec="/opt/my apps/vesktop" %u\n')
    t.write(os.path.join(h.home, "system-default"), OTHER)
    t.write(os.path.join(h.home, "bin", "xdg-mime"), XDG_MIME.replace("""   [ -n "$got" ] ||""", """   ! grep -q '^Exec="' "$HOME/.local/share/applications/$got" 2>/dev/null || got=
   [ -n "$got" ] ||"""), 0o755)
    was = mimeapps(h, f"[Default Applications]\n{ld.SCHEME}=vesktop.desktop\n")
    assert subprocess.run(["xdg-mime", "query", "default", ld.SCHEME], capture_output=True, text=True).stdout == OTHER + "\n"
    assert ld.default_handler() == "vesktop.desktop"
    install(h, "none")
    assert mimeapps(h) == was
    install(h, "none", links="on")
    assert linux.load_conf(h.root)["links_before"] == "vesktop.desktop"
    uninstall(h)
    assert ld.default_handler() == "vesktop.desktop"


def test_the_lists_are_read_as_a_desktop_reads_them(h, monkeypatch):
    for name in ("a.desktop", "b.desktop"):
        t.write(os.path.join(linux.apps_dir(), name), "[Desktop Entry]\nExec=/bin/true\n")
    t.write(os.path.join(h.home, "usr", "share", "applications", "kde", "c.desktop"), "[Desktop Entry]\nExec=/bin/true\n")
    monkeypatch.setenv("XDG_CURRENT_DESKTOP", "X-Own:GNOME")
    monkeypatch.setenv("XDG_CONFIG_DIRS", os.path.join(h.home, "etc"))
    assert ld.chosen() == ""
    t.write(os.path.join(h.home, "etc", "mimeapps.list"), f"[Default Applications]\n{ld.SCHEME}=kde-c.desktop\n")
    assert ld.chosen() == "kde-c.desktop"
    mimeapps(h, f"[Added Associations]\n{ld.SCHEME}=a.desktop\n[Default Applications]\n\n{ld.SCHEME}-ptb=a.desktop\n[Removed Associations]\n{ld.SCHEME}=a.desktop\n")
    assert ld.chosen() == "kde-c.desktop"
    mimeapps(h, f"[Default Applications]\ntext/html=x.desktop\n{ld.SCHEME} = gone.desktop;b.desktop;a.desktop;\n")
    assert ld.chosen() == "b.desktop"
    t.write(os.path.join(h.home, ".config", "gnome-mimeapps.list"), f"[Default Applications]\n{ld.SCHEME}=a.desktop\n")
    assert ld.chosen() == "a.desktop"


def test_a_later_choice_stays(h):
    mimeapps(h, f"[Default Applications]\n{ld.SCHEME}={OTHER}\n")
    install(h, "none", links="on")
    ld.set_default("vesktop.desktop")
    uninstall(h)
    assert ld.default_handler() == "vesktop.desktop"


def test_the_users_own_handler_comes_back(h):
    own = t.write(os.path.join(linux.apps_dir(), f"{DISCORD}.url-handler.desktop"), "[Desktop Entry]\nName=mine\n")
    mimeapps(h, f"[Default Applications]\n{ld.SCHEME}={DISCORD}.url-handler.desktop\n")
    install(h, DISCORD)
    uninstall(h)
    assert open(own).read() == "[Desktop Entry]\nName=mine\n" and ld.default_handler() == f"{DISCORD}.url-handler.desktop"


@pytest.mark.parametrize("desktop_id", ["none", DISCORD])
def test_a_handler_from_a_package_keeps_the_links(h, desktop_id):
    """A system-wide one can have the name Cinder uses in Discord's place: the user's choice of it stays."""
    t.write(os.path.join(h.home, "usr", "share", "applications", f"{DISCORD}.url-handler.desktop"), "[Desktop Entry]\nName=packaged\n")
    was = mimeapps(h, f"[Default Applications]\n{ld.SCHEME}={DISCORD}.url-handler.desktop\n")
    install(h, desktop_id)
    uninstall(h)
    assert mimeapps(h) == was


def links(h, on, capsys):
    capsys.readouterr()
    rc = linux.set_links(h.root, on)
    return rc, "".join(capsys.readouterr())


def test_cinder_links_on_and_off(h, capsys):
    mimeapps(h, f"[Default Applications]\n{ld.SCHEME}={OTHER}\n")
    install(h, "none")
    rc, said = links(h, True, capsys)
    assert rc == 0 and "open in Discord with Cinder now" in said and ld.default_handler() == ld.HANDLER
    rc, said = links(h, False, capsys)
    assert rc == 0 and f"They open with {OTHER}." in said and apps(h) == [] and ld.default_handler() == OTHER
    assert "links_before" not in linux.load_conf(h.root)


def test_an_answer_while_an_update_goes_in_is_kept(h, capsys):
    """In another terminal, while a start of Discord installs a release: that one saves linux.json as it read it before."""
    import threading
    import linux_update
    install(h, "none", links="on")
    updating = linux.load_conf(h.root) | {"version": "0.9.1"}
    paths = linux_update.U.Paths(h.root)
    linux_update.U.write_json(paths.state, {"state": "applying"})
    done = []
    with linux_update.U.file_lock(paths.lock):
        other = threading.Thread(target=lambda: done.append(linux.set_links(h.root, False)))
        other.start()
        other.join(1)
        assert not done
        linux.save_conf(h.root, updating)
        linux_update.U.write_json(paths.state, {"state": "idle"})
    other.join(60)
    conf = linux.load_conf(h.root)
    assert done == [0] and (conf["version"], conf["links"]) == ("0.9.1", False) and apps(h) == []


def test_links_off_that_was_cut_off_is_finished_by_the_next(h, capsys, monkeypatch):
    mimeapps(h, f"[Default Applications]\n{ld.SCHEME}={OTHER}\n")
    install(h, "none", links="on")
    with monkeypatch.context() as m:
        m.setattr(linux, "give_links_back", lambda *a: sys.exit("stopped"))
        with pytest.raises(SystemExit):
            linux.set_links(h.root, False)
    assert apps(h) == [] and ld.HANDLER in mimeapps(h)
    assert links(h, False, capsys)[0] == 0
    assert ld.default_handler() == OTHER and "links_before" not in linux.load_conf(h.root)


def test_links_off_in_discords_place(h, capsys):
    install(h, DISCORD)
    assert "MimeType=" in entry(f"{DISCORD}.desktop") and ld.default_handler() == f"{DISCORD}.url-handler.desktop"
    rc, said = links(h, False, capsys)
    assert rc == 0 and "nothing (no other app is set up for them)" in said
    assert apps(h) == [f"{DISCORD}.desktop"] and "MimeType=" not in entry(f"{DISCORD}.desktop")
    # the runtime then leaves Discord's own handler alone. The rest of the menu entry's work goes on (Discord's start at login).
    assert f"CINDER_DESKTOP_ID={DISCORD} " in launcher(h) and " CINDER_LINKS=off " in launcher(h)
    assert linux.relink(h.root, secs=0) == 0 and apps(h) == [f"{DISCORD}.desktop"]   # (that one only looks at the start at login)
    install(h, DISCORD)
    assert apps(h) == [f"{DISCORD}.desktop"]
    assert links(h, True, capsys)[0] == 0 and len(apps(h)) == 2 and " CINDER_LINKS=on " in launcher(h)


@pytest.mark.parametrize("chosen", [False, True])   # is it the default because it is the only one, or by the user's choice?
@pytest.mark.parametrize("given", [None, "on", "off"])
@pytest.mark.parametrize("desktop_id", ["none", DISCORD])
@pytest.mark.parametrize("package", [False, True])
def test_every_way_to_install(h, monkeypatch, package, desktop_id, given, chosen):
    """Discord's own package or a copy of its own, in Discord's place or next to it, and every answer about the links."""
    phoenix = discords_package(h, monkeypatch)
    phoenix = phoenix if package else None
    was = mimeapps(h, f"[Default Applications]\n{ld.SCHEME}={OTHER}\n") if chosen else ""
    replace = desktop_id == DISCORD
    on = replace if given is None else given == "on"
    menu = OTHER if package else f"{DISCORD}.desktop"
    handler = f"{DISCORD}.url-handler.desktop" if replace else ld.HANDLER
    # (the package's entry is covered by Cinder's: its links have one of their own)
    stays = "discord.url-handler.desktop" if package and replace else OTHER
    want = sorted([menu] * replace + ([handler] if on else [stays] if stays != OTHER else []))
    for links_now in (given, None):   # (the second: an update, which doesn't give the answer again)
        install(h, desktop_id, links=links_now, phoenix=phoenix)
        assert apps(h) == want
        assert ld.default_handler() == (handler if on else stays)
        if not on and not (package and replace):
            assert mimeapps(h) == was
        for name in want:
            text = entry(name)
            assert (f"\nMimeType={ld.SCHEME};\n" in text) == (on or name == stays), name
            assert (f"TryExec={h.home}/.local/bin/cinder\n" in text) == (name != stays), name
            assert f"\nIcon={'discord' if package and replace else ld.NAME}\n" in text, name
        if replace:
            text = entry(menu)
            assert f"\nStartupWMClass={'discord' if package else DISCORD}\n" in text
            assert "\nActions=cinder-safe;cinder-retry;\n" in text and 'cinder" --safe\n' in text and 'cinder" --retry\n' in text
            assert text.index("Actions=") < text.index(linux.MARK) < text.index("[Desktop Action")
        if stays in want:
            assert f"\nExec={h.home}/usr/bin/discord %u\n" in entry(stays)
        icon = "discord" if package and replace else ld.NAME
        assert f"CINDER_DESKTOP_ID={DISCORD if replace else chr(39) * 2} CINDER_DESKTOP_ICON={icon} " \
               f"CINDER_LINKS={'on' if on and replace else 'off'} " in launcher(h)
    uninstall(h)
    assert apps(h) == [] and ld.default_handler() == OTHER and "Cinder" not in mimeapps(h) and "url-handler" not in mimeapps(h)
    assert not os.path.exists(ld.icon_path())


def test_the_packages_links_come_and_go(h, monkeypatch, capsys):
    phoenix = discords_package(h, monkeypatch)
    install(h, DISCORD, phoenix=phoenix)
    for _ in range(2):
        rc, said = links(h, False, capsys)
        assert rc == 0 and "They open with discord.url-handler.desktop." in said, said
        assert apps(h) == [OTHER, "discord.url-handler.desktop"]
    for _ in range(2):
        assert links(h, True, capsys)[0] == 0
        assert apps(h) == [f"{DISCORD}.url-handler.desktop", OTHER] and "=discord.url-handler" not in mimeapps(h)
    assert linux.load_conf(h.root)["links_before"] == OTHER
    # to a place next to it: everything is the package's again
    install(h, "none", phoenix=phoenix)
    assert apps(h) == [] and ld.default_handler() == OTHER


def test_links_turned_off_while_discord_runs(h, monkeypatch, capsys):
    """The Discord that runs still has the old answer, so it puts Cinder's handler back once more."""
    install(h, DISCORD)
    name = f"{DISCORD}.url-handler.desktop"
    ours = entry(name)
    monkeypatch.setattr(linux, "proc_exes", lambda: {os.path.realpath(linux.load_conf(h.root)["phoenix"])})
    assert "quit it and start it again" in links(h, False, capsys)[1]
    t.write(os.path.join(linux.apps_dir(), name), ours)
    uninstall(h)
    assert apps(h) == []


def test_an_update_from_before_these_records(h, monkeypatch):
    """linux.json and the entries of a Cinder that knew neither the package's entry nor who has the links."""
    phoenix = discords_package(h, monkeypatch)
    old = {"desktop_id": DISCORD, "phoenix": phoenix, "python": "p", "cli": os.path.join(h.root, "app", "patcher", "linux.py"),
           "runtime": os.path.join(h.root, "app", "libcinder.so"), "version": "0.8.0", "launcher": os.path.join(h.home, ".local", "bin", "cinder")}
    linux.save_conf(h.root, old)
    for name, of in ((f"{DISCORD}.desktop", linux.DESKTOP), (f"{DISCORD}.url-handler.desktop", linux.URL_HANDLER)):
        t.write(os.path.join(linux.apps_dir(), name), of.format(launcher=old["launcher"], start=f'"{old["launcher"]}"', icon=DISCORD, window=DISCORD, mime=""))
    ld.set_default(f"{DISCORD}.url-handler.desktop")
    install(h, None, phoenix=phoenix)
    assert apps(h) == [f"{DISCORD}.url-handler.desktop", OTHER] and "links_before" not in linux.load_conf(h.root)
    uninstall(h)
    assert apps(h) == [] and ld.default_handler() == OTHER and "Cinder" not in mimeapps(h) and "url-handler" not in mimeapps(h)


def test_links_without_xdg_mime_or_an_install(h, capsys):
    with pytest.raises(SystemExit) as e:
        linux.set_links(h.root, True)
    assert "not installed" in str(e.value)
    install(h, "none")
    os.remove(os.path.join(h.home, "bin", "xdg-mime"))
    os.environ["PATH"] = os.path.join(h.home, "bin")
    with pytest.raises(SystemExit) as e:
        linux.set_links(h.root, True)
    assert "xdg-mime" in str(e.value) and "links" not in linux.load_conf(h.root)


def test_a_desktop_that_does_not_take_it(h, capsys):
    install(h, "none")
    t.write(os.path.join(h.home, "bin", "xdg-mime"), f'#!/bin/sh\n[ "$1" = query ] && echo {OTHER}\n', 0o755)
    rc, said = links(h, True, capsys)
    assert rc == 1 and OTHER in said and "settings" in said


def test_another_mode_has_its_own_default(h):
    mimeapps(h, f"[Default Applications]\n{ld.SCHEME}={OTHER}\n")
    install(h, DISCORD)
    assert len(apps(h)) == 2
    install(h, "none")
    assert apps(h) == [] and ld.default_handler() == OTHER
    install(h, "none", links="on")
    install(h, DISCORD)
    assert apps(h) == [f"{DISCORD}.desktop", f"{DISCORD}.url-handler.desktop"]
    assert ld.default_handler() == f"{DISCORD}.url-handler.desktop" and "links" not in linux.load_conf(h.root)
    uninstall(h)
    assert ld.default_handler() == OTHER


def everything(h):
    """The menu folder, who has the links, and the entries for the login."""
    login = os.path.join(h.home, ".config", "autostart")
    return {n: entry(n) for n in apps(h)}, mimeapps(h), ld.default_handler(), {n: open(os.path.join(login, n)).read() for n in sorted(os.listdir(login))}


@pytest.mark.parametrize("own_command", [True, False])
def test_a_second_cinder_leaves_the_entries_of_the_first(h, own_command):
    """Cinder in a folder of its own (CINDER_DATA_DIR) beside another one, with --desktop-id none."""
    mimeapps(h, f"[Default Applications]\n{ld.SCHEME}={OTHER}\n")
    install(h, DISCORD)
    login, now = opened_at_login(h)
    install(h, DISCORD)   # (it takes the entry for the login too)
    first, before = h.root, everything(h)
    assert len(before[0]) == 2 and before[2] == f"{DISCORD}.url-handler.desktop" and "X-Cinder-Exec=" in "".join(before[3].values())
    h.root = os.environ["CINDER_DATA_DIR"] = os.path.join(h.home, "second", "data")
    os.makedirs(h.root, mode=0o700)
    bindir = os.path.join(h.home, "second", "bin") if own_command else None
    for _ in range(2):   # (the first time, and over itself)
        install(h, "none", bindir=bindir)
        assert everything(h) == before
    if own_command:
        uninstall(h)
        assert everything(h) == before
        h.root = os.environ["CINDER_DATA_DIR"] = first
        uninstall(h)     # the first one still has its notes
        assert apps(h) == [] and ld.default_handler() == OTHER and now() == login


def test_entries_that_the_second_cinder_took_go_with_none(h):
    """They are its own then. One whose Cinder is gone is nobody's: an install whose notes are lost cleans up as before."""
    install(h, DISCORD)
    first = h.root
    h.root = os.environ["CINDER_DATA_DIR"] = os.path.join(h.home, "second", "data")
    os.makedirs(h.root, mode=0o700)
    bindir = os.path.join(h.home, "second", "bin")
    install(h, DISCORD, bindir=bindir)
    assert bindir in entry(f"{DISCORD}.desktop")
    install(h, "none", bindir=bindir)
    assert apps(h) == []
    h.root = os.environ["CINDER_DATA_DIR"] = first
    install(h, DISCORD)
    os.remove(os.path.join(first, "linux.json"))
    install(h, "none")
    assert apps(h) == []


def test_the_doctor_says_how_to_change_it(h, capsys):
    install(h, "none")
    linux.doctor(h.root)
    assert "--links on` opens them with Cinder" in capsys.readouterr().out
    links(h, True, capsys)
    linux.doctor(h.root)
    assert f"  ok    discord:// links: {ld.HANDLER}\n" in capsys.readouterr().out


def test_a_command_never_starts_discord(h):
    """Both lists of the launcher have every command that --help names, and the two scans (--safe, --stock and --retry do start Discord)."""
    install(h, "none")
    commands = {"--rescan", "--scan-only", *re.findall(r"^  cinder (--[a-z-]+)", linux.HELP, re.M)} - {"--safe", "--stock", "--retry"}
    lists = [set(m.split("|")) for m in re.findall(r"^ +(--status\|\S+)\)", launcher(h), re.M)]
    assert "--links" in commands and len(lists) == 2 and all(commands <= had and not {"--safe", "--stock"} & had for had in lists), (commands, lists)


def test_help_is_for_people_who_installed_cinder(h):
    install(h, "none")
    r = subprocess.run([os.path.join(h.home, ".local/bin/cinder"), "--help"], capture_output=True, text=True, timeout=60)
    assert r.returncode == 0 and not r.stderr and r.stdout.startswith("usage: cinder [COMMAND]\n"), r
    users, developers = r.stdout.split("For developers:\n")
    lines = re.findall(r"^  (cinder\b.*?)  +(\S.*)$", users, re.M)
    assert [command for command, _ in lines] == [
        "cinder", "cinder --status", "cinder --version", "cinder --doctor", "cinder --doctor --share", "cinder --safe", "cinder --stock", "cinder --retry",
        "cinder --phoenix FOLDER", "cinder --update", "cinder --update-now", "cinder --updates MODE", "cinder --links on",
        "cinder --app-access off", "cinder --uninstall", "cinder --uninstall --purge"]
    assert ("cinder --update", "install the newest Cinder (in a source checkout: pull and rebuild)") in lines
    assert all(len(line) <= 100 for line in users.splitlines()) and "LD_PRELOAD" not in r.stdout
    # the options that nobody types are named nowhere, and every other one once
    options = set(re.findall(r'(?:add_argument|for option in) ?\(?"(--[a-z-]+)"', open(os.path.join(linux.HERE, "linux.py")).read()))
    for option in ("--install", "--dev", "--runtime", "--desktop-id", "--bindir", "--force", "--scan-only", "--rescan"):
        assert option in options and len(re.findall(rf"^  {option}\b(?!-)", developers, re.M)) == 1, option
        assert not re.search(rf"{option}\b(?!-)", users), option
    for option in ("--exited", "--running", "--relink", "--apply-staged", "--handed-over"):
        assert option in options and option not in r.stdout, option


def test_cinder_says_its_version(h):
    install(h, "none", version="0.9.0+1234567")
    for record in (None, "{damaged"):   # (then app/VERSION has it)
        if record:
            t.write(os.path.join(h.root, "linux.json"), record)
        r = subprocess.run([os.path.join(h.home, ".local/bin/cinder"), "--version"], capture_output=True, text=True, timeout=60)
        assert (r.returncode, r.stdout, r.stderr) == (0, "Cinder 0.9.0+1234567\n", ""), r


def test_the_launcher_passes_it_on(h):
    install(h, "none")
    for given in (["--links", "maybe"], ["--links=maybe"], ["--updates=maybe"]):   # (install.sh takes both ways to write --links too)
        r = subprocess.run([os.path.join(h.home, ".local/bin/cinder"), *given], capture_output=True, text=True, timeout=60)
        assert "invalid choice" in r.stderr, r.stderr


# ------------------------------------------------------------------ install.sh's question and menu entry

def sh(tmp_path, script, answer=None, **given):
    """install.sh's functions, then script; answer: typed at a terminal of its own."""
    with open(os.path.join(REPO, "install", "install.sh"), encoding="utf-8") as f:
        lib = f.read().rstrip("\n").rsplit("\n", 1)[0]
    values = {"os": "linux", "mode": "alongside", "action": "install", "links": "", "installed_version": "", "from_checkout": "",
              "home": tmp_path, "yes": "", "notes_off": "",
              "state_dir": tmp_path / "data", "verbose": "", "win": "", "dry_run": "1"} | given
    path = tmp_path / "run.sh"
    path.write_text(lib + "\n" + "\n".join(f"{k}='{v}'" for k, v in values.items()) + f"\nui_setup\n{script}\n")
    env = {"PATH": "/usr/bin:/bin", "HOME": str(tmp_path), "TERM": "dumb"}
    if answer is None:
        r = subprocess.run(["/bin/sh", str(path)], env=env | {"CINDER_TEST_NO_TTY": "1"}, capture_output=True, text=True, timeout=60)
        return r.stdout + r.stderr
    import pty
    pid, fd = pty.fork()
    if pid == 0:
        try:
            os.execve("/bin/sh", ["sh", str(path)], env)
        finally:
            os._exit(127)
    os.write(fd, (answer + "\n").encode())
    out = b""
    with contextlib.suppress(OSError):   # (Linux: the other end is closed)
        while part := os.read(fd, 4096):
            out += part
    os.close(fd)
    os.waitpid(pid, 0)
    return out.decode()


@pytest.mark.parametrize("answer,want", [("", "no"), ("n", "no"), ("what", "no"), ("y", "yes"), ("Yes", "yes")])
def test_the_question_defaults_to_no(tmp_path, answer, want):
    out = sh(tmp_path, 'if confirm_no "$LINKS_ASK"; then echo "[yes]"; else echo "[no]"; fi', answer)
    assert f"[{want}]" in out and "Open discord:// links" in out and "[y/N]" in out, out


def test_no_terminal_is_a_no(tmp_path):
    assert "[no]" in sh(tmp_path, 'if confirm_no x; then echo "[yes]"; else echo "[no]"; fi')


@pytest.mark.parametrize("given,asks", [({}, True), ({"mode": "replace"}, False), ({"links": "off"}, False), ({"links": "on"}, False),
                                        ({"action": "update"}, False), ({"os": "macos"}, False),
                                        ({"installed_version": "0.9.0"}, False), ({"from_checkout": "1"}, False)])
def test_when_it_is_asked(tmp_path, given, asks):
    assert ("[asks]" in sh(tmp_path, 'ask_links && echo "[asks]"', **given)) == asks


def test_the_questions_come_in_the_same_order_everywhere():
    """In the terminal and in windows: about privacy notes, then about the links, before anything is downloaded."""
    with open(os.path.join(REPO, "install", "install.sh"), encoding="utf-8") as f:
        body = f.read().split("\ndo_install() {", 1)[1].split("\n}\n", 1)[0]
    at = [body.index(x) for x in ("\n   ask_notes\n", 'confirm_no "$LINKS_ASK"', "] && plain_plan\n", '"Install Cinder?"', "\n      ask_notes_window\n",
                                  '--question "$LINKS_ASK', "\n      get_phoenix ")]
    assert at == sorted(at), at


@pytest.mark.parametrize("links", ["", "on", "off"])
def test_the_answer_goes_to_linux_py(tmp_path, links):
    out = sh(tmp_path, 'scan_replay() { :; }\nact() { echo "[$*]"; }\nphx=/x work=/w; linux_install', links=links)
    assert "--desktop-id none" + (f" --links {links}]" if links else "]") in out, out


def test_the_menu_entry_next_to_another_discord():
    """Its icon is the one linux.py puts there, and the id of Discord's window is in it."""
    with open(os.path.join(REPO, "install", "install.sh"), encoding="utf-8") as f:
        script = f.read()
    found = re.search(r"Name=Cinder\nComment=.*?X-Cinder=true", script, re.S)
    assert ld.ACTIONS + ld.ACTION_GROUPS.format(launcher="$launcher").replace('"', '\\"').rstrip("\n") + '" || ' in script   # (the same as in Discord's place)
    text = found.group(0) if found else ""
    assert f"\nIcon={ld.NAME}\n" in text and f"\nStartupWMClass={ld.WINDOW}\n" in text
    assert "x-scheme-handler" not in text   # (that is the handler's, and only after a yes)
    assert ld.WINDOW == linux.DEFAULT_DESKTOP_ID


if __name__ == "__main__":
    sys.exit(pytest.main([__file__]))
