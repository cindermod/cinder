"""install.sh and the system it runs on: the C library, the helper programs, the terminal's width, the menu entry's
icon, a Discord that an unfinished install left. Its functions, or dry runs without a network. Run from the repo root:

    python3 -m pytest -q install/tests/test_linux_system.py
"""
import os, shutil, subprocess, sys

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
sys.path[:0] = [os.path.join(REPO, "tools"), os.path.join(REPO, "patcher"), os.path.join(REPO, "runtime", "tools")]
import testguard  # noqa: E402

testguard.start_alone()   # before the code under test works out its paths
import linux  # noqa: E402

if os.name == "nt":
    pytest.skip("runs install.sh with /bin/sh", allow_module_level=True)

INSTALL_SH = os.path.join(REPO, "install", "install.sh")
SVG = os.path.join(REPO, "install", "linux-pkg", "dev.inimi.Cinder.svg")
TOOLS = ("awk basename cat chmod cmp cp cut date dirname env find grep head id ls mkdir mktemp mv od python3 readlink rm rmdir "
         "sed sh sha256sum sleep sort stty tail tar touch tr uname wc").split()


def tools(folder, **stubs):
    """A PATH with sh's usual tools and only these other programs: {name: the script's text}."""
    os.makedirs(folder)
    for tool in TOOLS:                # (macOS has some in other places, or not at all)
        real = shutil.which(tool, path="/usr/bin:/bin") or shutil.which(tool)
        if real:
            os.symlink(real, os.path.join(folder, tool))
    for name, text in stubs.items():
        path = os.path.join(folder, name.replace("_", "-"))
        with open(path, "w") as f:
            f.write("#!/bin/sh\n" + text + "\n")
        os.chmod(path, 0o755)
    return str(folder)


def functions(path, script, **env):
    """install.sh's functions (without its last line, the call of main), then script."""
    with open(INSTALL_SH) as f:
        lib, entry = f.read().rstrip("\n").rsplit("\n", 1)
    assert entry == 'main "$@"'
    return subprocess.run(["/bin/sh", "-s"], input=lib + "\n" + script + "\n", capture_output=True, text=True,
                          env={"PATH": path, "TMPDIR": os.environ.get("TMPDIR", "/tmp"), **env})


def libc(path, **env):
    r = functions(path, "dry_run=1; vlog() { echo \"log: $*\"; }; linux_libc; echo went on", **env)
    return r.returncode, r.stdout + r.stderr


def test_an_old_glibc_stops_before_a_download(tmp_path):
    old = "This system has glibc {}. Discord's new app and Cinder need 2.35 or newer"
    for i, (text, says) in enumerate((("glibc 2.31", old.format("2.31")), ("glibc 2.34", old.format("2.34")),
                                      ("glibc 1.99", old.format("1.99")), ("glibc 2.35", None), ("glibc 2.44", None), ("glibc 3.0", None))):
        rc, out = libc(tools(tmp_path / str(i), getconf=f'[ "$1" = GNU_LIBC_VERSION ] && echo "{text}"'))
        assert (rc, "went on" in out) == ((1, False) if says else (0, True)) and (says or f"log: {text}") in out, (text, out)
        assert says is None or "Nothing was changed." in out


@pytest.mark.skipif(not sys.platform.startswith("linux"), reason="Linux asks for its glibc")
def test_a_refused_system_keeps_nothing(tmp_path):
    """Not even a log in Cinder's folder: nobody uninstalls what never got in."""
    home = tmp_path / "home"
    home.mkdir()
    env = {"HOME": str(home), "TMPDIR": str(tmp_path), "PATH": tools(tmp_path / "bin", getconf="echo glibc 2.31", curl="exit 7")}
    for args in ((), ("--update",), ("--window",)):
        r = subprocess.run(["/bin/sh", INSTALL_SH, *args], stdin=subprocess.DEVNULL, capture_output=True, text=True, env=env)
        assert r.returncode == 1 and "has glibc 2.31" in r.stderr and "log:" not in r.stderr, r.stdout + r.stderr
        assert os.listdir(home) == [] and os.listdir(tmp_path) in (["home", "bin"], ["bin", "home"]), args


def test_the_glibc_without_getconf(tmp_path):
    for i, (text, rc, says) in enumerate((("ldd (Ubuntu GLIBC 2.31-0ubuntu9.9) 2.31", 1, "has glibc 2.31."),
                                          ("ldd (GNU libc) 2.41", 0, "log: glibc 2.41"),
                                          ("musl libc (x86_64)", 1, "This system uses musl."),
                                          ("something else", 0, "went on"))):       # not known: no reason to stop
        got = libc(tools(tmp_path / str(i), ldd=f'echo "{text}" >&2', getconf="exit 1"))
        assert got[0] == rc and says in got[1], (text, got)
    assert "went on" in libc(tools(tmp_path / "none"))[1]


def test_the_glibc_is_the_builds_floor():
    import check_linux_abi
    r = functions(os.environ["PATH"], 'echo "$GLIBC_MIN"')
    assert r.stdout.strip() == ".".join(map(str, check_linux_abi.FLOOR["GLIBC"]))


def test_nixos_needs_a_loader(tmp_path):
    release, loader = tmp_path / "os-release", tmp_path / "ld.so"
    release.write_text('NAME=NixOS\nID=nixos\n')
    path = tools(tmp_path / "bin", getconf="echo glibc 2.40")
    env = {"CINDER_TEST_OS_RELEASE": str(release), "CINDER_TEST_LOADER": str(loader)}
    rc, out = libc(path, **env)
    assert rc == 1 and "programs.nix-ld.enable = true;" in out and "has not been tested on NixOS" in out, out
    assert "went on" in libc(path, NIX_LD="/run/current-system/sw/share/nix-ld/lib/ld.so", **env)[1]
    loader.write_text("#!/bin/sh\nexit 0\n")
    loader.chmod(0o755)
    assert "went on" in libc(path, **env)[1]
    release.write_text("ID=ubuntu\nID_LIKE=nixos-not\n")
    loader.unlink()
    assert "went on" in libc(path, **env)[1]


def test_the_check_comes_before_the_release_list(tmp_path):
    (tmp_path / "home").mkdir()
    r = subprocess.run(["/bin/sh", INSTALL_SH, "--dry-run", "--yes"], capture_output=True, text=True, env={
        "PATH": tools(tmp_path / "bin", getconf="echo glibc 2.31", ldd="exit 1", curl="echo asked >&2; exit 1"),
        "HOME": str(tmp_path / "home"), "CINDER_TEST_HOME": str(tmp_path / "home"), "CINDER_TEST_OS": "linux",
        "CINDER_TEST_ARCH": "x86_64", "CINDER_TEST_NO_TTY": "1", "CINDER_TEST_LOG": str(tmp_path / "log"),
        "CINDER_BASE_URL": "https://example.invalid/dl"})
    assert r.returncode == 1 and "has glibc 2.31" in r.stderr and "asked" not in r.stderr, r.stdout + r.stderr


def test_the_check_comes_before_a_missing_program(tmp_path):
    """Who adds curl to a system that can't run Cinder did it for nothing. An uninstall doesn't look."""
    def run(*args):
        return subprocess.run(["/bin/sh", INSTALL_SH, "--dry-run", "--yes", *args], capture_output=True, text=True, env={
            "PATH": str(tmp_path / "bin"), "HOME": str(tmp_path / "home"), "CINDER_TEST_HOME": str(tmp_path / "home"),
            "CINDER_TEST_OS": "linux", "CINDER_TEST_ARCH": "x86_64", "CINDER_TEST_NO_TTY": "1", "CINDER_TEST_LOG": str(tmp_path / "log")})
    (tmp_path / "home").mkdir()
    tools(tmp_path / "bin", getconf="exit 1", ldd="echo 'musl libc (x86_64)' >&2; exit 1", wget="exit 1")
    r = run()
    assert r.returncode == 1 and "This system uses musl." in r.stderr and "wget" not in r.stderr, r.stdout + r.stderr
    r = run("--uninstall")
    assert r.returncode == 0 and "musl" not in r.stderr, r.stdout + r.stderr


def test_missing_helpers_are_named_with_one_command(tmp_path):
    note = "os=linux action=install; helpers_note"
    nothing = tools(tmp_path / "none", apt_get="")
    for env, features in (({}, ["notify", "x11-clip", "dialog", "open"]),
                          ({"WAYLAND_DISPLAY": "wayland-0"}, ["notify", "wayland-clip", "dialog", "open"])):
        out = functions(nothing, note, **env).stdout
        assert "(notifications, copying, choosing files, opening links)" in " ".join(out.split())
        os.environ["PATH"], saved = nothing, os.environ["PATH"]
        try:
            assert linux.install_hint(features) in out, out
        finally:
            os.environ["PATH"] = saved
    all_there = tools(tmp_path / "all", notify_send="", xsel="", kdialog="", xdg_open="")
    assert functions(all_there, note).stdout == ""
    assert functions(nothing, "os=linux action=update; helpers_note").stdout == ""


@pytest.mark.parametrize("pm", linux.PKGS)
def test_the_helpers_packages_are_linux_pys(pm):
    names = functions(os.environ["PATH"], f"for f in notify wayland-clip x11-clip dialog open; do pkg_names {pm} $f; echo; done").stdout
    assert names.split() == [linux.PKGS[pm][f] for f in ("notify", "wayland-clip", "x11-clip", "dialog", "open")]


def test_a_note_finds_another_way_without_notify_send(tmp_path):
    seen = tmp_path / "seen"
    note = f'''os=linux dry_run=; gui_note "It's here"; cat "{seen}"'''
    say = 'echo "$(basename "$0") $*" >>"' + str(seen) + '"'
    first = functions(tools(tmp_path / "a", notify_send=say, gdbus=say), note).stdout
    assert first.startswith("notify-send ") and "gdbus" not in first
    seen.unlink()
    second = functions(tools(tmp_path / "b", notify_send=say + "; exit 1", gdbus=say), note).stdout
    assert "gdbus call --session" in second and "Notifications.Notify Cinder 0  Cinder It's here [] {} " in second
    assert functions(tools(tmp_path / "c"), "os=linux dry_run=; gui_note x; echo $?").stdout == "0\n"


def test_the_box_fits_the_terminal():
    long = "Run ~/.local/bin/cinder --update to update Cinder or ~/.local/bin/cinder --uninstall to remove it."
    script = f'''cols_cache=60 b_h=- b_v="|" b_tl=+ b_tr=+ b_bl=+ b_br=+ c_ember= c_reset=
box "Cinder is ready" "{long}" "" "/a/folder/whose/name/is/longer/than/the/terminal/is/wide/and/stays/whole"'''
    lines = functions(os.environ["PATH"], script).stdout.splitlines()
    assert len({len(line) for line in lines}) == 1 and len(lines) == 6, lines       # no line for an empty one
    assert " ".join(line[2:-2].strip() for line in lines[2:4]) == long
    lines = functions(os.environ["PATH"], script.replace("/a/folder/whose", "")).stdout.splitlines()
    assert "/stays/whole" in lines[-2]
    lines = functions(os.environ["PATH"], script.replace("/a/folder/whose/name/is/longer/than", "")).stdout.splitlines()
    assert all(len(line) <= 60 for line in lines), lines


def mode(tmp_path, script="", bundle=True, home=None):
    """linux_mode for real in a made-up home. Returns (home, the result)."""
    home = home or tmp_path / "home"
    state = home / ".local" / "share" / "cinder"
    work = tmp_path / "work"
    for d in (state, work / "bundle"):
        d.mkdir(parents=True, exist_ok=True)
    if bundle:
        shutil.copy(SVG, work / "bundle")
    r = functions(tools(tmp_path / f"bin{len(os.listdir(tmp_path))}"), f'''os=linux dry_run= verbose= mode=alongside work="{work}" log="{work}/log"
home="{home}" data_home="{home}/.local/share" state_dir="{state}" bindir="{home}/.local/bin"
{script or "linux_mode"}''')
    return home, r


def test_the_menu_entry_has_cinders_icon(tmp_path):
    home, r = mode(tmp_path)
    assert r.returncode == 0, r.stdout + r.stderr
    share = home / ".local" / "share"
    icon, entry = (share / p for p in ("icons/hicolor/scalable/apps/dev.inimi.Cinder.svg", "applications/dev.inimi.Cinder.desktop"))
    with open(SVG) as f:
        assert icon.read_text() == f.read()
    assert "\nIcon=dev.inimi.Cinder\n" in entry.read_text() and "\nStartupWMClass=com.discord.libdiscord\n" in entry.read_text()
    undo = (share / "cinder" / "installer-undo").read_text().splitlines()
    assert f"remove\t{icon}\tCinder's mark" in undo
    # both uninstallers know the line, also when the list is gone
    assert all(linux.undo_line_ok(str(share / "cinder"), line.split("\t")) for line in undo)
    (share / "cinder" / "installer-undo").unlink()
    _, r = mode(tmp_path, "undo_all=1; undo_extras")
    assert r.returncode == 0 and not icon.exists() and not entry.exists(), r.stdout + r.stderr
    assert not (share / "icons").exists()          # made for the icon, and empty now


def test_only_empty_icon_folders_go(tmp_path, monkeypatch):
    home = tmp_path / "home"
    share = home / ".local" / "share"
    other = share / "icons" / "hicolor" / "48x48"
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.delenv("XDG_DATA_HOME", raising=False)
    other.mkdir(parents=True)
    for uninstall in (lambda: mode(tmp_path, "undo_all=1; undo_extras", home=home), lambda: linux.undo_installer_extras(str(share / "cinder"))):
        _, r = mode(tmp_path, home=home)
        assert r.returncode == 0 and (share / "icons/hicolor/scalable/apps/dev.inimi.Cinder.svg").is_file(), r.stdout + r.stderr
        uninstall()
        assert other.is_dir() and not (share / "icons" / "hicolor" / "scalable").exists()
    other.rmdir()
    mode(tmp_path, home=home)
    assert linux.undo_installer_extras(str(share / "cinder")) == []
    assert share.is_dir() and not (share / "icons").exists()


def test_the_downloaded_discord_takes_its_folder_along(tmp_path):
    for neighbour in (False, True):
        opt = tmp_path / str(neighbour) / ".local" / "opt"
        phoenix = opt / "cinder-phoenix"
        phoenix.mkdir(parents=True)
        (phoenix / ".cinder-phoenix").write_text("1.2.3\n")
        if neighbour:
            (opt / "mine").mkdir()
        r = functions(os.environ["PATH"], f'os=linux dry_run= log=/dev/null verbose= owned_default="{phoenix}"; remove_owned_phoenix "{phoenix}"')
        assert r.returncode == 0 and not phoenix.exists() and opt.exists() == neighbour, r.stdout + r.stderr


def test_a_package_comes_from_the_other_server(tmp_path):
    """One of Discord's two package servers can be blocked: the same file from the other, checked the same way."""
    path = "/distro/phoenix/ptb/linux/x64/2.0.1/full.distro"
    one, two = "https://ptb.dl2.discordapp.net" + path, "https://dl.discordapp.net" + path
    good = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"   # hello
    run = """sha_cmd=sha256sum work="{tmp}" log="{tmp}/log" verbose=1 color= tty_out= plan_drawn= c_dim= c_reset= g_spin=x dry_run= die_log= state_dir=
redraw() {{ :; }}; status_line() {{ :; }}; win_step() {{ :; }}; end_plan() {{ :; }}; st_title_1=Get
fetch() {{ echo "GET $1" >>"{tmp}/got"; case $1 in {bad}) {fails} ;; *) printf hello >"$2" ;; esac; }}
download 1 "{url}" "{tmp}/dest" 5 {good}; echo done"""
    for i, (url, bad, fails, rc, gets) in enumerate((
            (one, one, "return 7", 0, [one, two]), (two, two, "return 7", 0, [two, one]), (one, one, 'printf portal >"$2"', 0, [one, two]),
            (one, "none", ":", 0, [one]), (one, "*", "return 7", 1, [one, two]),
            ("https://cinder.example/x.zip", "*", "return 7", 1, ["https://cinder.example/x.zip"]))):
        tmp = tmp_path / str(i)
        tmp.mkdir()
        r = functions(os.environ["PATH"], run.format(tmp=tmp, url=url, bad=bad, fails=fails, good=good))
        assert (tmp / "got").read_text().split() == [w for g in gets for w in ("GET", g)], (i, r.stdout + r.stderr)
        assert r.returncode == rc and ("done" in r.stdout) == (rc == 0) == (tmp / "dest").exists(), (i, r.stdout + r.stderr)


def test_the_build_number_of_a_release_id(tmp_path):
    (tmp_path / "manifest.txt").write_text("compat\tlinux-x86_64\t2.0.102170\tpartial\t0.21.2\t0\t2.0.20261217224052.109\n"
                                           "compat\tlinux-x86_64\t2.0.5\tok\t0.21.2\t0\n")
    for man, given, says in ((True, "2.0.20261217224052.109", "2.0.102170"), (True, "2.0.7", "2.0.7"), (True, "", ""), (False, "2.0.7", "2.0.7")):
        r = functions(os.environ["PATH"], f'osarch=linux-x86_64; {"man=" + str(tmp_path / "manifest.txt") if man else ":"}; build_of_release "{given}"')
        assert r.stdout == says, r.stderr


def test_the_install_notes_fit_the_terminal(tmp_path):
    (tmp_path / "runtime").mkdir()
    (tmp_path / "runtime" / "patch-source.txt").write_text(
        "Cinder found Discord's functions in this build itself (there is no signed patch map for it, and none is needed; saved earlier)\n")
    r = functions(os.environ["PATH"], f'cols_cache=80 action=install dry_run= c_bold= c_reset= state_dir="{tmp_path}"; gate_note; patch_source; echo "$win_gate"')
    *shown, window = r.stdout.splitlines()
    assert all(len(line) <= 80 and line.startswith("  ") for line in shown[2:]), r.stdout
    assert " ".join(" ".join(shown[2:]).split()).startswith(window) and "account at risk." in window


def test_an_icon_of_the_users_stays(tmp_path):
    icon = tmp_path / "home" / ".local/share/icons/hicolor/scalable/apps/dev.inimi.Cinder.svg"
    icon.parent.mkdir(parents=True)
    icon.write_text("<svg/>")
    home, _ = mode(tmp_path)
    assert icon.read_text() == "<svg/>"
    assert "\nIcon=dev.inimi.Cinder\n" in (home / ".local/share/applications/dev.inimi.Cinder.desktop").read_text()
    mode(tmp_path, "undo_all=1; undo_extras", home=home)
    assert icon.read_text() == "<svg/>"


def test_a_bundle_without_the_icon(tmp_path):
    home, r = mode(tmp_path, bundle=False)
    assert r.returncode == 0
    assert "\nIcon=com.discord.libdiscord\n" in (home / ".local/share/applications/dev.inimi.Cinder.desktop").read_text()


def test_a_failed_step_says_linux_pys_reason(tmp_path):
    script = '''log={0}/log work={0} dry_run= verbose= plan_drawn= prog_watch= scan_on= st_title_1="Get Cinder ready"
echo "cinder: from an earlier step" >"$log"
one() {{ echo detail; echo "cinder: this system cannot load Cinder's runtime"; return 1; }}
two() {{ echo "cinder: only a remark"; echo "tar: broken"; return 1; }}
run_step 1 {1}'''
    path = os.environ["PATH"]
    r = functions(path, script.format(tmp_path, "one"))
    assert r.returncode == 1 and "Get Cinder ready failed: this system cannot load Cinder's runtime\n" in r.stderr
    assert "detail" not in r.stderr and "earlier" not in r.stderr
    r = functions(path, script.format(tmp_path, "two"))
    assert r.returncode == 1 and "Get Cinder ready failed\n" in r.stderr and "tar: broken" in r.stderr


def test_uninstall_names_the_discord_of_an_unfinished_install(tmp_path):
    """A first install that failed has no install.conf, but Discord's app is there, with Cinder's mark."""
    home = tmp_path / "home"
    phoenix = home / ".local" / "opt" / "cinder-phoenix"
    phoenix.mkdir(parents=True)
    (phoenix / ".cinder-phoenix").write_text("1.2.3\n")
    env = {**os.environ, "HOME": str(home), "CINDER_TEST_HOME": str(home), "CINDER_TEST_OS": "linux", "CINDER_TEST_ARCH": "x86_64",
           "CINDER_TEST_NO_TTY": "1", "CINDER_TEST_LOG": str(tmp_path / "log")}
    for gone in ("XDG_DATA_HOME", "CINDER_DATA_DIR"):
        env.pop(gone, None)

    def uninstall():
        r = subprocess.run(["/bin/sh", INSTALL_SH, "--uninstall", "--dry-run", "--yes"], capture_output=True, text=True, env=env)
        assert r.returncode == 0, r.stdout + r.stderr
        return " ".join(r.stdout.replace("│", " ").replace("|", " ").split())
    stays = "Discord's app that Cinder downloaded stays in ~/.local/opt/cinder-phoenix."
    out = uninstall()
    assert "Nothing to do" in out and stays in out
    (home / ".local" / "bin").mkdir()
    (home / ".local" / "bin" / "cinder").write_text("#!/bin/sh\n")
    out = uninstall()
    assert "Cinder is uninstalled" in out and stays in out
    state = home / ".local" / "share" / "cinder"
    state.mkdir(parents=True)
    (state / "install.conf").write_text(f"version=0.9.0\nphoenix_owned={home}/.local/opt/gone\n")   # deleted by hand
    out = uninstall()
    assert "Cinder is uninstalled" in out and "stays in ~/.local/opt" not in out
    (state / "install.conf").unlink()
    (phoenix / ".cinder-phoenix").unlink()                                      # somebody else's folder
    assert "cinder-phoenix" not in uninstall()
