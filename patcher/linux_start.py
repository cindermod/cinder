"""What the `cinder` launcher (linux.py) needs of the system to start Discord with Cinder."""
import contextlib, hashlib, os, re, subprocess, sys

import linux_official

SYSTEM_PYTHON = "/usr/bin/python3"   # (the launcher falls back to it too)
HANDED_SECS = 3   # nobody opens and quits Discord in less. The one it gave its link to can have crashed since, so it isn't looked for


def lasting_python():
    """The Python for the launcher: the system's when it can run Cinder. The one that runs the installer can be a project's
    venv, conda's or pyenv's, and is gone when that goes."""
    try:
        good = subprocess.run([SYSTEM_PYTHON, "-I", "-c", "import argparse, json, ssl, sys, urllib.request; sys.exit(sys.version_info < (3, 9))"],
                              stdin=subprocess.DEVNULL, capture_output=True, timeout=20).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        good = False
    return SYSTEM_PYTHON if good else sys.executable


def preload_links(folder):
    """Where a link to this folder can be, so that LD_PRELOAD can name a file in it: that is cut at spaces and colons."""
    name = "cinder-" + hashlib.sha256(os.fsencode(folder)).hexdigest()[:16]
    links = os.path.join(os.environ.get("XDG_RUNTIME_DIR") or "", name), f"/tmp/{name}-{os.geteuid()}"
    return [p for p in links if os.path.isabs(p) and not re.search("[ :]", p)]


def preload_path(so):
    """so as LD_PRELOAD can name it: through a link to its folder when there is a space or a colon in its path. None when
    there can be no link."""
    folder, name = os.path.split(so)
    if not re.search("[ :]", so):
        return so
    for link in preload_links(folder):
        if not our_link(link, folder):
            new = f"{link}.{os.getpid()}"
            with contextlib.suppress(OSError):
                os.symlink(folder, new)
                os.replace(new, link)
            with contextlib.suppress(OSError):   # (something else is in the way there, and stays)
                os.remove(new)
        if our_link(link, folder):
            return os.path.join(link, name)
    return None


def our_link(link, folder):
    with contextlib.suppress(OSError):
        return os.lstat(link).st_uid == os.geteuid() and os.readlink(link) == folder
    return False


def drop_preload_links(folder):
    for link in preload_links(folder):
        with contextlib.suppress(OSError):
            if our_link(link, folder):
                os.remove(link)


def _started(pid):
    """When this process was started, in the system's own count."""
    with open(f"/proc/{pid}/stat", encoding="utf-8", errors="replace") as f:
        return int(f.read().rsplit(")", 1)[1].split()[19])


def handed_over(phoenix, secs):
    """Whether the Discord that has just ended, `secs` seconds after its start, only gave its link to one that was open before
    it: that one holds Discord's app.lock (runtime/platform/linux/first.cpp). One that was opened later, as Ctrl+R does, isn't meant."""
    if secs < HANDED_SECS:
        return True
    with contextlib.suppress(OSError, ValueError):   # (another system)
        with open("/proc/uptime", encoding="ascii") as f:
            began = float(f.read().split()[0]) - secs + 1   # (the shell counts whole seconds)
        for pid in filter(str.isdigit, os.listdir("/proc")):
            with contextlib.suppress(OSError, ValueError, IndexError):   # (it has ended, or is another user's)
                exe = os.readlink(f"/proc/{pid}/exe").removesuffix(" (deleted)")
                if linux_official.running(phoenix, {exe}) and _started(pid) / os.sysconf("SC_CLK_TCK") <= began:
                    for fd in os.listdir(f"/proc/{pid}/fd"):
                        with contextlib.suppress(OSError):   # (closed meanwhile)
                            if os.path.basename(os.readlink(f"/proc/{pid}/fd/{fd}")) == "app.lock":
                                return True
    return False


def open_without_cinder(phoenix, before):
    """This Discord when it was open already before the process `before` was started, and runs without Cinder: "<pid> <when>".
    "" when there is none, or when it has Cinder (its helper programs never do)."""
    found = ""
    for pid in filter(str.isdigit, os.listdir("/proc")):
        with contextlib.suppress(OSError, ValueError, IndexError):   # (it has ended, or is another user's)
            exe = os.readlink(f"/proc/{pid}/exe").removesuffix(" (deleted)")
            if not linux_official.running(phoenix, {exe}) or _started(pid) >= _started(before):
                continue
            with open(f"/proc/{pid}/maps", encoding="utf-8", errors="replace") as f:
                if "libcinder.so" in f.read():
                    return ""
            found = found or f"{pid} {_started(pid)}"
    return found
