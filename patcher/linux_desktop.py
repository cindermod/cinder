"""Cinder's icon, and who opens discord:// links, on Linux (linux.py uses it at install, at `cinder --links`
and at uninstall).

The icon: Discord's Linux package has none and no menu entry, so Cinder's entries bring their own,
dev.inimi.Cinder (the one the cinder-setup package has), in the user's icon folder. A menu entry that takes
Discord's place shows Discord's icon where the system has it.

The links: before Cinder's handler becomes the default, the one that was is noted in linux.json
("links_before"). When Cinder gives the links up, that one is the default again, and nothing of Cinder is left
in mimeapps.list.
"""
import glob, os, re, shutil, subprocess

NAME = "dev.inimi.Cinder"
HANDLER = NAME + ".url-handler.desktop"   # alongside mode; linux.py's own is <desktop id>.url-handler.desktop
WINDOW = "com.discord.libdiscord"         # the id of Discord's window (its app id)
SCHEME = "x-scheme-handler/discord"
DATA_DIRS = "/usr/local/share:/usr/share"  # where XDG_DATA_DIRS isn't set
MARK = "An ember: Cinder's mark"          # in the icon: only a file with it is Cinder's
# install/linux-pkg/dev.inimi.Cinder.svg, which a release's bundle does not hold (test_linux_desktop.py compares them)
ICON = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <!-- An ember: Cinder's mark for the menu entry (the installer's terminal colours, 208 and 214). -->
  <rect width="64" height="64" rx="14" fill="#1e1f22"/>
  <path d="M32 8c4 10 16 16 16 30a16 16 0 0 1-32 0c0-8 4-13 8-17 0 6 3 9 6 10-3-8 0-16 2-23z" fill="#ff8700"/>
  <path d="M32 30c3 5 8 8 8 15a8 8 0 0 1-16 0c0-4 2-7 4-9 1 3 2 4 4 5-1-4 0-8 0-11z" fill="#ffaf00"/>
</svg>
"""
LINKS_ENTRY = """[Desktop Entry]
Type=Application
Name=Cinder
Comment=Discord links
NoDisplay=true
Exec={start} %u
TryExec={launcher}
Icon={icon}
MimeType=x-scheme-handler/discord;
Terminal=false
X-Cinder=true
"""
# In Cinder's menu entries, for a desktop's right-click menu (install.sh has the same): a line and the groups at the end
ACTIONS = "Actions=cinder-safe;cinder-retry;\n"
ACTION_GROUPS = """
[Desktop Action cinder-safe]
Name=Start with Cinder's plugins off
Exec="{launcher}" --safe

[Desktop Action cinder-retry]
Name=Try again with Cinder
Exec="{launcher}" --retry
"""
# The links of Discord's own package, whose menu entry Cinder's covers (linux.py package_handler)
PACKAGE_LINKS = LINKS_ENTRY.replace("Name=Cinder", "Name=Discord")


def unusable_data_home():
    """XDG_DATA_HOME when it must not count: it isn't a full path (then the XDG rules say so), or it is the own folder of a
    Snap or Flatpak app, whose terminal this is. The desktop doesn't look there, and an update of that app can delete it.
    install.sh's detect_system agrees."""
    xdg = os.environ.get("XDG_DATA_HOME") or ""
    own = tuple(os.path.expanduser(p) for p in ("~/snap/", "~/.var/app/"))
    return xdg if xdg and (not os.path.isabs(xdg) or xdg.startswith(own)) else ""


def data_home():
    return ("" if unusable_data_home() else os.environ.get("XDG_DATA_HOME")) or os.path.expanduser("~/.local/share")


def config_dir():
    return os.environ.get("XDG_CONFIG_HOME") or os.path.expanduser("~/.config")


# ------------------------------------------------------------------ the icon

def theme(share=None):
    """share: the folder that has the menu entries (applications) too."""
    return os.path.join(share or data_home(), "icons", "hicolor")


def icon_path(share=None):
    return os.path.join(theme(share), "scalable", "apps", NAME + ".svg")


def ours(path):
    """Is this file Cinder's icon? Not a link, and not another picture somebody put there."""
    if os.path.islink(path):
        return False
    try:
        with open(path, encoding="utf-8") as f:
            return MARK in f.read(4096)
    except (OSError, UnicodeError):
        return False


def has_icon(name):
    """Does an icon theme on this system have an icon of this name?"""
    dirs = [os.path.join(data_home(), "icons"), os.path.expanduser("~/.icons")]
    dirs += [os.path.join(d, "icons") for d in (os.environ.get("XDG_DATA_DIRS") or DATA_DIRS).split(":") if d]
    return any(glob.glob(os.path.join(glob.escape(d), *between, glob.escape(name) + ".*"))
               for d in dirs for between in (("*", "*", "apps"), ("*", "apps", "*")))


def entry_icon(desktop_id):
    """The icon of the entries that take Discord's place."""
    return desktop_id if desktop_id and has_icon(desktop_id) else NAME


def refresh(icon):
    """Desktops look at the theme folder's time to see new icons. A cache is only written anew where there is
    one: a first one would hide the icons other programs add later without refreshing it."""
    folder = os.path.dirname(os.path.dirname(os.path.dirname(icon)))
    try:
        os.utime(folder)
    except OSError:
        return
    if os.path.isfile(os.path.join(folder, "icon-theme.cache")) and shutil.which("gtk-update-icon-cache"):
        subprocess.call(["gtk-update-icon-cache", "-q", "-f", "-t", folder], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def put_icon(put_file, share=None):
    """Writes the icon with put_file(path, text); its path, or None when somebody's own is there."""
    path = icon_path(share)
    if os.path.lexists(path) and not ours(path):
        return None
    os.makedirs(os.path.dirname(path), exist_ok=True)
    put_file(path, ICON)
    refresh(path)
    return path


def renew_entry(put_file, apps):
    """The menu entry that install.sh wrote for alongside mode before Cinder had an icon named one that isn't
    there, and not the window it belongs to, and had no actions. An update (which doesn't run install.sh) puts that right."""
    path = os.path.join(apps, NAME + ".desktop")
    try:
        with open(path, encoding="utf-8") as f:
            text = f.read()
    except (OSError, UnicodeError):
        return
    if os.path.islink(path) or "X-Cinder=true" not in text:
        return
    new = text.replace(f"Icon={WINDOW}\n", f"Icon={NAME}\n" + ("" if "StartupWMClass=" in text else f"StartupWMClass={WINDOW}\n"))
    launcher = re.search(r'^Exec="([^"\n]+)" ', new, re.M)
    if launcher and "\nActions=" not in new and "\n[" not in new and new.endswith("\n"):
        new += ACTIONS + ACTION_GROUPS.format(launcher=launcher[1])
    if new != text:
        put_file(path, new)


def remove_icon(conf):
    """The icon this install wrote (conf["icon"]; without that record the usual place)."""
    for path in {conf.get("icon") or icon_path(), icon_path()}:
        if isinstance(path, str) and os.path.basename(path) == NAME + ".svg" and ours(path):
            os.remove(path)
            refresh(path)


# ------------------------------------------------------------------ discord:// links

def exec_path(path):
    """A program in a handler's Exec=, quoted only where it has to be: xdg-open 1.2.1 looks for a quoted one with its
    quotes, finds none, and on a desktop it doesn't know (Sway, i3, Hyprland) gives the link to the web browser.
    A letter outside ASCII needs none. platform/linux/os.cpp has the same."""
    return path if re.fullmatch(r"[A-Za-z0-9/._+:@\x80-\U0010ffff-]+", path) else f'"{path}"'


def apps_dirs():
    """The menu folders, the user's own first."""
    return [os.path.join(d, "applications") for d in (data_home(), *(os.environ.get("XDG_DATA_DIRS") or DATA_DIRS).split(":")) if d]


def chosen():
    """The menu entry that the mimeapps.list files name for discord:// links, or "". Read here because xdg-mime 1.2.1 passes
    over an entry whose program is in quotes, as if another one had been chosen."""
    folders = [config_dir(), *(d for d in (os.environ.get("XDG_CONFIG_DIRS") or "/etc/xdg").split(":") if d), *apps_dirs()]
    desktops = [d.lower() + "-" for d in os.environ.get("XDG_CURRENT_DESKTOP", "").split(":") if d]
    for path in (os.path.join(d, desktop + "mimeapps.list") for d in folders for desktop in (*desktops, "")):
        try:
            with open(path, encoding="utf-8") as f:
                section = re.search(r"^\[Default Applications\]\s*$(.*?)(?=^\[|\Z)", f.read(), re.M | re.S)
        except (OSError, UnicodeError):
            continue
        line = re.search(rf"^{SCHEME}[ \t]*=(.*)$", section[1], re.M) if section else None
        for name in (n.strip() for n in line[1].split(";")) if line else ():
            # (an entry in a folder of its own has that folder in its name: vendor-app.desktop)
            if name and any(os.path.isfile(os.path.join(d, n)) for d in apps_dirs() for n in (name, name.replace("-", "/", 1))):
                return name
    return ""


def default_handler():
    """The menu entry that opens discord:// links now, or ""."""
    name = chosen()
    if name or not shutil.which("xdg-mime"):
        return name
    try:
        r = subprocess.run(["xdg-mime", "query", "default", SCHEME], capture_output=True, text=True, timeout=20)
    except (OSError, subprocess.SubprocessError):
        return ""
    return (r.stdout.strip().splitlines() or [""])[0].split(";")[0]


def note_default(conf, is_cinders):
    """Keeps who opened discord:// links before Cinder in conf. is_cinders(name): is that entry Cinder's?"""
    now = default_handler()
    if conf.get("links_before") and re.fullmatch(r"com\.discord\..*url-handler\.desktop", now):
        return   # (Discord writes its own handler at every start, also over Cinder's: nobody chose that one)
    if now and not is_cinders(now):
        conf["links_before"] = now


def set_default(name):
    if shutil.which("xdg-mime"):
        # xdg-mime (xdg-utils 1.2.1) writes mimeapps.list.new in the config folder and moves it over
        # mimeapps.list; with no such folder yet it sets nothing and leaves an empty .new behind.
        os.makedirs(config_dir(), exist_ok=True)
        subprocess.call(["xdg-mime", "default", name, SCHEME], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def lists():
    """The files of the user's own that say which program opens what."""
    return sorted(glob.glob(os.path.join(glob.escape(config_dir()), "*mimeapps.list"))) + \
        [p for p in (os.path.join(data_home(), "applications", n) for n in ("mimeapps.list", "defaults.list")) if os.path.isfile(p)]


def drop(name, put_file):
    """Takes the entry called name out of the discord:// lines of those files; the rest stays byte for byte.
    True when it was the default in one of them."""
    first = False
    for path in lists():
        path = os.path.realpath(path)   # (a link, as from a folder of dot files, stays one)
        try:
            with open(path, encoding="utf-8", newline="") as f:
                lines = f.read().splitlines(keepends=True)
        except (OSError, UnicodeError):
            continue
        out, section = [], ""
        for line in lines:
            if line.startswith("["):
                section = line.strip()
            key, eq, value = line.partition("=")
            if eq and key.strip() == SCHEME:
                names = [n.strip() for n in value.split(";") if n.strip()]
                if name in names:
                    first = first or section == "[Default Applications]" and names[0] == name
                    names = [n for n in names if n != name]
                    if names:
                        out.append(f"{key}={';'.join(names)};{line[len(line.rstrip(chr(13) + chr(10))):]}")
                    continue
            out.append(line)
        if out != lines:
            put_file(path, "".join(out), os.stat(path).st_mode & 0o7777)
    return first


def give_back(conf, name, apps, put_file):
    """After Cinder's handler called name is gone (or the user's own of that name is back) from the menu folder
    apps: discord:// links go to who had them before. Another choice made since stays."""
    before = conf.pop("links_before", "")
    if before == name or (not before and any(os.path.lexists(os.path.join(d, name)) for d in (apps, *apps_dirs()))):
        return   # (another handler, the user's or a package's, has the name again)
    if drop(name, put_file) and before and before != name and default_handler() != before:
        set_default(before)
