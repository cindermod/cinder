"""One start of the launcher for test_second_start.py, in a process of its own: main() with the patcher and the message boxes
replaced. That test starts more than a hundred of these, so this file loads the launcher and nothing of the tests or of pytest."""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import json
import logging
import os
import shutil
import sys
import threading
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import cinder  # noqa: E402

SLOW = 180      # seconds: a busy computer can take a minute to start one process


def add_line(path, line):
    """Adds it at the end of a file that other starts add to at the same moment. Windows looks for the end and writes there in two
    steps, so without the lock one of them writes over the other's line. (The byte that is locked is far behind what anybody reads.)"""
    assert sys.platform == "win32"      # (for the type check, which reads this as on Linux)
    import msvcrt
    end = time.monotonic() + SLOW
    with open(path, "a", encoding="utf-8") as f:
        f.seek(1 << 30)
        while True:
            try:
                msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
                break
            except OSError:
                assert time.monotonic() < end, "another start never let go of " + path
                time.sleep(0.002)
        f.write(line + "\n")
        f.flush()
        f.seek(1 << 30)
        msvcrt.locking(f.fileno(), msvcrt.LK_UNLCK, 1)


def child(c):
    """main() with the patcher and the message boxes replaced; what happens is written to c["dir"]."""
    def note(what, *v):
        add_line(os.path.join(c["dir"], what), json.dumps(v))

    def wait_for(name):
        end = time.monotonic() + SLOW
        while not os.path.exists(os.path.join(c["dir"], name)):
            assert time.monotonic() < end
            time.sleep(0.02)

    def patch(source, out, name, runtime, app_access):
        note("busy")
        wait_for("go")
        shutil.copytree(c["made"], os.path.join(out, name), dirs_exist_ok=True)
        return c["ok"], "" if c["ok"] else "boom"

    def check(script, opens=False):
        note("checks", opens)
        wait_for("checked")
        os.makedirs(os.path.dirname(cinder.CONFIG_PATH), exist_ok=True)
        with open(cinder.CONFIG_PATH, "w", encoding="utf-8") as f:
            json.dump({"check_update": script, "allowed": {"2.0.7": "list"}}, f)
        return 0

    def box(text, flags, timeout=None):
        note("boxes", text)
        if c.get("slow_answer"):
            wait_for("answer")
        return c["answer"]
    cinder.LOCAL = c["dir"]         # main() works out every path from it
    logging.basicConfig(filename=os.path.join(c["dir"], "log"), level=logging.INFO, format="%(asctime)s %(process)d %(message)s")
    cinder.log.setLevel(logging.INFO)
    cinder.setup_logging = lambda: None
    cinder.CONFIRM_SECS = 0         # (how long a start waits for a Discord without Cinder)
    cinder.SHOW_SECS = c.get("show", 0.5)       # (the made-up Discord has no window)
    cinder.SLOW_START = c.get("slow", cinder.SLOW_START)
    cinder.SLOW_CHECK = c.get("slow_check", SLOW)     # (no window for a check that is only slow because the computer is busy)
    if c.get("slow_check"):
        look = cinder.check_build

        def slowly(*x, **k):
            note("checking")
            wait_for("looked")
            if c.get("check_fails"):
                raise OSError("made up")
            return look(*x, **k)
        cinder.check_build = slowly
    if c.get("slow_start"):         # Windows checks the new file
        start = cinder.start_detached

        def slow(exe, args=()):
            note("starting", exe)
            p = start(exe, args) if c["slow_start"] == "listed" else None     # (the process is there before the call is over)
            wait_for("checked by windows")
            if p:
                return p
            if c["slow_start"] == "denied":
                raise PermissionError(13, "Access is denied")
            return start(exe, args)
        cinder.start_detached = slow
    if c.get("crash_settle"):       # only for the Discord that crashes: a good one would be waited for that long too
        begin, settle = cinder.start_detached, cinder.SETTLE_SECS

        def watched(exe, args=()):
            cinder.SETTLE_SECS = c["crash_settle"] if os.path.exists(os.path.join(c["dir"], "crash")) else settle
            return begin(exe, args)
        cinder.start_detached = watched
    if c.get("open_lock"):          # how long this start waits for another one that is still opening Discord
        lock = cinder.single_instance
        cinder.single_instance = lambda path, timeout=900: lock(path, c["open_lock"] if path == cinder.open_lock() else timeout)
    if c.get("looks"):              # at discord://, which is the file "link" here; "looked" is for those during the window
        cinder.LINK_LOOKS, reassert = c["looks"], cinder.reassert_url_handler

        def read(sub):
            if threading.current_thread() is not threading.main_thread():
                note("looked", sub)
                if c.get("look_fails"):
                    raise {"refused": PermissionError, "other": RuntimeError}[c["look_fails"]]("made up")
            with open(os.path.join(c["dir"], "link"), encoding="utf-8") as f:
                return f.read()

        def write(sub, value):
            with open(os.path.join(c["dir"], "link"), "w", encoding="utf-8") as f:
                f.write(value)
            note("links", value)
        cinder.reassert_url_handler = lambda cfg, **k: reassert(cfg, read=read, write=write, **k)
    if c.get("confirm"):
        cinder.confirm_start.__defaults__ = (6,)     # seconds that count as a good start
    else:
        cinder.confirm_start = lambda started, a: None
    cinder.refresh_map = lambda a, name: None
    cinder.show_window = lambda title, hidden=False: note("front", title) or 1
    cinder.retry_shortcut = lambda on: None
    cinder.run_patcher = patch
    cinder.check_update = check
    cinder.message_box = box
    if c.get("broken_window"):
        def broken(*x, **k):
            note("windows", "broken")
            raise RuntimeError("no window")
        cinder.with_progress = broken
    import tkinter as tk

    class Hidden(tk.Tk):
        begun = None

        def withdraw(self):
            if self.begun:
                note("hidden", self.begun)
            super().withdraw()

        def __init__(self):
            if c.get("no_windows"):
                raise tk.TclError("no display")
            super().__init__()
            self.withdraw()

        def mainloop(self, n=0):
            name = "waiting" if self.title() == cinder.WAIT_TITLE else "progress"
            self.begun = name
            note("on top", bool(self.attributes("-topmost")))
            note("titles", self.title())
            note("windows", name)       # last: the tests wait for this one, and then read what else is noted about the window
            kids = self.winfo_children()

            def press():
                if not os.path.exists(os.path.join(c["dir"], c.get("when", ""))):
                    self.after(5, press)
                elif c.pop("press") == "stock":      # (once: a window that comes back is left alone)
                    next(k for k in kids if isinstance(k, tk.Button)).invoke()
                else:
                    self.tk.call(self.protocol("WM_DELETE_WINDOW"))
            if c.get("press"):
                self.after(20, press)
            super().mainloop(n)
            note("closed", name)
    real, tk.Tk = tk.Tk, Hidden
    try:
        return cinder.main(c["args"])
    finally:
        tk.Tk = real


if __name__ == "__main__":
    sys.exit(child(json.loads(sys.argv[1])))
