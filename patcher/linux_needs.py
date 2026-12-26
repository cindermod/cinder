"""What Discord's own app (Phoenix) needs on Linux, for `cinder --doctor`: the processor, glibc, the program
loader, libraries, a Vulkan driver, and folders that programs can run from.

install/install.sh looks at the same things before it downloads Discord (discord_can_run, discord_folders,
discord_needs) and has the lists in shell; patcher/tests/test_linux_needs.py compares them. They come from
Discord's builds 2.0.101989 to 2.0.102204: what the app, its voice engine and its web engine (libcef.so) are linked
with, and the libraries it looks for itself while it runs. Not named: what a package below always brings along.

A check gives (state, text): "ok", "MISS" for what is missing, "--" for what can't be found out here.
"""
import glob, os, platform, re, shutil, subprocess

GLIBC = (2, 35)
LOADER = "/lib64/ld-linux-x86-64.so.2"
# (library, its package in PKGS, what Discord uses it for)
LIBS = (
    ("libxkbcommon.so.0", "xkb", "to start"),
    ("libxkbcommon-x11.so.0", "xkb-x11", "to start"),
    ("libstdc++.so.6", "stdcxx", "to start"),
    ("libgcc_s.so.1", "gcc_s", "to start"),
    ("libvulkan.so.1", "vulkan", "to draw its window"),
    ("a Vulkan driver", "vulkan-driver", "to draw its window"),
    ("libwayland-client.so.0", "wayland", "to open its window on Wayland"),
    ("libfontconfig.so.1", "fontconfig", "to find your fonts"),
    ("libpulse.so.0", "pulse", "for voice and sound"),
    ("libnss3.so", "nss", "for Activities, apps and adding a card"),
    ("libnspr4.so", "nspr", "for Activities, apps and adding a card"),
    ("libatk-bridge-2.0.so.0", "atk-bridge", "for Activities, apps and adding a card"),
    ("libcups.so.2", "cups", "for Activities, apps and adding a card"),
    ("libgbm.so.1", "gbm", "for Activities, apps and adding a card"),
    ("libcairo.so.2", "cairo", "for Activities, apps and adding a card"),
    ("libpango-1.0.so.0", "pango", "for Activities, apps and adding a card"),
    ("libXcomposite.so.1", "xcomposite", "for Activities, apps and adding a card"),
    ("libXdamage.so.1", "xdamage", "for Activities, apps and adding a card"),
    ("libXfixes.so.3", "xfixes", "for Activities, apps and adding a card"),
    ("libXrandr.so.2", "xrandr", "for Activities, apps and adding a card"),
    ("libva.so.2", "va", "for hardware video"),
    ("libva-drm.so.2", "va-drm", "for hardware video"),
    ("libpipewire-0.3.so.0", "pipewire", "for screen sharing on Wayland"),
    ("libEGL.so.1", "egl", "for screen sharing on Wayland"),
)
# The packages, as in install.sh's pkg_names. vulkan-driver: vulkan_packages.
PKGS = {
    "apt": {"xkb": "libxkbcommon0", "xkb-x11": "libxkbcommon-x11-0", "stdcxx": "libstdc++6", "gcc_s": "libgcc-s1",
            "vulkan": "libvulkan1", "wayland": "libwayland-client0", "fontconfig": "libfontconfig1", "pulse": "libpulse0",
            "nss": "libnss3", "nspr": "libnspr4", "atk-bridge": "libatk-bridge2.0-0", "cups": "libcups2", "gbm": "libgbm1",
            "cairo": "libcairo2", "pango": "libpango-1.0-0", "xcomposite": "libxcomposite1", "xdamage": "libxdamage1",
            "xfixes": "libxfixes3", "xrandr": "libxrandr2",
            "va": "libva2", "va-drm": "libva-drm2", "pipewire": "libpipewire-0.3-0", "egl": "libegl1"},
    "pacman": {"xkb": "libxkbcommon", "xkb-x11": "libxkbcommon-x11", "stdcxx": "gcc-libs", "gcc_s": "gcc-libs",
               "vulkan": "vulkan-icd-loader", "wayland": "wayland", "fontconfig": "fontconfig", "pulse": "libpulse",
               "nss": "nss", "nspr": "nspr", "atk-bridge": "at-spi2-core", "cups": "libcups", "gbm": "mesa",
               "cairo": "cairo", "pango": "pango", "xcomposite": "libxcomposite", "xdamage": "libxdamage", "xfixes": "libxfixes",
               "xrandr": "libxrandr", "va": "libva", "va-drm": "libva", "pipewire": "libpipewire", "egl": "libglvnd"},
    "dnf": {"xkb": "libxkbcommon", "xkb-x11": "libxkbcommon-x11", "stdcxx": "libstdc++", "gcc_s": "libgcc",
            "vulkan": "vulkan-loader", "wayland": "libwayland-client", "fontconfig": "fontconfig", "pulse": "pulseaudio-libs",
            "nss": "nss", "nspr": "nspr", "atk-bridge": "at-spi2-atk", "cups": "cups-libs", "gbm": "mesa-libgbm",
            "cairo": "cairo", "pango": "pango", "xcomposite": "libXcomposite", "xdamage": "libXdamage", "xfixes": "libXfixes",
            "xrandr": "libXrandr", "va": "libva", "va-drm": "libva", "pipewire": "pipewire-libs", "egl": "libglvnd-egl"},
    "zypper": {"xkb": "libxkbcommon0", "xkb-x11": "libxkbcommon-x11-0", "stdcxx": "libstdc++6", "gcc_s": "libgcc_s1",
               "vulkan": "libvulkan1", "wayland": "libwayland-client0", "fontconfig": "libfontconfig1", "pulse": "libpulse0",
               "nss": "mozilla-nss", "nspr": "mozilla-nspr", "atk-bridge": "libatk-bridge-2_0-0", "cups": "libcups2",
               "gbm": "libgbm1", "cairo": "libcairo2", "pango": "libpango-1_0-0", "xcomposite": "libXcomposite1",
               "xdamage": "libXdamage1", "xfixes": "libXfixes3", "xrandr": "libXrandr2", "va": "libva2", "va-drm": "libva-drm2", "pipewire": "libpipewire-0_3-0", "egl": "libglvnd"},
}
# The Vulkan driver for a graphics card's maker (its PCI vendor id); "": for any other card, one that draws with the processor.
VULKAN = {"pacman": {"0x8086": "vulkan-intel", "0x1002": "vulkan-radeon", "0x10de": "vulkan-nouveau", "": "vulkan-swrast"},
          "zypper": {"0x8086": "libvulkan_intel", "0x1002": "libvulkan_radeon", "0x10de": "libvulkan_nouveau", "": "libvulkan_lvp"}}
ROOT = ""   # tests: a folder that stands in for / (its /etc, /lib64, /usr, /sys and /proc)


def say(cmd, path=None):
    """What a program prints, both streams; "" when it isn't there or doesn't finish."""
    exe = shutil.which(cmd[0], path=path)
    if not exe:
        return ""
    try:
        r = subprocess.run([exe, *cmd[1:]], capture_output=True, text=True, errors="replace", timeout=20)
    except (OSError, subprocess.SubprocessError):
        return ""
    return r.stdout + r.stderr


def os_id():
    """The distribution's ID in /etc/os-release, "" when it isn't said."""
    try:
        with open(ROOT + "/etc/os-release") as f:
            m = re.search(r'^ID="?([\w.-]+)"?$', f.read(), re.M)
    except OSError:
        return ""
    return m.group(1) if m else ""


def vulkan_drivers(pm):
    """VULKAN as far as this system has the packages: only Tumbleweed has Mesa's driver for NVIDIA cards, openSUSE
    Leap and SUSE's own systems don't. {} where one package has all drivers."""
    names = dict(VULKAN.get(pm, {}))
    if pm == "zypper" and os_id().startswith(("opensuse-leap", "sle")):
        del names["0x10de"]
    return names


def vulkan_packages(pm):
    """The Vulkan drivers for the graphics cards in this computer, as install.sh's vulkan_pkgs."""
    drivers = vulkan_drivers(pm)
    if not drivers:
        return ["mesa-vulkan-drivers"]
    makers = set()
    for path in glob.glob(ROOT + "/sys/class/drm/card*/device/vendor"):
        try:
            with open(path) as f:
                makers.add(f.read().strip())
        except OSError:
            pass
    names = [drivers[m] for m in sorted(makers) if m in drivers]
    if pm == "pacman" and os.path.exists(ROOT + "/proc/driver/nvidia/version"):   # NVIDIA's own kernel driver
        names = ["nvidia-utils" if n == "vulkan-nouveau" else n for n in names]
    return names or [drivers[""]]


def packages(pm, feature):
    """The packages with one of LIBS, for a package manager; [] for a name that isn't one of them."""
    if feature == "vulkan-driver":
        return vulkan_packages(pm)
    name = PKGS[pm].get(feature)
    return [name] if name else []


def fixed_system():
    """"ostree" or "ro" where the system's own files are read-only, so that its package manager can't add
    anything, else "" (install.sh has the same)."""
    if os.path.exists(ROOT + "/run/ostree-booted"):   # Fedora Silverblue, Kinoite, Bazzite
        return "ostree"
    try:
        return "ro" if os.statvfs(ROOT + "/usr").f_flag & os.ST_RDONLY else ""   # (SteamOS, for example)
    except (AttributeError, OSError):
        return ""


# ------------------------------------------------------------------ the checks

def libc():
    """("glibc", (2, 39)), ("musl", None) or (None, None) when it can't be told."""
    m = re.match(r"glibc (\d+)\.(\d+)", say(["getconf", "GNU_LIBC_VERSION"]))
    if not m:
        first = (say(["ldd", "--version"]).splitlines() or [""])[0]
        if first.startswith("musl"):
            return "musl", None
        m = re.search(r"\b(\d+)\.(\d+)\s*$", first) if re.search("GNU|GLIBC", first) else None
    if m:
        return "glibc", (int(m.group(1)), int(m.group(2)))
    if not os.path.exists(ROOT + LOADER) and glob.glob(ROOT + "/lib/ld-musl-*.so.1"):
        return "musl", None
    return None, None


def is_nixos():
    return os.path.exists(ROOT + "/etc/NIXOS") or os_id() == "nixos"


def machine():
    return platform.machine().lower()


def system():
    """The rows about what Discord can't run without."""
    rows, cpu = [], machine()
    rows.append(("ok", f"64-bit Intel or AMD processor: {cpu}") if cpu in ("x86_64", "amd64") else
                ("MISS", f"64-bit Intel or AMD processor (x86-64): this one is {cpu}, and Discord's app for Linux has no build for it"))
    kind, version = libc()
    want = ".".join(map(str, GLIBC))
    if kind == "musl":
        rows.append(("MISS", f"glibc {want} or newer: this system uses musl, which Discord's app can't run on"))
    elif not version:
        rows.append(("--", f"glibc {want} or newer: not checked (neither getconf nor ldd says which one this is)"))
    else:
        have = ".".join(map(str, version))
        rows.append(("ok", f"glibc {want} or newer: {have}") if version >= GLIBC else
                    ("MISS", f"glibc {want} or newer: this system has {have}, so it is too old for Discord's app"))
    loader = os.path.realpath(ROOT + LOADER) if os.path.exists(ROOT + LOADER) else ""
    if is_nixos() and (not loader or "stub-ld" in loader):
        rows.append(("MISS", "program loader: NixOS only starts programs built for it. Set programs.nix-ld.enable = true, or use an FHS environment"))
    elif not loader and kind != "musl":
        rows.append(("MISS", f"program loader: {LOADER} is not there, so ordinary 64-bit Linux programs can't start"))
    return rows


def runs_programs(folder):
    """True, False when its filesystem is mounted noexec, or None when that can't be told."""
    while not os.path.isdir(folder) and os.path.dirname(folder) != folder:
        folder = os.path.dirname(folder)
    try:
        return not os.statvfs(folder).f_flag & os.ST_NOEXEC
    except (AttributeError, OSError):
        return None


def folders(paths):
    """Rows for (what, folder) pairs."""
    rows = []
    for what, folder in paths:
        runs = runs_programs(folder)
        rows.append(("--", f"programs can run in {what}: not checked") if runs is None else
                    ("ok", f"programs can run in {what}") if runs else
                    ("MISS", f"programs can't run in {what}: {folder} is on a filesystem mounted noexec"))
    return rows


def is_x64(path):
    try:
        with open(path, "rb") as f:
            head = f.read(20)
    except OSError:
        return False
    return head[:4] == b"\x7fELF" and head[18:20] == b"\x3e\0"


def libraries():
    """What the system's own list (ldconfig -p) names for x86-64, or None without that list."""
    path = os.pathsep.join([os.environ.get("PATH", ""), "/usr/sbin", "/sbin"])
    found = {line.split()[0] for line in say(["ldconfig", "-p"], path).splitlines() if "x86-64" in line and "=>" in line}
    return found or None


def in_a_folder(name):
    dirs = [d for d in os.environ.get("LD_LIBRARY_PATH", "").split(":") if d]
    dirs += [ROOT + d for d in ("/lib64", "/usr/lib64", "/lib/x86_64-linux-gnu", "/usr/lib/x86_64-linux-gnu", "/usr/lib", "/lib",
                                "/usr/local/lib64", "/usr/local/lib")]
    return any(is_x64(os.path.join(d, name)) for d in dirs)


def vulkan_driver():
    """Is a Vulkan driver's description where the Vulkan loader looks? A 32-bit one, for games, doesn't count."""
    env, home = os.environ, os.path.expanduser("~")
    named = [p for v in ("VK_DRIVER_FILES", "VK_ICD_FILENAMES", "VK_ADD_DRIVER_FILES") for p in env.get(v, "").split(":") if p]
    if any(os.path.isfile(p) for p in named):
        return True
    dirs = [env.get("XDG_DATA_HOME") or os.path.join(home, ".local", "share"), env.get("XDG_CONFIG_HOME") or os.path.join(home, ".config")]
    dirs += [d for d in env.get("XDG_DATA_DIRS", "").split(":") if d]
    dirs += [ROOT + d for d in ("/etc", "/etc/xdg", "/usr/local/share", "/usr/share", "/run/opengl-driver/share")]
    return any(not re.search(r"\.i[3-6]86\.json$", p) for d in dirs
               for p in glob.glob(os.path.join(glob.escape(d), "vulkan", "icd.d", "*.json")))


def linked(files):
    """Libraries that Discord's own files are linked with and the loader doesn't find (ldd: nothing of Discord
    runs), with the version when a library is too old. Those Discord brings itself aren't listed."""
    bad = []
    if shutil.which("ldd"):
        for path in files:
            for line in say(["ldd", path]).splitlines():
                m = re.match(r"\s*(\S+) => not found", line) or re.search(r"([^/\s]+): (version `[^']+' not found)", line)
                if m:
                    bad.append(" ".join(m.groups()).strip())
    return list(dict.fromkeys(bad))


def discords_files(phoenix):
    """Discord's binary, its voice engine and its web engine, as far as they are there."""
    lib = os.path.join(os.path.dirname(os.path.dirname(phoenix)), "lib", "discord-phoenix")
    files = [phoenix, os.path.join(lib, "libdiscord_media_core.so")]
    files += sorted(glob.glob(os.path.join(glob.escape(lib), "modules", "discord_cef-*", "discord_cef", "libcef.so")))[-1:]
    return [p for p in files if os.path.isfile(p)]


def needs(phoenix=None):
    """(rows about libraries, the features in PKGS that are missing). phoenix: Discord's binary."""
    known, rows, missing = libraries(), [], []
    for why in dict.fromkeys(row[2] for row in LIBS):
        have, lack, unknown = [], [], []
        for name, feature, _ in (row for row in LIBS if row[2] == why):
            if feature == "wayland" and not os.environ.get("WAYLAND_DISPLAY"):
                continue
            if vulkan_driver() if feature == "vulkan-driver" else (known and name in known) or in_a_folder(name):
                have.append(name)
            elif known or feature == "vulkan-driver":
                lack.append(name)
                missing.append(feature)
            else:
                unknown.append(name)
        if lack:
            rows.append(("MISS", f"{why}: {', '.join(lack)}"))
        elif have and not unknown:
            rows.append(("ok", f"{why}: {', '.join(have)}"))
        if unknown:
            rows.append(("--", f"{why}: {', '.join(unknown)}: not checked (this system can't list its libraries)"))
    if phoenix:
        named = {name for name, feature, _ in LIBS if feature in missing}
        rest = [b for b in linked(discords_files(phoenix)) if b not in named]
        if rest:
            rows.append(("MISS", "Discord's own files also need: " + ", ".join(rest)))
        elif not shutil.which("ldd"):
            rows.append(("--", "what Discord's own files are linked with: not checked (no ldd)"))
    return rows, missing
