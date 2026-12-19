"""Cinder's own updates (launcher/updater.py): check, stage, apply, roll back.

Only temp folders and a fake web: nothing is downloaded, started or written to the registry
(set_display_version is replaced). Run with
`python -m pytest launcher/tests` or `python launcher/tests/test_updater.py`.
"""
import hashlib, io, json, os, sys, tempfile, zipfile
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import updater  # noqa: E402

updater.set_display_version = lambda build: None   # never the real Apps & Features entry

BASE = "https://example.test/releases/latest/download"
TAG = "https://example.test/releases/download/v0.15.0"


def sha(b):
    return hashlib.sha256(b).hexdigest()


def app_zip(marker=b"new", extra=None):
    z = io.BytesIO()
    with zipfile.ZipFile(z, "w") as zf:
        zf.writestr("Cinder.exe", b"MZ Cinder " + marker)
        zf.writestr("_internal/base_library.zip", b"lib " + marker)
        for n, d in (extra or {}).items():
            zf.writestr(n, d)
    return z.getvalue()


class Web:
    """A release behind BASE that redirects to TAG, like GitHub's latest/download."""

    def __init__(self, version="0.15.0", discord=None, unlisted="pause", zipdata=None, **extra):
        self.files = {"cinder-windows-x86_64.zip": zipdata or app_zip(),
                      "vpcore-windows-x86_64.dll": b"MZ vpcore " + version.encode(),
                      "install.ps1": b"# install.ps1 " + version.encode()}
        roles = {"cinder-windows-x86_64.zip": ("windows", "x86_64", "app"),
                 "vpcore-windows-x86_64.dll": ("windows", "x86_64", "runtime"),
                 "install.ps1": ("any", "any", "script")}
        self.manifest = {
            "schema": 1, "name": "cinder", "version": version, "build": version + "+def",
            "files": [{"name": n, "os": roles[n][0], "arch": roles[n][1], "role": roles[n][2], "size": len(d),
                       "sha256": sha(d), "url": n} for n, d in self.files.items()],
            "discord": {"windows-x86_64": {"unlisted": unlisted, "builds": {b: {"status": "ok"} for b in (discord or ["2.0.7"])}}},
            "notes": "Fixes the crash at start.", "notes_url": "https://example.test/releases/tag/v0.15.0",
        }
        self.manifest.update(extra)
        self.asked = []

    def open(self, url, timeout=60):
        self.asked.append(url)
        if url == BASE + "/manifest.json":
            return io.BytesIO(json.dumps(self.manifest).encode()), TAG + "/manifest.json"
        if url.startswith(TAG + "/") and url[len(TAG) + 1:] in self.files:
            return io.BytesIO(self.files[url[len(TAG) + 1:]]), url
        raise OSError(f"404 {url}")


class Home:
    def __init__(self, version="0.14.0+abc", mode="auto", record=True):
        self.dir = tempfile.mkdtemp()
        self.paths = updater.Paths(self.dir)
        os.makedirs(self.paths.app)
        with open(os.path.join(self.paths.app, "Cinder.exe"), "wb") as f:
            f.write(b"MZ Cinder old")
        with open(os.path.join(self.paths.app, "version.txt"), "w") as f:
            f.write(version)
        self.cfg = {"updates": mode, "update_base": BASE}
        self.record = {"version": version, "mode": "Replace"} if record else {}
        if record:
            updater.write_json(self.paths.record, self.record)
        self.started = []

    def start(self, exe, args=()):
        self.started.append((exe, list(args)))

    def tick(self, web, procs=None, now=None, discord="2.0.7"):
        return updater.tick(self.paths, self.cfg, self.record, discord, start=self.start, my_pid=1,
                            opener=web.open, procs=procs or {}, now=now)

    def state(self):
        return updater.load_state(self.paths)

    def request(self, action):
        updater.write_json(self.paths.request, {"action": action})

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


# ---------------------------------------------------------------- check

def test_placeholder_base_is_never_asked():
    h = Home()
    h.cfg.pop("update_base")
    w = Web()
    assert h.tick(w) is None and w.asked == []
    assert "placeholder" in h.state()["error"]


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


def test_without_install_json_it_only_tells():
    h = Home(record=False)
    assert h.tick(Web()) is None
    assert "installer" in h.state()["error"] and h.started == []


def test_min_updater_too_new_only_tells():
    h = Home()
    assert h.tick(Web(min_updater="0.14.5")) is None
    assert "install.ps1 -Update" in h.state()["error"]


# ---------------------------------------------------------------- stage and hand over to the applier

def test_auto_stages_and_starts_the_applier_once_discord_is_closed():
    h = Home()
    w = Web()
    busy = {42: os.path.join(h.paths.builds, "phoenix-2.0.7", "Discord.exe")}
    assert h.tick(w, procs=busy) is None                 # Discord with Cinder is open
    st = h.state()
    assert st["state"] == "staged" and st["notes"] == "Fixes the crash at start."
    stage = h.paths.stage("0.15.0")
    assert h.read("updates", "0.15.0", "app", "vpcore.dll") == w.files["vpcore-windows-x86_64.dll"]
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


def test_notify_mode_waits_for_the_user():
    h = Home(mode="notify")
    w = Web()
    assert h.tick(w) is None
    assert h.state()["state"] == "available" and not os.path.exists(h.paths.updates)
    h.request("install")
    busy = {42: os.path.join(h.paths.builds, "phoenix-2.0.7", "Discord.exe")}
    assert h.tick(w, procs=busy) is None and h.state()["state"] == "staged"
    assert h.tick(w) == "exit"                           # later, once Discord is closed


def test_restart_request_starts_discord_after_the_update():
    h = Home(mode="notify")
    w = Web()
    h.request("restart")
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
    good = w.files["vpcore-windows-x86_64.dll"]
    w.files["vpcore-windows-x86_64.dll"] = b"X" * len(good)          # same size, other bytes
    assert h.tick(w) is None
    st = h.state()
    assert st["state"] == "failed" and "SHA-256" in st["error"]
    assert updater.staged(h.paths, "0.15.0") is None
    left = [f for _, _, fs in os.walk(h.paths.updates) for f in fs if f.endswith(".part") or f.startswith("vpcore")]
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
    rc = updater.apply_update(h.paths, "0.15.0", run=lambda cmd: 1, start=h.start, procs={})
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


def test_apply_waits_when_discord_was_opened_meanwhile():
    h, w = _staged_home()
    runs = []
    busy = {42: os.path.join(h.paths.builds, "phoenix-2.0.7", "Discord.exe")}
    assert updater.apply_update(h.paths, "0.15.0", run=lambda c: runs.append(c) or 0, start=h.start, procs=busy) == 1
    assert runs == [] and h.read("app", "Cinder.exe") == b"MZ Cinder old"
    assert h.state()["state"] == "staged" and h.started == [(os.path.join(h.paths.app, "Cinder.exe"), ["--watch"])]


def test_apply_with_restart_starts_discord():
    h, w = _staged_home()
    updater.apply_update(h.paths, "0.15.0", run=lambda c: 0, start=h.start, procs={}, restart=True)
    assert h.started[-1] == (os.path.join(h.paths.app, "Cinder.exe"), [])


def test_apply_refuses_an_incomplete_stage():
    h, w = _staged_home()
    os.remove(os.path.join(h.paths.stage("0.15.0"), "staged.json"))
    assert updater.apply_update(h.paths, "0.15.0", run=lambda c: 0, start=h.start, procs={}) == 1
    assert h.read("app", "Cinder.exe") == b"MZ Cinder old"


def test_an_interrupted_swap_is_recovered():
    h = Home()
    os.rename(h.paths.app, h.paths.prev)
    assert updater.recover(h.paths) and h.read("app", "Cinder.exe") == b"MZ Cinder old"
    assert not updater.recover(h.paths)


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
