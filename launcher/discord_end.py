"""When a Discord that runs from Cinder's folders stops working, and what the page in Discord knows about it.

Discord stops every build of its new app 14 days after it was made, by this PC's clock. patcher/linux_discord.py has the same
for Linux (docs/updater.md, "A new Discord"); tests/test_discord_end.py compares the two. Nothing in here asks a server."""
import contextlib, json, os, re, sys, time

import updater

LASTS = 14 * 86400
SOON = 5 * 86400        # so long before the end it is said
FILE, REQUEST = "discord-end.json", "discord-request.json"      # the launcher's word for the runtime, and the runtime's answer

# What Discord's build leaves in the program: the release name, when it was packaged (ms), the commit, and the build's date in
# seconds. The app compares that last number with the clock.
RELEASE = re.compile(rb"discord-desktop-phoenix@[0-9A-Za-z.+-]{5,80}?g([0-9a-f]{7})(?:\+integrated)?([0-9]{13})(\1[0-9a-f]{33})([0-9]{10})?")
DEV = re.compile(rb"-dev\.([0-9]{14})\.g([0-9a-f]{7})")   # the same date as text, UTC


def _date(secs):
    return secs if 1_700_000_000 < secs < 4_000_000_000 else 0


def build_time(exe):
    """When this Discord was made, or 0 when the file doesn't say. It reads the whole file (some 570 MB)."""
    import mmap  # ordinary launches use the saved date

    try:
        with open(exe, "rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as m:
            hit = RELEASE.search(m)
            if not hit:
                return 0
            if hit[4]:
                return _date(int(hit[4]))
            for dev in DEV.finditer(m):
                if dev[2] == hit[1]:
                    import calendar
                    with contextlib.suppress(ValueError):
                        return _date(calendar.timegm(time.strptime(dev[1].decode(), "%Y%m%d%H%M%S")))
    except (OSError, ValueError):
        pass
    return 0


def words(end):
    """(the day, the time) of the end, in this PC's time zone and written as its user has set it in Windows: ("5 January", "23:20")."""
    t = time.localtime(end)
    if sys.platform == "win32":
        import ctypes

        class SystemTime(ctypes.Structure):
            _fields_ = [(n, ctypes.c_uint16) for n in ("year", "month", "weekday", "day", "hour", "minute", "second", "ms")]
        st, said = SystemTime(t.tm_year, t.tm_mon, (t.tm_wday + 1) % 7, t.tm_mday, t.tm_hour, t.tm_min, t.tm_sec, 0), []
        k = ctypes.windll.kernel32
        for call, flags, more in ((k.GetDateFormatEx, 0x80, (None,)), (k.GetTimeFormatEx, 0x02, ())):      # DATE_MONTHDAY, TIME_NOSECONDS
            buf = ctypes.create_unicode_buffer(80)
            said.append(buf.value if call(None, flags, ctypes.byref(st), None, buf, len(buf), *more) else "")
        if all(said):
            return said[0], said[1]
    return f"{t.tm_mday} {time.strftime('%B', t)}", time.strftime("%H:%M", t)


def say(home, what):
    """Writes discord-end.json when it says something else now. what: None when there is nothing to say."""
    path = os.path.join(home, FILE)
    try:
        with open(path, encoding="utf-8") as f:
            now = json.load(f)
    except (OSError, ValueError):
        now = None
    if what is None:
        if os.path.exists(path):
            os.remove(path)
    elif now != what:
        updater.write_json(path, what)


def asked(home):
    """What the user clicked in Discord: "get", "restart" or None. It is taken away, so it counts once."""
    path = os.path.join(home, REQUEST)
    try:
        with open(path, encoding="utf-8") as f:
            what = json.load(f)
    except FileNotFoundError:
        return None
    except (OSError, ValueError):
        what = None
    with contextlib.suppress(OSError):
        os.remove(path)
    action = what.get("action") if isinstance(what, dict) else None
    return action if action in ("get", "restart") else None


def waits(home):
    return os.path.exists(os.path.join(home, REQUEST))
