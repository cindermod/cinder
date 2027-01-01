"""Cinder's own updates (launcher/updater.py): check, stage, apply, roll back.

Only temp folders and a fake web: nothing is downloaded, started or written to the registry
(set_display_version is replaced). Run with
`python -m pytest launcher/tests` or `python launcher/tests/test_updater.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import contextlib, hashlib, io, json, os, shutil, sys, tempfile, time, zipfile
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import updater  # noqa: E402

DISPLAY_VERSION = updater.display_version, updater.set_display_version
updater.set_display_version = lambda paths, build: None   # never the real Apps & Features entry
updater.display_version = lambda paths: None
updater.set_run_once = lambda name, command: None   # never the real RunOnce key

BASE = "https://example.test/releases/latest/download"
TAG = "https://example.test/releases/download/v0.15.0"


def sha(b):
    return hashlib.sha256(b).hexdigest()


def app_zip(marker=b"new", extra=None):
    z = io.BytesIO()
    with zipfile.ZipFile(z, "w") as zf:
        zf.writestr("cinder-files.txt", "Cinder.exe\n_internal/base_library.zip\n")   # (as install/make_manifest.py puts it in)
        zf.writestr("Cinder.exe", b"MZ Cinder " + marker)
        zf.writestr("_internal/base_library.zip", b"lib " + marker)
        for n, d in (extra or {}).items():
            zf.writestr(n, d)
    return z.getvalue()


class Web:
    """A release behind BASE that redirects to TAG, like GitHub's latest/download."""

    def __init__(self, version="0.15.0", discord=None, unlisted="pause", zipdata=None, **extra):
        self.files = {"cinder-windows-x86_64.zip": zipdata or app_zip(),
                      "cindercore-windows-x86_64.dll": b"MZ vpcore " + version.encode(),
                      "install.ps1": b"# install.ps1 " + version.encode()}
        roles = {"cinder-windows-x86_64.zip": ("windows", "x86_64", "app"),
                 "cindercore-windows-x86_64.dll": ("windows", "x86_64", "runtime"),
                 "install.ps1": ("any", "any", "script")}
        self.manifest = {
            "schema": 1, "name": "cinder", "version": version, "build": version if "+" in version else version + "+def",
            "files": [{"name": n, "os": roles[n][0], "arch": roles[n][1], "role": roles[n][2], "size": len(d),
                       "sha256": sha(d), "url": n} for n, d in self.files.items()],
            "discord": {"windows-x86_64": {"unlisted": unlisted, "builds": {b: {"status": "ok"} for b in (discord or ["2.0.7"])}}},
            "notes": "Fixes the crash at start.", "notes_url": "https://example.test/releases/tag/v0.15.0",
        }
        self.manifest.update(extra)
        self.asked = []

    def open(self, url, timeout=60):
        if url == TAG + "/manifest.json.sig":
            return io.BytesIO(b"fixture"), url
        self.asked.append(url)
        if url == BASE + "/manifest.json":
            return io.BytesIO(json.dumps(self.manifest).encode()), TAG + "/manifest.json"
        if url.startswith(TAG + "/") and url[len(TAG) + 1:] in self.files:
            return io.BytesIO(self.files[url[len(TAG) + 1:]]), url
        raise OSError(f"404 {url}")


class Home:
    def __init__(self, version="0.14.0+abc", mode=None, record=True):   # (no mode: the user chose none, so it is automatic)
        self.dir = tempfile.mkdtemp()
        self.paths = updater.Paths(self.dir)
        os.makedirs(self.paths.app)
        with open(os.path.join(self.paths.app, "Cinder.exe"), "wb") as f:
            f.write(b"MZ Cinder old")
        with open(os.path.join(self.paths.app, "version.txt"), "w") as f:
            f.write(version)
        self.cfg = {"update_base": BASE, **({"updates": mode} if mode else {})}
        self.record = {"version": version, "mode": "Replace"} if record else {}
        if record:
            updater.write_json(self.paths.record, self.record)
        self.started = []

    def start(self, exe, args=()):
        self.started.append((exe, list(args)))

    def tick(self, web, procs=None, now=None, discord="2.0.7", ask=None):
        with mock.patch.object(updater, "verify_manifest", return_value=None):
            return updater.tick(self.paths, self.cfg, self.record, discord, start=self.start, my_pid=1,
                                opener=web.open, procs=procs or {}, now=now, ask=ask)

    def state(self):
        return updater.load_state(self.paths)

    def request(self, action, **scope):
        updater.write_json(self.paths.request, {"action": action, **scope})

    def read(self, *parts):
        with open(os.path.join(self.dir, *parts), "rb") as f:
            return f.read()


# ---------------------------------------------------------------- pieces

def test_versions():
    assert updater.parse_version("0.15.0") == (0, 15, 0) == updater.parse_version("0.15.0+abc")
    assert updater.parse_version("0.15") is None and updater.parse_version(None) is None
    assert updater.parse_version("0.10.0") > updater.parse_version("0.9.9")


def test_assets_need_all_three_with_hashes():
    w = Web()
    assert set(updater.assets(w.manifest)) == {"app", "runtime", "script"}
    m = dict(w.manifest, files=[f for f in w.manifest["files"] if f["role"] != "runtime"])
    try:
        updater.assets(m)
        raise AssertionError("accepted a release without a runtime")
    except ValueError as e:
        assert "runtime" in str(e)


def test_supports():
    m = Web(discord=["2.0.7"]).manifest
    assert updater.supports(m, "2.0.7") and not updater.supports(m, "2.0.8")
    assert updater.supports(Web(discord=[], unlisted="try").manifest, "2.0.8")


def test_a_discord_that_is_known_not_to_work_is_not_supported():
    m = Web(discord=["2.0.7", "2.0.8"], unlisted="try").manifest
    d = m["discord"]["windows-x86_64"]
    d["builds"]["2.0.8"] = {"status": "bad"}
    assert updater.supports(m, "2.0.7") and not updater.supports(m, "2.0.8") and updater.supports(m, "2.0.9")
    assert updater.good_builds(d) == ["2.0.7"]


def test_a_discord_for_arm_is_not_the_one_a_release_lists():
    """It has the same version number as the x64 one. Nothing is offered or installed for it, also what is downloaded already."""
    for paused in (None, "2.0.7"):
        for mode in ("auto", "notify"):
            h, asked = Home(mode=mode), []
            if paused:
                h.cfg["paused"] = paused
            h.paths.arm = True
            assert h.tick(Web(unlisted="try"), ask=asked.append) is None
            assert asked == [] and h.started == [] and h.state()["state"] == "available"
            assert h.state()["error"] == "Cinder 0.15.0 does not support Windows on ARM yet." and not os.path.exists(h.paths.updates)
    h = Home(mode="notify")
    h.tick(Web())
    h.request("install", version="0.15.0", build="0.15.0+def")
    h.tick(Web(), procs={5: os.path.join(h.paths.builds, "phoenix-2.0.7", "Discord.exe")})   # (open: it waits)
    assert h.state()["state"] == "staged"
    h.paths.arm = True
    assert h.tick(Web()) is None and h.started == [] and h.state()["state"] == "available"
    h.paths.arm = False   # and the x64 one as before
    h.request("install", version="0.15.0", build="0.15.0+def")
    assert h.tick(Web(), now=time.time() + 10 ** 6) == "exit"


def test_a_discord_for_arm_gets_the_files_for_arm():
    """From a release that has them; the x64 files stay where they are."""
    w = Web(discord=["2.0.6"])
    for name, role in (("cinder-windows-aarch64.zip", "app"), ("cindercore-windows-aarch64.dll", "runtime")):
        w.files[name] = app_zip(b"arm") if role == "app" else b"MZ arm"
        w.manifest["files"].append({"name": name, "os": "windows", "arch": "aarch64", "role": role, "size": len(w.files[name]),
                                    "sha256": sha(w.files[name]), "url": name})
    w.manifest["discord"]["windows-aarch64"] = {"unlisted": "pause", "builds": {"2.0.7": {"status": "ok"}}}
    h = Home()
    h.paths.arm = True
    assert h.tick(w) == "exit" and not any("x86_64" in u for u in w.asked)
    assert h.read("updates", "0.15.0", "app", "Cinder.exe") == b"MZ Cinder arm"
    assert h.read("updates", "0.15.0", "app", updater.buildinfo.RUNTIME_DLL) == b"MZ arm"
    assert updater.staged(h.paths, "0.15.0")["arch"] == "aarch64"


def test_a_discord_that_runs_from_a_map_needs_no_entry_in_the_list(tmp_path):
    m = Web(discord=["2.0.7"]).manifest
    m["discord"]["windows-x86_64"]["builds"]["2.0.9"] = {"status": "bad"}
    paths = updater.Paths(str(tmp_path))
    for v, info, want in (("2.0.8", {"status": "ok", "patch_map": {"made": 1}}, True), ("2.0.8", {"status": "ok"}, False),
                          ("2.0.8", {"status": "failed", "patch_map": {"made": 1}}, False),
                          ("2.0.9", {"status": "ok", "patch_map": {"made": 1}}, False), (None, {}, False)):
        if v:
            updater.write_json(os.path.join(paths.builds, f"phoenix-{v}", "build.json"), info)
        assert updater.runs_from_map(paths, m, v) is want
    assert not updater.runs_from_map(paths, m, "2.0.10")
    s = {"discord_builds": ["2.0.7"], "discord_bad": ["2.0.9"], "unlisted": "pause"}      # the same once it is downloaded
    updater.write_json(os.path.join(paths.builds, "phoenix-2.0.8", "build.json"), {"status": "ok", "patch_map": {"made": 1}})
    assert [updater.staged_supports(paths, s, v) for v in ("2.0.7", "2.0.8", "2.0.9", "2.0.10", None)] == [True, True, False, False, True]
    assert not updater.staged_supports(paths, {**s, "unlisted": "try"}, "2.0.9")


def test_a_release_ends_no_pause_for_a_discord_it_calls_bad(tmp_path):
    paths = updater.Paths(str(tmp_path))
    for s, want in (({"discord_builds": [], "discord_bad": ["2.0.8"], "unlisted": "try"}, {"paused": "2.0.8"}),
                    ({"discord_builds": ["2.0.8"], "discord_bad": [], "unlisted": "pause"}, {"allowed": {"2.0.8": "list"}}),
                    ({"discord_builds": [], "discord_bad": [], "unlisted": "try"}, {})):
        updater.write_json(paths.config, {"paused": "2.0.8"})
        assert bool(updater.unpause(paths, s, {"applying": {}})) == ("paused" not in want)
        assert updater.read_json(paths.config) == want


def test_which_discord_versions_are_known_bad(tmp_path):
    paths = updater.Paths(str(tmp_path))
    m = Web(discord=["2.0.7", "2.0.8"]).manifest
    m["discord"]["windows-x86_64"]["builds"]["2.0.8"] = {"status": "bad"}
    with mock.patch.object(updater, "read_manifest", lambda base, opener: (m, base)):
        for installed, want in (("0.14.0", ["2.0.8"]), (m["version"], ["2.0.8"]), ("9.0.0", [])):     # an older release's list doesn't count
            with mock.patch.object(updater, "installed_build", lambda p: installed):
                assert updater.known_bad(paths, {}, {}) == want


def test_files_come_from_where_the_manifest_was_served():
    assert updater.files_base(TAG + "/manifest.json") == TAG
    assert updater.join(TAG, "a.zip") == TAG + "/a.zip"
    assert updater.join(TAG, "https://other.test/x.zip") == "https://other.test/x.zip"


def test_only_https_without_allow_local():
    with mock.patch.dict(os.environ, {"CINDER_ALLOW_LOCAL": ""}):
        for url in ("http://example.test/manifest.json", __file__):
            try:
                updater.open_url(url)
                raise AssertionError(f"opened {url}")
            except ValueError:
                pass


def test_request_is_taken_once():
    h = Home()
    h.request("check")
    assert updater.take_request(h.paths) == "check" and updater.take_request(h.paths) is None
    h.request("rm -rf")
    assert updater.take_request(h.paths) is None and not os.path.exists(h.paths.request)


def test_each_channel_has_its_own_apps_and_features_entry():
    """A stand-in for winreg: {key: DisplayVersion}."""
    base = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Cinder"
    reg = {base: "0.14.0+s", base + "-ptb": "0.13.0+p", base + "-canary": "0.12.0+c"}

    class winreg:
        HKEY_CURRENT_USER = KEY_SET_VALUE = REG_SZ = 0
        OpenKey = staticmethod(lambda root, key, *a: contextlib.nullcontext(key) if key in reg else (_ for _ in ()).throw(FileNotFoundError(key)))
        QueryValueEx = staticmethod(lambda key, name: (reg[key], 1))
        SetValueEx = staticmethod(lambda key, name, z, kind, v: reg.__setitem__(key, v))
    read, write = DISPLAY_VERSION
    stable, ptb, canary = (updater.Paths(os.path.join("x", "Cinder", *c)) for c in ((), ("ptb",), ("canary",)))
    with mock.patch.dict(sys.modules, winreg=winreg):
        assert [read(p) for p in (stable, ptb, canary)] == ["0.14.0+s", "0.13.0+p", "0.12.0+c"]
        write(ptb, "0.15.0+p")
        assert reg == {base: "0.14.0+s", base + "-ptb": "0.15.0+p", base + "-canary": "0.12.0+c"}
        del reg[base + "-canary"]
        write(canary, "0.15.0+c")                  # not registered: nothing is made up, nobody else's changes
        assert read(canary) is None and len(reg) == 2


# ---------------------------------------------------------------- check

def test_no_configured_base_is_never_asked():
    h = Home()
    h.cfg.pop("update_base")
    w = Web()
    with mock.patch.object(updater, "DEFAULT_BASE", None):
        assert h.tick(w) is None and w.asked == []
    assert "no release location" in h.state()["error"]


def test_the_default_base_is_used_without_a_saved_one():
    # GUI-installer installs save no base_url; older installs saved the placeholder
    for rec in ({}, {"base_url": "https://cinder.example/dl"}, {"base_url": "https://cinder.example/dl/"}):
        assert updater.base_of({}, rec) == updater.DEFAULT_BASE == "https://cinder.inimi.dev/dl"
        h = Home()
        h.cfg.pop("update_base")
        h.record.pop("base_url", None)
        h.record.update(rec)
        w = Web()
        h.tick(w)
        assert w.asked == [updater.DEFAULT_BASE + "/manifest.json"]
    assert updater.base_of({"update_base": "https://mirror.test/dl/"}, {"base_url": "https://x.test"}) == "https://mirror.test/dl"
    assert updater.base_of({}, {"base_url": "https://x.test/dl"}) == "https://x.test/dl"


def test_up_to_date_and_never_a_downgrade():
    for have in ("0.15.0+def", "0.16.0+x"):
        h = Home(version=have)
        w = Web()
        assert h.tick(w) is None
        st = h.state()
        assert st["state"] == "idle" and st["latest"] == "0.15.0" and not os.path.exists(h.paths.updates)


def test_check_waits_for_the_interval():
    h = Home(mode="notify")
    w = Web()
    h.tick(w, now=1000)
    n = len(w.asked)
    h.tick(w, now=1000 + 60)
    assert len(w.asked) == n                         # not asked again within CHECK_EVERY
    h.tick(w, now=1000 + updater.CHECK_EVERY)
    assert len(w.asked) == n + 1


def test_a_release_that_does_not_list_this_discord_is_not_installed():
    h = Home()
    w = Web(discord=["2.0.9"])
    assert h.tick(w) is None
    st = h.state()
    assert st["state"] == "available" and "2.0.7" in st["error"] and not os.path.exists(h.paths.updates)


def test_an_install_by_cinder_installer_updates_too():
    # CinderInstaller.exe writes no install.json and no app\version.txt: the version comes from its
    # Apps & Features entry, and its own copy in app\ (the uninstaller) survives the swap.
    h = Home(record=False)
    os.remove(os.path.join(h.paths.app, "version.txt"))
    with open(os.path.join(h.paths.app, "CinderInstaller.exe"), "wb") as f:
        f.write(b"MZ installer")
    with mock.patch.object(updater, "display_version", lambda paths: "0.14.0+abc"):
        assert h.tick(Web()) == "exit"
        assert updater.apply_update(h.paths, "0.15.0", run=lambda c: 0, start=h.start, procs={}) == 0
    assert h.read("app", "Cinder.exe") == b"MZ Cinder new" and h.read("app", "CinderInstaller.exe") == b"MZ installer"
    with mock.patch.object(updater, "display_version", lambda paths: "not a version"):
        os.remove(os.path.join(h.paths.app, "version.txt"))
        assert updater.installed_build(h.paths) is None


def test_min_updater_too_new_only_tells():
    h = Home()
    assert h.tick(Web(min_updater="0.14.5")) is None
    assert "Repair / Update" in h.state()["error"]
    assert "install.ps1" not in h.state()["error"]


# ---------------------------------------------------------------- stage and hand over to the applier

def test_auto_stages_and_starts_the_applier_once_discord_is_closed():
    h = Home()
    w = Web()
    busy = {42: os.path.join(h.paths.builds, "phoenix-2.0.7", "Discord.exe")}
    assert h.tick(w, procs=busy) is None                 # Discord with Cinder is open
    st = h.state()
    assert st["state"] == "staged" and st["notes"] == "Fixes the crash at start."
    stage = h.paths.stage("0.15.0")
    assert h.read("updates", "0.15.0", "app", "cindercore.dll") == w.files["cindercore-windows-x86_64.dll"]
    assert h.read("updates", "0.15.0", "app", "version.txt") == b"0.15.0+def"
    assert updater.staged(h.paths, "0.15.0")["build"] == "0.15.0+def"
    assert all(u.startswith(TAG) for u in w.asked[1:])   # files from the tag the manifest came from
    assert h.started == []
    assert h.tick(w, procs={7: r"C:\Windows\explorer.exe"}) == "exit"
    exe, args = h.started[0]
    assert exe == os.path.join(stage, "app", "Cinder.exe") and args[:2] == ["--apply-update", "0.15.0"]
    assert "--restart" not in args


def test_another_launcher_running_from_app_holds_the_update():
    h = Home()
    w = Web()
    h.tick(w, procs={9: os.path.join(h.paths.app, "Cinder.exe")})
    assert h.state()["state"] == "staged" and h.started == []


SHOWN = {"version": "0.15.0", "build": "0.15.0+def"}   # what the Updater page sends with Update now and Restart


def test_notify_mode_waits_for_the_user():
    h = Home(mode="notify")
    w = Web()
    assert h.tick(w) is None
    assert h.state()["state"] == "available" and not os.path.exists(h.paths.updates)
    h.request("install", **SHOWN)
    busy = {42: os.path.join(h.paths.builds, "phoenix-2.0.7", "Discord.exe")}
    assert h.tick(w, procs=busy) is None and h.state()["state"] == "staged"
    assert h.tick(w) == "exit"                           # later, once Discord is closed


def test_restart_request_starts_discord_after_the_update():
    h = Home(mode="notify")
    w = Web()
    h.request("restart", **SHOWN)
    assert h.tick(w) == "exit"
    assert "--restart" in h.started[0][1]


def test_off_mode_does_nothing_unless_asked():
    h = Home(mode="off")
    w = Web()
    assert h.tick(w) is None and w.asked == []
    h.request("check")
    h.tick(w)
    assert h.state()["state"] == "available" and not os.path.exists(h.paths.updates)


def test_a_bad_download_is_not_staged():
    h = Home()
    w = Web()
    good = w.files["cindercore-windows-x86_64.dll"]
    w.files["cindercore-windows-x86_64.dll"] = b"X" * len(good)          # same size, other bytes
    assert h.tick(w) is None
    st = h.state()
    assert st["state"] == "failed" and "SHA-256" in st["error"]
    assert updater.staged(h.paths, "0.15.0") is None
    left = [f for _, _, fs in os.walk(h.paths.updates) for f in fs if f.endswith(".part") or f.startswith("cindercore")]
    assert left == []


def test_a_zip_reaching_outside_its_folder_is_refused():
    h = Home()
    w = Web(zipdata=app_zip(extra={"../../evil.txt": b"x"}))
    h.tick(w)
    assert h.state()["state"] == "failed" and not os.path.exists(os.path.join(h.dir, "evil.txt"))


# ---------------------------------------------------------------- apply and roll back

def _staged_home():
    h = Home()
    w = Web()
    h.tick(w, procs={42: os.path.join(h.paths.builds, "x", "Discord.exe")})
    assert h.state()["state"] == "staged"
    with open(h.paths.script, "w") as f:
        f.write("# install.ps1 old")
    return h, w


def test_apply_swaps_patches_and_keeps_the_previous_release():
    h, w = _staged_home()
    runs = []
    rc = updater.apply_update(h.paths, "0.15.0", run=lambda cmd: runs.append(cmd) or 0, start=h.start, procs={})
    assert rc == 0
    assert runs == [[os.path.join(h.paths.app, "Cinder.exe"), "--build-only"]]
    assert h.read("app", "Cinder.exe") == b"MZ Cinder new" and h.read("app.prev", "Cinder.exe") == b"MZ Cinder old"
    assert updater.read_json(h.paths.record)["version"] == "0.15.0+def"
    assert h.read("install.ps1") == b"# install.ps1 0.15.0"
    st = h.state()
    assert st["last"]["result"] == "ok" and st["current"] == "0.15.0+def" and st["confirm"]
    assert h.started == [(os.path.join(h.paths.app, "Cinder.exe"), ["--watch"])]
    assert not os.path.exists(h.paths.stage("0.15.0"))
    assert updater.confirmed(h.paths) and not os.path.exists(h.paths.prev)
    assert not updater.confirmed(h.paths)


def test_apply_rolls_back_when_the_new_release_cannot_patch_discord():
    h, w = _staged_home()
    rc = updater.apply_update(h.paths, "0.15.0", run=lambda cmd: updater.EXIT_REPORTED, start=h.start, procs={},
                              discord_build="2.0.7")
    assert rc == 1
    assert h.read("app", "Cinder.exe") == b"MZ Cinder old" and not os.path.exists(h.paths.prev)
    assert updater.read_json(h.paths.record)["version"] == "0.14.0+abc"
    assert h.read("install.ps1") == b"# install.ps1 old"
    st = h.state()
    assert st["last"]["result"] == "rolled-back" and st["current"] == "0.14.0+abc"
    assert h.started == [(os.path.join(h.paths.app, "Cinder.exe"), ["--watch"])]   # the old watcher again
    w.asked.clear()
    assert h.tick(w, now=10 ** 10) is None                # the same release is not tried again
    assert "rolled back" in h.state()["error"] and h.started[-1][1] == ["--watch"]
    assert h.tick(Web(discord=["2.0.7", "2.0.8"]), now=2 * 10 ** 10, discord="2.0.8") == "exit"   # a new Discord build: offered again
    assert h.state()["state"] == "staged"


def test_apply_waits_when_discord_was_opened_meanwhile():
    h, w = _staged_home()
    runs = []
    busy = {42: os.path.join(h.paths.builds, "phoenix-2.0.7", "Discord.exe")}
    assert updater.apply_update(h.paths, "0.15.0", run=lambda c: runs.append(c) or 0, start=h.start, procs=busy) == 1
    assert runs == [] and h.read("app", "Cinder.exe") == b"MZ Cinder old"
    assert h.state()["state"] == "staged" and h.started == [(os.path.join(h.paths.app, "Cinder.exe"), ["--watch"])]


def test_a_download_older_than_a_cinder_installed_by_hand_meanwhile_does_not_go_in():
    for by_hand in ("0.15.0+xyz", "0.16.0+xyz"):
        h, _ = _staged_home()
        with open(os.path.join(h.paths.app, "version.txt"), "w") as f:
            f.write(by_hand)
        ran = []
        updater.apply_update(h.paths, "0.15.0", run=lambda c: ran.append(c) or 0, start=h.start, procs={}, restart=True)
        assert not ran and h.read("app", "version.txt").decode() == by_hand
        st = h.state()
        assert st["state"] == "idle" and st["current"] == by_hand and not st.get("wanted") and not st.get("attempts")
        assert not os.path.isdir(h.paths.stage("0.15.0"))
        assert [a for _, a in h.started] == [["--watch"], []]   # Discord was closed for it: it starts again


def test_apply_with_restart_starts_discord():
    h, w = _staged_home()
    updater.apply_update(h.paths, "0.15.0", run=lambda c: 0, start=h.start, procs={}, restart=True)
    assert h.started[-1] == (os.path.join(h.paths.app, "Cinder.exe"), [])


def test_apply_refuses_an_incomplete_stage():
    h, w = _staged_home()
    os.remove(os.path.join(h.paths.stage("0.15.0"), "staged.json"))
    assert updater.apply_update(h.paths, "0.15.0", run=lambda c: 0, start=h.start, procs={}) == 1
    assert h.read("app", "Cinder.exe") == b"MZ Cinder old"


def test_a_transient_patch_failure_is_tried_again_later_then_given_up():
    h, w = _staged_home()
    for i in range(updater.APPLY_TRIES):
        h.started.clear()
        assert h.tick(w, now=time.time() + (i + 1) * 10 ** 5) == "exit"   # hand-off (counts a try)
        rc = updater.apply_update(h.paths, "0.15.0", run=lambda cmd: 1, start=h.start, procs={}, discord_build="2.0.7")
        assert rc == 1 and h.read("app", "Cinder.exe") == b"MZ Cinder old"
        st = h.state()
        if i < updater.APPLY_TRIES - 1:
            assert st["state"] == "staged" and st["last"]["result"] == "retry" and os.path.isdir(h.paths.stage("0.15.0"))
            assert h.tick(w, now=time.time() + 60) is None                # not before RETRY_EVERY
    st = h.state()
    assert st["last"]["result"] == "rolled-back" and not os.path.exists(h.paths.stage("0.15.0"))


def test_a_newer_release_is_not_held_off_by_a_failed_one():
    """retry_after belongs to the release that failed: a fixed one published meanwhile goes in at
    the next round (live check F1: it waited out the old release's 30 minutes)."""
    h, w = _staged_home()
    now = time.time()
    assert h.tick(w, now=now) == "exit"
    assert updater.apply_update(h.paths, "0.15.0", run=lambda cmd: 1, start=h.start, procs={}, discord_build="2.0.7") == 1
    assert h.state()["retry_for"] == "0.15.0"
    assert h.tick(w, now=now + 60) is None                                     # 0.15.0 waits
    st = h.state()
    st["checked_at"] = now - updater.CHECK_EVERY                               # the regular check is due
    updater.save_state(h.paths, st)
    assert h.tick(Web("0.15.1"), now=now + 120) == "exit"                       # no request: 0.15.1 goes in
    assert h.state()["latest"] == "0.15.1" and h.state()["retry_for"] == "0.15.1"


def test_an_older_watcher_reads_the_retry_window():
    """main's tick before retry_for: `float(st.get("retry_after") or 0) > now`. A watcher of an older
    release (or one put back by a rollback) must still read what this one writes."""
    h, w = _staged_home()
    now = time.time()
    assert h.tick(w, now=now) == "exit"
    updater.apply_update(h.paths, "0.15.0", run=lambda cmd: 1, start=h.start, procs={}, discord_build="2.0.7")
    st = h.state()
    assert isinstance(st["retry_after"], (int, float)) and float(st.get("retry_after") or 0) > now


def test_discord_opened_during_the_patch_is_not_a_try():
    h, w = _staged_home()
    now, said, procs = 10 ** 10, [], {}
    app = os.path.join(h.paths.app, "Cinder.exe")

    def opened(cmd):
        procs[42] = os.path.join(h.paths.builds, "x", "Discord.exe")
        return updater.EXIT_IN_USE
    with mock.patch.object(updater, "_warn", lambda m, *a: said.append(m % a)):
        for n in range(updater.APPLY_TRIES + 2):
            procs.clear()
            assert h.tick(w, now=now + n) == "exit" and h.state()["attempts"]["count"] == 1    # it is closed: at once
            h.started.clear()
            assert updater.apply_update(h.paths, "0.15.0", run=opened, start=h.start, procs=procs, restart=True, discord_build="2.0.7") == 1
            st = h.state()
            assert st["state"] == "staged" and st["last"]["result"] == "retry" and st["attempts"]["count"] == 0
            assert not {"retry_after", "retry_for"} & set(st) and "when you close Discord" in st["error"]
            assert h.read("app", "Cinder.exe") == b"MZ Cinder old" and h.started == [(app, ["--watch"])]   # (Discord is open: not started again)
            assert h.tick(w, now=now + n, procs=procs) is None and h.state()["attempts"]["count"] == 0     # nothing while it is open
            assert len(said) == n + 1 and "Discord was opened" in said[-1]


def test_settings_that_cannot_be_read_put_the_update_back_and_do_not_count_as_a_try():
    h, _ = _staged_home()
    updater.write_json(h.paths.config, {"paused": "2.0.7"})
    before, runs = h.read("app", "Cinder.exe"), []
    with mock.patch.object(updater, "read_patiently", side_effect=updater.SettingsUnreadable(13, "held")):
        assert updater.apply_update(h.paths, "0.15.0", run=lambda c: runs.append(c) or 0, start=h.start, procs={}, discord_build="2.0.7") == 1
    st: dict = h.state()
    assert not runs and h.read("app", "Cinder.exe") == before and updater.read_json(h.paths.config) == {"paused": "2.0.7"}
    assert st["state"] == "staged" and st["last"]["result"] == "retry" and "a file it needs was in use" in st["error"] and updater.attempts(st, "0.15.0") == 0


def test_an_old_build_in_use_without_discord_waits_between_the_tries():
    """Closed again by the time it is back, or something else has it open: every 30 minutes, later every 6 hours, each time in the log, never given up."""
    h, w = _staged_home()
    now, said = 10 ** 10, []
    with mock.patch.object(updater, "_warn", lambda m, *a: said.append(m % a)):
        for n in range(1, updater.IN_USE_TRIES + 3):
            slow = n >= updater.IN_USE_TRIES
            every = updater.IN_USE_EVERY if slow else updater.RETRY_EVERY
            assert h.tick(w, now=now) == "exit"
            with mock.patch.object(updater.time, "time", lambda: now):
                assert updater.apply_update(h.paths, "0.15.0", run=lambda c: updater.EXIT_IN_USE, start=h.start, procs={}, discord_build="2.0.7") == 1
            st = h.state()
            assert st["state"] == "staged" and st["attempts"]["count"] == 0 and "try again later" in st["error"]
            assert updater.held_off(st, "0.15.0", now + every - 1) and h.tick(w, now=now + 60) is None
            assert len(said) == n + slow and "a file it needs was in use" in said[-1]
            assert sum("every 6 hours" in s for s in said) == slow
            now += every + 1


def test_a_cinder_that_is_about_to_end_is_no_open_discord():
    """Else nobody opens Discord after it."""
    h, w = _staged_home()
    app = os.path.join(h.paths.app, "Cinder.exe")
    for name, opens in ((app, True), (os.path.join(h.paths.builds, "x", "Discord.exe"), False)):
        procs = {}
        with mock.patch.object(updater, "_warn", lambda *a: None):
            assert updater.apply_update(h.paths, "0.15.0", run=lambda c: procs.update({42: name}) or updater.EXIT_IN_USE, start=h.start, procs=procs,
                                        restart=True, discord_build="2.0.7") == 1
        assert h.started == [(app, ["--watch"]), *([(app, [])] if opens else [])]
        h.started.clear()


def test_a_release_given_up_leaves_no_retry_window():
    h, w = _staged_home()
    assert updater.apply_update(h.paths, "0.15.0", run=lambda cmd: updater.EXIT_REPORTED, start=h.start, procs={},
                                discord_build="2.0.7") == 1
    st = h.state()
    assert st["last"]["result"] == "rolled-back" and not {"retry_after", "retry_for", "attempts"} & set(st)


def test_an_unscoped_retry_after_still_holds_off():
    st = {"retry_after": 2000.0}                                               # no retry_for: any release
    assert updater.held_off(st, "0.15.0", 1000) and updater.held_off(st, "0.15.1", 1000)
    assert not updater.held_off(st, "0.15.0", 3000)
    updater.hold_off(st, "0.15.0", 1000)
    assert updater.held_off(st, "0.15.0", 1000 + 60) and not updater.held_off(st, "0.15.1", 1000 + 60)
    assert not updater.held_off(st, "0.15.0", 1000 + updater.RETRY_EVERY + 1)


def test_a_patch_that_cannot_run_still_leaves_app_and_a_watcher():
    h, w = _staged_home()

    def boom(cmd):
        raise OSError("cannot start")
    assert updater.apply_update(h.paths, "0.15.0", run=boom, start=h.start, procs={}) == 1
    assert h.read("app", "Cinder.exe") == b"MZ Cinder old"
    assert h.started == [(os.path.join(h.paths.app, "Cinder.exe"), ["--watch"])]


def test_rollback_never_leaves_app_missing():
    h, w = _staged_home()
    real = updater._rename

    def flaky(src, dst, tries=20):
        if src == h.paths.prev:
            raise OSError("in use")
        return real(src, dst, 1)
    updater.swap_in(h.paths, "0.15.0")
    with mock.patch.object(updater, "_rename", flaky):
        assert updater.roll_back(h.paths) is False
    assert h.read("app", "Cinder.exe") == b"MZ Cinder new"            # the new one came back, not nothing


def test_a_rollback_that_could_not_finish_is_finished_later():
    h, w = _staged_home()
    real = updater._rename

    def flaky(src, dst, tries=20):
        if src == h.paths.prev:
            raise OSError("in use")
        return real(src, dst, 1)
    with mock.patch.object(updater, "_rename", flaky):
        updater.apply_update(h.paths, "0.15.0", run=lambda c: 1, start=h.start, procs={})
    assert h.state()["state"] == "rollback-pending" and os.path.isdir(h.paths.app)
    h.started.clear()
    assert h.tick(w) == "exit"                                        # the staged copy finishes it
    exe, args = h.started[0]
    assert exe == os.path.join(h.paths.stage("0.15.0"), "app", "Cinder.exe") and "--roll-back" in args
    h.started.clear()
    updater.apply_update(h.paths, "0.15.0", run=lambda c: 0, start=h.start, roll_back_only=True, procs={})
    assert h.read("app", "Cinder.exe") == b"MZ Cinder old" and h.state()["state"] == "staged"
    assert h.started == [(os.path.join(h.paths.app, "Cinder.exe"), ["--watch"])]


def test_an_applier_that_was_killed_is_rolled_back():
    h, w = _staged_home()
    updater.swap_in(h.paths, "0.15.0")
    st = h.state()
    st.update(state="applying", applying={"version": "0.15.0", "from": "0.14.0+abc", "swapped": True})
    updater.save_state(h.paths, st)                                    # and nobody holds update.lock
    assert h.tick(w) == "exit" and "--roll-back" in h.started[-1][1]
    updater.apply_update(h.paths, "0.15.0", run=lambda c: 0, start=h.start, roll_back_only=True, procs={})
    assert h.read("app", "Cinder.exe") == b"MZ Cinder old"


def test_lock_held_sees_another_holder():
    h = Home()
    assert not updater.lock_held(h.paths.lock)
    with updater.file_lock(h.paths.lock):
        import subprocess
        code = f"import sys; sys.path.insert(0, {os.path.dirname(updater.__file__)!r}); import updater; print(updater.lock_held({h.paths.lock!r}))"
        r = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60)
    assert r.stdout.strip() == "True", (r.stdout, r.stderr[-300:])
    assert not updater.lock_held(h.paths.lock)


def test_an_applier_that_dies_at_once_keeps_the_watcher():
    h, w = _staged_home()

    class Dead:
        def poll(self):
            return 1
    t = 10 ** 9
    for _ in range(updater.APPLY_TRIES):
        assert updater.tick(h.paths, h.cfg, h.record, "2.0.7", start=lambda e, a: Dead(), my_pid=1,
                            opener=w.open, procs={}, now=t, handoff_wait=0.01) is None
        t += updater.RETRY_EVERY + 1                                  # each try waits RETRY_EVERY
    assert updater.tick(h.paths, h.cfg, h.record, "2.0.7", start=lambda e, a: Dead(), my_pid=1,
                        opener=w.open, procs={}, now=t, handoff_wait=0.01) is None
    st = h.state()
    assert st["last"]["result"] == "not-installed" and "tries" in st["error"]   # never in: no "could not patch"


def test_restart_with_a_staged_release_does_not_wait_for_the_network():
    h = Home(mode="notify")
    w = Web()
    h.request("install", **SHOWN)
    busy = {42: os.path.join(h.paths.builds, "phoenix-2.0.7", "Discord.exe")}
    assert h.tick(w, procs=busy) is None and h.state()["state"] == "staged"

    class Down:
        asked = []

        def open(self, url, timeout=60):
            self.asked.append(url)
            raise OSError("network down")
    h.request("restart", **SHOWN)
    assert h.tick(Down()) == "exit" and Down.asked == []
    assert "--restart" in h.started[0][1]


def test_a_failed_check_keeps_a_downloaded_release_ready():
    h = Home()
    w = Web()
    busy = {42: os.path.join(h.paths.builds, "phoenix-2.0.7", "Discord.exe")}
    h.tick(w, procs=busy)
    h.request("check")

    class Down:
        def open(self, url, timeout=60):
            raise OSError("network down")
    assert h.tick(Down(), procs=busy) is None
    st = h.state()
    assert st["state"] == "staged" and "network down" in st["error"]


def test_notify_keeps_a_wanted_release_through_a_failed_check():
    h = Home(mode="notify")
    w = Web()
    busy = {42: os.path.join(h.paths.builds, "phoenix-2.0.7", "Discord.exe")}
    h.request("install", **SHOWN)
    h.tick(w, procs=busy)
    assert h.state()["state"] == "staged" and h.state()["wanted"]
    h.request("check")

    class Down:
        def open(self, url, timeout=60):
            raise OSError("network down")
    h.tick(Down(), procs=busy)
    assert h.state()["wanted"] and h.state()["state"] == "staged"
    assert h.tick(Down(), now=10 ** 10) == "exit"                     # Discord closed: it goes in


def test_notify_keeps_a_wanted_release_through_a_retry_window():
    h, w = _staged_home()
    st = h.state()
    st.update(mode="notify", wanted=True, wanted_for=dict(SHOWN))
    updater.save_state(h.paths, st)
    h.cfg["updates"] = "notify"
    updater.apply_update(h.paths, "0.15.0", run=lambda c: 1, start=h.start, procs={})
    assert h.state()["wanted"] and h.state()["last"]["result"] == "retry"
    h.request("check")
    assert h.tick(w, now=time.time() + 60) is None                    # inside the retry window
    assert h.state()["wanted"]
    assert h.tick(w, now=time.time() + updater.RETRY_EVERY + 60) == "exit"


APPROVAL = {"version": "0.15.0", "build": "0.15.0+def", "discord": "2.0.7"}


def _paused_home():
    h = Home(mode="notify")
    h.cfg["paused"] = "2.0.7"
    return h


def test_a_paused_build_asks_before_taking_a_release_that_supports_it():
    # While paused (stock Discord, no Updater page), the watcher asks first
    # (ask, a window in cinder.py) and installs only on a yes for what it showed.
    h = _paused_home()
    asked = []
    assert h.tick(Web(), ask=asked.append) is None
    assert asked == [APPROVAL]
    assert h.state()["state"] == "available" and not h.state().get("wanted")
    assert not os.path.isdir(h.paths.stage("0.15.0"))               # nothing downloaded either
    assert h.tick(Web(), ask=asked.append) is None
    assert len(asked) == 1                                            # once per release
    h.request("install", **APPROVAL)                                  # the user said yes
    assert h.tick(Web(), ask=asked.append) == "exit"
    assert len(asked) == 1


def test_a_paused_build_declined_or_without_a_question_installs_nothing():
    h = _paused_home()
    assert h.tick(Web()) is None                                      # no ask: nothing installs on its own
    asked = []
    for i in range(3):                                                # a no: never again for this release
        assert h.tick(Web(), now=time.time() + i * updater.CHECK_EVERY * 2, ask=asked.append) is None
    assert asked == [APPROVAL]
    assert not h.state().get("wanted") and not os.path.isdir(h.paths.stage("0.15.0"))


def test_a_paused_build_with_auto_updates_is_not_asked():
    h = Home(mode="auto")
    h.cfg["paused"] = "2.0.7"
    asked = []
    assert h.tick(Web(), ask=asked.append) == "exit"                 # "auto": the user's own choice
    assert asked == []


def test_a_paused_build_asks_also_when_updates_are_automatic_by_default():
    # Nobody chose "auto" there, so a pause ends only with the user's yes, as in notify mode.
    h, asked = Home(), []
    h.cfg["paused"] = "phoenix-2.0.7"
    regular = {42: r"C:\Users\x\AppData\Local\Discord\phoenix-2.0.7\Discord.exe"}
    for i in range(3):
        assert h.tick(Web(), procs=regular, now=time.time() + i * updater.CHECK_EVERY * 2, ask=asked.append) is None
    assert asked == [APPROVAL] and h.started == [] and not os.path.exists(h.paths.updates)
    h.request("install", **APPROVAL)
    assert h.tick(Web(), procs=regular, ask=asked.append) == "exit"
    assert "--restart" not in h.started[0][1]


def test_a_pause_that_comes_after_the_download_holds_it_too():
    h, w = _staged_home()
    h.cfg["paused"] = "2.0.7"
    asked = []
    assert h.tick(w, now=time.time() + 60, ask=asked.append) is None and h.started == [] and asked == [APPROVAL]
    assert updater.waiting(h.paths, h.cfg, h.state(), "2.0.7") is None
    assert not updater.before_start(h.paths, h.cfg, "2.0.7", start=h.start, my_pid=1, procs={}) and h.started == []
    # a yes for another Discord build isn't one, also for the applier, whatever mode the last check noted
    st = h.state()
    st.update(mode="notify", wanted=True, wanted_for=dict(APPROVAL, discord="2.0.6"))
    updater.save_state(h.paths, st)
    assert updater.apply_update(h.paths, "0.15.0", run=lambda c: 0, start=h.start, procs={}, discord_build="2.0.7") == 1
    assert h.read("app", "Cinder.exe") == b"MZ Cinder old"
    h.request("install", **APPROVAL)
    assert h.tick(w, now=time.time() + 60) == "exit" and h.state()["mode"] == "notify"


def test_a_paused_build_drops_a_legacy_unscoped_wish():
    # An older Cinder left wanted=true (no scope) with the release staged: paused in notify mode
    # that is not a yes for this release, so it is dropped and the user is asked.
    h, w = _staged_home()
    h.cfg.update(updates="notify", paused="2.0.7")
    st = h.state()
    st["wanted"] = True
    updater.save_state(h.paths, st)
    asked = []
    assert h.tick(w, ask=asked.append) is None
    assert asked == [APPROVAL] and not h.state().get("wanted")
    h.request("install")                                              # an unscoped request: not a yes either
    assert h.tick(w, ask=asked.append) is None and not h.state().get("wanted")
    h.request("install", **APPROVAL)
    assert h.tick(w, ask=asked.append) == "exit"


def test_a_paused_yes_does_not_carry_over_to_another_release():
    h = _paused_home()
    asked = []
    assert h.tick(Web(), ask=asked.append) is None
    h.request("install", **APPROVAL)                                  # yes to 0.15.0 ...
    new = Web("0.16.0")                                               # ... but the check finds 0.16.0
    assert h.tick(new, ask=asked.append) is None
    assert not h.state().get("wanted") and not os.path.isdir(h.paths.stage("0.16.0"))
    assert asked == [APPROVAL, {"version": "0.16.0", "build": "0.16.0+def", "discord": "2.0.7"}]
    h.request("install", version="0.16.0", build="0.16.0+other", discord="2.0.7")   # another build
    assert h.tick(new, ask=asked.append) is None and not h.state().get("wanted")
    h.request("install", version="0.16.0", build="0.16.0+def", discord="2.0.6")     # another Discord
    assert h.tick(new, ask=asked.append) is None and not h.state().get("wanted")
    h.request("install", version="0.16.0", build="0.16.0+def", discord="2.0.7")
    assert h.tick(new, ask=asked.append) == "exit"


def test_a_paused_yes_does_not_follow_discord_to_another_build():
    # The question was for Discord 2.0.7; Discord moved on to 2.0.8 before the yes came back, so
    # "paused" (2.0.7) no longer matches. The scoped yes is still checked, and it is not for 2.0.8.
    h = _paused_home()
    asked = []
    w = Web(discord=["2.0.7", "2.0.8"])
    assert h.tick(w, ask=asked.append) is None
    assert asked == [APPROVAL]
    h.request("install", **APPROVAL)
    assert h.tick(w, discord="2.0.8", ask=asked.append) is None
    assert not h.state().get("wanted") and not os.path.isdir(h.paths.stage("0.15.0"))
    assert h.started == []


def test_a_page_request_without_its_release_installs_nothing_in_notify_mode():
    h = Home(mode="notify")
    w = Web()
    h.request("install")                                              # (an older page: no release named)
    assert h.tick(w) is None and w.asked                              # only a check
    st = h.state()
    assert st["state"] == "available" and not st.get("wanted") and not os.path.exists(h.paths.updates), st
    h.request("install", **SHOWN)                                     # the Updater page's Update now
    assert h.tick(w) == "exit"
    # a wish left without its release (an older Cinder's) installs nothing either
    h, w = _staged_home()
    h.cfg["updates"] = "notify"
    st = h.state()
    st.update(wanted=True)
    st.pop("wanted_for", None)
    updater.save_state(h.paths, st)
    assert h.tick(w, now=time.time() + 60) is None and not h.started and not h.state().get("wanted")


def test_another_build_of_the_staged_version_is_staged_again_before_it_goes_in():
    # 0.15.0+def is staged; the manifest now has 0.15.0+new. The question names +new, and a yes
    # for it must install +new, not the old +def stage.
    h, _ = _staged_home()
    assert updater.staged(h.paths, "0.15.0")["build"] == "0.15.0+def"
    h.cfg.update(updates="notify", paused="2.0.7")
    st = h.state()
    st.pop("wanted", None)
    updater.save_state(h.paths, st)
    new = Web(build="0.15.0+new", zipdata=app_zip(b"newer build"))
    asked = []
    assert h.tick(new, ask=asked.append, now=time.time() + updater.CHECK_EVERY * 2) is None
    want = {"version": "0.15.0", "build": "0.15.0+new", "discord": "2.0.7"}
    assert asked == [want] and h.state()["state"] == "available"   # the +def stage is not this release
    assert updater.staged(h.paths, "0.15.0", "0.15.0+new") is None
    h.request("install", **want)
    assert h.tick(new, ask=asked.append) == "exit"
    assert updater.staged(h.paths, "0.15.0")["build"] == "0.15.0+new"
    assert h.read("updates", "0.15.0", "app", "Cinder.exe") == b"MZ Cinder newer build"


def test_the_hand_off_refuses_a_stage_of_another_build():
    # update.json says 0.15.0+new is staged, but the stage on disk is +def (no check due): the
    # watcher does not start it.
    h, w = _staged_home()
    st = h.state()
    st.update(latest_build="0.15.0+new")
    updater.save_state(h.paths, st)
    assert h.tick(w, now=time.time() + 60) is None                   # no check due: nothing restaged yet
    assert h.started == [] and updater.staged(h.paths, "0.15.0")["build"] == "0.15.0+def"


def test_a_paused_yes_survives_a_retry_of_the_same_release():
    h = _paused_home()
    asked = []
    busy = {42: os.path.join(h.paths.builds, "x", "Discord.exe")}
    assert h.tick(Web(), ask=asked.append) is None
    h.request("install", **APPROVAL)
    assert h.tick(Web(), procs=busy, ask=asked.append) is None      # staged, waits for Discord to close
    assert h.state()["state"] == "staged" and h.state()["wanted_for"] == APPROVAL
    with open(h.paths.script, "w") as f:
        f.write("# install.ps1 old")
    updater.apply_update(h.paths, "0.15.0", run=lambda c: 1, start=h.start, procs={}, discord_build="2.0.7")
    assert h.state()["last"]["result"] == "retry" and h.state()["wanted_for"] == APPROVAL
    assert h.tick(Web(), now=time.time() + updater.RETRY_EVERY + 60, ask=asked.append) == "exit"
    assert asked == [APPROVAL]


def test_a_failing_rollback_hand_off_backs_off():
    h, w = _staged_home()
    st = h.state()
    st.update(state="rollback-pending", applying={"version": "0.15.0", "swapped": True})
    updater.save_state(h.paths, st)
    assert h.tick(w, now=1000) == "exit"
    assert h.tick(w, now=1010) is None                                # not again at once
    assert h.tick(w, now=1100) == "exit"
    assert h.tick(w, now=1200) == "exit"
    assert h.tick(w, now=1300) is None                                # then only every RETRY_EVERY


def test_a_stale_restart_flag_is_dropped():
    h = Home(version="0.15.0+def")
    st = h.state()
    st.update(restart=True, wanted=True)
    updater.save_state(h.paths, st)
    h.tick(Web(), now=10 ** 9)                                         # nothing newer
    assert "restart" not in h.state() and "wanted" not in h.state()


def test_a_paused_build_is_unpaused_by_a_release_that_supports_it():
    h, w = _staged_home()
    updater.write_json(h.paths.config, {"paused": "phoenix-2.0.7", "source": "x"})
    updater.apply_update(h.paths, "0.15.0", run=lambda c: 0, start=h.start, procs={})
    assert updater.read_json(h.paths.config) == {"source": "x", "allowed": {"2.0.7": "list"}}


def test_updates_are_automatic_unless_told_otherwise():
    def mode(cfg):
        return updater.mode_now(cfg, "2.0.7")
    assert mode({}) == "auto" and mode({"paused": "2.0.6"}) == "auto" and mode({"paused": "phoenix-2.0.7"}) == "notify"
    for chosen in updater.MODES:
        assert mode({"updates": chosen}) == chosen == mode({"updates": chosen, "paused": "2.0.7"}) == updater.mode_of({"updates": chosen})
    # what nobody knows is never more automatic than notify, and neither are settings that are damaged
    for odd in ("bogus", "", "AUTO", None, True, 1, ["auto"], {"mode": "auto"}):
        assert mode({"updates": odd}) == "notify"
    assert mode(updater.Damaged()) == "notify"
    assert updater.mode_of({}) == "notify" and updater.mode_of({}, "auto") == "auto"      # (Linux: patcher/linux_update.py mode_now)


def test_a_downloaded_release_waits_when_the_mode_changes():
    for cfg in ({"updates": "notify"}, {"updates": "off"}, {"updates": "bogus"}, None):
        h, w = _staged_home()
        h.cfg = {"update_base": BASE, **cfg} if cfg else updater.Damaged(update_base=BASE)
        assert h.tick(w, now=time.time() + 60) is None and h.started == []
        assert updater.waiting(h.paths, h.cfg, h.state(), "2.0.7") is None


def test_an_automatic_update_leaves_regular_discord_alone():
    # Discord is open without Cinder: it isn't closed, and none is opened after the install.
    h, w = _staged_home()
    regular = {42: r"C:\Users\x\AppData\Local\Discord\phoenix-2.0.7\Discord.exe"}
    assert h.tick(w, procs=regular, now=time.time() + 60) == "exit"
    assert len(h.started) == 1 and "--restart" not in h.started[0][1]
    h.started.clear()
    assert updater.apply_update(h.paths, "0.15.0", run=lambda c: 0, start=h.start, procs=regular, discord_build="2.0.7") == 0
    assert h.started == [(os.path.join(h.paths.app, "Cinder.exe"), ["--watch"])]


def test_an_automatic_update_waits_after_a_failed_try_and_ends_after_three():
    h, w = _staged_home()
    now = time.time()
    st = h.state()
    updater.hold_off(st, "0.15.0", now)
    updater.save_state(h.paths, st)
    assert h.tick(w, now=now + 60) is None and h.started == []
    st = h.state()
    st["attempts"] = {"version": "0.15.0", "count": updater.APPLY_TRIES}
    updater.save_state(h.paths, st)
    later = now + updater.RETRY_EVERY + 60
    assert h.tick(w, now=later) is None and h.started == [] and h.state()["last"]["result"] == "not-installed"
    assert h.tick(w, now=later + updater.CHECK_EVERY + 60) is None and h.started == []       # not offered again


def test_an_automatic_update_needs_a_good_signature_and_a_discord_that_works():
    h, w = Home(), Web()
    with mock.patch.object(updater, "verify_manifest", side_effect=ValueError("made with another key")):
        assert updater.tick(h.paths, h.cfg, h.record, "2.0.7", start=h.start, my_pid=1, opener=w.open, procs={}) is None
    assert h.state()["state"] == "failed" and h.started == [] and not os.path.exists(h.paths.updates)
    h, w = Home(), Web(discord=["2.0.7"], unlisted="try")
    w.manifest["discord"]["windows-x86_64"]["builds"]["2.0.7"] = {"status": "bad"}
    assert h.tick(w) is None and h.state()["state"] == "available" and h.started == [] and not os.path.exists(h.paths.updates)


def test_a_redirect_chain_keeps_the_url_that_names_the_manifest():
    chain = [BASE + "/manifest.json", TAG + "/manifest.json",
             "https://release-assets.githubusercontent.com/github-production-release-asset/1234/abcd?sp=r&sig=x"]
    assert updater.named_url(chain) == TAG + "/manifest.json"
    assert updater.files_base(updater.named_url(chain)) == TAG
    h = updater._HttpsOnly(chain[0])
    import urllib.error, urllib.request
    req = urllib.request.Request(chain[0])
    for u in chain[1:]:
        h.redirect_request(req, None, 302, "Found", {}, u)
    assert h.chain == chain
    try:
        h.redirect_request(req, None, 302, "Found", {}, "http://evil.test/manifest.json")
        assert False
    except urllib.error.URLError:
        pass


def test_a_download_longer_than_the_manifest_says_stops():
    h = Home()
    data = b"x" * (3 << 20)

    def opener(url, timeout=60):
        return io.BytesIO(data), url
    try:
        updater.download("https://x.test/f", os.path.join(h.dir, "f"), 1 << 20, sha(data), opener)
        assert False
    except ValueError as e:
        assert "more than" in str(e)
    assert not os.path.exists(os.path.join(h.dir, "f.part"))


def test_stale_stages_are_cleaned_at_watcher_start():
    h, w = _staged_home()
    os.makedirs(h.paths.stage("0.9.0"))
    updater.clean_stages(h.paths)
    assert os.listdir(h.paths.updates) == ["0.15.0"]


def test_killed_check_resumes_only_the_approved_stage_on_the_next_tick():
    h, w = _paused_home(), Web()
    busy = {42: os.path.join(h.paths.builds, "phoenix-2.0.7", "Discord.exe")}
    h.request("check")
    assert h.tick(w, procs=busy, now=900) is None
    h.request("install", **APPROVAL)
    assert h.tick(w, procs=busy, now=1000) is None
    assert h.state()["state"] == "staged"
    h.request("check")
    with mock.patch.object(w, "open", side_effect=KeyboardInterrupt), contextlib.suppress(KeyboardInterrupt):
        h.tick(w, procs=busy, now=1100)
    interrupted = h.state()
    assert interrupted["state"] == "checking" and interrupted["checked_at"] == 1100
    updater.clean_stages(h.paths)
    assert updater.staged_latest(h.paths, interrupted)
    for changed in ({"version": "0.14.9"}, {"build": "0.15.0+other"}, {"discord": "2.0.8"}):
        updater.save_state(h.paths, dict(interrupted, wanted_for={**APPROVAL, **changed}))
        assert h.tick(w, now=1101) is None and not h.started
    updater.save_state(h.paths, interrupted)
    w.asked.clear()
    assert h.tick(w, now=1101) == "exit"
    assert not w.asked and len(h.started) == 1
    exe, args = h.started[0]
    assert exe == os.path.join(h.paths.stage("0.15.0"), "app", "Cinder.exe")
    assert args[:2] == ["--apply-update", "0.15.0"] and args[args.index("--discord-build") + 1] == "2.0.7"


def test_open_partial_directory_explains_how_to_retry():
    h, w = Home(), Web()
    work = os.path.join(h.paths.updates, ".new-0.15.0")
    makedirs = os.makedirs

    def locked(path, *args, **kwargs):
        if path == work:
            error = FileExistsError(17, "[WinError 183] Cannot create a file when that file already exists", path)
            setattr(error, "winerror", 183)  # Simulate the Windows-only attribute on every platform.
            raise error
        return makedirs(path, *args, **kwargs)

    h.request("check")
    with mock.patch.object(os, "makedirs", locked):
        assert h.tick(w, now=1000) is None
    st = h.state()
    assert st["state"] == "failed" and not h.started and not updater.staged_latest(h.paths, st)
    message = st["error"].lower()
    assert "winerror" not in message and ".new-" not in message and h.dir.lower() not in message
    assert any(words in message for words in ("try again", "retry", "trying again"))
    assert h.tick(w, now=1000 + updater.RETRY_EVERY) == "exit"


# ---------------------------------------------------------------- re-review (B1, M2-M5, L)

def _pending(h):
    """A failed install whose rollback could not finish: the new release in app\\, app.prev kept."""
    real = updater._rename

    def flaky(src, dst, tries=20):
        if src == h.paths.prev:
            raise OSError("in use")
        return real(src, dst, 1)
    with mock.patch.object(updater, "_rename", flaky):
        updater.apply_update(h.paths, "0.15.0", run=lambda c: 1, start=h.start, procs={})
    assert h.state()["state"] == "rollback-pending"


def test_a_pending_rollback_is_not_dropped_by_a_check():
    h, w = _staged_home()
    _pending(h)
    st = h.state()
    st.update(rollback_after=10 ** 10)                                # backing off
    updater.save_state(h.paths, st)
    h.request("check")
    assert h.tick(w, now=10 ** 9) is None
    assert h.state()["state"] == "rollback-pending" and os.path.isdir(h.paths.prev)
    assert not os.path.exists(h.paths.request)                      # no busy wake-ups meanwhile
    assert updater.check(h.paths, h.cfg, h.record, "2.0.7", w.open)[0]["state"] == "rollback-pending"


def test_no_install_over_a_pending_rollback():
    h, w = _staged_home()
    _pending(h)
    runs = []
    assert updater.apply_update(h.paths, "0.15.0", run=lambda c: runs.append(c) or 0, start=h.start, procs={}) == 1
    assert runs == [] and h.read("app.prev", "Cinder.exe") == b"MZ Cinder old"   # the way back kept


def test_a_killed_applier_is_not_dropped_by_a_check():
    h, w = _staged_home()
    st = h.state()
    st.update(state="applying", applying={"version": "0.15.0", "swapped": True}, rollback_after=10 ** 10)
    updater.save_state(h.paths, st)
    h.request("check")
    h.tick(w, now=10 ** 9)
    assert h.state()["state"] == "applying"


def test_the_patch_runs_unpaused_and_a_rollback_pauses_again():
    h, w = _staged_home()
    updater.write_json(h.paths.config, {"paused": "phoenix-2.0.7", "source": "x"})
    seen = []
    updater.apply_update(h.paths, "0.15.0", run=lambda c: seen.append(updater.read_json(h.paths.config)) or 1,
                         start=h.start, procs={})
    assert seen == [{"source": "x", "allowed": {"2.0.7": "list"}}]     # --build-only patches, not "paused"
    assert updater.read_json(h.paths.config) == {"paused": "phoenix-2.0.7", "source": "x"}


def test_repause_leaves_missing_damaged_or_edited_config_alone():
    from pathlib import Path
    with tempfile.TemporaryDirectory() as home:
        paths = updater.Paths(home)
        config = Path(home) / "launcher.json"
        updater.repause(paths, "2.0.7")
        assert not config.exists()
        for data in (b"", b'{"source": "x",', b"[]", b"null", b"\xff", b'{"paused":"2.0.8"}'):
            config.write_bytes(data)
            updater.repause(paths, "2.0.7")
            assert config.read_bytes() == data
        config.write_text('{"source":"changed"}', encoding="utf-8-sig")
        updater.repause(paths, "2.0.7")
        assert updater.read_json(paths.config) == {"source": "changed", "paused": "2.0.7"}


def test_without_a_recovery_record_nothing_is_swapped():
    """update.json cannot be written (all saves, only the first, only the second), or does not read back."""
    for which in ("all", "first", "second", "not read back"):
        h, _ = _staged_home()
        before = h.state()
        real, applying, builds, swaps = updater.write_json, [], [], []

        def write(path, value):
            if path == h.paths.state and "applying" in value:
                applying.append(value["applying"]["swapped"])
                if which == "all" or (which == "first" and not value["applying"]["swapped"]) or \
                        (which == "second" and value["applying"]["swapped"]):
                    raise OSError(28, "No space left on device")
                if which == "not read back":
                    return None
            elif path == h.paths.state and which == "all":
                raise OSError(28, "No space left on device")
            return real(path, value)
        swap = updater.swap_in
        with mock.patch.object(updater, "write_json", write), \
                mock.patch.object(updater, "swap_in", lambda *a, **k: swaps.append(1) or swap(*a, **k)):
            rc = updater.apply_update(h.paths, "0.15.0", run=lambda c: builds.append(c) or 0, start=h.start, procs={})
        assert rc == 1 and builds == [] and applying, which
        assert h.read("app", "Cinder.exe") == b"MZ Cinder old", which
        assert h.started == [(os.path.join(h.paths.app, "Cinder.exe"), ["--watch"])], which
        if which == "second":
            assert swaps == [1] and h.state()["state"] == "staged"
        else:
            assert swaps == [] and not os.path.exists(h.paths.prev) and h.state() == before, which


def test_a_try_that_cannot_be_counted_is_not_started():
    h, w = _staged_home()
    with mock.patch.object(updater, "save_state", lambda paths, st: False):
        assert h.tick(w, now=h.state()["checked_at"] + 1) is None
    assert h.started == []


def test_a_config_with_a_byte_order_mark_is_unpaused_too():
    h, _ = _staged_home()
    with open(h.paths.config, "w", encoding="utf-8-sig") as f:
        f.write('{"paused": "2.0.7", "source": "x"}')
    seen = []
    updater.apply_update(h.paths, "0.15.0", run=lambda c: seen.append(updater.read_json(h.paths.config)) or 0,
                         start=h.start, procs={})
    assert seen == [{"source": "x", "allowed": {"2.0.7": "list"}}]


def test_interrupted_unpause_has_a_recovery_record():
    h, _ = _staged_home()
    cfg = {"paused": "phoenix-2.0.7", "source": "x"}
    write = updater.write_json
    write(h.paths.config, cfg)

    def cut(path, value):
        write(path, value)
        if path == h.paths.config:
            raise SystemExit("interrupted immediately after config write")

    with mock.patch.object(updater, "write_json", cut):
        try:
            updater.apply_update(h.paths, "0.15.0", run=lambda c: 0, start=h.start, procs={})
        except SystemExit:
            pass
    assert updater.read_json(h.paths.config) == {"source": "x", "allowed": {"2.0.7": "list"}}
    assert h.state()["applying"]["paused"] == cfg["paused"]
    updater.apply_update(h.paths, "0.15.0", run=lambda c: 0, start=h.start, procs={}, roll_back_only=True)
    assert updater.read_json(h.paths.config) == cfg


def test_failed_pause_record_stops_before_build():
    h, _ = _staged_home()
    cfg = {"paused": "phoenix-2.0.7"}
    updater.write_json(h.paths.config, cfg)
    save = updater.save_state   # (record_saved goes through it)
    builds = []

    def fail_record(paths, st):
        if st.get("applying", {}).get("paused"):
            return False
        return save(paths, st)

    with mock.patch.object(updater, "save_state", fail_record):
        updater.apply_update(h.paths, "0.15.0", run=lambda c: builds.append(c), start=h.start, procs={})
    assert not builds and updater.read_json(h.paths.config) == cfg
    assert h.read("app", "Cinder.exe") == b"MZ Cinder old"


def test_a_killed_applier_pauses_again():
    h, w = _staged_home()
    updater.write_json(h.paths.config, {"paused": "phoenix-2.0.7"})

    def killed(cmd):
        raise SystemExit("killed")                                    # the applier dies during the patch
    try:
        updater.apply_update(h.paths, "0.15.0", run=killed, start=h.start, procs={})
    except SystemExit:
        pass
    assert h.state()["state"] == "applying" and "paused" not in updater.read_json(h.paths.config)
    updater.apply_update(h.paths, "0.15.0", run=lambda c: 0, start=h.start, procs={}, roll_back_only=True)
    assert updater.read_json(h.paths.config) == {"paused": "phoenix-2.0.7"}
    assert h.read("app", "Cinder.exe") == b"MZ Cinder old"


def test_an_install_deferred_for_discord_waits_no_retry_window():
    h, w = _staged_home()
    st = h.state()
    st.update(attempts={"version": "0.15.0", "count": 1}, retry_after=10 ** 10)
    updater.save_state(h.paths, st)
    discord = {7: os.path.join(h.paths.builds, "phoenix-2.0.7", "Discord.exe")}
    assert updater.apply_update(h.paths, "0.15.0", run=lambda c: 0, start=h.start, procs=discord) == 1
    assert "retry_after" not in h.state() and h.state()["attempts"]["count"] == 0


def test_a_dirty_build_id_is_a_version():
    assert updater.parse_version("0.3.1+1a2b3c4-dirty") == (0, 3, 1)


def test_off_mode_drops_a_restart_and_answers_only_check():
    h, w = _staged_home()
    st = h.state()
    st.update(restart=True, wanted=True)
    updater.save_state(h.paths, st)
    h.cfg["updates"] = "off"
    h.request("restart")
    assert h.tick(w, now=10 ** 9) is None and h.started == []
    assert "restart" not in h.state() and "wanted" not in h.state()


def test_a_restart_without_a_stage_is_dropped():
    h, w = _staged_home()
    st = h.state()
    st.update(restart=True)
    updater.save_state(h.paths, st)
    shutil.rmtree(h.paths.stage("0.15.0"))
    h.tick(w, procs={42: os.path.join(h.paths.builds, "x", "Discord.exe")}, now=10 ** 9)
    assert "restart" not in h.state()


def test_a_rollback_done_but_not_recorded_is_recorded():
    """Killed after the old release was back in app\\ and before update.json said so: no app.prev,
    so roll_back cannot run again; app\\ holding applying.from means it is done."""
    h, w = _staged_home()
    applying = {"version": "0.15.0", "from": "0.14.0+abc", "swapped": True}
    st = h.state()
    st.update(state="applying", applying=dict(applying))
    updater.save_state(h.paths, st)
    assert not os.path.exists(h.paths.prev)
    updater.apply_update(h.paths, "0.15.0", run=lambda c: 0, start=h.start, procs={}, roll_back_only=True)
    st = h.state()
    assert st["state"] == "staged" and "applying" not in st and st["last"]["result"] == "retry"
    st.update(state="applying", applying=dict(applying))             # the same, found by the watcher
    st.pop("retry_after")
    updater.save_state(h.paths, st)
    h.started.clear()
    h.tick(w, now=10 ** 9)
    assert h.state()["state"] != "applying" and not any("--roll-back" in a for e, a in h.started)


def test_a_swap_not_yet_recorded_is_rolled_back():
    h, w = _staged_home()
    st = h.state()
    st.update(state="applying", applying={"version": "0.15.0", "from": "0.14.0+abc", "swapped": False})
    updater.save_state(h.paths, st)
    updater.swap_in(h.paths, "0.15.0")                               # killed before "swapped" was saved
    updater.apply_update(h.paths, "0.15.0", run=lambda c: 0, start=h.start, procs={}, roll_back_only=True)
    assert h.read("app", "Cinder.exe") == b"MZ Cinder old" and h.state()["state"] == "staged"


def test_a_pending_rollback_without_its_stage_stays_pending():
    h, w = _staged_home()
    _pending(h)
    shutil.rmtree(h.paths.stage("0.15.0"))
    h.started.clear()
    asked = len(w.asked)
    h.tick(w, now=10 ** 9)
    st = h.state()
    assert st["state"] == "rollback-pending" and "installer" in st["error"] and os.path.isdir(h.paths.prev)
    assert h.started == [] and len(w.asked) == asked                 # no hand-off, no check


def test_an_applying_install_without_its_stage_becomes_rollback_pending():
    h, w = _staged_home()
    updater.swap_in(h.paths, "0.15.0")                               # killed mid-patch
    st = h.state()
    st.update(state="applying", applying={"version": "0.15.0", "from": "0.14.0+abc", "swapped": True})
    updater.save_state(h.paths, st)
    shutil.rmtree(h.paths.stage("0.15.0"))
    h.tick(w, now=10 ** 9)
    st = h.state()
    assert st["state"] == "rollback-pending" and "installer" in st["error"] and os.path.isdir(h.paths.prev)


def test_a_restart_whose_copy_dies_starts_discord_and_waits():
    h, w = _staged_home()

    class Dead:
        def poll(self):
            return 1
    started = []
    st = h.state()
    st["restart"] = True
    updater.save_state(h.paths, st)
    tick = lambda now: updater.tick(h.paths, h.cfg, h.record, "2.0.7", start=lambda e, a: started.append((e, a)) or Dead(),
                                    my_pid=1, opener=w.open, procs={}, now=now, handoff_wait=0.01)
    tick(10 ** 9)
    assert started[-1] == (os.path.join(h.paths.app, "Cinder.exe"), []) and "restart" not in h.state()
    n = len(started)
    for t in (5, 10, 15, 20):
        tick(10 ** 9 + t)
    assert len(started) == n and h.state()["state"] == "staged"      # not retried, not given up, in seconds


def test_no_applier_turns_a_pending_rollback_into_failed():
    h, w = _staged_home()
    _pending(h)
    updater.apply_update(h.paths, "0.16.0", run=lambda c: 0, start=h.start, procs={})
    assert h.state()["state"] == "rollback-pending"


def test_odd_versions_are_refused():
    for bad in ("0.15.0+..", "0.15.0-.", "0.15.0+a.", " 0.15.0x"):
        assert updater.parse_version(bad) is None, bad
    assert updater.parse_version("0.15.0+a.b-dirty") == (0, 15, 0)
    h = Home()
    w = Web(version=" 0.15.0")
    h.tick(w, now=10 ** 9)
    assert h.state()["state"] == "failed" and "version" in h.state()["error"]


def test_a_version_that_is_a_path_is_refused():
    h = Home()
    for bad in ("0.15.0+/../../..", "../x", "0.15.0+a\\..\\..", "", None, "0.15"):
        assert updater.parse_version(bad) is None
        try:
            h.paths.stage(bad)
            assert False, bad
        except ValueError:
            pass
    assert updater.parse_version("0.15.0+abc.1") == (0, 15, 0)
    assert updater.staged(h.paths, "0.15.0+/../../..") is None


def test_confirm_holds_the_state_lock_and_only_confirms_its_own_install():
    h, w = _staged_home()
    updater.apply_update(h.paths, "0.15.0", run=lambda c: 0, start=h.start, procs={})
    inside, reads = [], []
    real_lock, real_load = updater.file_lock, updater.load_state

    @contextlib.contextmanager
    def spy(path, timeout=10):
        with real_lock(path, timeout):
            inside.append(path)
            try:
                yield
            finally:
                inside.remove(path)

    def load(paths):
        reads.append(h.paths.state + ".lock" in inside)
        return real_load(paths)
    with mock.patch.object(updater, "file_lock", spy), mock.patch.object(updater, "load_state", load):
        assert updater.confirmed(h.paths)
    assert reads and all(reads)                                       # read and written under one lock


def test_a_stale_confirm_does_not_delete_the_way_back():
    h, w = _staged_home()
    _pending(h)
    st = h.state()
    st["confirm"] = True                                             # left by an older install
    updater.save_state(h.paths, st)
    assert not updater.confirmed(h.paths) and os.path.isdir(h.paths.prev)


def test_a_failed_hand_off_waits_and_a_given_up_restart_starts_discord():
    h, w = _staged_home()

    class Dead:
        def poll(self):
            return 1
    started = []
    st = h.state()
    st["restart"] = True
    updater.save_state(h.paths, st)
    tick = lambda now: updater.tick(h.paths, h.cfg, h.record, "2.0.7", start=lambda e, a: started.append((e, a)) or Dead(),
                                    my_pid=1, opener=w.open, procs={}, now=now, handoff_wait=0.01)
    tick(10 ** 9)
    assert "restart" not in h.state()                                 # dropped; Discord started again
    assert tick(10 ** 9 + 60) is None and len(started) == 2           # not again within RETRY_EVERY
    for i in range(1, updater.APPLY_TRIES + 1):
        st = h.state()
        st["restart"] = True
        updater.save_state(h.paths, st)
        tick(10 ** 9 + i * (updater.RETRY_EVERY + 1))
    assert started[-1] == (os.path.join(h.paths.app, "Cinder.exe"), [])   # Discord started again


def test_a_failed_recover_still_starts_a_watcher():
    h, w = _staged_home()

    calls = []

    def boom(paths, clicks):
        calls.append(1)
        if len(calls) > 1:                                            # the final recover, app\\ gone
            raise OSError("locked")

    def gone(cmd):
        shutil.rmtree(h.paths.app)
        raise OSError("no")
    with mock.patch.object(updater, "recover", boom), mock.patch.object(updater, "roll_back", lambda p, clicks: False):
        updater.apply_update(h.paths, "0.15.0", run=gone, start=h.start, procs={})
    assert h.started[-1][1] == ["--watch"] and os.path.isdir(h.paths.app)


def test_an_interrupted_swap_is_recovered():
    h = Home()
    os.rename(h.paths.app, h.paths.prev)
    assert updater.recover(h.paths) and h.read("app", "Cinder.exe") == b"MZ Cinder old"
    assert not updater.recover(h.paths)


# ---------------------------------------------------------------- a yes from the page is for the release it showed

class Racing(Web):
    """A Web whose manifest read runs a step first (the user clicks while the check is under way)."""

    def __init__(self, during, **kw):
        super().__init__(**kw)
        self.during = during

    def open(self, url, timeout=60):
        if url == BASE + "/manifest.json" and self.during:
            self.during, during = None, self.during
            during()
        return super().open(url, timeout)


BUSY = {42: "C:/x/phoenix-2.0.7/Discord.exe"}   # (a Discord with Cinder open: nothing installs now)


def test_an_install_clicked_during_a_check_is_for_the_offer_on_screen():
    for request in ({}, SHOWN):   # an older page (no release named), and the page now
        h = Home(mode="notify")
        h.tick(Web(), procs=BUSY)   # 0.15.0+def offered, on the Updater page
        assert h.state()["state"] == "available"
        # the watcher's check reads the manifest (0.15.0 published again as +new) as the user clicks
        h.tick(Racing(lambda: h.request("install", **request), build="0.15.0+new"), procs=BUSY,
               now=time.time() + updater.CHECK_EVERY + 1)
        assert h.tick(Web(build="0.15.0+new"), now=time.time() + updater.CHECK_EVERY + 2) is None, request
        st = h.state()
        assert not st.get("wanted") and st["state"] == "available" and st["latest_build"] == "0.15.0+new", (request, st)
        assert not h.started and not os.path.exists(h.paths.updates)
        # the page shows +new now; Update now for it installs it
        h.request("install", version="0.15.0", build="0.15.0+new")
        assert h.tick(Web(build="0.15.0+new", zipdata=app_zip(b"newer build")), now=time.time() + updater.CHECK_EVERY + 3) == "exit"
        assert updater.staged(h.paths, "0.15.0")["build"] == "0.15.0+new"


def _wanted_but_not_downloaded():
    """notify: 0.15.0+def asked for on the page, its download broken (failed, tried again later)."""
    h = Home(mode="notify")
    w = Web()
    w.files["cindercore-windows-x86_64.dll"] = b"X" * len(w.files["cindercore-windows-x86_64.dll"])
    h.request("install", **SHOWN)
    assert h.tick(w) is None and h.state()["state"] == "failed" and h.state()["wanted"]
    return h


def test_a_yes_does_not_carry_over_to_a_later_release():
    h = _wanted_but_not_downloaded()
    later = Web(version="0.16.0")
    assert h.tick(later, now=time.time() + updater.RETRY_EVERY + 60) is None
    st = h.state()
    assert st["latest"] == "0.16.0" and st["state"] == "available" and not st.get("wanted"), st
    assert not h.started and updater.staged(h.paths, "0.16.0") is None


def test_a_yes_is_not_for_a_republished_build():
    h = _wanted_but_not_downloaded()
    again = Web(build="0.15.0+new", zipdata=app_zip(b"newer build"))
    assert h.tick(again, now=time.time() + updater.RETRY_EVERY + 60) is None
    st = h.state()
    assert st["latest_build"] == "0.15.0+new" and st["state"] == "available" and not st.get("wanted"), st
    assert not h.started and updater.staged(h.paths, "0.15.0") is None


def test_a_yes_before_the_first_check_is_kept_for_it():
    # the page's (no check yet: update.json names nothing)
    h = Home(mode="notify")
    h.request("install", **SHOWN)
    assert h.tick(Web()) == "exit"
    # ask()'s yes while paused, update.json gone meanwhile (a reinstall): kept for the check too
    h = _paused_home()
    h.request("install", **APPROVAL)
    assert h.tick(Web()) == "exit"
    # and for another build than that check finds: nothing
    h = Home(mode="notify")
    h.request("install", version="0.15.0", build="0.15.0+other")
    assert h.tick(Web()) is None and not h.started and not h.state().get("wanted")

# ---------------------------------------------------------------- update-request.json, taken once

def _taking(h):
    d = os.path.dirname(h.paths.request)
    return sorted(n for n in os.listdir(d) if n.endswith(getattr(updater, "TAKING", ".taking")))


def test_an_empty_queue_takes_nothing():
    h = Home(mode="notify")
    assert updater.take_request(h.paths) is None and updater.take_request(h.paths, full=True) == (None, {})
    assert not os.path.exists(h.paths.request) and _taking(h) == []


def test_an_install_written_while_an_earlier_check_is_read_is_kept():
    h = Home(mode="notify")
    h.request("check")
    read, clicked = updater.read_json, []

    def click_meanwhile(path):   # the Updater page's Update now, between the read and the removal
        body = read(path)
        if os.path.basename(path).startswith("update-request.json") and not clicked:
            clicked.append(path)
            h.request("install", **SHOWN)
        return body
    updater.read_json = click_meanwhile
    try:
        assert updater.take_request(h.paths) == "check"
    finally:
        updater.read_json = read
    assert updater.take_request(h.paths, full=True) == ("install", {"action": "install", **SHOWN})
    assert not os.path.exists(h.paths.request) and _taking(h) == []


def test_a_request_left_taken_by_a_round_that_died_is_cleaned_up():
    h = Home(mode="notify")
    old = f"{h.paths.request}.{int(time.time()) - 600 - 5}.dead.taking"
    new = f"{h.paths.request}.{int(time.time())}.reading.taking"   # another round's, now
    for p in (old, new):
        updater.write_json(p, {})
    assert updater.take_request(h.paths) is None
    assert not os.path.exists(old) and os.path.exists(new)

if __name__ == "__main__":
    fails = 0
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print(f"PASS {name}")
            except Exception as e:   # noqa: BLE001
                import traceback
                fails += 1
                print(f"FAIL {name}: {e!r}")
                traceback.print_exc()
    print(f"{'FAILED' if fails else 'ok'}: {fails} failed")
    sys.exit(1 if fails else 0)
