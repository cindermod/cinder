"""What `cinder --doctor --share` says about a Linux computer besides what is installed: does Discord start with
Cinder, and if not, why; and the few things about the system that explain a bug.

People post that report in public. So nothing read here goes into it: each function answers with one of the fixed
words in support_report.py (LINUX_FACTS), or a small number, and render() leaves out whatever is neither. Everything is only
read, no program is started, and the 460 MB of Discord stay closed.
"""
import os, re, time

import buildinfo
from support_report import DESKTOPS, DISTROS, read_record

OS_RELEASE = ("/etc/os-release", "/usr/lib/os-release")


def facts(root, conf, lx):
    """{name: answer} for support_report.render. conf: linux.json; lx: linux.py. None where there is no answer."""
    found = {}
    for name, ask in (("Starts with Cinder", lambda: starts(root, conf, lx)), ("Crashes in a row", lambda: crashes(root, conf, lx)),
                      ("Last crash", lambda: last_crash(root)),
                      ("Symbols", lambda: symbols(root, lx)), ("This Discord ends", lambda: ends(root, conf)),
                      ("Session", session), ("glibc", glibc), ("Distribution", distribution), ("Desktop", desktop)):
        try:
            found[name] = ask()
        except Exception:   # (a damaged install is what people report: one answer less, and never what went wrong)
            found[name] = "unknown"
    return found


def key_of(conf, lx):
    """The stamp of the installed Discord and runtime, as the launcher compares it, or None when one of them is gone."""
    try:
        return lx.stamp(conf["phoenix"], conf["runtime"])
    except OSError:
        return None


def starts(root, conf, lx):
    """What the launcher script would do at the next start, in its order (linux.py LAUNCHER)."""
    if not conf:   # (linux.json is gone or damaged; the script itself can still know its way)
        return "unknown"
    if (root != lx.default_data_dir() or os.path.islink(root)) and lx.folder_problem(root):
        return "no (its data folder can't be used)"
    key = key_of(conf, lx)
    if key is None:
        return "no (files are missing)"

    def lines(*name):
        return lx.content(os.path.join(root, *name)).split("\n")

    if lines("paused")[1:2] == [key.split("|")[0]]:
        return "no (paused for this Discord)"
    stock = lines("runtime", lx.STOCK)
    if stock[0] == key:
        return "no (failed scan)" if stock[1:] and stock[1].startswith(lx.SCAN_FAILED) else "no (crashes)"
    ready = key in (lines("runtime", "stamp")[0], lines("runtime", "stamp.retry")[0])
    made = all(os.path.isfile(os.path.join(root, "runtime", name)) for name in ("libcinder.so", "vp-symbols.json"))
    return "yes" if ready and made else "no (not ready for this Discord yet)"


def crashes(root, conf, lx):
    """Of this Discord with this Cinder."""
    key = key_of(conf, lx) if conf else None
    if key is None:   # (nothing to look them up by, so 0 would be a guess)
        return "unknown"
    entry = read_record(root, lx.STATE).get("crashes", {}).get(key)
    return str(entry["count"]) if entry else "0"


# How the runtime writes a crash into its log (runtime/platform/linux/crash_trace.cpp), and how each start begins there.
_CRASH = re.compile(r"[0-9:.]{12} crash\? (SIG[A-Z]{2,5}|a signal)(?: \([a-zA-Z ]{1,40}\))? at (\S.{0,80}?) (main|another) thread tid=[0-9]+(?: |$)")
_CRASH_MORE = re.compile(r"[0-9:.]{12} crash\?   ")
_START = re.compile(r"[0-9:.]{12} start: Cinder ")
_CODE_IN = {"discord-phoenix": "Discord", "libcinder.so": "Cinder"}
_LOG_END = 2_000_000


def last_crash(root):
    """The kind of the last crash in the runtime's log and whose code it was in, never the place, the address or another file's
    name. The log stays the same over many starts; the part of it from before is cindercore.log.1. Only the first entry of a
    start says what happened: after it, Discord's own handler ends Discord with the same signal once more, and that is written
    down too, with Cinder's handler among the calls."""
    starts, log, first = 0, False, None
    for name in ("cindercore.log", "cindercore.log.1"):
        try:
            lines = buildinfo.read_log(root, name)[-_LOG_END:].split("\n")
        except FileNotFoundError:
            continue
        log = True
        for i in range(len(lines) - 1, -1, -1):
            if _START.match(lines[i]):
                if first:
                    return first
                starts += 1
            m = _CRASH.match(lines[i])
            if not m:
                continue
            module = m[2].rpartition("+0x")[0]
            where = _CODE_IN.get(module, "another file" if module else "no known file")
            calls = []
            for line in lines[i + 1:i + 60]:
                if not _CRASH_MORE.match(line):
                    break
                calls.append(line)
            ours = where != "Cinder" and any("] libcinder.so+0x" in line for line in calls)
            when = {0: "the last start", 1: "the start before"}.get(starts, f"{min(starts, 999)} starts ago")
            signal = m[1] if m[1].startswith("SIG") else "another signal"
            first = f"{signal} in {where}{', Cinder in the calls before it' if ours else ''}, {m[3]} thread, {when}"
    return first or ("none in the log" if log else None)


def symbols(root, lx):
    """Where the last start that got Cinder ready had Discord's functions from (linux.py PATCH_SOURCE)."""
    line = lx.content(os.path.join(root, "runtime", "patch-source.txt")).split("\n")[0]
    if not line:
        return None
    how = "signed map" if line.startswith(lx.FROM_MAP) else "own scan" if line.startswith(lx.FROM_SCAN) else "unknown"
    return how + (", cached" if "saved earlier)" in line else "") + (", older than this Cinder" if lx.STALE_USED in line else "")


def ends(root, conf):
    """When this Discord stops connecting, if the launcher's check has found out already."""
    import linux_discord
    phoenix, known = conf.get("phoenix"), read_record(root, "discord.json").get("binary")
    if not phoenix or not os.path.isfile(phoenix):
        return None
    if linux_discord.in_discords_install(phoenix):
        return "never"
    if not isinstance(known, dict) or type(known.get("built")) is not int:
        return None
    end = linux_discord.end_of(phoenix, {"binary": known}, look=False)
    left = end - time.time() if end else None
    return None if left is None else "it has ended" if left <= 0 else linux_discord.in_days(left)


def session():
    """What Discord's window opens on."""
    kind = os.environ.get("XDG_SESSION_TYPE", "").lower()
    if kind in ("x11", "wayland"):
        return kind
    return "wayland" if os.environ.get("WAYLAND_DISPLAY") else "x11" if os.environ.get("DISPLAY") else "other"


def glibc():
    try:
        return (os.confstr("CS_GNU_LIBC_VERSION") or "").removeprefix("glibc ") or "unknown"
    except (AttributeError, OSError, ValueError):   # (musl)
        return "unknown"


def distribution():
    for path in OS_RELEASE:
        if os.path.isfile(path):
            with open(path, encoding="utf-8", errors="replace") as f:
                m = re.search(r"^ID=([\"']?)([^\"'\n]*)\1[ \t]*$", f.read(65536), re.M)
            return DISTROS.get(m[2].lower(), "other") if m else "other"
    return "other"


def desktop():
    names = os.environ.get("XDG_CURRENT_DESKTOP", "").lower().split(":")
    return next((DESKTOPS[n] for n in names if n in DESKTOPS), "other")
