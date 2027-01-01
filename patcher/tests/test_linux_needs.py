"""What Discord's app needs on Linux, looked at before its download (install/install.sh) and by `cinder --doctor`
(linux_needs.py): both on made-up systems, a folder that stands in for / and stand-ins for getconf, ldd and ldconfig.

Run with `python -m pytest patcher/tests/test_linux_needs.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os
import re
import subprocess
import sys

import pytest

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REPO = os.path.dirname(PATCHER)
sys.path.insert(0, PATCHER)
import linux  # noqa: E402
import linux_needs as ln  # noqa: E402

pytestmark = pytest.mark.skipif(os.name != "posix" or sys.platform == "darwin", reason="about Linux, with its tools")
X64 = b"\x7fELF\x02\x01\x01" + b"\0" * 9 + b"\x03\0\x3e\0" + b"\0" * 44
I386 = b"\x7fELF\x01\x01\x01" + b"\0" * 9 + b"\x03\0\x03\0" + b"\0" * 44
LIBRARIES = [name for name, feature, _ in ln.LIBS if feature != "vulkan-driver"]
PM_EXE = {"apt": "apt-get", "pacman": "pacman", "dnf": "dnf", "zypper": "zypper"}
TOOLS = "awk basename cat cksum cut date dirname grep head id mkdir mktemp od printf readlink rm sed sh sort tail tr uname wc env".split()


class System:
    """A made-up Linux with everything Discord needs; the tests take something away."""

    def __init__(self, tmp, monkeypatch):
        self.root, self.bin, self.home = str(tmp / "root"), str(tmp / "bin"), str(tmp / "home")
        for d in (self.root, self.bin, self.home):
            os.makedirs(d)
        for t in TOOLS:   # (only these programs: another ldd or package manager here would change the answers)
            for d in ("/usr/bin", "/bin"):
                if os.path.exists(f"{d}/{t}"):
                    os.symlink(f"{d}/{t}", f"{self.bin}/{t}")
                    break
        self.tool("getconf", '[ "$1" = LONG_BIT ] && echo 64 || echo "glibc 2.39"')
        self.file("lib64/ld-linux-x86-64.so.2", X64)
        self.file("usr/share/vulkan/icd.d/intel_icd.x86_64.json", "{}")
        self.file("proc/self/mounts", "/dev/sda1 / ext4 rw 0 0\n")
        self.libs(LIBRARIES)
        self.env = {"PATH": self.bin, "HOME": self.home, "LC_ALL": "C", "WAYLAND_DISPLAY": "wayland-0"}
        self.patch = monkeypatch
        monkeypatch.setattr(ln, "ROOT", self.root)
        monkeypatch.setattr(ln, "machine", lambda: "x86_64")
        self.use()

    def use(self):
        for k in ("LD_LIBRARY_PATH", "XDG_DATA_HOME", "XDG_CONFIG_HOME", "XDG_DATA_DIRS", "VK_DRIVER_FILES", "VK_ICD_FILENAMES", "VK_ADD_DRIVER_FILES", "WAYLAND_DISPLAY"):
            self.patch.delenv(k, raising=False)
        for k, v in self.env.items():
            self.patch.setenv(k, v)

    def file(self, name, data):
        path = os.path.join(self.root, name)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as f:
            f.write(data if isinstance(data, bytes) else data.encode())
        return path

    def gone(self, name):
        os.remove(os.path.join(self.root, name))

    def tool(self, name, script):
        path = os.path.join(self.bin, name)
        if os.path.lexists(path):
            os.remove(path)
        with open(path, "w") as f:
            f.write(f"#!/bin/sh\n{script}\n")
        os.chmod(path, 0o755)

    def libs(self, names, more=()):
        """ldconfig's list. more: names it has for another processor only."""
        lines = [f"\t{n} (libc6,x86-64) => /usr/lib/{n}" for n in names] + [f"\t{n} (libc6) => /usr/lib32/{n}" for n in more]
        self.tool("ldconfig", "cat <<'E'\n%d libs found in cache\n%s\nE" % (len(lines), "\n".join(lines)))

    def script(self, script, dry_run="1", **given):
        """install.sh's functions (its last line, the call of main, left out), then script."""
        with open(os.path.join(REPO, "install", "install.sh"), encoding="utf-8") as f:
            lib = f.read().rstrip("\n").rsplit("\n", 1)[0]
        values = {"os": "linux", "uname_arch": "x86_64", "arch": "x86_64", "action": "install", "want_phoenix": "1", "yes": "1", "verbose": "", "gui": "",
                  "win": "", "home": self.home, "data_home": f"{self.home}/.local/share", "state_dir": f"{self.home}/.local/share/cinder",
                  "owned_default": f"{self.home}/.local/opt/cinder-phoenix", "dir_arg": "", "phx_owned": "", "prev_owned": "",
                  "log": f"{self.home}/log", "dry_run": dry_run} | given
        return lib + "\n" + "\n".join(f"{k}='{v}'" for k, v in values.items()) + f"\n: >\"$log\"\nui_setup\n{script}\necho \"[went on]\"\n"

    def sh(self, script, **given):
        r = subprocess.run(["/bin/sh", "-s"], input=self.script(script, **given), capture_output=True, text=True, timeout=120,
                           env={**self.env, "CINDER_TEST_SYSTEM": self.root, "CINDER_TEST_NO_TTY": "1"})
        return r.returncode, r.stdout, r.stderr

    def missing(self):
        """The features both say are missing, and what both couldn't look for."""
        self.use()
        rows, missing = ln.needs()
        rc, out, err = self.sh("is_linux_here; find_needs; printf '<%s><%s>' \"$dn_feats\" \"$dn_unknown\"")
        assert rc == 0, err
        feats, unknown = out.partition("<")[2].partition(">")[0], out.partition("><")[2].partition(">")[0]
        assert feats.split() == missing, (feats, missing)
        said = " ".join(t for s, t in rows if s == "--")
        assert all(n in said for n in unknown.split(", ") if n), (unknown, said)
        return missing, [n for n in unknown.split(", ") if n]


@pytest.fixture
def system(tmp_path, monkeypatch):
    return System(tmp_path, monkeypatch)


def rows(state, checked):
    return [text for s, text in checked if s == state]


# ------------------------------------------------------------------ the two lists

# What libcef.so, Discord's web engine, is linked with (readelf -d, builds 2.0.101989 and 2.0.102204) and no row of LIBS names,
# because a package of another row depends on it on Debian, Ubuntu, Fedora, Arch and openSUSE, or every system has it (glibc, udev).
COMES_ALONG = {"libasound.so.2", "libatk-1.0.so.0", "libatspi.so.0", "libdbus-1.so.3", "libexpat.so.1", "libgio-2.0.so.0", "libglib-2.0.so.0",
               "libgobject-2.0.so.0", "libnssutil3.so", "libsmime3.so", "libudev.so.1", "libX11.so.6", "libxcb.so.1", "libXext.so.6"}
WEB_ENGINE = {"libatk-bridge-2.0.so.0", "libcairo.so.2", "libcups.so.2", "libgbm.so.1", "libnspr4.so", "libnss3.so", "libpango-1.0.so.0",
              "libXcomposite.so.1", "libXdamage.so.1", "libXfixes.so.3", "libXrandr.so.2", "libxkbcommon.so.0"} | COMES_ALONG


def test_what_the_web_engine_needs_is_looked_for(system):
    assert WEB_ENGINE - COMES_ALONG <= set(LIBRARIES) and not COMES_ALONG & set(LIBRARIES)
    system.libs([n for n in LIBRARIES if n not in ("libcairo.so.2", "libXrandr.so.2")])
    assert system.missing() == (["cairo", "xrandr"], [])
    for pm, names in {"apt": "libcairo2 libxrandr2", "dnf": "cairo libXrandr", "pacman": "cairo libxrandr", "zypper": "libcairo2 libXrandr2"}.items():
        assert system.sh(f"pkg_names {pm} cairo xrandr")[1].startswith(names), pm


def test_the_installer_and_the_doctor_have_one_list(system):
    out = system.sh("discord_libs; echo \"$PHOENIX_GLIBC $PHOENIX_LOADER\"")[1].splitlines()
    assert [tuple(line.split("|")) for line in out[:len(ln.LIBS)]] == list(ln.LIBS)
    assert out[len(ln.LIBS)] == "%d.%d %s" % (*ln.GLIBC, ln.LOADER)
    whys = [w for _, _, w in ln.LIBS]
    assert [w for i, w in enumerate(whys) if i == 0 or whys[i - 1] != w] == list(dict.fromkeys(whys))   # (said together)


CARDS = [(), ("0x8086",), ("0x1002", "0x8086"), ("0x10de",), ("0x1234",)]


@pytest.mark.parametrize("pm", list(PM_EXE))
def test_both_name_the_same_packages(system, pm):
    features = [f for _, f, _ in ln.LIBS]
    system.tool(PM_EXE[pm], "exit 0")
    for feature in features:
        assert linux.install_hint([feature]) == system.sh(f"is_linux_here; pkg_hint {feature}; echo")[1].splitlines()[0]
        assert len(ln.packages(pm, feature)) >= 1, feature
    for nvidia in (False, True):
        if nvidia:
            system.file("proc/driver/nvidia/version", "1")
        for cards in CARDS:
            for i in range(3):
                path = f"sys/class/drm/card{i}/device/vendor"
                if i < len(cards):
                    system.file(path, cards[i] + "\n")
                elif os.path.exists(os.path.join(system.root, path)):
                    system.gone(path)
            both = system.sh(f"is_linux_here; pkg_hint {' '.join(features)} brotli; echo")[1].splitlines()[0]
            assert both == linux.install_hint([*features, "brotli"]), (cards, nvidia)
            words = both.split()[3:]
            assert len(words) == len(set(words)), words


class Usr:
    """statvfs of a /usr mounted read-only."""
    f_flag = getattr(os, "ST_RDONLY", 1)


@pytest.mark.parametrize("kind,pm,want", [
    ("ostree", "dnf", "rpm-ostree install brotli libvulkan-x, then restart the computer"),
    ("ro", "pacman", "brotli libvulkan-x (this system's own files are read-only: its documentation says how to add packages)")])
def test_a_system_whose_own_files_are_read_only(system, monkeypatch, kind, pm, want):
    """There `sudo dnf install` or `sudo pacman -S` fails: other words, and the installer doesn't offer to run it."""
    want = want.replace("libvulkan-x", ln.PKGS[pm]["vulkan"])
    system.tool(PM_EXE[pm], "exit 0")
    system.tool("sudo", "exit 0")
    asks = 'is_linux_here; [ -z "$(fixed_system)" ] && echo "[package manager]"; pkg_hint brotli vulkan; echo'
    assert system.sh(asks)[1].splitlines()[0] == "[package manager]"
    if kind == "ostree":
        system.file("run/ostree-booted", "")
    else:
        system.file("proc/self/mounts", "/dev/a / ext4 rw 0 0\n/dev/b /usr ext4 ro,relatime 0 0\n")
        monkeypatch.setattr(ln.os, "statvfs", lambda p: Usr() if p == system.root + "/usr" else os.stat(p))
    assert system.sh(asks)[1].splitlines()[0] == want
    out = system.sh("is_linux_here; miss=' tar'; preflight_cmds; echo \"$h\"; can_sudo || echo '[no offer]'")[1]
    assert "sudo" not in out and "[no offer]" in out, out
    system.use()
    assert linux.install_hint(["brotli", "vulkan"]) == want


def test_the_driver_is_the_one_for_the_graphics_card(system):
    system.file("sys/class/drm/card1/device/vendor", "0x1002\n")
    assert ln.packages("pacman", "vulkan-driver") == ["vulkan-radeon"]
    assert ln.packages("zypper", "vulkan-driver") == ["libvulkan_radeon"]
    assert ln.packages("apt", "vulkan-driver") == ln.packages("dnf", "vulkan-driver") == ["mesa-vulkan-drivers"]
    system.file("sys/class/drm/card1/device/vendor", "0x10de\n")
    assert ln.packages("pacman", "vulkan-driver") == ["vulkan-nouveau"]
    system.file("proc/driver/nvidia/version", "1")
    assert ln.packages("pacman", "vulkan-driver") == ["nvidia-utils"]


@pytest.mark.parametrize("who,nvidia", [('"opensuse-tumbleweed"', "libvulkan_nouveau"), ("opensuse-slowroll", "libvulkan_nouveau"),
                                        ('"opensuse-leap"', "libvulkan_lvp"), ('"sles"', "libvulkan_lvp")])
def test_only_tumbleweed_has_the_driver_for_nvidia(system, who, nvidia):
    """zypper installs nothing at all when it doesn't know one of the names."""
    system.tool("zypper", "exit 0")
    system.file("etc/os-release", f'NAME="openSUSE"\nID={who}\nID_LIKE="suse opensuse"\n')
    for cards, want in ((("0x10de",), nvidia), (("0x10de", "0x8086"), " ".join(p for p in (nvidia, "libvulkan_intel") if p != "libvulkan_lvp"))):
        for i, card in enumerate(cards):
            system.file(f"sys/class/drm/card{i}/device/vendor", card + "\n")
        assert linux.install_hint(["vulkan-driver"]) == "sudo zypper install " + want
        assert system.sh("is_linux_here; pkg_hint vulkan-driver; echo")[1].splitlines()[0] == "sudo zypper install " + want


def test_the_deb_brings_what_discord_needs():
    """apt then says what is missing, or that the system is too old, before anything is installed."""
    sys.path.insert(0, os.path.join(REPO, "install", "linux-pkg"))
    import make_deb
    depends = [d.strip() for d in make_deb.DISCORD_DEPENDS.split(",")]
    recommends = [d.strip() for d in make_deb.DISCORD_RECOMMENDS.split(",")]
    assert "libc6 (>= %d.%d)" % ln.GLIBC in depends and "mesa-vulkan-drivers | vulkan-icd" in depends
    names = {d.split()[0] for d in depends + recommends}
    for _, feature, why in ln.LIBS:
        assert set(ln.packages("apt", feature)) <= names, feature
        if why in ("to start", "to draw its window"):
            assert set(ln.packages("apt", feature)) <= {d.split()[0] for d in depends}, feature
    control = make_deb.control("1.0.0", 1)
    assert f"Depends: {make_deb.DEPENDS}, {make_deb.DISCORD_DEPENDS}\n" in control
    assert f"Recommends: {make_deb.CINDER_RECOMMENDS}, {make_deb.DISCORD_RECOMMENDS}\n" in control
    assert make_deb.CINDER_RECOMMENDS == linux.PKGS["apt"]["notify"]      # (notify-send: without it nobody sees why Cinder is off)


def test_the_deb_names_its_license():
    sys.path.insert(0, os.path.join(REPO, "install", "linux-pkg"))
    import make_deb
    path, mode, text = make_deb.files("1.0.0")[-1]
    assert (path, mode) == ("usr/share/doc/cinder-setup/copyright", 0o644)
    assert b"\nLicense: GPL-3.0-or-later\n" in text


# ------------------------------------------------------------------ what Discord can't run without

def test_a_fine_system(system):
    rc, out, err = system.sh("discord_can_run; discord_folders; discord_needs", dry_run="1")
    assert (rc, out, err) == (0, "[went on]\n", "")
    system.use()
    checked = ln.system()
    assert [s for s, _ in checked] == ["ok", "ok"], checked
    assert system.missing() == ([], [])


def stops(system, *words, **given):
    """A dry run says it and goes on; a real one ends there, having changed nothing."""
    rc, out, err = system.sh("discord_can_run", **given)
    assert rc == 0 and out.endswith("[went on]\n") and "(a real run would stop here)" in err, (rc, out, err)
    assert err.count("a real run would stop here") == 1, err
    for word in words:
        assert word in err, err
    return err


def test_musl_from_ldd(system):
    system.tool("getconf", "exit 1")
    system.tool("ldd", "echo 'musl libc (x86_64)' >&2; echo 'Version 1.2.5' >&2; exit 1")
    stops(system, "needs glibc", "musl", "Alpine")
    system.use()
    assert "musl" in rows("MISS", ln.system())[0] and len(rows("MISS", ln.system())) == 1
    # for real (the host's own / then; the tools are the stand-ins)
    rc, out, err = system.sh("discord_can_run", dry_run="")
    assert rc == 1 and "musl" in err and "Nothing was changed." in err and "[went on]" not in out
    assert not os.path.exists(os.path.join(system.home, ".local"))


def test_musl_from_its_loader(system):
    system.tool("getconf", "exit 1")
    system.gone("lib64/ld-linux-x86-64.so.2")
    system.file("lib/ld-musl-x86_64.so.1", X64)
    stops(system, "musl")
    system.use()
    assert ln.libc() == ("musl", None)


def test_an_old_glibc(system):
    system.tool("getconf", '[ "$1" = LONG_BIT ] && echo 64 || echo "glibc 2.31"')
    stops(system, "needs glibc 2.35 or newer", "This system has glibc 2.31", "Ubuntu 22.04")
    system.use()
    assert "2.31" in rows("MISS", ln.system())[0]


@pytest.mark.parametrize("first,want", [("ldd (Ubuntu GLIBC 2.35-0ubuntu3.8) 2.35", (2, 35)), ("ldd (GNU libc) 2.41", (2, 41)),
                                        ("ldd (GNU libc) 2.9", (2, 9))])
def test_glibc_from_ldd(system, first, want):
    system.tool("getconf", "exit 1")
    system.tool("ldd", f"echo '{first}'")
    system.use()
    assert ln.libc() == ("glibc", want)
    assert system.sh("dsys=; libc_kind; echo \"$libc_is\"")[1].splitlines()[0] == "glibc %d.%d" % want
    assert ("would stop" in system.sh("discord_can_run")[2]) == (want < ln.GLIBC)


def test_a_c_library_that_does_not_say(system):
    system.tool("getconf", "exit 1")
    rc, out, err = system.sh("discord_can_run", verbose="1")
    assert rc == 0 and "Not checked: this system's C library" in out and err == ""
    system.use()
    assert "not checked" in rows("--", ln.system())[0] and rows("MISS", ln.system()) == []


@pytest.mark.parametrize("release", ["etc/NIXOS", "etc/os-release"])
def test_nixos(system, release):
    system.file(release, 'NAME=NixOS\nID=nixos\n')
    # with nix-ld there is a loader that works
    assert system.sh("discord_can_run") == (0, "[went on]\n", "")
    system.use()
    assert rows("MISS", ln.system()) == []
    # without: none, or the one that only prints a message
    system.gone("lib64/ld-linux-x86-64.so.2")
    stops(system, "programs.nix-ld.enable = true", "FHS")
    assert "nix-ld" in rows("MISS", ln.system())[0]
    stub = system.file("nix/store/x-stub-ld-x86_64/libexec/ld.so", X64)
    os.symlink(stub, os.path.join(system.root, "lib64/ld-linux-x86-64.so.2"))
    stops(system, "NixOS")
    assert "nix-ld" in rows("MISS", ln.system())[0]


def test_no_loader(system):
    system.gone("lib64/ld-linux-x86-64.so.2")
    stops(system, "has no /lib64/ld-linux-x86-64.so.2")
    system.use()
    assert "program loader" in rows("MISS", ln.system())[0]


def test_another_processor(system, monkeypatch):
    stops(system, "only runs on 64-bit Intel and AMD computers", "riscv64", uname_arch="riscv64")
    stops(system, "i686", uname_arch="i686")
    assert system.sh("discord_can_run", uname_arch="arm64") == (0, "[went on]\n", "")   # (the manifest answers)
    monkeypatch.setattr(ln, "machine", lambda: "aarch64")
    system.use()
    assert "aarch64" in rows("MISS", ln.system())[0]
    system.tool("getconf", '[ "$1" = LONG_BIT ] && echo 32 || echo "glibc 2.39"')
    stops(system, "32-bit system")


def test_it_is_not_asked_elsewhere(system):
    """macOS, and a dry run for Linux on another system without a made-up one."""
    system.tool("getconf", "echo 'glibc 2.17'")
    assert system.sh("discord_can_run; discord_folders; discord_needs", os="macos") == (0, "[went on]\n", "")
    system.tool("uname", "echo MINGW64_NT")
    assert system.sh("CINDER_TEST_SYSTEM=; discord_can_run; discord_folders; discord_needs") == (0, "[went on]\n", "")


# ------------------------------------------------------------------ folders

@pytest.mark.parametrize("mounts,want", [
    ("/dev/a / ext4 rw,relatime 0 0\n", 1),
    ("/dev/a / ext4 rw,noexec,relatime 0 0\n", 0),
    ("/dev/a / ext4 rw 0 0\n/dev/b {home} ext4 rw,nosuid,noexec 0 0\n", 0),
    ("/dev/a / ext4 rw,noexec 0 0\n/dev/b {home} ext4 rw 0 0\n", 1),
    ("/dev/a / ext4 rw 0 0\n/dev/b {home} ext4 rw 0 0\n/dev/c {home} ext4 noexec 0 0\n", 0),   # (one over the other)
    ("/dev/a / ext4 rw 0 0\n/dev/b {home}x ext4 rw,noexec 0 0\n", 1),                            # (only the same start)
    ("/dev/a / ext4 rw,x-opt=noexecx 0 0\n", 1),
    ("", 2)])
def test_noexec(system, mounts, want):
    system.file("proc/self/mounts", mounts.format(home=system.home))
    assert system.sh("is_linux_here; mounted_with noexec \"$home/not/there yet\"; echo \"rc=$?\"")[1].splitlines()[0] == f"rc={want}"


def test_noexec_with_a_space_in_the_mount_point(system):
    folder = os.path.join(system.home, "my disk")
    os.makedirs(folder)
    system.file("proc/self/mounts", "/dev/a / ext4 rw 0 0\n/dev/b %s ext4 rw,noexec 0 0\n" % folder.replace(" ", "\\040"))
    assert "rc=0" in system.sh('is_linux_here; mounted_with noexec "$home/my disk/x"; echo "rc=$?"')[1]


def test_a_folder_that_runs_nothing(system):
    system.file("proc/self/mounts", f"/dev/a / ext4 rw 0 0\n/dev/b {system.home} ext4 noexec 0 0\n")
    rc, out, err = system.sh("discord_folders")
    assert rc == 0 and "can't start from ~/.local/opt/cinder-phoenix" in err and "--dir" in err, err
    assert "Cinder can't run from ~/.local/share/cinder" in err and "CINDER_DATA_DIR" in err, err
    assert "--dir" not in system.sh("discord_folders", want_phoenix="")[2]
    system.gone("proc/self/mounts")
    rc, out, err = system.sh("discord_folders")
    assert (rc, err, out.count("Not checked: whether programs can run in")) == (0, "", 2), out


def test_the_doctors_folders(tmp_path, monkeypatch):
    assert ln.runs_programs(str(tmp_path / "not" / "there")) is True
    assert ln.folders([("Cinder's folder", str(tmp_path))])[0][0] == "ok"
    monkeypatch.setattr(ln.os, "statvfs", lambda p: type("S", (), {"f_flag": os.ST_NOEXEC})())
    assert ln.folders([("Cinder's folder", str(tmp_path))])[0][0] == "MISS"

    def fails(path):
        raise PermissionError(13, "no")
    monkeypatch.setattr(ln.os, "statvfs", fails)
    assert ln.folders([("Cinder's folder", str(tmp_path))]) == [("--", "programs can run in Cinder's folder: not checked")]


# ------------------------------------------------------------------ libraries and the Vulkan driver

def test_missing_libraries_in_one_message(system):
    system.tool("apt-get", "exit 0")
    system.libs([n for n in LIBRARIES if n not in ("libxkbcommon-x11.so.0", "libvulkan.so.1", "libnss3.so", "libcups.so.2")],
                more=["libvulkan.so.1"])   # (the 32-bit one is no help)
    system.gone("usr/share/vulkan/icd.d/intel_icd.x86_64.json")
    system.file("usr/share/vulkan/icd.d/intel_icd.i686.json", "{}")
    assert system.missing() == (["xkb-x11", "vulkan", "vulkan-driver", "nss", "cups"], [])
    rc, out, err = system.sh("discord_needs")
    assert rc == 0 and out == "[went on]\n"
    assert err.count("! ") == 1 and "    to start: libxkbcommon-x11.so.0\n    to draw its window: libvulkan.so.1, a Vulkan driver\n" \
        "    for Activities, apps and adding a card: libnss3.so, libcups.so.2\n" in err, err
    assert "Get it with: sudo apt install libxkbcommon-x11-0 libvulkan1 mesa-vulkan-drivers libnss3 libcups2" in err, err


def test_no_word_about_libraries_where_discord_cannot_run(system):
    system.libs([])
    system.tool("getconf", '[ "$1" = LONG_BIT ] && echo 64 || echo "glibc 2.31"')
    err = system.sh("discord_can_run; discord_needs")[2]
    assert "2.31" in err and "Get it with" not in err, err


def test_nothing_stops_for_a_missing_library(system):
    """Discord can start all the same, or the user's system has it where nobody looks: a real run goes on too."""
    system.libs(["libxkbcommon.so.0"])
    system.tool("pacman", "exit 0")
    rc, out, err = system.sh("is_linux_here() { dsys=$CINDER_TEST_SYSTEM; }; discord_needs", dry_run="")
    assert rc == 0 and "[went on]" in out and "sudo pacman -S" in err, (out, err)


@pytest.mark.parametrize("yes,answer,runs", [("", "y", True), ("", "n", False), ("1", "", False)])
def test_the_offer_in_a_terminal(system, yes, answer, runs):
    """One question, then the command it showed. With --yes nobody waits at the terminal: no question of sudo's either."""
    import pty
    system.libs([n for n in LIBRARIES if n != "libpulse.so.0"])
    system.tool("pacman", "exit 0")
    system.tool("sudo", f'echo PASSWORD; echo "$*" >>"{system.home}/sudo.log"; exec "$@"')
    run = os.path.join(system.home, "run.sh")
    with open(run, "w") as f:
        f.write(system.script("is_linux_here() { dsys=$CINDER_TEST_SYSTEM; }; discord_needs", dry_run="", yes=yes))
    pid, fd = pty.fork()
    if pid == 0:
        try:
            os.execve("/bin/sh", ["sh", run], {**system.env, "TERM": "dumb", "CINDER_TEST_SYSTEM": system.root})
        finally:
            os._exit(127)
    os.write(fd, (answer + "\n").encode())
    out = b""
    try:
        while part := os.read(fd, 4096):
            out += part
    except OSError:   # (Linux: the other end is closed)
        pass
    os.close(fd)
    os.waitpid(pid, 0)
    said, log = out.decode(), os.path.join(system.home, "sudo.log")
    assert "for voice and sound: libpulse.so.0" in said and "pacman -S" in said and "[went on]" in said, said
    assert ("Install that now?" in said) == (not yes), said
    assert os.path.exists(log) == runs
    if runs:
        with open(log) as f:
            assert "pacman -S --needed --noconfirm libpulse" in f.read()
        assert "PASSWORD" in said and "Installing them now." in said.split("PASSWORD")[1] and said.count("Installing them now.") == 1, said


@pytest.mark.parametrize("where", [("LD_LIBRARY_PATH", None), (None, "usr/lib/x86_64-linux-gnu"), (None, "usr/lib64")])
def test_a_library_that_the_list_does_not_name(system, where, tmp_path):
    system.libs([n for n in LIBRARIES if n != "libpulse.so.0"])
    folder = where[1] or "opt/own"
    system.file(f"{folder}/libpulse.so.0", I386)
    if where[0]:
        system.env[where[0]] = os.path.join(system.root, folder)
    assert system.missing() == (["pulse"], [])
    system.file(f"{folder}/libpulse.so.0", X64)
    assert system.missing() == ([], [])


def test_a_system_that_cannot_list_its_libraries(system):
    """"not checked", for those that aren't in a usual folder either."""
    system.tool("ldconfig", "exit 1")
    system.file("usr/lib64/libxkbcommon.so.0", X64)
    missing, unknown = system.missing()
    assert missing == [] and unknown == [n for n in LIBRARIES if n != "libxkbcommon.so.0"]
    rc, out, err = system.sh("discord_needs")
    assert rc == 0 and err == "" and "Not checked, as this system can't list its libraries: libxkbcommon-x11.so.0" in out


def test_wayland_only_where_it_runs(system):
    system.libs([n for n in LIBRARIES if n != "libwayland-client.so.0"])
    assert system.missing()[0] == ["wayland"]
    del system.env["WAYLAND_DISPLAY"]
    assert system.missing()[0] == []


@pytest.mark.parametrize("place", ["etc/vulkan/icd.d/a.json", "usr/local/share/vulkan/icd.d/a.json", "run/opengl-driver/share/vulkan/icd.d/a.json",
                                   "HOME/.local/share/vulkan/icd.d/a.json", "XDG_DATA_DIRS", "VK_DRIVER_FILES"])
def test_where_a_vulkan_driver_can_be(system, place):
    system.gone("usr/share/vulkan/icd.d/intel_icd.x86_64.json")
    assert system.missing()[0] == ["vulkan-driver"]
    if place.startswith("HOME"):
        system.file("../home" + place[4:], "{}")
    elif place == "XDG_DATA_DIRS":
        system.file("flat/vulkan/icd.d/a.json", "{}")
        system.env[place] = f"/nowhere:{system.root}/flat"
    elif place == "VK_DRIVER_FILES":
        system.env[place] = "/nowhere.json:" + system.file("my driver.json", "{}")
    else:
        system.file(place, "{}")
    assert system.missing()[0] == []


def test_discords_own_files_with_ldd(system, tmp_path):
    lib = tmp_path / "discord" / "lib" / "discord-phoenix"
    (tmp_path / "discord" / "bin").mkdir(parents=True)
    lib.mkdir(parents=True)
    phoenix = tmp_path / "discord" / "bin" / "discord-phoenix"
    for f in (phoenix, lib / "libdiscord_media_core.so"):
        f.write_bytes(X64)
    system.libs([n for n in LIBRARIES if n != "libpulse.so.0"])
    system.tool("ldd", 'case $1 in *media_core*) printf "\\tlibpulse.so.0 => not found\\n\\tlibother.so.2 => not found\\n" ;;\n'
                       '*) echo "$1: /lib/libstdc++.so.6: version \\`GLIBCXX_3.4.30\' not found (required by $1)" >&2 ;; esac')
    system.use()
    checked, missing = ln.needs(str(phoenix))
    assert missing == ["pulse"]
    own = [t for t in rows("MISS", checked) if t.startswith("Discord's own files")]
    assert own == ["Discord's own files also need: libstdc++.so.6 version `GLIBCXX_3.4.30' not found, libother.so.2"], checked
    os.remove(os.path.join(system.bin, "ldd"))
    assert "not checked (no ldd)" in " ".join(rows("--", ln.needs(str(phoenix))[0]))


def test_the_doctor_prints_it(system, monkeypatch, capsys):
    system.libs([n for n in LIBRARIES if n != "libpulse.so.0"])
    system.tool("dnf", "exit 0")
    system.use()
    monkeypatch.setenv("CINDER_DATA_DIR", os.path.join(system.home, "data"))
    assert linux.doctor(os.path.join(system.home, "data")) == 0
    out = capsys.readouterr().out
    assert " Discord's app needs:\n  ok    64-bit Intel or AMD processor" in out
    assert "  ok    glibc 2.35 or newer: 2.39\n" in out and "  MISS  for voice and sound: libpulse.so.0\n" in out
    assert "  ok    programs can run in Cinder's folder\n" in out
    assert re.search(r"Install what is missing with:\n  sudo dnf install \S.*pulseaudio-libs|Install what is missing with:\n  sudo dnf install pulseaudio-libs", out), out


def test_the_checks_come_before_the_download():
    """In do_install: whether Discord can run here before the manifest is loaded, the folders before the plan, and what has to be
    installed right after it: the plan says what that is for. Nothing is downloaded by then."""
    with open(os.path.join(REPO, "install", "install.sh"), encoding="utf-8") as f:
        body = f.read().partition("\ndo_install() {\n")[2].partition("\n}\n")[0]
    at = [body.index(w) for w in ("discord_can_run", "\n   load_manifest", "\n   discord_folders", "# ---- the plan", "plain_plan", "then linux_preflight", "discord_needs", "Install Cinder?", "draw_plan")]
    assert at == sorted(at), at


if __name__ == "__main__":
    sys.exit(pytest.main([__file__]))
