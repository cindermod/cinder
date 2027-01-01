"""What the way a start of Discord with Cinder ended means for the next one, on Linux (docs/updater.md "Crash loop").

linux.py's exited() calls decide() after a start and does what it says; nothing here touches a file.
The counts are per stamp (this Discord and this runtime) and live in launcher-state.json:
  {"crashes": {stamp: {"count"}}, "trial": {"key": stamp, "version", "build", "from"}}
"trial" is there after a release that Cinder installed by itself (linux_update.py _apply) until a start with
it has lasted. The new release reads what the one before it wrote: keep the names. A patch map that came in
between two updates (linux_maps.py) is one too: {"key", "map": its map_id, "since": when}.
"""
CRASH_LIMIT = 2   # crashes in a row until something changes

KEEP = "keep"     # says nothing about Cinder: everything stays as it is
FINE = "fine"     # it started: the crashes before it are over
COUNT = "count"   # one crash: tried again as it is
SAFE = "safe"     # start again now, with plugins and themes off
STOCK = "stock"   # start again now without Cinder, and from now on for this stamp
UNDO = "undo"     # the release (or map) that came in last is why: put what was there before back and start again


def is_trial(t):
    return isinstance(t, dict) and isinstance(t.get("since", 0), int) and \
        any(all(isinstance(t.get(k), str) for k in names) for names in (("key", "map"), ("key", "version", "build", "from")))


def decide(kind, count, *, safe=False, trial=False):
    """(what to do, the new count) after a start that ended as kind: "good" (it lasted), "exit" (ended by
    itself without crashing), "handed" (only gave its link to the Discord that is open), "killed" (from
    outside: a logout, a kill, no memory left) or "crash".
    count: the crashes in a row before it. safe: plugins and themes were off. trial: it is one of the
    first starts of a release (or patch map) that Cinder installed by itself and can take back."""
    if kind in ("killed", "handed"):
        return KEEP, count
    if kind != "crash":
        # Plugins off proves only that Cinder itself starts: with them on again, one crash is enough.
        return FINE, min(count, CRASH_LIMIT - 1) if safe else 0
    count += 1
    if count < CRASH_LIMIT:
        return COUNT, count
    if trial:
        return UNDO, count
    return (STOCK if safe else SAFE), count
