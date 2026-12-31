"""The "Open Cinder when Discord opens" option (launcher/mac_takeover.py): which processes the redirect watcher
touches, what it passes on, the Dock tile swap and Discord's login item. Only temp dirs and fake
data; nothing is started, killed or registered. Runs anywhere:
`python -m pytest launcher/tests/test_mac_takeover.py`.
"""
import os, plistlib, sys

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(HERE)), "patcher", "tests"))
sys.path.insert(0, os.path.dirname(HERE))
import faults  # noqa: E402
import mac_takeover as tk  # noqa: E402

SRC = "/Users/u/Library/Application Support/discord"
STOCK = SRC + "/phoenix-2.0.101652/Discord.app/Contents/MacOS/Discord"
HOSTS = ("/Applications/Discord.app", "/Users/u/Applications/Discord.app")
CINDER = "/Users/u/Applications/Cinder.app"


# ---------------------------------------------------------------- which process

def test_only_discords_own_phoenix_counts():
    assert tk.is_stock_phoenix(STOCK, SRC)
    assert tk.is_stock_phoenix(SRC + "/phoenix-2.0.9/Discord.app/Contents/MacOS/Discord", SRC + "/")
    for other in (
        "/Applications/Discord.app/Contents/MacOS/Discord",                         # Discord's launcher
        "/Users/u/Library/Application Support/Cinder/builds/phoenix-2.0.101652/Discord.app/Contents/MacOS/Discord",
        "/Users/you/copy/Discord.app/Contents/MacOS/Discord",                  # a test copy
        SRC + "/app-0.0.427/Discord.app/Contents/MacOS/Discord",                    # the Electron app
        SRC + "/phoenix-2.0.101652.partial/Discord.app/Contents/MacOS/Discord",
        SRC + "/phoenix-2.0.101652/Discord.app/Contents/Frameworks/Discord Helper.app/Contents/MacOS/Discord",
        SRC + "/x/phoenix-2.0.101652/Discord.app/Contents/MacOS/Discord",
        "/Users/other/Library/Application Support/discord/phoenix-2.0.101652/Discord.app/Contents/MacOS/Discord",
        "", None,
    ):
        assert not tk.is_stock_phoenix(other, SRC), other


def test_decide_redirects_a_fresh_start():
    ok, why = tk.decide(STOCK, 501, 1000.0, 1000.4, my_uid=501, source=SRC)
    assert ok, why


def test_decide_leaves_running_other_user_and_non_stock():
    assert tk.decide(STOCK, 501, 1000.0, 1000.0 + tk.MAX_AGE + 1, my_uid=501, source=SRC) == \
        (False, f"already running for {tk.MAX_AGE + 1:.0f} s")
    assert not tk.decide(STOCK, 502, 1000.0, 1000.1, my_uid=501, source=SRC)[0]
    assert not tk.decide("/Applications/Discord.app/Contents/MacOS/Discord", 501, 1000.0, 1000.1,
                         my_uid=501, source=SRC)[0]
    assert not tk.decide(STOCK, 501, None, 1000.1, my_uid=501, source=SRC)[0]


def test_decide_respects_stock_allowed_by_cinder():
    # Cinder opened stock Discord (Option held / failed build) at 990: allowed until 990 + 90.
    ok, why = tk.decide(STOCK, 501, 1000.0, 1000.2, my_uid=501, source=SRC, bypass_until=1080.0)
    assert not ok and "allowed" in why
    assert tk.decide(STOCK, 501, 1100.0, 1100.2, my_uid=501, source=SRC, bypass_until=1080.0)[0]


def test_decide_loop_guard():
    recent = [990.0, 995.0, 999.0]
    ok, why = tk.decide(STOCK, 501, 1000.0, 1000.2, my_uid=501, source=SRC, recent=recent)
    assert not ok and "loop" in why
    # Old redirects no longer count.
    assert tk.decide(STOCK, 501, 1000.0, 1000.2, my_uid=501, source=SRC, recent=[900.0, 910.0, 920.0])[0]


# ---------------------------------------------------------------- what is passed on

def test_forward_args_keeps_urls_and_minimized_only():
    args = ["--start-minimized", "--multi-instance", "--account", "123", "--url", "--",
            "discord://-/channels/1/2", "DISCORD://x", "--start-minimized", "https://evil"]
    assert tk.forward_args(args) == ["--start-minimized", "discord://-/channels/1/2", "DISCORD://x"]
    assert tk.forward_args([]) == []


def test_split_urls():
    assert tk.split_urls(["--force", "discord://a", "--", "x"]) == (["--force", "--", "x"], ["discord://a"])


def test_parse_procargs():
    argv = [STOCK, "--start-minimized", "discord://x"]
    buf = (len(argv)).to_bytes(4, "little") + STOCK.encode() + b"\0\0\0\0" + \
        b"\0".join(a.encode() for a in argv) + b"\0" + b"HOME=/Users/u\0DYLD_INSERT_LIBRARIES=/a b.dylib\0\0junk"
    got, env = tk.parse_procargs(buf)
    assert got == argv
    assert env == {"HOME": "/Users/u", "DYLD_INSERT_LIBRARIES": "/a b.dylib"}
    assert tk.parse_procargs(b"") == ([], {})


def test_bypass_file(tmp_path):
    p = str(tmp_path / "stock-allowed")
    assert tk.bypass_until(p) == 0.0
    tk.allow_stock(60, p)
    assert tk.bypass_until(p) > 0
    with open(p, "w") as f:
        f.write("garbage")
    assert tk.bypass_until(p) == 0.0


def test_agent_plist():
    d = tk.agent_plist(CINDER + "/Contents/MacOS/Cinder")
    assert d["Label"] == tk.AGENT_LABEL
    assert d["ProgramArguments"] == [CINDER + "/Contents/MacOS/Cinder", "--redirect-watch", "--app", CINDER]
    assert d["RunAtLoad"] is True and d["KeepAlive"] == {"SuccessfulExit": False}
    assert d["LimitLoadToSessionType"] == "Aqua" and d["AssociatedBundleIdentifiers"] == ["dev.inimi.cinder"]
    plistlib.dumps(d)   # serialisable


# ---------------------------------------------------------------- stopping a stock start

def test_stop_and_read_stops_first_then_ends_it():
    calls, alive = [], {"n": 3}

    def kill(pid, sig):
        calls.append(sig)

    def is_alive(pid):
        alive["n"] -= 1
        return alive["n"] > 0

    argv = tk.stop_and_read(42, kill=kill, read_args=lambda p: (["bin", "discord://x"], {}), alive=is_alive,
                            sleep=lambda s: None)
    assert argv == ["bin", "discord://x"]
    assert calls[:3] == [tk.SIGSTOP, tk.SIGTERM, tk.SIGCONT]
    assert tk.SIGKILL not in calls


def test_stop_and_read_kills_if_it_hangs(monkeypatch):
    calls = []
    monkeypatch.setattr(tk, "STOP_WAIT", 0.0)
    tk.stop_and_read(42, kill=lambda p, s: calls.append(s), read_args=lambda p: ([], {}),
                     alive=lambda p: True, sleep=lambda s: None)
    assert calls[-1] == tk.SIGKILL


def test_stop_and_read_gone_already():
    def kill(pid, sig):
        raise ProcessLookupError
    assert tk.stop_and_read(42, kill=kill, read_args=lambda p: (["x"], {})) == []


# ---------------------------------------------------------------- Dock

def tile(path, label="X"):
    return {"tile-type": "file-tile", "tile-data": {"file-label": label, "file-data": {
        "_CFURLString": tk.file_url(path), "_CFURLStringType": 15}}}


def test_dock_item_path_decodes_file_urls():
    assert tk.dock_item_path(tile("/Applications/Discord.app")) == "/Applications/Discord.app"
    assert tk.dock_item_path(tile("/Users/u/My Apps/Cinder.app")) == "/Users/u/My Apps/Cinder.app"
    assert tk.dock_item_path({"tile-data": {"file-data": {"_CFURLString": "/plain/path/"}}}) == "/plain/path"
    assert tk.dock_item_path({"tile-type": "spacer-tile"}) is None


def test_dock_takeover_replaces_discord_in_place_and_drops_a_second_cinder():
    items = [tile("/System/Applications/Mail.app"), tile("/Applications/Discord.app", "Discord"),
             tile("/Applications/Safari.app"), tile(CINDER, "Cinder")]
    new, saved = tk.dock_takeover(items, HOSTS, CINDER)
    assert [tk.dock_item_path(i) for i in new] == ["/System/Applications/Mail.app", CINDER, "/Applications/Safari.app"]
    assert saved == {"index": 1, "item": items[1], "cinder": {"index": 3, "item": items[3]}}
    assert new[1]["tile-data"]["bundle-identifier"] == "dev.inimi.cinder"
    assert tk.dock_restore(new, saved, CINDER, HOSTS) == items   # both tiles back where they were


def test_dock_takeover_without_discord_changes_nothing():
    items = [tile("/Applications/Safari.app")]
    assert tk.dock_takeover(items, HOSTS, CINDER) == (items, None)


def test_dock_restore_round_trip():
    items = [tile("/System/Applications/Mail.app"), tile("/Applications/Discord.app", "Discord")]
    new, saved = tk.dock_takeover(items, HOSTS, CINDER)
    assert tk.dock_restore(new, saved, CINDER, HOSTS) == items


def test_dock_restore_when_the_user_moved_or_removed_cinder():
    items = [tile("/A.app"), tile("/Applications/Discord.app"), tile("/B.app")]
    new, saved = tk.dock_takeover(items, HOSTS, CINDER)
    without = [i for i in new if tk.dock_item_path(i) != CINDER]     # user dragged Cinder out
    assert [tk.dock_item_path(i) for i in tk.dock_restore(without, saved, CINDER, HOSTS)] == \
        ["/A.app", "/Applications/Discord.app", "/B.app"]
    # Discord is already back: nothing to do.
    back = new + [tile("/Applications/Discord.app")]
    assert tk.dock_restore(back, saved, CINDER, HOSTS) == back
    assert tk.dock_restore(new, None, CINDER, HOSTS) == new


# ---------------------------------------------------------------- Discord's login item

def login_plist(app="/Applications/Discord.app", label="com.discord.launcher.stable"):
    return {"Label": label, "ProgramArguments": ["/usr/bin/open", "-a", app, "--args", "--start-minimized"],
            "RunAtLoad": True, "ProcessType": "Interactive"}


def test_login_item_rewrite():
    new = tk.login_item_rewrite(login_plist(), HOSTS, CINDER)
    assert new["ProgramArguments"] == ["/usr/bin/open", "-a", CINDER, "--args", "--start-minimized"]
    assert new["Label"] == "com.discord.launcher.stable" and new["RunAtLoad"] is True
    assert tk.points_at(new, CINDER)
    assert tk.login_item_rewrite(new, HOSTS, CINDER) is None                            # already Cinder's
    assert tk.login_item_rewrite(login_plist(label="com.example.x"), HOSTS, CINDER) is None   # not Discord's
    assert tk.login_item_rewrite(login_plist(app="/Applications/Other.app"), HOSTS, CINDER) is None
    assert tk.login_item_rewrite({"Label": "com.discord.launcher"}, HOSTS, CINDER) is None


def test_login_items_apply_and_restore(tmp_path):
    agents, backups = str(tmp_path / "LaunchAgents"), str(tmp_path / "backup")
    os.makedirs(agents)
    path = os.path.join(agents, "com.discord.launcher.stable.plist")
    with open(path, "wb") as f:
        plistlib.dump(login_plist(), f)
    original = open(path, "rb").read()
    other = os.path.join(agents, "com.example.plist")
    with open(other, "wb") as f:
        plistlib.dump(login_plist(label="com.example"), f)

    state = {}
    assert tk.login_items_apply(state, CINDER, HOSTS, agents, backups) == ["com.discord.launcher.stable.plist"]
    assert tk.points_at(plistlib.load(open(path, "rb")), CINDER)
    assert not tk.points_at(plistlib.load(open(other, "rb")), CINDER)
    assert tk.login_items_apply(state, CINDER, HOSTS, agents, backups) == []   # again: nothing new

    assert tk.login_items_restore(state, CINDER, agents, backups, HOSTS) == (["com.discord.launcher.stable.plist"], [])
    assert open(path, "rb").read() == original
    assert "login_items" not in state


def test_login_items_restore_leaves_what_discord_changed(tmp_path):
    agents, backups = str(tmp_path / "LaunchAgents"), str(tmp_path / "backup")
    os.makedirs(agents)
    path = os.path.join(agents, "com.discord.launcher.stable.plist")
    with open(path, "wb") as f:
        plistlib.dump(login_plist(), f)
    state = {}
    tk.login_items_apply(state, CINDER, HOSTS, agents, backups)
    os.remove(path)   # the user turned "Open Discord on startup" off in stock Discord
    assert tk.login_items_restore(state, CINDER, agents, backups, HOSTS) == ([], [])
    assert not os.path.exists(path)


# ---------------------------------------------------------------- state

def test_state_round_trip(tmp_path):
    p = str(tmp_path / "x" / "takeover.json")
    assert tk.load_state(p) == {}
    tk.save_state({"enabled": True, "dock": {"index": 2}}, p)
    assert tk.load_state(p) == {"enabled": True, "dock": {"index": 2}}
    with open(p, "w") as f:
        f.write("[1]")
    assert tk.load_state(p) == {}


def test_pack_keeps_dock_data_through_json(tmp_path):
    item = tile("/Applications/Discord.app")
    item["tile-data"]["book"] = b"\x00\x01binary"
    p = str(tmp_path / "takeover.json")
    tk.save_state({"dock": tk.pack({"index": 3, "item": item})}, p)
    assert tk.unpack(tk.load_state(p)["dock"]) == {"index": 3, "item": item}
    assert tk.unpack("not base64 plist") is None


def test_takeover_off_records_the_choice(tmp_path, monkeypatch):
    p = str(tmp_path / "takeover.json")
    monkeypatch.setattr(tk, "STATE_PATH", p)
    monkeypatch.setattr(tk, "AGENT_PATH", str(tmp_path / "agent.plist"))
    monkeypatch.setattr(tk, "agent_stop", lambda: None)
    monkeypatch.setattr(tk, "url_handler", lambda *a: "com.hnc.discord")
    monkeypatch.setattr(tk, "dock_read", lambda: None)
    monkeypatch.setattr(tk, "login_items_restore", lambda state, app: ([], []))
    tk.save_state({"enabled": True, "app": CINDER, "url_prev": None})
    ok, _ = tk.takeover_off()
    assert ok
    assert tk.load_state() == {"enabled": False}   # off, not "never chosen"


RESTORE, TAKEN = tk.login_items_restore, tk.login_items_taken


APPLY = tk.login_items_apply


class Mac:
    """A Mac where everything was taken over: the login item for real in temp folders, links and Dock faked."""

    def __init__(self, tmp_path, monkeypatch):
        self.agents, self.backups = str(tmp_path / "LaunchAgents"), str(tmp_path / "takeover")
        self.app, self.discord = str(tmp_path / "Cinder.app"), str(tmp_path / "Discord.app")
        os.makedirs(self.agents)
        os.makedirs(self.discord)
        self.plist = os.path.join(self.agents, "com.discord.launcher.stable.plist")
        with open(self.plist, "wb") as f:
            plistlib.dump(login_plist(self.discord), f)
        self.original = open(self.plist, "rb").read()
        self.handler, self.refuses = tk.LINK_ID, ()
        self.dock = {"persistent-apps": [tile(self.app)]}
        self.dock_item = lambda t, real=tk.dock_item_path: {tk.file_url(p): p for p in (self.app, self.discord)}.get(
            t["tile-data"]["file-data"]["_CFURLString"], real(t))   # (Windows paths too)
        for name, value in {
            "STATE_PATH": str(tmp_path / "takeover.json"), "AGENT_PATH": str(tmp_path / "agent.plist"),
            "STOCK_HOSTS": (self.discord,), "agent_stop": lambda: None, "url_handler": lambda *a: self.handler,
            "set_url_handler": self.set_handler, "dock_item_path": self.dock_item, "dock_read": lambda: self.dock, "dock_write": lambda d: True,
        }.items():
            monkeypatch.setattr(tk, name, value)
        monkeypatch.setattr(tk, "login_items_restore", lambda state, app: RESTORE(state, app, self.agents, self.backups, (self.discord,)))
        taken = TAKEN
        monkeypatch.setattr(tk, "login_items_taken", lambda app, agents=self.agents, **k: taken(app, agents, **k))
        monkeypatch.setattr(tk, "BACKUP_DIR", self.backups)
        monkeypatch.setattr(tk, "INSTALLED_APP", self.app)
        state = {"enabled": True, "app": self.app, "url_prev": "com.example.browser",
                 "dock": tk.pack({"index": 0, "item": tile(self.discord)})}
        tk.login_items_apply(state, self.app, (self.discord,), self.agents, self.backups)
        tk.save_state(state)
        self.backup = os.path.join(self.backups, os.path.basename(self.plist))

    def set_handler(self, bundle, *a):
        if bundle in self.refuses:
            return -10814
        self.handler = bundle
        return 0

    def off(self, *left):
        """takeover_off, which must leave exactly these parts in the record; returns the "! " lines."""
        ok, lines = tk.takeover_off()
        bad = [line for line in lines if line.startswith("! ")]
        assert ok == (not left) == (not bad), lines
        assert set(tk.load_state()) - {"app", "lost"} == {"enabled", *left} and not tk.load_state()["enabled"]
        return bad

    def finish(self):
        self.off()
        assert open(self.plist, "rb").read() == self.original and self.handler != tk.LINK_ID


def test_takeover_off_gives_everything_back(tmp_path, monkeypatch):
    m = Mac(tmp_path, monkeypatch)
    m.finish()
    assert m.handler == "com.example.browser"
    assert tk.dock_paths(m.dock) == [m.discord]


def test_a_login_item_that_cannot_be_written_stays_in_the_record(tmp_path, monkeypatch):
    m = Mac(tmp_path, monkeypatch)
    real = tk._write_plist_file

    def denied(path, data):
        raise PermissionError(13, "Permission denied", path)
    monkeypatch.setattr(tk, "_write_plist_file", denied)
    assert "Permission denied" in m.off("login_items")[0]
    assert os.path.isfile(m.backup)
    monkeypatch.setattr(tk, "_write_plist_file", real)
    m.finish()                                              # the second try, once it is writable


def test_a_read_only_login_items_folder(tmp_path, monkeypatch):
    if os.name == "nt" or os.geteuid() == 0:
        return
    m = Mac(tmp_path, monkeypatch)
    os.chmod(m.plist, 0o444)
    os.chmod(m.agents, 0o555)
    try:
        assert "Permission denied" in m.off("login_items")[0] and os.listdir(m.agents) == [os.path.basename(m.plist)]
    finally:
        os.chmod(m.agents, 0o755)
    m.finish()


def test_a_login_item_without_its_backup_starts_discord_again(tmp_path, monkeypatch):
    for damage in (os.remove, lambda p: open(p, "wb").close()):
        m = Mac(tmp_path / damage.__name__.strip("<>"), monkeypatch)
        damage(m.backup)
        m.off()
        assert plistlib.load(open(m.plist, "rb")) == plistlib.loads(m.original)
    m = Mac(tmp_path / "no-discord", monkeypatch)           # nothing it could start: it goes
    os.remove(m.backup)
    os.rmdir(m.discord)
    m.off()
    assert not os.path.exists(m.plist)


def test_a_backup_that_is_not_that_login_item_is_not_used(tmp_path, monkeypatch):
    # an empty dictionary is a whole plist too, and was written over the live item as "restored"
    app = str(tmp_path / "x" / "Cinder.app")
    for n, bad in enumerate((plistlib.dumps({}), plistlib.dumps([]), b"", plistlib.dumps(login_plist("/Other.app")),
                             plistlib.dumps(login_plist(label="com.discord.launcher.other")), b"bplist00 cut")):
        m = Mac(tmp_path / str(n), monkeypatch)
        with open(m.backup, "wb") as f:
            f.write(bad)
        m.off()                                             # Discord's item again, from Cinder's own copy of it
        assert plistlib.load(open(m.plist, "rb")) == plistlib.loads(m.original), n
        assert open(m.backup, "rb").read() == bad, n        # and the file nobody understands stays
    assert app


def test_a_used_backup_goes_and_a_strangers_file_stays(tmp_path, monkeypatch):
    m = Mac(tmp_path, monkeypatch)
    other = os.path.join(m.backups, "notes.txt")
    with open(other, "w") as f:
        f.write("mine")
    m.finish()
    assert os.listdir(m.backups) == ["notes.txt"]
    m = Mac(tmp_path / "2", monkeypatch)
    m.finish()
    assert not os.path.exists(m.backups)


def test_the_first_login_backup_is_never_replaced(tmp_path, monkeypatch):
    m = Mac(tmp_path, monkeypatch)                          # taken over once: m.original is saved
    newer = plistlib.dumps(dict(login_plist(m.discord), RunAtLoad=False))
    with open(m.plist, "wb") as f:
        f.write(newer)                                      # Discord wrote it again
    for lost in (False, True):
        state = {} if lost else tk.load_state()             # the second time without a record
        assert tk.login_items_apply(state, m.app, (m.discord,), m.agents, m.backups) == ([] if lost else [os.path.basename(m.plist)])
        assert open(m.backup, "rb").read() == m.original and open(m.backup + ".kept-1", "rb").read() == newer
    m.off()
    assert open(m.plist, "rb").read() == m.original and os.listdir(m.backups) == [os.path.basename(m.backup) + ".kept-1"]


def test_a_login_item_that_cannot_be_saved_is_not_changed(tmp_path, monkeypatch):
    m = Mac(tmp_path, monkeypatch)
    m.finish()

    def fails(*a):
        raise OSError(28, "No space left on device")
    monkeypatch.setattr(tk.keep, "keep", fails)
    state = {}
    assert tk.login_items_apply(state, m.app, (m.discord,), m.agents, m.backups) == [] and state["login_items"] == {}
    assert open(m.plist, "rb").read() == m.original


@pytest.mark.parametrize("case", ["missing", "none", "first", "again", "read", "folder", "backup", "write", "mixed"])
def test_login_item_status_describes_what_happened(tmp_path, monkeypatch, case):
    app = tmp_path / "Cinder.app"
    exe = app / "Contents" / "MacOS" / "Cinder"
    exe.parent.mkdir(parents=True)
    exe.touch()
    agents, backups = tmp_path / "LaunchAgents", tmp_path / "backups"
    name = "com.discord.launcher.stable.plist"
    item = agents / name
    if case != "missing":
        agents.mkdir()
    if case not in ("missing", "none", "folder"):
        item.write_bytes(b"bad" if case == "read" else plistlib.dumps(login_plist(str(app) if case == "again" else HOSTS[0])))
    if case == "mixed":
        (agents / "com.discord.launcher.extra.plist").write_bytes(b"bad")
    original = item.read_bytes() if item.exists() else None
    monkeypatch.setattr(tk, "load_state", lambda: {"app": str(app)})
    monkeypatch.setattr(tk, "save_state", lambda state: None)
    monkeypatch.setattr(tk, "dock_read", lambda: None)
    monkeypatch.setattr(tk, "login_items_apply", lambda state, target, **kw: APPLY(state, target, HOSTS, str(agents), str(backups), **kw))

    def refused(*a, **k):
        raise PermissionError("test refusal")

    if case == "folder":
        real_listdir = os.listdir
        monkeypatch.setattr(tk.os, "listdir", lambda path: refused() if path == str(agents) else real_listdir(path))
    if case == "backup":
        monkeypatch.setattr(tk.keep, "keep", refused)
    if case == "write":
        monkeypatch.setattr(tk, "_write_plist_file", refused)
    ok, lines = tk.takeover_on(str(app), start_agent=False)
    report = "\n".join(line for line in lines if line.startswith("login item"))
    assert ok == (case in ("missing", "none", "first", "again"))
    assert ("Discord has none" in report) == (case in ("missing", "none"))
    if case in ("first", "mixed"):
        assert name + " now opens Cinder" in report
        assert tk.points_at(plistlib.loads(item.read_bytes()), str(app))
        assert (backups / name).read_bytes() == original
    elif original is not None:
        assert item.read_bytes() == original
    if case == "again":
        assert name + " already opens Cinder" in report
    if not ok:
        assert "could not" in report


def test_a_record_that_does_not_read_back_stops_the_takeover(tmp_path, monkeypatch):
    m = Mac(tmp_path, monkeypatch)
    m.finish()
    exe = tmp_path / "Cinder.app" / "Contents" / "MacOS" / "Cinder"
    exe.parent.mkdir(parents=True)
    exe.touch()
    os.makedirs(os.path.join(m.app, tk.LINK_REL))
    monkeypatch.setattr(tk, "lsregister", lambda app: None)
    monkeypatch.setattr(tk, "load_state", lambda path=None: {})
    before = m.handler
    try:
        tk.takeover_on(m.app, start_agent=False)
        raise AssertionError("went on")
    except OSError as e:
        assert "read back" in str(e)
    assert m.handler == before and open(m.plist, "rb").read() == m.original


@pytest.mark.parametrize("what", ["on", "off"])
@pytest.mark.parametrize("mode", faults.MODES)
def test_every_step_fails_once(tmp_path, monkeypatch, what, mode):
    """The login item's original is always there whole (in place or in the backup folder), "ok" is only said when
    it is so, and the next takeover_off gives everything back."""
    def run(n):
        """(the Mac, its folder, the steps so far, did it say ok)"""
        folder = tmp_path / f"{n}"
        folder.mkdir()
        m = Mac(folder, monkeypatch)
        if what == "on":
            m.finish()
            for f in os.listdir(m.backups) if os.path.isdir(m.backups) else ():
                os.remove(os.path.join(m.backups, f))
            os.remove(tk.STATE_PATH)
            m.dock = {"persistent-apps": [tile(m.discord)]}
            m.handler = "com.example.browser"
            os.makedirs(os.path.join(m.app, "Contents", "MacOS"))
            open(os.path.join(m.app, "Contents", "MacOS", "Cinder"), "w").close()
            os.makedirs(os.path.join(m.app, tk.LINK_REL))
            monkeypatch.setattr(tk, "lsregister", lambda app: None)
            monkeypatch.setattr(tk, "_run", lambda *a, **k: None)
            monkeypatch.setattr(tk, "login_items_apply", lambda state, app, **kw: APPLY(state, app, (m.discord,), m.agents, m.backups, **kw))
        ok = None
        with faults.Faults(str(folder), n, mode) as f:
            try:
                ok = (tk.takeover_on(m.app, start_agent=False) if what == "on" else tk.takeover_off())[0]
            except OSError:
                ok = False
        monkeypatch.setattr(tk, "login_items_apply", APPLY)
        return m, f, ok
    n, tried = 0, 0
    while True:
        n += 1
        m, f, ok = run(n)
        if len(f.steps) < n:
            break
        if mode == "half" and not f.hit:
            continue
        tried += 1
        where = f"{what}, {mode}, step {n}: {f.steps[n - 1]}"
        have = [p for p in (m.plist, m.backup) if os.path.isfile(p) and open(p, "rb").read() == m.original]
        assert have, where
        if ok and what == "off":
            assert have[0] == m.plist and m.handler != tk.LINK_ID, where
        ok, lines = tk.takeover_off()
        assert ok and open(m.plist, "rb").read() == m.original and m.handler != tk.LINK_ID, (where, lines)
        assert tk.load_state() == {"enabled": False}, where
    assert tried >= 2, tried


def test_a_file_beside_a_login_item_is_never_written_over(tmp_path, monkeypatch):
    m = Mac(tmp_path, monkeypatch)
    beside = m.plist + ".cinder-new"
    with open(beside, "wb") as f:
        f.write(b"mine")
    m.finish()
    assert open(beside, "rb").read() == b"mine" and sorted(os.listdir(m.agents)) == sorted(map(os.path.basename, (m.plist, beside)))


def test_names_in_the_record_are_never_paths(tmp_path, monkeypatch):
    m = Mac(tmp_path, monkeypatch)
    victim = str(tmp_path / "com.discord.launcher.victim.plist")
    with open(victim, "wb") as f:
        plistlib.dump(login_plist(m.app), f)                # it even points at Cinder
    state = tk.load_state()
    state["login_items"]["../com.discord.launcher.victim.plist"] = {"backup": m.backup}
    tk.save_state(state)
    before = open(victim, "rb").read()
    m.finish()
    assert open(victim, "rb").read() == before


def test_login_items_that_cannot_be_listed_are_not_nothing(tmp_path, monkeypatch):
    m = Mac(tmp_path, monkeypatch)
    real = os.listdir

    def listdir(path="."):
        if path == m.agents:
            raise PermissionError(13, "Permission denied", path)
        return real(path)
    for lost in (False, True):
        if lost:
            os.remove(tk.STATE_PATH)
        monkeypatch.setattr(os, "listdir", listdir)
        ok, lines = tk.takeover_off()
        monkeypatch.setattr(os, "listdir", real)
        assert not ok and any("cannot look into" in line for line in lines), lines
    with open(m.plist, "rb") as f:
        restored = f.read()
    assert restored == m.original                           # what the record knew was still given back


def test_a_second_broken_record_does_not_replace_the_first(tmp_path, monkeypatch):
    m = Mac(tmp_path, monkeypatch)
    for text in ('{"first', '{"second'):
        with open(tk.STATE_PATH, "w") as f:
            f.write(text)
        tk.takeover_off()
    kept = sorted(n for n in os.listdir(tmp_path) if n.startswith("takeover.json.broken"))
    assert [open(tmp_path / n).read() for n in kept] == ['{"first', '{"second']


def test_something_in_the_way_of_the_login_item(tmp_path, monkeypatch):
    m = Mac(tmp_path, monkeypatch)
    os.remove(m.plist)
    os.mkdir(m.plist)
    assert "something else" in m.off("login_items")[0] and os.path.isfile(m.backup)
    os.rmdir(m.plist)
    m.off()                                                 # gone, as when Discord removed it: nothing to do


def test_links_that_cannot_be_given_back(tmp_path, monkeypatch):
    m = Mac(tmp_path, monkeypatch)
    unregistered = []
    monkeypatch.setattr(tk, "_run", lambda cmd, inp=None: unregistered.append(cmd) or (0, b""))
    os.makedirs(os.path.join(m.app, tk.LINK_REL))
    m.refuses = ("com.example.browser", tk.DISCORD_ID)
    assert "links" in m.off("url_prev")[0]
    assert unregistered == []                               # they still open Cinder, not nothing
    m.refuses = ("com.example.browser",)                    # the old one is gone for good: Discord then
    m.finish()
    assert m.handler == tk.DISCORD_ID and unregistered

    m = Mac(tmp_path / "2", monkeypatch)                    # no Discord on this Mac any more: no dead end
    os.rmdir(m.discord)
    m.refuses = ("com.example.browser", tk.DISCORD_ID)
    m.off()


def test_a_dock_that_cannot_be_changed(tmp_path, monkeypatch):
    m = Mac(tmp_path, monkeypatch)
    monkeypatch.setattr(tk, "dock_write", lambda d: False)
    assert "drag Discord into the Dock" in m.off("dock")[0]
    monkeypatch.setattr(tk, "dock_read", lambda: None)
    m.off("dock")
    monkeypatch.setattr(tk, "dock_read", lambda: {"persistent-apps": [tile(m.discord)]})   # done by hand
    m.finish()


def lose(how):
    """takeover.json gone, cut off, or saying nothing of what was taken over."""
    if how == "missing":
        os.remove(tk.STATE_PATH)
    else:
        text = open(tk.STATE_PATH).read()
        with open(tk.STATE_PATH, "w") as f:
            f.write({"cut off": text[:len(text) // 2], "empty": "", "a list": "[]", "off already": '{"enabled": false}',
                     "just begun": '{"enabled": true}'}[how])


def test_a_lost_record_is_not_nothing_to_do(tmp_path, monkeypatch):
    for how in ("missing", "cut off", "empty", "a list", "just begun"):
        m = Mac(tmp_path / how, monkeypatch)
        lose(how)
        m.finish()                                          # the login item from its backup, the links to Discord
        assert m.handler == tk.DISCORD_ID and tk.dock_paths(m.dock) == [m.discord]
        assert tk.load_state() == {"enabled": False}


def test_a_lost_record_with_only_the_login_item_left(tmp_path, monkeypatch):
    # The links are Discord's again, a backup and a login item pointing at Cinder remain
    for how in ("missing", "cut off", "off already"):
        for backup in (True, False):
            m = Mac(tmp_path / f"{how} {backup}", monkeypatch)
            m.handler, m.dock = "com.hnc.discord", {"persistent-apps": [tile(m.discord)]}
            lose(how)
            if not backup:
                os.remove(m.backup)
                os.rmdir(m.backups)
            m.off()
            assert plistlib.load(open(m.plist, "rb")) == plistlib.loads(m.original)


def test_a_lost_record_that_cannot_be_put_right_is_not_done(tmp_path, monkeypatch):
    m = Mac(tmp_path, monkeypatch)
    lose("cut off")

    def denied(path, data):
        raise PermissionError(13, "Permission denied", path)
    real = tk._write_plist_file
    monkeypatch.setattr(tk, "_write_plist_file", denied)
    monkeypatch.setattr(tk, "dock_read", lambda: None)
    m.refuses = (tk.DISCORD_ID,)
    assert len(m.off("login_items")) == 3 and os.path.isfile(m.backup) and os.path.isfile(tk.STATE_PATH + ".broken")
    monkeypatch.setattr(tk, "_write_plist_file", real)
    monkeypatch.setattr(tk, "dock_read", lambda: m.dock)
    m.refuses = ()
    m.finish()
    m = Mac(tmp_path / "unreadable", monkeypatch)            # what cannot be read is not ours: said, left alone
    lose("missing")
    with open(m.plist, "wb") as f:
        f.write(b"bplist00 cut")
    assert "cannot be read" in m.off("login_items")[0] and open(m.plist, "rb").read() == b"bplist00 cut"


def test_never_switched_on_has_nothing_to_give_back(tmp_path, monkeypatch):
    m = Mac(tmp_path, monkeypatch)
    lose("missing")
    os.remove(m.backup)
    os.rmdir(m.backups)
    with open(m.plist, "wb") as f:
        f.write(m.original)
    m.handler = "com.hnc.discord"                           # and Cinder's own tile in the Dock, the user's choice
    m.off()
    assert tk.dock_paths(m.dock) == [m.app] and open(m.plist, "rb").read() == m.original


def test_dock_write_writes_again_when_the_dock_puts_its_tiles_back(monkeypatch):
    old = {"persistent-apps": [tile("/Applications/Discord.app")]}
    new = {"persistent-apps": [tile(CINDER)]}
    prefs, calls = [old], []

    def run(cmd, inp=None):
        calls.append(cmd[0].rsplit("/", 1)[-1])
        if cmd[1] == "import":
            prefs[0] = plistlib.loads(inp)
        elif cmd[0].endswith("killall") and calls.count("killall") == 1:
            prefs[0] = old            # the Dock, still starting, saves its old tiles
        elif cmd[1] == "export":
            return 0, plistlib.dumps(prefs[0])
        return 0, b""

    monkeypatch.setattr(tk, "_run", run)
    monkeypatch.setattr(tk.time, "sleep", lambda s: None)
    assert tk.dock_write(new)
    assert tk.dock_paths(prefs[0]) == [CINDER]
    assert calls.count("killall") == 2
