"""The Phoenix that Discord's own Linux package keeps up to date (packages 1:1.0.174 and newer).

/usr/bin/discord starts a launcher that runs the regular app or Phoenix. Phoenix is in the user's config folder:
  ~/.config/discord/launcher_settings.toml        distribution = "phoenix": the launcher runs Phoenix
  ~/.config/discord/install-state/phoenix.toml    next = "2.0.101989": the build that the next start runs
  ~/.config/discord/phoenix-2.0.101989/           a folder per build: bin/discord-phoenix, Discord (a sh wrapper), lib/
  ~/.config/discord/phoenix/                      the data that all builds share
PTB and Canary have discordptb and discordcanary there (the names are in Discord's updater; those packages were not
seen installed).

An update puts phoenix-<new> next to the running build, writes its number into phoenix.toml, and deletes older builds at
some point. So Cinder never holds on to one of these folders: it asks here again whenever phoenix.toml names another
build (stamp). Only Discord's own folder (roots) is followed to a newer build: a folder with this layout anywhere else is
a Discord like any other. Discord's files are only read. install.sh's linux_official picks the same build.
"""
import os, re, struct

import buildinfo

# (the folder in ~/.config, the package's name in /usr/bin and among the menu entries), in the order they are taken
CHANNELS = (("discord", "discord"), ("discordptb", "discord-ptb"), ("discordcanary", "discord-canary"))
BINARY = os.path.join("bin", "discord-phoenix")
PROGRAMS = "/usr/bin"
MAX_TOML = 64 * 1024
# The launcher's sed (linux.py) and install.sh's read the same: the first line that names a build.
NEXT = re.compile(rb'^[ \t]*next[ \t]*=[ \t]*"([0-9]+\.[0-9]+\.[0-9]+)"', re.M)
NEXT_SED = r'^[[:blank:]]*next[[:blank:]]*=[[:blank:]]*"\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)".*'
# As Discord's launcher reads it (1.0.177): only in double quotes, and not in a [table].
SELECTED = re.compile(rb'\A(?:(?![ \t]*\[).*\n)*?[ \t]*distribution[ \t]*=[ \t]*"phoenix"[ \t]*(?:#.*)?\r?(?:\n|\Z)')


def config_dir():
    return os.environ.get("XDG_CONFIG_HOME") or os.path.expanduser("~/.config")


def roots():
    """Discord's folder of each channel, there or not."""
    return [os.path.join(config_dir(), name) for name, _ in CHANNELS]


def read(path):
    try:
        with open(path, "rb") as f:
            return f.read(MAX_TOML)
    except OSError:
        return b""


def state_file(root):
    return os.path.join(root, "install-state", "phoenix.toml")


def settings_file(root):
    return os.path.join(root, "launcher_settings.toml")


def named(root):
    """The build phoenix.toml names for the next start, or "" (no file, or nothing readable in it)."""
    m = NEXT.search(read(state_file(root)))
    return m[1].decode() if m else ""


def selected(root):
    """Whether Discord's launcher runs Phoenix. Without that line it runs the regular app."""
    return SELECTED.search(read(settings_file(root))) is not None


def whole(path):
    """An ELF file with nothing missing at its end, which is where the linker puts the section table. A build that is
    still being copied has its first bytes and not its last."""
    try:
        with open(path, "rb") as f:
            head = f.read(64)
            size = os.fstat(f.fileno()).st_size
        if len(head) < 64 or head[:4] != b"\x7fELF":
            return False
        table, = struct.unpack_from("<Q", head, 40)
        entry, count = struct.unpack_from("<HH", head, 58)
        return table + entry * count <= size
    except OSError:
        return False


def binary(root, version):
    """The Phoenix of that build, or None while its folder is not complete. (A program that is somewhere else, through a
    link, is not that build's: linux.phoenix_binary.)"""
    folder = os.path.realpath(os.path.join(root, "phoenix-" + version))
    exe = os.path.realpath(os.path.join(folder, BINARY))
    ours = exe.startswith(os.path.join(folder, "")) and os.path.isfile(os.path.join(folder, "discord-packaging.json"))
    return exe if ours and whole(exe) else None


def current(root):
    """The Phoenix the next start runs: the build phoenix.toml names. When that file or that build is missing or not
    complete, the newest complete build. None without one."""
    v = named(root)
    exe = binary(root, v) if v else None
    if exe:
        return exe
    try:
        names = os.listdir(root)
    except OSError:
        return None
    for n in sorted(filter(buildinfo.parse_version, names), key=lambda n: buildinfo.parse_version(n) or (), reverse=True):
        exe = binary(root, n[len("phoenix-"):])
        if exe:
            return exe
    return None


def where(path):
    """(Discord's folder, the build) for a path in one of the phoenix-<version> folders of roots(), else None. That folder
    may be gone already: Discord deletes old builds."""
    if not path:
        return None
    p = os.path.realpath(os.path.expanduser(path))
    while os.path.dirname(p) != p:
        up, name = os.path.split(p)
        if buildinfo.parse_version(name):
            return (up, name[len("phoenix-"):]) if up in map(os.path.realpath, roots()) else None
        p = up
    return None


def follow(path):
    """The Phoenix to use for a path in Discord's folder, or that folder itself: the one the next start runs. None for any
    other path."""
    at = where(path)
    if at:
        return current(at[0])
    root = os.path.realpath(os.path.expanduser(path)) if path else ""
    return current(root) if root in map(os.path.realpath, roots()) else None


def find():
    """The Phoenix of the first channel whose launcher runs Phoenix, or None."""
    return next((exe for exe in map(current, filter(selected, roots())) if exe), None)


def unfinished():
    """The first folder where Discord is to run Phoenix but has no complete build yet, or None."""
    return next((r for r in roots() if selected(r) and not current(r)), None)


def version(phoenix):
    at = where(phoenix)
    return at[1] if at else ""


def root_of(phoenix):
    at = where(phoenix)
    return at[0] if at else ""


def stamp(phoenix):
    """What linux.stamp adds for one of these builds, "" for any other Phoenix: the build phoenix.toml names and its
    binary's `stat -Lc '%s %Y %i'`, as the launcher works it out. When Discord has moved on since `phoenix` was chosen,
    something the launcher never gets, so that the next start looks again."""
    at = where(phoenix)
    if not at:
        return ""
    if current(at[0]) != os.path.realpath(phoenix):
        return "|updated"
    v = named(at[0])
    try:
        st = os.stat(os.path.join(at[0], "phoenix-" + v, BINARY))
        return f"|{v}|{st.st_size} {int(st.st_mtime)} {st.st_ino}"
    except OSError:
        return f"|{v}|"


def package(phoenix):
    """The package's name (discord, discord-ptb, discord-canary), or ""."""
    at = where(phoenix)
    return {os.path.realpath(r): p for r, (_, p) in zip(roots(), CHANNELS)}[at[0]] if at else ""


def program(phoenix):
    """The package's own command, which downloads Phoenix again when no build is left, or ""."""
    p = package(phoenix)
    return command(p) if p and os.access(command(p), os.X_OK) else ""


def command(name):
    return os.path.join(PROGRAMS, name)


def menu_entry(phoenix):
    """(file name, icon, window class) of the package's menu entry, or None. An entry of the same name in the user's
    folder takes its place, and it is back when that one goes. The window class is another one than that of a Phoenix
    installed by itself: a desktop finds the window's entry by it."""
    p = package(phoenix)
    for d in (os.environ.get("XDG_DATA_DIRS") or "/usr/local/share:/usr/share").split(":") if p else ():
        text = read(os.path.join(d, "applications", p + ".desktop"))
        if text:
            found = [re.search(rb"^%s=([^\r\n]+)" % key, text, re.M) for key in (b"Icon", b"StartupWMClass")]
            icon, window = (m[1].decode(errors="replace").strip() if m else p for m in found)
            return p + ".desktop", icon, window
    return None


def running(phoenix, exes):
    """The Phoenix of this install among the running programs `exes`, or None: `phoenix` itself, or an older or newer
    build in the same folder. After an update the old one runs on until Discord is closed, also once it is deleted."""
    mine = os.path.realpath(phoenix)
    if mine in exes:
        return mine
    root = root_of(phoenix)
    return next((e for e in sorted(exes) if e.endswith(os.sep + BINARY) and root and root_of(e) == root), None)


def starts(program, phoenix):
    """Whether this program opens the Discord `phoenix`: that file, or for the one of Discord's own package another build in
    its folder, or the package's launcher when that runs Phoenix (relaunch.cpp's starts_this_discord says the same)."""
    if program == os.path.realpath(phoenix):
        return True
    root = root_of(phoenix)
    if not root or not program:
        return False
    at = where(program)
    return bool(at) and at[0] == root or \
        selected(root) and os.path.isfile(os.path.join(os.path.dirname(os.path.realpath(program)), "launcher.conf"))


def updates_itself(root):
    """Whether Discord can update what is in this folder: without its installer.db (an SQLite file) it turns that off."""
    return read(os.path.join(root, "installer.db")).startswith(b"SQLite format 3\0")


def notes(phoenix):
    """Lines for --status and --doctor."""
    at = where(phoenix)
    if not at:
        return []
    if updates_itself(at[0]):
        out = [f"from Discord's own package, which keeps it up to date ({at[0]})"]
    else:
        out = [f"from Discord's own package ({at[0]})",
               "Discord doesn't update this copy at the moment: its record installer.db is missing or damaged"]
    if not selected(at[0]):   # (a choice in Discord's settings; Cinder goes on with this copy)
        out.append("Discord's own launcher is set to the regular app now: this copy may no longer be updated "
                   f"({settings_file(at[0])})")
    exe = current(at[0])
    if exe and exe != os.path.realpath(phoenix):
        out.append(f"update installed: Discord {version(exe)} goes in at the next start")
    elif not exe:
        out.append("no complete build is there: start Discord without Cinder once, so that it downloads one")
    return out
