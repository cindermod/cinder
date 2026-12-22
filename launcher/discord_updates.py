"""Discord's own updates, for a Discord that Cinder patches in place (docs/in-place.md, "Discord's
updates"): find out about a new build before Discord installs it, and hold it back while Cinder doesn't
support it and the user hasn't said what to do.

Discord's updater runs inside the open client. Before it does anything it takes a lock on its database
(installer.db), so that two updaters never work at once. Hold takes that same lock in the watcher. It
changes nothing in the file, everybody can still read it, and it is gone when the watcher ends, however
it ends: nobody is left on an old Discord because of a Cinder that isn't there any more.

What is remembered (launcher-state.json "discord_update"): "checked", when the feed last answered;
"build", the newest build it named; "supported" and "looked", whether a signed map for it exists and
when that was asked; "last" and "noted", the last build that was patched and the last one that cinder.note_without_cinder
spoke about; "choice" and "at",
what the user chose for that build and when; "asked" and "shown", when the question was first and last
shown. decide() is the whole policy.
"""
import json
import logging
import os
import sqlite3
import time
import urllib.request

import buildinfo
import inplace_mode

log = logging.getLogger("cinder")

NOW, SKIP, UNINSTALL = "now", "skip", "uninstall"
CHOICES = (NOW, SKIP, UNINSTALL)
DAY = 86400
FEED_EVERY = 900            # as often as Phoenix's own updater looks
MAP_EVERY = 3600            # looks for a signed map of a build that has none yet
BLIND_AFTER = 3 * DAY       # the feed doesn't answer: Cinder can't know what it holds back, so it stops
ASK_AGAIN = 14 * DAY        # a skipped update is asked about again
SHOW_AGAIN = DAY            # a question that was closed without an answer comes back
NO_ANSWER = 3 * DAY         # no answer is not a skip: Discord updates then


def setup_runs(source, procs):
    """Whether Discord is being installed, repaired or removed right now (procs: updater.process_paths()).
    That needs the same lock, and it is what the user wants at this moment."""
    root = os.path.normcase(os.path.realpath(source)) + os.sep
    for p in procs.values():
        name = os.path.basename(p).lower()
        if name.startswith("discord") and "setup" in name:
            return True
        if name in ("update.exe", "updater_bootstrap.exe") and os.path.normcase(os.path.realpath(p)).startswith(root):
            return True
    return False


class Hold:
    """Discord's updater waits while this is taken. Use it from one thread."""

    def __init__(self, source):
        self.path = os.path.join(source, "installer.db")
        self.db = self.file = None

    def _id(self):
        try:
            st = os.stat(self.path)
            return st.st_dev, st.st_ino
        except OSError:
            return None

    @property
    def held(self):
        return self.db is not None

    def take(self):
        """True when it is ours. False when Discord's updater is at work right now, or has no records."""
        if self.db is not None and self.file == self._id():
            return True
        self.release()          # Discord was reinstalled: the lock was on a file that is gone
        self.file = self._id()
        if self.file is None:
            return False
        db = None
        try:
            # mode=rw: never makes a file. IMMEDIATE: others can read, nobody can write.
            db = sqlite3.connect("file:" + urllib.request.pathname2url(self.path) + "?mode=rw", uri=True, timeout=0, isolation_level=None)
            db.execute("BEGIN IMMEDIATE")
        except sqlite3.Error as e:
            log.debug("discord update: installer.db is busy or unreadable: %s", e)
            if db is not None:
                db.close()
            return False
        self.db = db
        return True

    def release(self):
        if self.db is not None:
            try:
                self.db.execute("ROLLBACK")
            except sqlite3.Error as e:
                log.debug("discord update: %s", e)
            self.db.close()     # (this alone lets go as well)
            self.db = None


def newest(channel, opener=urllib.request.urlopen):
    """The number of the newest build in Discord's public feed. OSError or ValueError when it can't be told."""
    req = urllib.request.Request(inplace_mode.FEED.format(channel), headers={"User-Agent": "Cinder"})
    with opener(req, timeout=30) as r:
        inplace_mode._from_discord(r, inplace_mode.FEED)
        try:
            build = ".".join(str(int(x)) for x in json.loads(r.read(1 << 20))["full"]["host_version"])
        except (KeyError, TypeError) as e:
            raise ValueError(f"Discord's feed has another shape now: {e}") from e
    if not buildinfo.parse_version(buildinfo.folder_name(build)):
        raise ValueError(f"not a build number: {build!r}")
    return build


def is_newer(build, than):
    a, b = (buildinfo.parse_version(buildinfo.folder_name(x)) if isinstance(x, str) and x else None for x in (build, than))
    return bool(a) and (b is None or a > b)


def _since(st, key, now):
    """Seconds since st[key], or None when there is no such time or the clock was set back."""
    t = st.get(key)
    return now - t if isinstance(t, (int, float)) and not isinstance(t, bool) and 0 <= now - t else None


def decide(st, installed, now):
    """(whether Discord's updater has to wait, "ask" when the user has to be asked now or "say" when it is
    let go without an answer, why). st: what is
    remembered; installed: the number of the installed build."""
    checked = _since(st, "checked", now)
    if checked is None or checked > BLIND_AFTER:
        return False, None, "Discord's feed hasn't answered for days"
    build = st.get("build")
    if not is_newer(build, installed):
        return True, None, "nothing new"        # the next one is found out here first
    if st.get("supported"):
        return False, None, f"Cinder supports {build}"
    choice, chosen = st.get("choice"), _since(st, "at", now)
    if choice in (NOW, UNINSTALL):
        return False, None, f"the user wants {build} now"
    if choice == SKIP and chosen is not None and chosen < ASK_AGAIN:
        return True, None, f"{build} is skipped"
    asked, shown = _since(st, "asked", now), _since(st, "shown", now)
    if choice == SKIP:                          # its 14 days are over: a new question, not an old one
        asked = shown = None
    if asked is not None and asked >= NO_ANSWER:
        return False, "say", f"nobody answered about {build}"
    return True, "ask" if shown is None or shown >= SHOW_AGAIN else None, f"waiting for an answer about {build}"


def look_for_map(st, build, now):
    """Whether it is time to ask for a signed map of this build."""
    looked = _since(st, "looked", now)
    return st.get("build") != build or not st.get("supported") and (looked is None or looked >= MAP_EVERY)


def found(st, build, supported, now):
    """st after the feed answered. supported: None when no map was looked for this time. A newer build
    starts from nothing, whatever was chosen for the last one."""
    if st.get("build") != build:
        st = {k: st[k] for k in ("noted", "last") if k in st}
    st = {**st, "checked": int(now), "build": build}
    return st if supported is None else {**st, "supported": bool(supported), "looked": int(now)}


def asked(st, now):
    """st when the question is shown."""
    again = _since(st, "asked", now) is None or st.get("choice") == SKIP
    st = {k: v for k, v in st.items() if k not in ("choice", "at")} if again else dict(st)
    return {**st, "asked": int(now) if again else st["asked"], "shown": int(now)}


def chosen(st, build, choice, now):
    """st after the user chose. A choice counts only for the build it was made about."""
    if choice not in CHOICES or st.get("build") != build:
        return st
    return {**st, "choice": choice, "at": int(now)}


def status(st, installed, now):
    """One line for people about an update that Discord hasn't got yet; None when there is none."""
    def day(t):
        return time.strftime("%Y-%m-%d", time.localtime(t))
    build = st.get("build")
    if not is_newer(build, installed):
        return None
    hold, _, _ = decide(st, installed, now)
    if not hold:
        return f"Discord {build} is out; Discord installs it by itself"
    if st.get("choice") == SKIP and _since(st, "at", now) is not None:
        return f"Discord {build} is out; skipped on {day(st['at'])}, asked again on {day(st['at'] + ASK_AGAIN)}"
    return f"Discord {build} is out, and Cinder doesn't support it yet; waiting for your answer"
