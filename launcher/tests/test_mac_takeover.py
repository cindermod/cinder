"""The "Open Cinder when Discord opens" option (launcher/mac_takeover.py): which processes the redirect watcher
touches, what it passes on, the Dock tile swap and Discord's login item. Only temp dirs and fake
data; nothing is started, killed or registered. Runs anywhere:
`python -m pytest launcher/tests/test_mac_takeover.py`.
"""
import os, plistlib, sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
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
        "/Users/u/cinder-test/Discord.app/Contents/MacOS/Discord",                  # a test copy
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

    assert tk.login_items_restore(state, CINDER, agents) == ["com.discord.launcher.stable.plist"]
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
    assert tk.login_items_restore(state, CINDER, agents) == []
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
    monkeypatch.setattr(tk, "login_items_restore", lambda state, app: [])
    tk.save_state({"enabled": True, "app": CINDER, "url_prev": None})
    ok, _ = tk.takeover_off()
    assert ok
    assert tk.load_state() == {"enabled": False}   # off, not "never chosen"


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
