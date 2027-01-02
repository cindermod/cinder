"""Cinder's own updates on Linux (patcher/linux_update.py): check, stage, apply, roll back.

Only temp folders and a fake web: nothing is downloaded, no notification is shown, the new
release's `linux.py --install` is a stand-in that puts its app in place (or fails), and no process
list is read. On Linux the launcher script's two calls are run too, with a stand-in linux.py.
Run with `python -m pytest patcher/tests` or `python patcher/tests/test_linux_update.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import base64, contextlib, hashlib, io, json, os, re, shutil, signal, subprocess, sys, tarfile, tempfile, threading, time, types, unittest
from typing import Any
from unittest import mock

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REPO = os.path.dirname(PATCHER)
sys.path.insert(0, PATCHER)
import linux  # noqa: E402
import linux_maps  # noqa: E402
import linux_update as LU  # noqa: E402
import mapapply  # noqa: E402
U = LU.U
sys.path.insert(0, os.path.join(REPO, "install"))
import sign_release  # noqa: E402

SEED = bytes(range(32))   # a made-up release key: every release here is really signed and checked
TEST_KEY = "ssh-ed25519 " + base64.b64encode(
    U._ssh_string(b"ssh-ed25519") + U._ssh_string(sign_release.ed25519.public_key(SEED))).decode()
_key = mock.patch.object(U, "RELEASE_KEY", TEST_KEY)
setUpModule, tearDownModule = _key.start, _key.stop   # only while these tests run: the launcher's tests share the module
BASE = "https://example.test/dl"
OLD, NEW = "0.14.0+abc", "0.15.0+def"
DISCORD = "2.0.101989"


def sha(b):
    return hashlib.sha256(b).hexdigest()


def bundle_tar(version=NEW, extra=(), drop=()):
    z = io.BytesIO()
    with tarfile.open(fileobj=z, mode="w:gz") as t:
        for name, data in [("VERSION", (version + "\n").encode()), ("libcinder.so", b"\x7fELF new"),
                           ("cinder-scan", b"\x7fELF scan"), ("patcher/linux.py", b"# new linux.py"),
                           ("patcher/updater.py", b"# new updater.py")] + list(extra):
            if name in drop:
                continue
            info = tarfile.TarInfo(name)
            info.size = len(data)
            t.addfile(info, io.BytesIO(data))
    return z.getvalue()


class Web:
    seed = SEED

    def __init__(self, version="0.15.0", build=NEW, builds=(DISCORD,), unlisted="try", tar=None, **extra):
        self.files = {"cinder-linux-x86_64.tar.gz": tar or bundle_tar(build), "install.sh": b"#!/bin/sh\n# install.sh " + version.encode()}
        roles = {"cinder-linux-x86_64.tar.gz": ("linux", "x86_64", "bundle"), "install.sh": ("any", "any", "script")}
        self.manifest = {
            "schema": 1, "name": "cinder", "version": version, "build": build, "systems": ["linux"],
            "files": [{"name": n, "os": roles[n][0], "arch": roles[n][1], "role": roles[n][2], "size": len(d),
                       "sha256": sha(d), "url": f"{version}/{n}" if roles[n][2] != "script" else n} for n, d in self.files.items()],
            "discord": {"linux-x86_64": {"unlisted": unlisted, "builds": {b: {"status": "ok"} for b in builds}}},
            "notes": "Fixes the crash at start.",
        }
        self.manifest.update(extra)
        self.asked = []

    def open(self, url, timeout=60):
        if url == BASE + "/manifest.json.sig" and self.seed:
            return io.BytesIO(sign_release.signature(self.seed, json.dumps(self.manifest).encode(), b"cinder-release-json")), url
        self.asked.append(url)
        if url == BASE + "/manifest.json":
            return io.BytesIO(json.dumps(self.manifest).encode()), url
        rel = url[len(BASE) + 1:]
        for f in self.manifest["files"]:
            if f["url"] == rel:
                return io.BytesIO(self.files[f["name"]]), url
        raise OSError(f"404 {url}")


def write(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(data if isinstance(data, bytes) else data.encode())
    return path


class Home:
    """A release install of OLD (the one-line installer's), its files in a temp folder."""

    def __init__(self, mode: "str | None" = "notify", source=None, desktop_id="none"):
        self.t = tempfile.mkdtemp()
        self.root = os.path.join(self.t, "data")
        self.paths = U.Paths(self.root)
        self.app = os.path.join(self.root, "app")
        write(os.path.join(self.app, "VERSION"), OLD + "\n")
        write(os.path.join(self.app, "libcinder.so"), b"\x7fELF old")
        write(os.path.join(self.app, "patcher", "linux.py"), "# old linux.py")
        phoenix = write(os.path.join(self.t, "phoenix", "discord"), b"\x7fELF phoenix")
        self.conf = {"phoenix": phoenix, "python": sys.executable, "cli": os.path.join(self.app, "patcher", "linux.py"),
                     "runtime": os.path.join(self.app, "libcinder.so"), "version": OLD,
                     "launcher": os.path.join(self.t, "bin", "cinder")}
        if desktop_id is not None:
            self.conf["desktop_id"] = desktop_id
        if source:
            self.conf["source"] = source
        linux.save_conf(self.root, self.conf)
        linux.write_launcher(self.conf, self.root)
        write(os.path.join(self.root, "install.sh"), "#!/bin/sh\n# install.sh old\n")
        write(os.path.join(self.root, "install.conf"),
              f"version={OLD}\nmode=replace\nbase_url={BASE}\ndiscord_build={DISCORD}\nchannel=stable\n")
        if mode is not None:   # (None: the user chose nothing, and the installer writes no launcher.json)
            U.write_json(self.paths.config, {"updates": mode})
        self.told, self.runs, self.wrote = [], [], []   # (wrote: take_back)
        self.install_rc = 0

    def lx(self, running=False):
        """linux with what touches the system replaced."""
        ns = {k: getattr(linux, k) for k in dir(linux) if not k.startswith("__")}
        ns.update(discord_running=lambda p: running, notify=lambda *a: self.told.append(a))
        return types.SimpleNamespace(**ns)

    def tick(self, web, now=None):
        return LU.tick(self.root, self.lx(), opener=web.open, now=now, tell=lambda *a: self.told.append(a))

    def install(self, cmd, env):
        """The new release's `linux.py --install`, as far as the updater can see it: app/ from the bundle."""
        self.runs.append((cmd, env))
        assert env["CINDER_SELF_UPDATE"] == "1" and env["CINDER_DATA_DIR"] == self.root and "LD_PRELOAD" not in env
        bundle = os.path.dirname(os.path.dirname(cmd[1]))
        assert cmd[2] == "--install" and cmd[cmd.index("--runtime") + 1] == os.path.join(bundle, "libcinder.so")
        assert cmd[cmd.index("--phoenix") + 1] == self.conf["phoenix"]
        # linux.json's desktop id goes on; without one, --install keeps its own (the default entry)
        assert (cmd[cmd.index("--desktop-id") + 1] if "--desktop-id" in cmd else None) == self.conf.get("desktop_id")
        assert not os.path.exists(self.app)   # the old app is aside as app.prev
        shutil.copytree(bundle, self.app)
        conf = linux.load_conf(self.root)
        conf["version"] = open(os.path.join(self.app, "VERSION")).read().strip()
        linux.save_conf(self.root, conf)
        with open(self.conf["launcher"], "w") as f:
            f.write("#!/bin/sh\n# the new release's launcher\n")
        return self.install_rc

    def apply(self, running=False, now=None):
        return LU.apply_staged(self.root, self.lx(running), run=self.install, now=now, tell=lambda *a: self.told.append(a))

    def state(self):
        return U.load_state(self.paths)

    def read(self, *parts):
        with open(os.path.join(self.root, *parts)) as f:
            return f.read()


# ---------------------------------------------------------------- pieces

def test_assets_need_the_bundle_and_install_sh():
    w = Web()
    assert set(LU.assets(w.manifest)) == {"bundle", "script"}
    for drop in ("bundle", "script"):
        m = dict(w.manifest, files=[f for f in w.manifest["files"] if f["role"] != drop])
        with contextlib.suppress(ValueError):
            LU.assets(m)
            raise AssertionError(f"accepted a release without its {drop}")
    m = json.loads(json.dumps(w.manifest))
    m["files"][0]["name"] = "../x.tar.gz"
    with contextlib.suppress(ValueError):
        LU.assets(m)
        raise AssertionError("accepted a file name with a path")


def test_only_a_release_install_is_updated():
    h = Home(source="/src/cinder")
    w = Web()
    assert h.tick(w) == 0 and not w.asked
    assert " --update updates it" in h.state()["error"]
    assert h.apply() == 0 and not h.runs


def test_the_texts_name_a_command_that_works():
    which, env = shutil.which, {k: os.environ.get(k) for k in ("HOME", "USERPROFILE")}
    try:
        h = Home("notify")
        launcher = h.conf["launcher"]
        # the user's home folder: somewhere else, and one the launcher is in (~/bin/cinder)
        for home in (os.path.join(h.t, "elsewhere"), h.t):
            os.environ.update(HOME=home, USERPROFILE=home)
            path = "~/bin/cinder" if home == h.t and os.name == "posix" else linux.shlex.quote(launcher)
            for found, want in ((None, path), ("/other/cinder", path), (launcher, "cinder")):
                shutil.which = lambda name, found=found: found
                n = Home("notify")
                n.conf["launcher"] = launcher
                linux.save_conf(n.root, n.conf)
                n.tick(Web())
                assert f"`{want} --update-now`" in n.told[0][1] and f"`{want} --updates auto`" in n.told[0][1], n.told
        shutil.which = lambda name: None
        assert linux.cinder_command() == "~/.local/bin/cinder"
    finally:
        shutil.which = which
        for k, v in env.items():
            os.environ.pop(k, None) if v is None else os.environ.update({k: v})


# ---------------------------------------------------------------- check and stage

def test_notify_mode_says_a_new_release_once_and_downloads_nothing():
    h = Home("notify")
    w = Web()
    h.tick(w, now=1000)
    st = h.state()
    assert st["state"] == "available" and st["latest"] == "0.15.0" and st["current"] == OLD and st["notes"]
    assert len(h.told) == 1 and "0.15.0" in h.told[0][0] and "--update-now" in h.told[0][1]
    assert w.asked == [BASE + "/manifest.json"] and not os.path.isdir(h.paths.updates)
    h.tick(w, now=1000 + LU.CHECK_EVERY)
    assert len(h.told) == 1   # once per release


def test_linux_has_an_address_of_its_own():
    """Cinders of before that saved the one that is for Windows and macOS now, or none. They are asked at the new one."""
    for saved, asked in ((U.DEFAULT_BASE, linux.RELEASES), (U.DEFAULT_BASE + "/", linux.RELEASES), ("", linux.RELEASES),
                         (U.PLACEHOLDER_BASES[0], linux.RELEASES), (linux.RELEASES, linux.RELEASES), (BASE, BASE)):
        h = Home("notify")
        LU.set_install_conf(h.root, base_url=saved)
        web = Web()
        h.tick(web, now=1000)
        assert web.asked == [asked + "/manifest.json"], saved
    assert linux.RELEASES != U.DEFAULT_BASE
    h = Home("notify")
    U.write_json(h.paths.config, {"updates": "notify", "update_base": BASE})       # the user's own choice counts first
    LU.set_install_conf(h.root, base_url=U.DEFAULT_BASE)
    web = Web()
    h.tick(web, now=1000)
    assert web.asked == [BASE + "/manifest.json"]


def test_a_release_for_another_system_is_refused():
    """Signed with the same key, and with files that would fit. (Windows releases up to 1.0.1 name no system.)"""
    for systems in (["windows"], ["macos", "windows"], [], None):
        h = Home("auto")
        web = Web(systems=systems)
        h.tick(web, now=1000)
        st = U.load_state(h.paths)
        assert st["state"] == "failed" and st["error"] == f"the release at {BASE} is for another system", (systems, st)
        assert web.asked == [BASE + "/manifest.json"] and not h.runs and not st.get("latest"), (systems, web.asked)
    h = Home("auto")
    web = Web()
    h.tick(web, now=1000)
    assert len(web.asked) > 1 and not U.load_state(h.paths).get("error")       # (this one says linux)


def test_only_identical_linux_payloads_can_skip_the_offer():
    import make_manifest

    web = Web()
    bundle = web.manifest["files"][0]
    with tempfile.TemporaryDirectory() as folder:
        bundle.update(make_manifest.linux_content(write(os.path.join(folder, LU.BUNDLE), web.files[LU.BUNDLE])))
    assert bundle.get("content_sha256")
    for changed in ("", "app/libcinder.so", "app/cinder-scan", "app/patcher/linux.py", "app/patcher/extra.py",
                    "app/cinder-modules.txt", "install.sh", "current minimum", "managed minimum",
                    "older minimum", "old manifest"):
        h = Home("notify")
        write(os.path.join(h.root, "install.sh"), web.files["install.sh"])
        write(os.path.join(h.app, "libcinder.so"), b"\x7fELF new")
        scanner = write(os.path.join(h.app, "cinder-scan"), b"\x7fELF scan")
        os.chmod(scanner, 0o755)
        write(os.path.join(h.app, "patcher", "linux.py"), "# new linux.py")
        write(os.path.join(h.app, "patcher", "updater.py"), "# new updater.py")
        write(os.path.join(h.app, "cinder-modules.txt"), "linux.py\nupdater.py\n")
        builds = web.manifest["discord"]["linux-x86_64"]["builds"] = {DISCORD: {"status": "ok"}}
        if changed == "current minimum":
            write(os.path.join(h.root, "paused"), DISCORD)
            builds[DISCORD]["cinder"] = "0.15.0"
        elif changed in ("managed minimum", "older minimum"):
            LU.set_install_conf(h.root, phoenix_owned="/opt/cinder-phoenix")
            builds["2.0.101990" if changed == "managed minimum" else "2.0.101988"] = {"status": "ok", "cinder": "0.15.0"}
        elif changed == "old manifest":
            bundle.pop("content_sha256")
        elif changed:
            write(os.path.join(h.root, changed), "changed")
        h.tick(web, now=1000)
        state = U.load_state(h.paths)
        assert state["state"] == ("idle" if changed in ("", "older minimum") else "available"), (changed, state)
        assert state["current"] == OLD and not state.get("error")


def test_a_check_waits_its_interval():
    h = Home("notify")
    w = Web()
    h.tick(w, now=1000)
    h.tick(w, now=1000 + 60)
    assert len(w.asked) == 1
    h.tick(w, now=1000 + LU.CHECK_EVERY)
    assert len(w.asked) == 2


def test_auto_mode_stages_the_bundle():
    h = Home("auto")
    w = Web()
    h.tick(w, now=1000)
    st = h.state()
    assert st["state"] == "staged" and not h.told, st
    d = h.paths.stage("0.15.0")
    assert open(os.path.join(d, "bundle", "VERSION")).read().strip() == NEW
    assert open(os.path.join(d, "install.sh"), "rb").read() == w.files["install.sh"]
    assert U.read_json(os.path.join(d, "staged.json"))["discord_builds"] == [DISCORD]
    assert not os.path.exists(os.path.join(d, "files", "cinder-linux-x86_64.tar.gz"))   # unpacked, gone


# Settings that say nothing: cut short, not JSON, not an object, a mode nobody knows.
DAMAGED = ("", '{"updates": "au', "auto", "[]", "null", '{"updates": null}', '{"updates": "sometimes"}', '{"updates": ["auto"]}', "\0" * 20, "[" * 100000)


def test_without_a_choice_a_new_release_goes_in_by_itself():
    for text in (None, "{}", json.dumps({"update_base": BASE})):
        h = Home(None)
        assert not os.path.exists(h.paths.config)
        if text:
            write(h.paths.config, text)
        h.tick(Web(), now=1000)
        st = h.state()
        assert (st["state"], st["mode"]) == ("staged", "auto") and not st.get("wanted") and not h.told, text      # quietly,
        assert h.read("app", "VERSION").strip() == OLD and not h.runs                                             # and nothing changes yet
        assert h.apply(running=True, now=1500) == 0 and not h.runs and h.state()["state"] == "staged"             # nor while Discord runs
        order = []
        install, h.install = h.install, lambda cmd, env: (order.append(len(h.told)), install(cmd, env))[1]
        assert h.apply(now=2000) == LU.EXIT_RELAUNCH and h.read("app", "VERSION").strip() == NEW
        # what this start does is said before it does it, and what came of it afterwards
        assert order == [1] and h.told[0][0] == "Cinder is updating to 0.15.0" and "Discord opens when that is done" in h.told[0][1]
        assert len(h.told) == 2 and "0.15.0" in h.told[1][0], h.told


def test_a_choice_is_kept():
    for choice in ("notify", "off"):
        h = Home(None)
        with contextlib.redirect_stderr(io.StringIO()):
            assert LU.set_mode(h.root, choice) == 0
        w = Web()
        h.tick(w, now=1000)
        assert not os.path.isdir(h.paths.updates) and h.apply(now=2000) == 0 and not h.runs, choice
        assert (bool(h.told), bool(w.asked)) == ((True, True) if choice == "notify" else (False, False))
        # also when it is made after the download
        h = staged_home(None)
        with contextlib.redirect_stderr(io.StringIO()):
            LU.set_mode(h.root, choice)
        assert h.apply(now=2000) == 0 and not h.runs and h.read("app", "VERSION").strip() == OLD, choice


def test_damaged_settings_ask():
    """Such a file may have been an "off": it is never taken for "nothing chosen"."""
    def unreadable(h):
        write(h.paths.config, "{}")
        os.chmod(h.paths.config, 0)
        return hasattr(os, "geteuid") and os.geteuid() != 0      # (Windows and root read it all the same)

    def nowhere(h):
        os.symlink(os.path.join(h.t, "gone", "launcher.json"), h.paths.config)
        return True
    for how in (*DAMAGED, unreadable, nowhere):
        h = Home(None)
        if not isinstance(how, str):
            if not how(h):
                continue
        else:
            write(h.paths.config, how)
        h.tick(Web(), now=1000)
        name = how[:30] if isinstance(how, str) else how.__name__
        st = h.state()
        assert (st["state"], st["mode"]) == ("available", "notify") and not os.path.isdir(h.paths.updates) and len(h.told) == 1, name
    h = staged_home(None)
    write(h.paths.config, '{"upd')
    assert h.apply(now=2000) == 0 and not h.runs


def test_install_sh_reads_the_same_choice():
    if sys.platform == "win32":
        raise unittest.SkipTest("install.sh runs on Linux and macOS")
    with open(os.path.join(REPO, "install", "install.sh"), encoding="utf-8") as f:
        text = f.read()
    theirs = text[text.index("\nupdates_mode() {"):]
    theirs = theirs[:theirs.index("\n}\n") + 3]
    for text in (None, "{}", '{"updates": "auto"}', '{"updates": "notify"}', '{\n "updates" :\n "off"}', '\ufeff{"updates": "off"}',
                 '{"x": {"updates": "off"}}', '{"updates": 1}', *DAMAGED):
        h = Home(None)
        if text is not None:
            write(h.paths.config, text)
        r = subprocess.run(["sh", "-c", theirs + "updates_mode", "sh"], env={**os.environ, "state_dir": h.root}, stdout=subprocess.PIPE, text=True)
        assert r.stdout == LU.mode_now(LU.config(h.paths)) + "\n", (text and text[:30], r.stdout)


def test_a_paused_discord_gets_the_release_that_fixes_it():
    """Without a choice, also while Cinder is paused. Only a release that says this Discord works ends the pause."""
    def web(**build):
        w = Web(builds=(), unlisted=build.pop("unlisted", "pause"))
        if build:
            w.manifest["discord"]["linux-x86_64"]["builds"][DISCORD] = build
        return w
    for w, goes_in, lifted in ((web(status="ok"), True, True), (web(status="partial"), True, True), (web(unlisted="try"), True, True),
                               (web(status="bad"), False, False), (web(status="bad", unlisted="try"), False, False), (web(), False, False)):
        h = Home(None)
        write(os.path.join(h.root, "paused"), f"{DISCORD}\n1 2 3\n")
        h.tick(w, now=1000)
        assert os.path.exists(os.path.join(h.root, "paused"))                    # (a download alone changes nothing)
        assert (h.apply(now=2000) == LU.EXIT_RELAUNCH) == goes_in and os.path.exists(os.path.join(h.root, "paused")) != lifted, w.manifest
    # a release that was downloaded for the Discord before this one, and calls this one bad: it may go in, the pause stays
    h = Home(None)
    LU.set_install_conf(h.root, discord_build="2.0.5")
    h.tick(web(status="bad", unlisted="try"), now=1000)
    assert h.state()["state"] == "staged"
    LU.set_install_conf(h.root, discord_build=DISCORD)
    write(os.path.join(h.root, "paused"), f"{DISCORD}\n1 2 3\n")
    h.apply(now=2000)
    assert os.path.exists(os.path.join(h.root, "paused"))
    LU._unpause(h.root, {"version": "0.15.0", "discord_builds": [DISCORD], "discord_bad": [DISCORD], "unlisted": "try"})     # (both: bad counts)
    assert os.path.exists(os.path.join(h.root, "paused"))


def test_no_network():
    h = Home(None)

    def none(url, timeout=60):
        raise OSError(101, "Network is unreachable")
    LU.tick(h.root, h.lx(), opener=none, now=1000, tell=lambda *a: h.told.append(a))
    assert h.state()["error"] and not h.told and h.apply(now=1100) == 0 and not h.runs and h.read("app", "VERSION").strip() == OLD
    h.tick(Web(), now=1000 + LU.CHECK_EVERY)
    LU.tick(h.root, h.lx(), opener=none, now=1000 + 3 * LU.CHECK_EVERY, tell=lambda *a: h.told.append(a))
    # what is downloaded needs none
    assert h.apply(now=1000 + 4 * LU.CHECK_EVERY) == LU.EXIT_RELAUNCH and h.read("app", "VERSION").strip() == NEW


def test_an_install_request_stages_in_notify_mode():
    h = Home("notify")
    U.write_json(h.paths.request, {"action": "install"})   # names no release: a check, no yes
    h.tick(Web(), now=1000)
    st = h.state()
    assert st["state"] == "available" and not st.get("wanted") and not os.path.exists(h.paths.request), st
    U.write_json(h.paths.request, {"action": "install", "version": "0.15.0", "build": NEW})   # the offer shown
    h.tick(Web(), now=1001)
    st = h.state()
    assert st["state"] == "staged" and st["wanted"] is True and not os.path.exists(h.paths.request)


def test_off_checks_only_when_asked():
    h = Home("off")
    w = Web()
    h.tick(w, now=1000)
    assert not w.asked and h.state().get("mode") == "off"
    U.write_json(h.paths.request, {"action": "check"})
    h.tick(w, now=1001)
    assert w.asked and h.state()["state"] == "available"
    U.write_json(h.paths.request, {"action": "install"})
    h.tick(w, now=1002)
    assert h.state()["state"] == "available" and not h.state().get("wanted")


def test_never_an_older_or_the_same_release():
    for version, build in (("0.14.0", OLD), ("0.13.9", "0.13.9+x")):
        h = Home("auto")
        h.tick(Web(version=version, build=build), now=1000)
        assert h.state()["state"] == "idle" and not os.path.isdir(h.paths.updates)


def test_a_release_that_does_not_list_this_discord_waits():
    h = Home("auto")
    h.tick(Web(builds=("2.0.999999",), unlisted="pause"), now=1000)
    st = h.state()
    assert st["state"] == "available" and DISCORD in st["error"] and not os.path.isdir(h.paths.updates)


def test_a_bad_download_is_not_staged():
    h = Home("auto")
    w = Web()
    w.files["cinder-linux-x86_64.tar.gz"] = w.files["cinder-linux-x86_64.tar.gz"][:-1] + b"X"   # same size, other bytes
    h.tick(w, now=1000)
    st = h.state()
    assert st["state"] == "failed" and "SHA-256" in st["error"] and LU.staged(h.paths, "0.15.0") is None


def test_a_bundle_with_a_path_outside_or_a_link_is_refused():
    for tar in (bundle_tar(extra=[("../escape", b"x")]), ):
        h = Home("auto")
        h.tick(Web(tar=tar), now=1000)
        assert h.state()["state"] == "failed" and "outside" in h.state()["error"], h.state()
        assert not os.path.exists(os.path.join(h.paths.updates, "escape"))
    z = io.BytesIO()
    with tarfile.open(fileobj=z, mode="w:gz") as t:
        info = tarfile.TarInfo("libcinder.so")
        info.type, info.linkname = tarfile.SYMTYPE, "/etc/passwd"
        t.addfile(info)
    h = Home("auto")
    h.tick(Web(tar=z.getvalue()), now=1000)
    assert h.state()["state"] == "failed" and "not a plain file" in h.state()["error"], h.state()


def test_a_bundle_without_the_scanner_is_refused():
    h = Home("auto")
    h.tick(Web(tar=bundle_tar(drop=("cinder-scan",))), now=1000)
    assert h.state()["state"] == "failed" and "cinder-scan" in h.state()["error"]


# ---------------------------------------------------------------- apply and roll back

def staged_home(mode: "str | None" = "auto", **kw):
    h = Home(mode, **kw)
    h.tick(Web(), now=1000)
    assert h.state()["state"] == "staged"
    return h


def test_apply_installs_the_new_release_and_keeps_the_old_one():
    h = staged_home()
    old_launcher = open(h.conf["launcher"]).read()
    assert h.apply(now=2000) == LU.EXIT_RELAUNCH and len(h.runs) == 1
    assert h.read("app", "VERSION").strip() == NEW and h.read("app.prev", "VERSION").strip() == OLD
    assert f"version={NEW}" in h.read("install.conf").splitlines() and "base_url=" + BASE in h.read("install.conf")
    assert "# install.sh 0.15.0" in h.read("install.sh")
    st = h.state()
    assert st["state"] == "idle" and st["current"] == NEW and st["last"]["result"] == "ok" and "applying" not in st
    assert not os.path.exists(h.paths.stage("0.15.0")) and not os.path.exists(os.path.join(h.root, "linux.json.prev"))
    assert open(h.conf["launcher"]).read() != old_launcher   # the new release's own
    assert h.told and "0.15.0" in h.told[-1][0]
    assert h.apply(now=2001) == 0 and len(h.runs) == 1   # nothing staged any more


def test_the_default_menu_entry_is_kept():
    h = staged_home(desktop_id=None)   # (linux.json without "desktop_id": the default entry)
    assert h.apply(now=2000) == LU.EXIT_RELAUNCH and "--desktop-id" not in h.runs[0][0]


def test_a_rollback_makes_the_next_start_scan_again():
    h = staged_home()
    write(os.path.join(h.root, "runtime", "stamp"), "1 2 3|4 5 6")
    h.install_rc = 1
    h.apply(now=2000)
    assert not os.path.exists(os.path.join(h.root, "runtime", "stamp"))


def test_a_rollback_takes_the_failed_installs_menu_entry_along():
    """The new release named its menu entry differently (that of Discord's own package) and then failed. The old one's
    record doesn't know that name, so nothing would remove the entry later."""
    h = staged_home(desktop_id=None)
    with mock.patch.dict(os.environ, {"XDG_DATA_HOME": os.path.join(h.t, "share"), "XDG_CONFIG_HOME": os.path.join(h.t, "config")}):
        lx, install, launcher = h.lx(), h.install, h.conf["launcher"]
        apps = lx.apps_dir()
        lx.write_desktop(h.root, launcher, h.conf)
        before = sorted(os.listdir(apps))
        mine = write(os.path.join(apps, "discord.desktop"), "[Desktop Entry]\nName=Mine\n")

        def fails(cmd, env):
            install(cmd, env)
            conf = dict(lx.load_conf(h.root), menu_entry="discord.desktop", menu_icon="discord")
            lx.save_conf(h.root, conf)
            lx.remove_desktop(h.root, [n for n in before if n not in lx.desktop_files(conf)])
            lx.write_desktop(h.root, launcher, conf)
            assert linux.MARK in open(mine).read()
            return 1
        h.install = fails
        h.apply(now=2000)
        assert "Name=Mine" in open(mine).read()
        assert sorted(os.listdir(apps)) == sorted([*before, "discord.desktop"])


@contextlib.contextmanager
def beside_another_cinder(h):
    """Another Cinder has the usual entries, and h's is next to it with --desktop-id none. A check that they are as before."""
    with mock.patch.dict(os.environ, {"XDG_DATA_HOME": os.path.join(h.t, "share"), "XDG_CONFIG_HOME": os.path.join(h.t, "config")}):
        first = Home(desktop_id=None)
        apps = linux.apps_dir()
        linux.write_desktop(first.root, first.conf["launcher"], first.conf)

        def entries():
            return {n: open(os.path.join(apps, n)).read() for n in sorted(os.listdir(apps)) if n.endswith(".desktop")}
        before = entries()
        assert len(before) == 2 and all(first.conf["launcher"] in text for text in before.values())
        yield lambda: entries() == before


def test_a_rollback_leaves_another_cinders_entries():
    """The failed install left a broken linux.json. That one names no entries, which says nothing about the usual ones."""
    h = staged_home()
    with beside_another_cinder(h) as as_before:
        install = h.install

        def fails(cmd, env):
            install(cmd, env)
            write(os.path.join(h.root, "linux.json"), "{")
            return 1
        h.install = fails
        h.apply(now=2000)
        assert h.read("app", "VERSION").strip() == OLD and linux.load_conf(h.root)["desktop_id"] == "none" and as_before()


def test_taking_a_release_back_leaves_another_cinders_entries():
    """The same when linux.json broke after the update: the old release can't write its launcher then."""
    h = updated_home()
    with beside_another_cinder(h) as as_before:
        write(os.path.join(h.root, "linux.json"), "{")
        LU._previous_back(h.root, h.lx(), OLD, run=lambda cmd, env: 1)
        assert h.read("app", "VERSION").strip() == OLD and as_before()


def test_a_rollback_keeps_who_had_the_links():
    """The failed release gave Cinder the links that the user had moved to another app. That is noted in the record it
    leaves, and an uninstall of the one before it gives them back."""
    h = staged_home(desktop_id=None)
    with mock.patch.dict(os.environ, {"XDG_DATA_HOME": os.path.join(h.t, "share"), "XDG_CONFIG_HOME": os.path.join(h.t, "config")}):
        install = h.install

        def fails(cmd, env):
            install(cmd, env)
            linux.save_conf(h.root, dict(linux.load_conf(h.root), links_before="other.desktop"))
            return 1
        h.install = fails
        h.apply(now=2000)
        assert h.read("app", "VERSION").strip() == OLD and linux.load_conf(h.root)["links_before"] == "other.desktop"


def test_apply_lifts_a_pause_the_new_release_supports():
    h = staged_home()
    write(os.path.join(h.root, "paused"), f"{DISCORD}\n1 2 3\n")
    h.apply(now=2000)
    assert not os.path.exists(os.path.join(h.root, "paused"))
    h = Home("auto")
    h.tick(Web(builds=("2.0.5",), unlisted="pause"), now=1000)   # (a release that lists another build only)
    write(os.path.join(h.root, "paused"), "2.0.4\n1 2 3\n")
    U.write_json(h.paths.request, {"action": "install"})
    h.tick(Web(builds=("2.0.5", DISCORD), unlisted="pause"), now=1001)
    h.apply(now=2000)
    assert os.path.exists(os.path.join(h.root, "paused"))


def test_a_bad_build_and_the_id_of_a_discord_cinder_did_not_download():
    rid = "2.0.20270101000000.5"                 # (what install.sh writes down for such a copy)
    for status, stays in (("ok", False), ("bad", True)):
        for name in ("2.0.5", rid):
            web = Web(builds=("2.0.5",), unlisted="try")
            web.manifest["discord"]["linux-x86_64"]["builds"]["2.0.5"] = {"status": status, "release": rid}
            h = Home("auto")
            h.tick(web, now=1000)
            assert h.state()["discord"] == web.manifest["discord"]["linux-x86_64"]     # (for linux_discord.py)
            write(os.path.join(h.root, "paused"), f"{name}\n1 2 3\n")
            h.apply(now=2000)
            assert os.path.exists(os.path.join(h.root, "paused")) == stays, (status, name)
        # a release isn't offered for the Discord it calls bad
        LU.set_install_conf(h.root, discord_build=rid)
        web.manifest["version"], web.manifest["build"] = "0.16.0", "0.16.0+x"
        h.tick(web, now=10**6)
        assert ("does not list" in (h.state().get("error") or "")) == stays


def test_the_first_check_after_an_older_cinder_asks_which_discords_work():
    web, h = Web(), Home("auto")
    h.tick(web, now=1000)
    U.write_json(h.paths.state, {k: v for k, v in h.state().items() if k != "discord"})      # (as an older Cinder left it)
    n = len(web.asked)
    h.tick(web, now=1060)
    assert h.state()["discord"] and len(web.asked) > n
    n = len(web.asked)
    h.tick(web, now=1120)
    assert len(web.asked) == n


def test_a_failed_install_puts_the_old_release_back_and_tries_again_later():
    h = staged_home()
    h.install_rc = 1
    before = h.read("linux.json")
    assert h.apply(now=2000) == 0
    assert h.read("app", "VERSION").strip() == OLD and not os.path.exists(os.path.join(h.root, "app.prev"))
    assert h.read("linux.json") == before and "linux.py --install" in open(h.conf["launcher"]).read()
    assert f"version={OLD}" in h.read("install.conf") and "# install.sh old" in h.read("install.sh")
    st = h.state()
    assert st["state"] == "staged" and st["last"]["result"] == "retry" and st["attempts"]["count"] == 1
    assert h.apply(now=2010) == 0 and len(h.runs) == 1   # held off
    h.apply(now=2000 + LU.RETRY_EVERY + 1)
    h.apply(now=2000 + 2 * LU.RETRY_EVERY + 2)
    assert len(h.runs) == LU.APPLY_TRIES
    st = h.state()
    assert st["state"] == "idle" and st["last"]["result"] == "rolled-back" and st["last"]["discord"] == DISCORD
    # not offered again for this Discord build
    h.tick(Web(), now=2000 + 3 * LU.RETRY_EVERY + LU.CHECK_EVERY)
    assert h.state()["state"] == "idle" and "rolled back" in h.state()["error"]
    # and for the same reason as before: its install failed, it never started
    assert "could not be installed" in h.state()["error"] and "exited with 1" in h.state()["error"]
    assert "could not start" not in h.state()["error"]


def test_a_release_that_never_goes_in_is_not_tried_for_ever():
    """Nobody asked for it, so nobody would stop it: a start every hour for 30 days, with a look every 6 hours."""
    h, w = Home(None), Web()
    h.install_rc = 1
    for hour in range(30 * 24):
        now = 1000 + hour * 3600
        if hour % 6 == 0:
            h.tick(w, now=now)
        assert h.apply(now=now + 60) == 0 and h.read("app", "VERSION").strip() == OLD
    bundles = [u for u in w.asked if u.endswith(".tar.gz")]
    assert len(h.runs) == LU.APPLY_TRIES and len(bundles) == 1, (len(h.runs), w.asked)
    # each of those starts says what it does and what came of it; the last one that it waits now
    assert [t for t, _ in h.told[:6]] == ["Cinder is updating to 0.15.0", "Cinder 0.15.0 was not installed"] * 3 and len(h.told) == 6, h.told
    ends = [body for _, body in h.told[1:6:2]]
    assert all("you still have Cinder 0.14.0" in b and "--status" in b for b in ends)
    assert ["tries again later" in b for b in ends] == [True, True, False] and "waits for a newer version of itself or of Discord" in ends[2]
    newer = Web(version="0.16.0", build="0.16.0+x", tar=bundle_tar("0.16.0+x"))
    h.install_rc = 0
    h.tick(newer, now=10**7)
    assert h.apply(now=10**7 + 60) == LU.EXIT_RELAUNCH and h.read("app", "VERSION").strip() == "0.16.0+x"


def test_an_install_that_hangs_is_stopped_with_everything_it_started():
    if sys.platform != "linux":
        raise unittest.SkipTest("Linux")
    h = staged_home(None)
    pids = os.path.join(h.t, "pids")
    script = write(os.path.join(h.t, "hang.sh"), f'echo $$ >>"{pids}"; sh -c \'echo $$ >>"{pids}"; exec tail -f /dev/null\' & wait\n')
    took = time.monotonic()
    with mock.patch.object(LU, "INSTALL_TIMEOUT", 2):
        assert LU.apply_staged(h.root, h.lx(), run=lambda cmd, env: LU._run(["sh", script], env), now=2000, tell=lambda *a: h.told.append(a)) == 0
    assert time.monotonic() - took < 20 and h.read("app", "VERSION").strip() == OLD and h.state()["last"]["result"] == "retry"
    assert h.told[-1][0] == "Cinder 0.15.0 was not installed"
    with open(pids) as f:
        started = f.read().split()
    end = time.monotonic() + 10
    while time.monotonic() < end and any(map(_alive, started)):
        time.sleep(0.05)
    assert len(started) == 2 and not any(map(_alive, started))
    assert LU.INSTALL_TIMEOUT > linux.SCAN_TIMEOUT      # (a slow scan is not a hang)


def test_an_install_ends_with_the_start_it_belongs_to():
    """A terminal that is closed: nothing may go on writing to app/ when the next start puts the old release back."""
    if sys.platform != "linux":
        raise unittest.SkipTest("Linux")
    h = staged_home(None)
    pids = os.path.join(h.t, "pids")
    script = write(os.path.join(h.t, "slow.sh"), f'echo $$ >>"{pids}"; sh -c \'echo $$ >>"{pids}"; exec tail -f /dev/null\' & wait\n')
    for sig in (signal.SIGHUP, signal.SIGTERM):
        write(pids, "")

        def end():
            for _ in range(200):
                if len(h.read("..", "pids").split()) == 2:
                    break
                time.sleep(0.05)
            os.kill(os.getpid(), sig)
        before = signal.signal(sig, signal.SIG_DFL)
        try:
            threading.Thread(target=end).start()
            try:
                LU._run(["sh", script], dict(os.environ))
                raise AssertionError("the install went on")
            except SystemExit as e:
                assert e.code == 128 + sig
            assert signal.getsignal(sig) == signal.SIG_DFL
        finally:
            signal.signal(sig, before)
        started, end_by = h.read("..", "pids").split(), time.monotonic() + 10
        while time.monotonic() < end_by and any(map(_alive, started)):
            time.sleep(0.05)
        assert len(started) == 2 and not any(map(_alive, started)), sig


def test_a_full_disk_costs_no_download_and_no_try():
    full = shutil._ntuple_diskusage(10**9, 10**9 - 1, 1)
    h, w = Home(None), Web()
    with mock.patch.object(LU.shutil, "disk_usage", return_value=full):
        for n in range(20):                               # (nobody asked for it, so nobody would stop it)
            h.tick(w, now=1000 + n * LU.RETRY_EVERY)
    assert set(w.asked) == {BASE + "/manifest.json"} and "not enough free space" in h.state()["error"] and h.state()["state"] == "failed"
    h.tick(w, now=10**6)
    assert h.state()["state"] == "staged"
    # it filled up later: every start opens Discord with the old one, and the release is not given up for that
    with mock.patch.object(LU.shutil, "disk_usage", return_value=full):
        for n in range(LU.APPLY_TRIES + 2):
            assert h.apply(now=10**6 + n * 3600) == 0 and not h.runs and not h.told
    st = h.state()
    assert st["state"] == "staged" and not st.get("attempts") and "not enough free space" in st["error"]
    assert h.apply(now=2 * 10**6) == LU.EXIT_RELAUNCH and h.read("app", "VERSION").strip() == NEW and not h.state().get("error")


def test_a_release_goes_in_for_the_discord_that_has_to_come_after_it():
    """It calls the installed Discord bad, and the one to take its place needs this release: without it neither would come."""
    def web(**new):
        w = Web(builds=(), unlisted="try")
        w.manifest["discord"]["linux-x86_64"]["builds"] = {DISCORD: {"status": "bad"}, "2.0.9": {"status": "ok", "cinder": "0.15.0", **new}}
        return w
    for own, new, goes_in in ((True, {}, True), (True, {"cinder": "0.14.0"}, False), (True, {"status": "bad"}, False), (False, {}, False)):
        h = Home(None)
        if own:
            LU.set_install_conf(h.root, phoenix_owned="/opt/cinder-phoenix")
        write(os.path.join(h.root, "paused"), f"{DISCORD}\n1 2 3\n")
        h.tick(web(**new), now=1000)
        assert (h.apply(now=2000) == LU.EXIT_RELAUNCH) == goes_in, (own, new)
        assert os.path.exists(os.path.join(h.root, "paused"))      # (the bad one stays without Cinder)


def test_the_message_says_when_discord_still_starts_without_cinder():
    """A pause holds for exactly this file: size, time and number, as the start script compares them."""
    for stamp, off in ((lambda s: f"{s.st_size} {int(s.st_mtime)} {s.st_ino}", True), (lambda s: "1 2 3", False), (None, False)):
        h = Home(None)
        LU.set_install_conf(h.root, phoenix_owned="/opt/cinder-phoenix")
        w = Web(builds=(), unlisted="try")
        w.manifest["discord"]["linux-x86_64"]["builds"] = {DISCORD: {"status": "bad"}, "2.0.9": {"status": "ok", "cinder": "0.15.0"}}
        if stamp:
            write(os.path.join(h.root, "paused"), f"{DISCORD}\n{stamp(os.stat(h.conf['phoenix']))}\n")
        h.tick(w, now=1000)
        assert h.apply(now=2000) == LU.EXIT_RELAUNCH
        assert h.told[-1] == ("Cinder 0.15.0 is installed", LU.STILL_OFF if off else "Discord starts with it now."), h.told
    with open(linux.__file__, encoding="utf-8") as f:
        assert """[ "$(sed -n 2p "$data/paused")" = "$(stat -Lc '%s %Y %i' "$bin" 2>/dev/null)" ]""" in f.read()


def _alive(pid):
    try:
        with open(f"/proc/{pid}/stat") as f:
            return f.read().rpartition(")")[2].split()[0] not in ("Z", "X")   # (it ended; X: it is being cleared away)
    except OSError:
        return False


def restarted(h, now, version="0.15.0", build=NEW):
    """What the Updater page's Restart starts once Discord is gone, for the release the page showed."""
    saved = LU.wait_exit
    LU.wait_exit = lambda pid, **k: None
    try:
        return LU.apply_staged(h.root, h.lx(), run=h.install, now=now, after_pid=12345, tell=lambda *a: None,
                               restart_for=(version, build) if version else None)
    finally:
        LU.wait_exit = saved


def failed_once(mode="auto"):
    h = staged_home() if mode == "auto" else asked_home()
    h.install_rc = 1
    assert h.apply(now=2000) == 0 and len(h.runs) == 1 and h.state()["retry_after"] == 2000 + LU.RETRY_EVERY
    return h


def test_restart_tries_a_failed_install_again_without_the_wait():
    h = failed_once()
    assert h.apply(now=2010) == 0 and len(h.runs) == 1        # an ordinary start waits
    assert restarted(h, 2020) == 0 and len(h.runs) == 2       # Restart does not
    assert h.state()["attempts"]["count"] == 2                # and counts as a try
    assert h.apply(now=2030) == 0 and len(h.runs) == 2        # the wait starts again after it
    h.install_rc = 0
    assert restarted(h, 2040) == LU.EXIT_RELAUNCH and h.read("app", "VERSION").strip() == NEW


def test_restart_skips_the_wait_only_for_the_release_it_names():
    # The page's check and its helper start together: either may get update.lock first.
    named = (("0.15.0", REPLACEMENT, False), ("0.16.0", "0.16.0+ghi", False), ("0.16.0", NEW, False),
             (None, None, False), ("0.15.0", NEW, True))
    for mode in ("auto", "notify"):
        for version, build, again in named:
            for first in ("check", "apply"):
                h, case = failed_once(mode), (mode, build, first)
                w = Web()
                U.write_json(h.paths.request, {"action": "restart", **({"version": version, "build": build} if version else {})})
                if first == "check":
                    h.tick(w, now=2010)
                assert restarted(h, 2020, version, build) == 0
                assert os.path.exists(h.paths.request) == (first == "apply"), case   # (never taken by the helper)
                h.tick(w, now=2030)
                tries = 2 if again else 1
                assert len(h.runs) == tries and h.state()["attempts"]["count"] == tries, case
                assert h.state()["retry_after"] == (2020 if again else 2000) + LU.RETRY_EVERY, case
                assert not w.asked and h.read("app", "VERSION").strip() == OLD, case


def test_restart_looks_at_the_release_once_it_has_the_lock():
    h = failed_once()

    def closing(pid, **k):   # while Discord closes, a check finds the release under another build
        h.tick(Web(build=REPLACEMENT), now=2000 + LU.CHECK_EVERY)
        U.update_state(h.paths, lambda st: st.update(retry_after=9e9))
    saved, LU.wait_exit = LU.wait_exit, closing
    try:
        LU.apply_staged(h.root, h.lx(), run=h.install, now=2010 + LU.CHECK_EVERY, after_pid=12345,
                        tell=lambda *a: None, restart_for=("0.15.0", NEW))
    finally:
        LU.wait_exit = saved
    assert staged_build(h) == REPLACEMENT and len(h.runs) == 1


def test_restart_is_a_yes_for_the_release_it_names():
    for first in ("check", "apply"):
        h = staged_home()                                  # downloaded in mode auto, then set to notify
        U.write_json(h.paths.config, {"updates": "notify"})
        assert h.apply(now=2000) == 0 and not h.runs
        U.write_json(h.paths.request, {"action": "restart", "version": "0.15.0", "build": NEW})
        if first == "check":
            h.tick(Web(), now=2010)
        assert restarted(h, 2020) == LU.EXIT_RELAUNCH and len(h.runs) == 1, first
        U.write_json(h.paths.config, {"updates": "off"})
    h = staged_home()
    U.write_json(h.paths.config, {"updates": "off"})
    assert restarted(h, 2000) == 0 and not h.runs


def test_restart_does_not_get_past_the_last_try():
    h = staged_home()
    h.install_rc = 1
    for k in range(LU.APPLY_TRIES + 3):
        restarted(h, 2000 + 10 * k)
    assert len(h.runs) == LU.APPLY_TRIES and h.state()["state"] == "idle" and h.read("app", "VERSION").strip() == OLD


def test_the_command_line_hands_over_what_restart_names():
    got = {}
    saved = LU.apply_staged, sys.argv, os.environ.get("CINDER_DATA_DIR")
    LU.apply_staged = lambda root, lx, **k: got.update(k) or 0
    with tempfile.TemporaryDirectory() as t:
        os.environ["CINDER_DATA_DIR"] = t
        try:
            for more, want in ((["--restart-for", "0.15.0", NEW], ["0.15.0", NEW]), ([], None)):
                sys.argv = ["linux.py", "--apply-staged", "--after-pid", "12345", *more]
                assert linux.main() == 0 and got["after_pid"] == 12345 and got["restart_for"] == want, got
        finally:
            LU.apply_staged, sys.argv = saved[:2]
            os.environ.pop("CINDER_DATA_DIR") if saved[2] is None else os.environ.update(CINDER_DATA_DIR=saved[2])


def test_an_install_that_puts_in_the_wrong_version_is_rolled_back():
    h = staged_home()
    shutil.rmtree(os.path.join(h.paths.stage("0.15.0"), "bundle"))
    os.makedirs(os.path.join(h.paths.stage("0.15.0"), "bundle"))
    with tarfile.open(fileobj=io.BytesIO(bundle_tar("0.14.5+zzz"))) as t:
        t.extractall(os.path.join(h.paths.stage("0.15.0"), "bundle"), **({"filter": "data"} if hasattr(tarfile, "data_filter") else {}))
    assert h.apply(now=2000) == 0 and h.read("app", "VERSION").strip() == OLD


def test_no_install_while_discord_runs_or_when_not_asked():
    h = staged_home()
    assert h.apply(running=True, now=2000) == 0 and not h.runs and h.state()["state"] == "staged"
    h = Home("notify")
    h.tick(Web(), now=1000)
    assert h.apply(now=2000) == 0 and not h.runs   # available, not downloaded, not asked
    h = staged_home()
    U.write_json(h.paths.config, {"updates": "off"})
    assert h.apply(now=2000) == 0 and not h.runs


def test_no_install_while_another_start_holds_the_lock():
    h = staged_home()
    with U.file_lock(h.paths.lock), mock.patch.object(LU, "INSTALL_WAIT", 1):
        assert h.apply(now=2000) == 0 and not h.runs


def test_two_starts_at_once_install_an_update_once():
    """The launcher asks for it before it takes start.lock. The second one waits here, installs nothing, and then goes on
    with the launcher the first one wrote. Another try that failed leaves it the old one, which works too."""
    import threading
    for works in (True, False):
        h, second = staged_home(), []
        install, going, looked = h.install, threading.Event(), threading.Event()
        held = U.lock_held

        def lock_held(path):
            got = held(path)
            if got:
                looked.set()
            return got

        def slow(cmd, env):   # the other start comes while the new release is going in
            going.set()
            assert looked.wait(20)      # (it found the lock taken)
            time.sleep(0.5)
            assert second == []         # and still waits
            return install(cmd, env) if works else 1

        def other():
            assert going.wait(20)
            second.append(LU.apply_staged(h.root, h.lx(), run=install, now=2000, tell=lambda *a: None))
        t = threading.Thread(target=other)
        with mock.patch.object(U, "lock_held", lock_held):
            t.start()
            first = LU.apply_staged(h.root, h.lx(), run=slow, now=2000, tell=lambda *a: None)
            t.join(30)
        assert (first, second) == (LU.EXIT_RELAUNCH if works else 0, [LU.EXIT_RELAUNCH]), (works, first, second)
        assert len(h.runs) == (1 if works else 0) and h.read("app", "VERSION").strip() == (NEW if works else OLD)
        # it starts the launcher again once, not over and over
        assert h.apply(now=2000) == 0 and len(h.runs) == (1 if works else 0)


def test_a_short_look_at_the_lock_does_not_cost_the_install():
    """Another start tries update.lock for a moment, just when this one wants it: the release still goes in now."""
    import threading
    h, held = staged_home(), threading.Event()

    def look():
        with U.file_lock(h.paths.lock, timeout=0):
            held.set()
            time.sleep(0.5)
    t = threading.Thread(target=look)
    with mock.patch.object(LU, "installing_elsewhere", return_value=False):    # (it had looked before that)
        t.start()
        assert held.wait(20)
        assert h.apply(now=2000) == LU.EXIT_RELAUNCH and len(h.runs) == 1
    t.join(20)


def test_a_start_does_not_wait_for_a_check():
    """It has update.lock too, and may download for minutes. Nor longer than INSTALL_WAIT for an install."""
    h = staged_home()
    with U.file_lock(h.paths.lock, timeout=0):
        for looks in ({"state": "checking"}, {"state": "staged", "looking": True}):   # (without and with a release that waits)
            t0 = time.monotonic()
            U.update_state(h.paths, lambda st: st.update(looks))
            assert h.apply(now=2000) == 0 and time.monotonic() - t0 < 5
        t0 = time.monotonic()
        U.update_state(h.paths, lambda st: st.__setitem__("state", "applying"))
        with mock.patch.object(LU, "INSTALL_WAIT", 1):
            assert h.apply(now=2000) == 0 and time.monotonic() - t0 >= 1
    assert not h.runs


# ---------------------------------------------------------------- exactly the build asked for

REPLACEMENT = "0.15.0+replacement"   # the same release published again with another build


def staged_build(h):
    return U.read_json(os.path.join(h.paths.stage("0.15.0"), "staged.json")).get("build")


def test_a_new_build_of_the_staged_release_is_staged_again_and_installed():
    h = staged_home()
    assert staged_build(h) == NEW
    h.tick(Web(build=REPLACEMENT), now=1000 + LU.CHECK_EVERY)
    st = h.state()
    assert st["latest_build"] == REPLACEMENT and st["state"] == "staged", st
    assert staged_build(h) == REPLACEMENT   # not the +def stage under the replacement's name
    assert h.apply(now=2000 + LU.CHECK_EVERY) == LU.EXIT_RELAUNCH
    assert h.read("app", "VERSION").strip() == REPLACEMENT


def test_a_stage_of_another_build_is_never_installed():
    h = staged_home()
    # update.json names another build than the stage holds (it changed, the restage did not finish)
    U.update_state(h.paths, lambda st: st.update(latest_build=REPLACEMENT))
    assert h.apply(now=2000) == 0 and not h.runs and h.read("app", "VERSION").strip() == OLD
    # the manifest cannot be read: the +def stage is not "staged" for the replacement either
    def offline(url, timeout=60):
        raise OSError("offline")
    LU.tick(h.root, h.lx(), opener=offline, now=1000 + LU.CHECK_EVERY, tell=lambda *a: None)
    assert h.state()["state"] == "failed", h.state()
    assert h.apply(now=2000 + LU.CHECK_EVERY) == 0 and not h.runs
    # a failed install of it that is tried again: not "staged" for the replacement
    LU.rolled_back(h.paths, "0.15.0", DISCORD, 1, "its install exited with 1", 3000)
    assert h.state()["state"] == "available", h.state()


def asked_home(**request):
    """notify mode: 0.15.0+def offered (and said), then asked for (the Updater page's Install)."""
    h = Home("notify")
    h.tick(Web(), now=1000)
    assert h.state()["state"] == "available" and len(h.told) == 1
    U.write_json(h.paths.request, {"action": "install", "version": "0.15.0", "build": NEW, **request})
    h.tick(Web(), now=2000)
    return h


def test_a_yes_is_for_the_release_and_build_it_was_given_for():
    h = asked_home()
    st = h.state()
    assert st["state"] == "staged" and st.get("wanted_for") == {"version": "0.15.0", "build": NEW}, st
    # the same release under another build: the yes was not for it; nothing goes in unasked
    h.tick(Web(build=REPLACEMENT), now=2000 + LU.CHECK_EVERY)
    st = h.state()
    assert not st.get("wanted") and not st.get("wanted_for") and st["state"] == "available", st
    assert len(h.told) == 2 and staged_build(h) == NEW   # said again, not downloaded
    assert h.apply(now=3000 + LU.CHECK_EVERY) == 0 and not h.runs
    # a newer release: the same
    h = asked_home()
    h.tick(Web(version="0.16.0", build="0.16.0+ghi"), now=2000 + LU.CHECK_EVERY)
    st = h.state()
    assert not st.get("wanted") and st["state"] == "available" and st["latest"] == "0.16.0", st
    assert not os.path.isdir(h.paths.stage("0.16.0")) and h.apply(now=3000 + LU.CHECK_EVERY) == 0 and not h.runs
    # asked again, for the build now offered: that one goes in
    U.write_json(h.paths.request, {"action": "install", "version": "0.16.0", "build": "0.16.0+ghi"})
    h.tick(Web(version="0.16.0", build="0.16.0+ghi"), now=3000 + LU.CHECK_EVERY)
    assert h.state().get("wanted_for") == {"version": "0.16.0", "build": "0.16.0+ghi"}
    assert h.apply(now=4000 + LU.CHECK_EVERY) == LU.EXIT_RELAUNCH and h.read("app", "VERSION").strip() == "0.16.0+ghi"


def test_a_request_that_names_a_build_is_for_that_build_only():
    # install.sh --check-update's request names the release and its build
    h = asked_home(version="0.15.0", build=REPLACEMENT)
    st = h.state()
    assert not st.get("wanted") and st["state"] == "available" and not h.runs, st
    h = asked_home(version="0.15.0", build=NEW)
    assert h.state().get("wanted_for") == {"version": "0.15.0", "build": NEW} and h.state()["state"] == "staged"
    assert h.apply(now=3000) == LU.EXIT_RELAUNCH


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


def test_a_release_signed_with_another_key_is_not_offered():
    for seed in (bytes(32), None):   # another key, no signature on the server
        h, w = Home("auto"), Web()
        w.seed = seed
        h.tick(w, now=1000)
        st = h.state()
        assert st["state"] == "failed" and "latest" not in st, st
        assert w.asked == [BASE + "/manifest.json"] + ([] if seed else [BASE + "/manifest.json.sig"])
        assert ("404" in st["error"]) == (seed is None), st


def test_an_install_clicked_during_a_check_is_for_the_offer_on_screen():
    for request in ({"action": "install"},                                     # names nothing
                    {"action": "install", "version": "0.15.0", "build": NEW}):  # the offer on screen
        h = Home("notify")
        h.tick(Web(), now=1000)   # 0.15.0+def offered, on the Updater page
        assert h.state()["state"] == "available"
        # the background check reads the manifest (now +replacement) as the user clicks Install
        h.tick(Racing(lambda: U.write_json(h.paths.request, request), build=REPLACEMENT), now=1000 + LU.CHECK_EVERY)
        h.tick(Web(build=REPLACEMENT), now=1001 + LU.CHECK_EVERY)   # the round the click started
        st = h.state()
        assert not st.get("wanted") and st["state"] == "available" and st["latest_build"] == REPLACEMENT, (request, st)
        assert h.apply(now=1002 + LU.CHECK_EVERY) == 0 and not h.runs, request
        assert h.read("app", "VERSION").strip() == OLD
        # the page shows +replacement now; Install for it installs it
        U.write_json(h.paths.request, {"action": "install", "version": "0.15.0", "build": REPLACEMENT})
        h.tick(Web(build=REPLACEMENT), now=1003 + LU.CHECK_EVERY)
        assert h.apply(now=1004 + LU.CHECK_EVERY) == LU.EXIT_RELAUNCH and h.read("app", "VERSION").strip() == REPLACEMENT


def test_a_request_before_the_first_check_is_kept_for_it():
    # install.sh --check-update asks before the launcher's updater has ever checked
    h = Home("notify")
    U.write_json(h.paths.request, {"action": "install", "version": "0.15.0", "build": NEW})
    h.tick(Web(), now=1000)
    st = h.state()
    assert st["state"] == "staged" and st.get("wanted_for") == {"version": "0.15.0", "build": NEW}, st
    assert h.apply(now=1001) == LU.EXIT_RELAUNCH
    # and one for another build than that first check finds: nothing
    h = Home("notify")
    U.write_json(h.paths.request, {"action": "install", "version": "0.15.0", "build": REPLACEMENT})
    h.tick(Web(), now=1000)
    assert not h.state().get("wanted") and h.state()["state"] == "available" and h.apply(now=1001) == 0


def test_a_request_is_read_once():
    h = Home("notify")
    h.tick(Web(), now=1000)
    U.write_json(h.paths.request, {"action": "restart", "version": "0.15.0", "build": NEW})
    assert LU.take_request(h.paths) == ("restart", {"version": "0.15.0", "build": NEW}, False)
    assert not os.path.exists(h.paths.request) and LU.take_request(h.paths) == (None, None, False)
    U.write_json(h.paths.request, {"action": "install", "version": "0.15.0"})   # half a release: none
    assert LU.take_request(h.paths) == ("install", None, False)


def taking(h):
    d = os.path.dirname(h.paths.request)
    return sorted(n for n in os.listdir(d) if n.endswith(getattr(LU, "TAKING", ".taking")))


def test_an_empty_queue_takes_nothing():
    h = Home("notify")
    assert LU.take_request(h.paths) == (None, None, False)
    assert not os.path.exists(h.paths.request) and taking(h) == []


def test_an_install_written_while_an_earlier_check_is_read_is_kept():
    h = Home("notify")
    U.write_json(h.paths.request, {"action": "check"})
    read, clicked = U.read_json, []

    def click_meanwhile(path):   # the Updater page's Update now, between the read and the removal
        body = read(path)
        if os.path.basename(path).startswith("update-request.json") and not clicked:
            clicked.append(path)
            U.write_json(h.paths.request, {"action": "install", "version": "0.15.0", "build": NEW})
        return body
    U.read_json = click_meanwhile
    try:
        assert LU.take_request(h.paths) == ("check", None, False)
    finally:
        U.read_json = read
    assert LU.take_request(h.paths) == ("install", {"version": "0.15.0", "build": NEW}, False)
    assert not os.path.exists(h.paths.request) and taking(h) == []


def test_a_request_left_taken_by_a_round_that_died_is_cleaned_up():
    h = Home("notify")
    old = write(f"{h.paths.request}.{int(time.time()) - LU.TAKING_STALE - 5}.dead{LU.TAKING}", "{}")
    new = write(f"{h.paths.request}.{int(time.time())}.reading{LU.TAKING}", "{}")   # another round's, now
    assert LU.take_request(h.paths) == (None, None, False)
    assert not os.path.exists(old) and os.path.exists(new)


def test_a_wish_without_its_release_installs_nothing():
    h = asked_home()
    U.update_state(h.paths, lambda st: st.pop("wanted_for", None))   # (a yes not tied to a release)
    assert h.apply(now=3000) == 0 and not h.runs


def test_update_now_is_for_the_newest_release():
    h = Home("notify")
    h.tick(Web(), now=1000)   # 0.15.0 offered
    out = io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
        LU.want(h.root, h.lx(), opener=Web(version="0.16.0", build="0.16.0+ghi").open, tell=lambda *a: None)
    assert "0.16.0 is ready" in out.getvalue(), out.getvalue()
    assert h.state().get("wanted_for") == {"version": "0.16.0", "build": "0.16.0+ghi"}
    assert h.apply(now=time.time()) == LU.EXIT_RELAUNCH


def test_a_file_of_the_users_in_app_survives_updates():
    h = staged_home()
    write(os.path.join(h.app, "notes.txt"), "mine")                      # goes aside with the old app
    write(os.path.join(h.root, "app.prev", "older.txt"), "mine too")     # kept back by the update before
    write(os.path.join(h.root, "app.prev", "libcinder.so"), b"\x7fELF older")
    with contextlib.redirect_stderr(io.StringIO()):
        assert h.apply(now=3000) == LU.EXIT_RELAUNCH
    assert h.read("app.prev", "notes.txt") == "mine" and h.read("app.kept", "older.txt") == "mine too"
    assert os.listdir(os.path.join(h.root, "app.kept")) == ["older.txt"]


def test_a_file_of_the_users_in_app_survives_a_failed_update():
    h = staged_home()
    h.install_rc = 1
    write(os.path.join(h.app, "notes.txt"), "mine")
    write(os.path.join(h.root, "app.failed", "older.txt"), "mine too")
    write(os.path.join(h.root, "app.failed", "libcinder.so"), b"\x7fELF older")
    with contextlib.redirect_stderr(io.StringIO()):
        h.apply(now=3000)
    assert h.read("app", "VERSION").strip() == OLD and h.read("app", "notes.txt") == "mine"
    assert h.read("app.kept", "older.txt") == "mine too" and not os.path.exists(os.path.join(h.root, "app.failed"))


def test_a_folder_called_app_failed_does_not_stop_a_rollback():
    for taken in (("app.failed",), ("app.failed", "app.old", "app.new")):
        h = staged_home()
        h.install_rc = 1
        for d in taken:
            write(os.path.join(h.root, d, "photo.jpg"), "mine")
        err = io.StringIO()
        with contextlib.redirect_stderr(err), contextlib.redirect_stdout(err):
            h.apply(now=3000)
        assert h.read("app", "VERSION").strip() == OLD and not os.path.exists(os.path.join(h.root, "app.prev")), taken
        assert all(h.read(d, "photo.jpg") == "mine" for d in taken)
        apps = {n for n in os.listdir(h.root) if n.startswith("app")}
        assert apps == {"app", *taken, *(["app.kept"] if len(taken) == 3 else [])}, apps
        if len(taken) == 3:
            assert h.read("app.kept", "VERSION").strip() == NEW and "app.kept" in err.getvalue()


def test_a_download_deletes_nothing_through_a_link_or_a_mount():
    h, away = Home("auto"), tempfile.mkdtemp()
    theirs = write(os.path.join(away, "0.9.0", "x"), "mine")
    os.symlink(away, h.paths.updates)
    out = io.StringIO()
    with contextlib.redirect_stderr(out), contextlib.redirect_stdout(out):
        h.tick(Web(), now=1000)
    assert "is a link" in h.state()["error"] and h.state()["state"] == "failed", h.state()
    assert os.path.isfile(theirs) and os.listdir(away) == ["0.9.0"]
    from unittest import mock
    h = Home("auto")
    theirs = write(os.path.join(h.paths.updates, "0.9.0", "usb", "x"), "mine")
    with mock.patch.object(U, "_mounted_in", lambda p: p.endswith("0.9.0")), contextlib.redirect_stderr(out), contextlib.redirect_stdout(out):
        h.tick(Web(), now=1000)
    assert h.state()["state"] == "staged" and os.path.isfile(theirs), h.state()


def test_an_update_stops_at_a_folder_that_is_not_cinders():
    h = staged_home()
    write(os.path.join(h.root, "app.prev", "VERSION"), "my own file")
    err = io.StringIO()
    with contextlib.redirect_stderr(err), contextlib.redirect_stdout(err):
        assert h.apply(now=3000) == 0
    assert not h.runs and h.read("app", "VERSION").strip() == OLD and h.read("app.prev", "VERSION") == "my own file"
    st: dict = h.state()
    assert st["state"] != "applying" and "in the way" in st["last"]["why"], st


def test_the_record_to_go_back_to_is_on_the_disk_before_the_app_moves():
    """Else a power cut can leave app.prev beside an empty linux.json.prev, and then nothing knows this install."""
    from unittest import mock
    h, done, real_sync, real_replace = staged_home(), [], os.fsync, os.replace

    def fsync(fd):
        done.append(("on the disk", os.path.basename(os.readlink(f"/proc/self/fd/{fd}"))))
        return real_sync(fd)

    def replace(a, b):
        done.append(("named", os.path.basename(b)))
        return real_replace(a, b)
    if not os.path.isdir("/proc/self/fd"):
        return
    with mock.patch.object(os, "fsync", fsync), mock.patch.object(os, "replace", replace), contextlib.redirect_stderr(io.StringIO()):
        assert h.apply(now=3000) == LU.EXIT_RELAUNCH
    first = next(i for i, (what, name) in enumerate(done) if what == "on the disk" and name.startswith(".linux.json.prev."))
    assert done[first + 1] == ("named", "linux.json.prev") and first < done.index(("named", "app.prev")), done
    for name in ("install.sh", "install.conf"):   # (what the next update starts from)
        n = done.index(("named", name))
        assert done[n - 1][0] == "on the disk" and name in done[n - 1][1], (name, done)


def test_an_install_cut_short_at_its_end_is_put_back_whole():
    """install.conf says the new version already, and nothing has recorded the install as done."""
    write_conf = LU.set_install_conf

    def cut(root, **kv):
        write_conf(root, **kv)
        raise KeyboardInterrupt
    h = staged_home()
    write(os.path.join(h.root, "paused"), f"{DISCORD}\n1 2 3\n")   # (the new release works with it)
    with mock.patch.object(LU, "set_install_conf", cut), contextlib.suppress(KeyboardInterrupt):
        h.apply(now=2000)
    assert h.state()["state"] == "applying" and f"version={NEW}" in h.read("install.conf")
    assert h.apply(now=3000) == 0 and h.read("app", "VERSION").strip() == OLD
    assert f"version={OLD}" in h.read("install.conf").splitlines() and "version=" + NEW not in h.read("install.conf")
    assert os.path.exists(os.path.join(h.root, "paused"))             # the old one still doesn't
    assert h.apply(now=3000 + LU.RETRY_EVERY + 1) == LU.EXIT_RELAUNCH and f"version={NEW}" in h.read("install.conf")
    assert not os.path.exists(os.path.join(h.root, "paused"))


def test_a_full_disk_for_install_sh_does_not_cost_the_install():
    copy = LU.keep.copy

    def full(a, b, *args, **kw):
        if b.endswith("install.sh"):
            raise OSError(28, "No space left on device")
        return copy(a, b, *args, **kw)
    h = staged_home()
    with mock.patch.object(LU.keep, "copy", full):
        assert h.apply(now=2000) == LU.EXIT_RELAUNCH
    assert h.state()["last"]["result"] == "ok" and h.read("app", "VERSION").strip() == NEW
    assert f"version={NEW}" in h.read("install.conf") and "# install.sh old" in h.read("install.sh")


def test_an_install_cut_short_is_put_back():
    h = staged_home()
    # killed after app went aside and before the new one was in
    shutil.copy2(os.path.join(h.root, "linux.json"), os.path.join(h.root, "linux.json.prev"))
    os.replace(h.app, os.path.join(h.root, "app.prev"))
    U.update_state(h.paths, lambda st: st.update(state="applying", attempts={"version": "0.15.0", "count": 1},
                                                 applying={"version": "0.15.0", "from": OLD, "swapped": True}))
    assert LU.finish_interrupted(h.root, h.lx(), now=3000)
    assert h.read("app", "VERSION").strip() == OLD and h.state()["state"] == "staged"
    assert h.state()["last"]["result"] == "retry" and "cut short" in h.state()["last"]["why"]
    # killed after the new app was in, before it was recorded: the old one comes back too
    h = staged_home()
    os.replace(h.app, os.path.join(h.root, "app.prev"))
    shutil.copytree(os.path.join(h.paths.stage("0.15.0"), "bundle"), h.app)
    U.update_state(h.paths, lambda st: st.update(state="applying", applying={"version": "0.15.0", "from": OLD}))
    assert LU.finish_interrupted(h.root, h.lx(), now=3000) and h.read("app", "VERSION").strip() == OLD
    # nothing under way: nothing done
    assert not LU.finish_interrupted(h.root, h.lx(), now=3001)


def test_an_app_that_failed_goes_when_the_way_back_was_cut_short():
    """The old one is in again, and the power went before the failed one was deleted. No later update would delete it."""
    for crashed in ({}, {"crashed": WHY, "was": "idle"}):
        h = staged_home()
        shutil.copytree(os.path.join(h.paths.stage("0.15.0"), "bundle"), os.path.join(h.root, "app.failed"))
        U.update_state(h.paths, lambda st: st.update(state="applying", attempts={"version": "0.15.0", "count": 1},
                                                     applying={"version": "0.15.0", "from": OLD, "swapped": True, **crashed}))
        with contextlib.redirect_stderr(io.StringIO()):
            assert LU.finish_interrupted(h.root, h.lx(), now=3000)
        assert h.read("app", "VERSION").strip() == OLD and not os.path.exists(os.path.join(h.root, "app.failed")), crashed


def test_an_app_that_failed_goes_when_the_installer_ran_first():
    """Somebody installs a newer release after the power cut, before the next start: that one stays, and the failed app still goes."""
    h = staged_home()
    shutil.copytree(os.path.join(h.paths.stage("0.15.0"), "bundle"), os.path.join(h.root, "app.failed"))
    write(os.path.join(h.app, "VERSION"), "0.16.0+bbbbbbb\n")
    U.update_state(h.paths, lambda st: st.update(state="applying", applying={"version": "0.15.0", "from": OLD, "swapped": True}))
    with contextlib.redirect_stderr(io.StringIO()):
        assert LU.finish_interrupted(h.root, h.lx(), now=3000)
    assert h.read("app", "VERSION").strip() == "0.16.0+bbbbbbb" and not os.path.exists(os.path.join(h.root, "app.failed"))


def test_the_way_back_goes_on_where_the_power_went():
    """The old app is in again, its linux.json and launcher are not yet: they come back too."""
    from unittest import mock
    h = staged_home()
    h.install_rc = 1
    before = h.read("linux.json")
    real, inside = os.replace, []

    class PowerCut(BaseException):
        pass

    def replace(a, b):
        real(a, b)
        if os.path.basename(a) == "app.prev":
            inside.append(b)
            raise PowerCut
    with contextlib.redirect_stderr(io.StringIO()):
        with mock.patch.object(os, "replace", replace), contextlib.suppress(PowerCut):
            h.apply(now=3000)
        assert inside == [h.app] and h.state()["state"] == "applying" and os.path.exists(os.path.join(h.root, "app.failed"))
        assert LU.finish_interrupted(h.root, h.lx(), now=4000)
    assert h.read("app", "VERSION").strip() == OLD and h.read("linux.json") == before
    assert "linux.py --install" in open(h.conf["launcher"]).read()
    assert not [n for n in os.listdir(h.root) if n in ("app.failed", "app.prev", "linux.json.prev")]


# ---------------------------------------------------------------- a release that crashes at its first starts

WHY = "Discord closed 2 times right after starting with it"


def updated_home(**kw):
    """0.15.0 went in by itself over OLD."""
    h = staged_home(**kw)
    assert h.apply(now=2000) == LU.EXIT_RELAUNCH
    h.told.clear()
    return h


def trial_of(h) -> Any:
    return linux.load_state(h.root).get("trial")


def take_back(h, trial=None, rc=0):
    def run(cmd, env):   # the old release's own linux.py --write-launcher
        assert cmd == [sys.executable, os.path.join(h.app, "patcher", "linux.py"), "--write-launcher"], cmd
        assert env["CINDER_DATA_DIR"] == h.root and "LD_PRELOAD" not in env
        h.wrote.append(h.read("app", "patcher", "linux.py"))
        return rc
    return LU.take_back(h.root, h.lx(), trial or trial_of(h), WHY, now=3000, tell=lambda *a: h.told.append(a), run=run)


def assert_revoked_maps_stay_away(h):
    """The release before may not know them: they are among the maps it doesn't take, each once."""
    lines = h.read("runtime", linux_maps.REFUSED).split()
    assert mapapply.REVOKED_MAPS and sorted(lines) == sorted(mapapply.REVOKED_MAPS), lines


def test_revoked_maps_are_added_to_those_refused_before():
    h = updated_home()
    write(os.path.join(h.root, "runtime", linux_maps.REFUSED), "f" * 64 + "\n" + min(mapapply.REVOKED_MAPS) + "\n")
    assert take_back(h) == OLD
    lines = h.read("runtime", linux_maps.REFUSED).split()
    assert sorted(lines) == sorted({"f" * 64, *mapapply.REVOKED_MAPS})


def test_an_installed_release_is_on_trial():
    h = updated_home()
    conf = linux.load_conf(h.root)
    assert trial_of(h) == {"key": linux.stamp(conf["phoenix"], conf["runtime"]), "version": "0.15.0", "build": NEW, "from": OLD}


def test_no_trial_when_the_old_release_was_no_better():
    for case in ("stock", "crashes", "paused", "one crash"):
        h = staged_home()
        key = linux.stamp(h.conf["phoenix"], h.conf["runtime"])
        if case == "stock":
            linux.write_stock(h.root, key, "Discord closed 3 times right after starting with Cinder")
        elif case == "paused":
            write(os.path.join(h.root, "paused"), DISCORD + "\n1 2 3\n")
        else:
            linux.save_state(h.root, {"crashes": {key: {"count": 1 if case == "one crash" else 2}}})
        assert h.apply(now=2000) == LU.EXIT_RELAUNCH
        assert bool(trial_of(h)) == (case == "one crash"), case


def test_a_release_that_crashes_is_taken_back_once_and_skipped():
    h = updated_home()
    linux.save_conf(h.root, dict(linux.load_conf(h.root), version=NEW))
    assert take_back(h) == OLD
    assert h.read("app", "VERSION").strip() == OLD and h.wrote == ["# old linux.py"]
    assert not os.path.exists(os.path.join(h.root, "app.prev")) and not os.path.exists(os.path.join(h.root, "app.failed"))
    assert linux.load_conf(h.root)["version"] == OLD and f"version={OLD}" in h.read("install.conf").splitlines()
    assert linux.load_conf(h.root)["phoenix"] == h.conf["phoenix"] and "base_url=" + BASE in h.read("install.conf")
    assert_revoked_maps_stay_away(h)
    st = h.state()
    assert st["state"] == "idle" and "applying" not in st and st["current"] == OLD and "0.15.0 was taken back: " + WHY in st["error"], st
    assert h.told == [("Cinder 0.15.0 was taken back", WHY + ". Cinder 0.14.0 is back. It updates again when there is a newer version of Cinder or of Discord.")]
    # not offered again, also when asked for; a newer release is
    h.told.clear()
    h.tick(Web(), now=10**6)
    st = h.state()
    assert st["state"] == "idle" and "0.15.0 was taken back: " + WHY in st["error"] and h.apply(now=10**6) == 0 and not h.told, st
    h.tick(Web(version="0.16.0", build="0.16.0+ghi", tar=bundle_tar("0.16.0+ghi")), now=2 * 10**6)
    assert h.state()["state"] == "staged" and h.apply(now=2 * 10**6) == LU.EXIT_RELAUNCH and trial_of(h)["from"] == OLD


def test_a_newer_release_stays_ready_when_one_is_taken_back():
    h = updated_home()
    h.tick(Web(version="0.16.0", build="0.16.0+ghi", tar=bundle_tar("0.16.0+ghi")), now=2 * 10**6)
    assert h.state()["state"] == "staged" and take_back(h) == OLD
    st: Any = h.state()
    assert st["state"] == "staged" and st["latest"] == "0.16.0" and st["last"]["version"] == "0.15.0"
    assert h.apply(now=2 * 10**6) == LU.EXIT_RELAUNCH and h.read("app", "VERSION").strip() == "0.16.0+ghi"


def test_nothing_is_taken_back_when_the_old_release_is_not_there():
    for case in ("gone", "another", "installed by hand", "locked", "an install under way"):
        h = updated_home()
        trial, lock = trial_of(h), contextlib.nullcontext()
        if case == "gone":
            shutil.rmtree(os.path.join(h.root, "app.prev"))
        elif case == "another":
            write(os.path.join(h.root, "app.prev", "VERSION"), "0.13.0+x\n")
        elif case == "installed by hand":
            write(os.path.join(h.app, "VERSION"), "0.17.0+x\n")
        elif case == "locked":
            lock = U.file_lock(h.paths.lock)
        else:
            U.update_state(h.paths, lambda st: st.update(state="applying"))
        before = (h.read("app", "VERSION"), h.read("update.json"), h.read("linux.json"))
        with lock, mock.patch.object(LU, "_update_lock", lambda p, timeout=0, real=LU._update_lock: real(p)):   # (no 10 s here)
            assert take_back(h, trial) is None and not h.told, case
        assert before == (h.read("app", "VERSION"), h.read("update.json"), h.read("linux.json")), case


def test_an_undo_cut_short_is_finished_at_the_next_start():
    for cut in ("before", "between", "after"):
        h = updated_home()
        prev = os.path.join(h.root, "app.prev")
        U.update_state(h.paths, lambda st: st.update(state="rollback-pending", applying={
            "version": "0.15.0", "build": NEW, "from": OLD, "swapped": True, "crashed": WHY, "was": "idle"}))
        if cut != "before":
            os.replace(h.app, os.path.join(h.root, "app.failed"))
        if cut == "after":
            os.replace(prev, h.app)
        with mock.patch.object(LU, "_run", lambda cmd, env: 0):
            assert h.apply(now=4000) == 0
        assert h.read("app", "VERSION").strip() == OLD and linux.load_conf(h.root)["version"] == OLD, cut
        assert_revoked_maps_stay_away(h)
        st: Any = h.state()
        assert st["state"] == "idle" and st["last"]["why"] == WHY and U.given_up(st, "0.15.0", DISCORD), (cut, st)


def test_the_old_release_without_the_command_still_gets_a_launcher():
    h = updated_home()
    os.remove(h.conf["launcher"])
    with contextlib.redirect_stderr(io.StringIO()) as err:
        assert take_back(h, rc=2) == OLD
    assert "did not write its own launcher" in err.getvalue() and "linux.py --install" in open(h.conf["launcher"]).read()


def test_an_older_release_takes_its_own_entries():
    """It may not know the names that the newer one used: none of those stays, for nobody would remove them."""
    for rc in (0, 2):
        h = updated_home(desktop_id=None)
        with mock.patch.dict(os.environ, {"XDG_DATA_HOME": os.path.join(h.t, "share"), "XDG_CONFIG_HOME": os.path.join(h.t, "config")}):
            conf = dict(linux.load_conf(h.root), menu_entry="discord.desktop", menu_icon="discord")
            linux.save_conf(h.root, conf)
            linux.write_desktop(h.root, h.conf["launcher"], conf)
            both = sorted(linux.desktop_files(conf))

            def entries():
                return sorted(n for n in os.listdir(linux.apps_dir()) if n.endswith(".desktop"))
            assert entries() == both and "discord.desktop" in both
            with contextlib.redirect_stderr(io.StringIO()):
                assert take_back(h, rc=rc) == OLD
            # (rc 2: too old to write them by itself, so this release does)
            assert entries() == (both if rc else []), rc


def status_of(h):
    """The lines of `cinder --status` about updates: the first, and the one under it."""
    saved = linux.phoenix_sha256, linux.phoenix_release, linux.phoenix_expired, linux.discord_running, linux.runtime_load_problem, linux.folder_problem
    linux.phoenix_sha256, linux.phoenix_release, linux.phoenix_expired = (lambda p, r: "0" * 64), (lambda p: DISCORD), (lambda p: False)
    linux.discord_running, linux.runtime_load_problem, linux.folder_problem = (lambda p: False), (lambda p: None), (lambda r: None)
    try:
        with contextlib.redirect_stdout(io.StringIO()) as out:
            linux.status(h.root)
    finally:
        (linux.phoenix_sha256, linux.phoenix_release, linux.phoenix_expired, linux.discord_running, linux.runtime_load_problem,
         linux.folder_problem) = saved
    lines = out.getvalue().splitlines()
    at = next(i for i, line in enumerate(lines) if line.startswith("  updates "))
    return re.sub(r", checked [0-9TZ:-]+", "", lines[at]), "".join(line.strip() for line in lines[at + 1:at + 2] if line.startswith("       "))


def test_status_names_a_release_that_was_taken_back_once():
    h = updated_home()
    take_back(h)
    assert status_of(h) == (f"  updates    auto: Cinder 0.15.0 was taken back: {WHY}; waiting for a newer release or Discord build", "")


def test_status_says_once_why_an_install_failed_and_when_the_next_try_is():
    now = time.time()
    h = staged_home()
    h.install_rc = 4
    h.apply(now=now)
    clock = time.strftime("%H:%M", time.localtime(now + LU.RETRY_EVERY))
    why = "the install of Cinder 0.15.0 was rolled back: its install exited with 4"
    assert status_of(h) == (f"  updates    auto: Cinder 0.15.0 is tried again at the first start after {clock}", why)
    U.update_state(h.paths, lambda st: st.update(error="could not read the release manifest: no network"))
    assert status_of(h) == (f"  updates    auto: Cinder 0.15.0 is tried again at the first start after {clock}; could not read the release manifest: no network", why)
    U.update_state(h.paths, lambda st: st.update(error=None, retry_after=now - 1))     # that time has come
    assert status_of(h) == ("  updates    auto: Cinder 0.15.0 is downloaded: it goes in at the next start", why)
    U.update_state(h.paths, lambda st: st.update(retry_after=now + 1000))
    for mode in ("off", "notify"):                                         # (nobody has said yes to it)
        U.write_json(h.paths.config, {"updates": mode})
        assert mode in status_of(h)[0] and "tried again" not in status_of(h)[0]
    U.write_json(h.paths.config, {"updates": "auto"})
    for n in range(1, LU.APPLY_TRIES):
        h.apply(now=now + n * 10000)
    assert status_of(h) == ("  updates    auto: Cinder 0.15.0 could not be installed 3 times (its install exited with 4); "
                            "waiting for a newer release or Discord build", "")
    h.tick(Web(), now=now + 10 * LU.CHECK_EVERY)
    line, more = status_of(h)
    assert "up to date" not in line and line.count("exited with 4") == 1 and line.endswith("or Discord build") and not more, (line, more)


def test_update_now_during_a_background_download_does_not_replace_the_active_stage():
    h = Home("auto")
    other = Web()

    class Download(Web):
        def open(self, url, timeout=60):
            if url.endswith("/install.sh"):
                # A second check would remove the first download and unpack into the same folder.
                with contextlib.redirect_stdout(io.StringIO()):
                    LU.want(h.root, h.lx(), opener=other.open)
                assert not other.asked and os.path.isfile(h.paths.request)
            return super().open(url, timeout)

    w = Download()
    h.tick(w, now=1000)
    assert h.state()["state"] == "staged" and staged_build(h) == NEW, h.state()
    assert not os.path.exists(h.paths.request) and LU.wanted_here(h.state())
    assert w.asked.count(BASE + "/install.sh") == 1


def test_update_now_during_a_notify_check_uses_the_next_manifest():
    h = Home("notify")
    other = Web()

    def update_now():
        with contextlib.redirect_stdout(io.StringIO()):
            LU.want(h.root, h.lx(), opener=other.open)

    w = Racing(update_now)
    h.tick(w, now=1000)
    assert not other.asked and w.asked.count(BASE + "/manifest.json") == 2
    assert h.state()["state"] == "staged" and h.state()["wanted_for"] == {"version": "0.15.0", "build": NEW}
    assert not os.path.exists(h.paths.request)


def test_update_now_and_the_mode_from_the_command_line():
    h = Home("notify")
    out = io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
        assert LU.want(h.root, h.lx(), opener=Web().open, tell=lambda *a: h.told.append(a)) == 0
    assert "0.15.0 is ready" in out.getvalue() and h.state()["state"] == "staged" and h.state()["wanted"]
    assert h.apply(now=time.time()) == LU.EXIT_RELAUNCH   # notify mode, but asked for
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
        LU.want(h.root, h.lx(), opener=Web().open)
    assert NEW + " is up to date" in out.getvalue(), out.getvalue()
    with contextlib.redirect_stderr(io.StringIO()):
        assert LU.set_mode(h.root, "auto") == 0
    assert U.read_json(h.paths.config)["updates"] == "auto"
    with contextlib.suppress(SystemExit):
        LU.set_mode(h.root, "sometimes")
        raise AssertionError("took a mode that is not one")
    c = Home(source="/src/cinder")
    with contextlib.suppress(SystemExit):
        LU.want(c.root, c.lx(), opener=Web().open)
        raise AssertionError("a checkout install was offered a release")


def want(h, web):
    out = io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
        rc = LU.want(h.root, h.lx(), opener=web.open, tell=lambda *a: h.told.append(a))
    return rc, out.getvalue()


def test_update_now_works_with_updates_off():
    """--status names the command then too. It is a yes for this release only, and updates stay off."""
    h = Home("off")
    rc, out = want(h, Web())
    assert rc == 0 and "0.15.0 is ready" in out and h.state()["state"] == "staged" and "Discord starts" in out, out
    assert "it goes in at the next start" in status_of(h)[0], status_of(h)
    w = Web()
    h.tick(w, now=time.time() + 10 * LU.CHECK_EVERY)                          # (still nobody looks by itself)
    assert not w.asked and h.apply(now=time.time()) == LU.EXIT_RELAUNCH and h.read("app", "VERSION").strip() == NEW
    assert U.read_json(h.paths.config)["updates"] == "off" and not h.state().get("wanted")
    # a yes from before "off" is none
    h = Home("notify")
    assert want(h, Web())[0] == 0
    U.write_json(h.paths.config, {"updates": "off"})
    assert h.apply(now=time.time()) == 0 and not h.runs and "updates are off" in status_of(h)[0]
    assert want(h, Web())[0] == 0 and h.apply(now=time.time()) == LU.EXIT_RELAUNCH


def test_update_now_that_got_nothing_fails():
    wrong = Web()
    for f in wrong.manifest["files"]:
        if f["role"] == "bundle":
            f["arch"] = "aarch64"
    gone = Web()
    del gone.files["install.sh"]
    for w, why in ((wrong, "the release has no bundle for linux-x86_64"), (gone, "could not download"), (Web(unlisted="pause", builds=()), "does not list Discord")):
        for mode in ("notify", "off"):
            rc, out = want(Home(mode), w)
            assert rc == 1 and why in out, (mode, out)
    h = Home("notify")
    assert want(h, Web(version="0.14.0", build=OLD)) == (0, f"Cinder {OLD} is up to date.\n")


def test_updates_alone_says_the_mode():
    for text, mode in ((None, "auto"), ('{"updates": "notify"}', "notify"), ('{"updates": "off"}', "off"), ("{", "notify")):
        h = Home(None)
        os.chmod(h.root, 0o700)
        if text:
            write(h.paths.config, text)
        r = subprocess.run([sys.executable, os.path.join(PATCHER, "linux.py"), "--updates"], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                           env={**os.environ, "HOME": h.t, "CINDER_DATA_DIR": h.root})
        assert r.returncode == 0 and f"(updates: {mode})" in r.stdout and "--updates auto, notify or off" in r.stdout, (text, r)
        assert (open(h.paths.config).read() if text else os.path.exists(h.paths.config)) == (text or False)


def test_status_says_the_mode_that_counts():
    for text, mode, rest in ((None, "auto", "it goes in at the next start"), ('{"updates": "auto"}', "auto", "it goes in at the next start"),
                             ('{"updates": "notify"}', "notify", "--update-now installs it"), ('{"upd', "notify", "--update-now installs it"),
                             ('{"updates": "off"}', "off", "updates are off")):
        h = staged_home(None)
        if text:
            write(h.paths.config, text)
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()), \
                mock.patch.multiple(linux, phoenix_sha256=lambda p, r: "0" * 64, phoenix_release=lambda p: DISCORD, phoenix_expired=lambda p: False,
                                    discord_running=lambda p: False, runtime_load_problem=lambda p: None, folder_problem=lambda r: None):
            linux.status(h.root)
        line, = (x for x in out.getvalue().splitlines() if x.strip().startswith("updates "))
        assert line.split()[1] == mode + ":" and "0.15.0 is downloaded" in line and rest in line, line
        assert rest.startswith("it goes") or "at the next start" not in line, line
    r = subprocess.run([sys.executable, os.path.join(PATCHER, "linux.py"), "--help"], env={**os.environ, "HOME": h.t}, stdout=subprocess.PIPE, text=True)
    assert "auto (the default: install)" in " ".join(r.stdout.split())


def test_one_round_at_a_time():
    h = Home("auto")
    w = Web()
    with U.file_lock(h.paths.lock):
        assert h.tick(w, now=1000) == 0 and not w.asked   # another round runs
    h.tick(w, now=1000)
    assert w.asked and h.state()["state"] == "staged"


SHOWN = {"version": "0.15.0", "build": NEW}   # what the Updater page sends with Update now and Restart


def test_install_clicked_while_busy_finishes_without_another_start():
    for request, build in ((SHOWN, NEW), (SHOWN, REPLACEMENT), ({}, NEW)):
        h = Home("notify")
        h.tick(Web(), now=1000)
        click = Web(build=build)

        def install():
            U.write_json(h.paths.request, {"action": "install", **request})
            h.tick(click, now=1001 + LU.CHECK_EVERY)   # the check started by the Updater page
            assert not click.asked and os.path.isfile(h.paths.request)

        w = Racing(install, build=build)
        h.tick(w, now=1000 + LU.CHECK_EVERY)
        assert not os.path.exists(h.paths.request)
        st = h.state()
        if request == SHOWN and build == NEW:
            assert st["state"] == "staged" and st["wanted_for"] == SHOWN
            assert staged_build(h) == NEW
        else:
            assert st["state"] == "available" and not st.get("wanted") and not st.get("wanted_for")
            assert not os.path.exists(h.paths.stage("0.15.0"))
            assert h.apply(now=1002 + LU.CHECK_EVERY) == 0 and not h.runs


def test_a_repeated_click_during_the_follow_up_does_not_start_a_third_check():
    h = Home("notify")
    h.tick(Web(), now=1000)

    class DoubleClick(Web):
        def open(self, url, timeout=60):
            if url == BASE + "/manifest.json" and self.asked.count(url) < 2:
                U.write_json(h.paths.request, {"action": "install", **SHOWN})
            return super().open(url, timeout)

    w = DoubleClick()
    h.tick(w, now=1000 + LU.CHECK_EVERY)
    assert w.asked.count(BASE + "/manifest.json") == 2 and not os.path.exists(h.paths.request)
    assert h.state()["state"] == "staged" and h.state()["wanted_for"] == SHOWN


def test_restart_marks_the_release_without_a_check():
    h = Home("notify")
    U.write_json(h.paths.request, {"action": "install", **SHOWN})
    h.tick(Web(), now=1000)
    assert h.state()["state"] == "staged"
    w = Web()
    U.write_json(h.paths.request, {"action": "restart", **SHOWN})
    h.tick(w, now=1060)   # (the Updater page's Restart: Discord is closing to install it)
    assert not w.asked and h.state()["state"] == "staged" and not os.path.exists(h.paths.request)
    assert h.state().get("wanted_for") == SHOWN


def test_a_restart_for_another_build_than_the_staged_one_installs_nothing():
    h = Home("notify")
    U.write_json(h.paths.request, {"action": "install", **SHOWN})
    h.tick(Web(), now=1000)
    # the page was drawn for +replacement (a check saw it), and update.json went back to +def
    U.write_json(h.paths.request, {"action": "restart", "version": "0.15.0", "build": REPLACEMENT})
    h.tick(Web(), now=1060)
    assert not h.state().get("wanted") and h.state()["state"] == "staged"
    assert h.apply(now=1070) == 0 and not h.runs


def helper_line(start):
    """A /bin/sh line of updater_native.cpp: what comes before each, then the one that begins with start."""
    with open(os.path.join(REPO, "runtime", "core", "updater_native.cpp"), encoding="utf-8") as f:
        native = f.read()
    line = ""
    for at in (native.index("kRunLogged ="), native.index(start, native.index("kRunLogged +"))):
        text = re.match(r'(?:[^"]*"(?:[^"\\]|\\.)*")+?;', native[at - 1:], re.S)
        assert text, start
        line += "".join(re.findall(r'"((?:[^"\\]|\\.)*)"', text[0])).replace('\\"', '"')
    return line


SAYS = ("import json, sys\nprint(json.dumps(sys.argv[1:]))\n"
        "print('from https://site.example/SECRET in /home/SECRET/x', file=sys.stderr)\n"  # private-check: ok, made up
        "open(__file__ + '.ran', 'w').close()\n")


def run_helpers(t):
    """Runs both lines in the folder t, with a stand-in for linux.py. Returns what linux.py was started with."""
    if not shutil.which("sh"):
        raise unittest.SkipTest("no sh")
    with subprocess.Popen([sys.executable, "-c", ""]) as p:   # (a process that is gone: Discord has closed)
        p.wait()
    data, app = os.path.join(t, "da ta"), os.path.join(t, "a b")
    os.makedirs(data, exist_ok=True)
    cli = write(os.path.join(app, "linux.py"), SAYS)
    shutil.copy(os.path.join(REPO, "patcher", "buildinfo.py"), app)
    launcher = write(os.path.join(app, "cinder"), b"#!/bin/sh\n: >\"$0.ran\"\n")
    os.chmod(launcher, 0o755)
    for start, more in (('"run --update-check', []), ('"while kill -0', [str(p.pid), launcher, "0.15.0", NEW])):
        said = subprocess.run(["sh", "-c", helper_line(start), sys.executable, cli.replace(os.sep, "/"), data, *more],
                              capture_output=True, text=True, timeout=60)
        assert said.returncode == 0 and "SECRET" not in said.stdout + said.stderr, said
        assert os.path.exists(cli + ".ran"), start     # whatever happens to the log
        os.remove(cli + ".ran")
    assert os.path.exists(launcher + ".ran")           # and Discord comes back
    return ["--update-check"], ["--apply-staged", "--after-pid", str(p.pid), "--restart-for", "0.15.0", NEW]


def test_the_helpers_of_the_updater_page_write_a_clean_log():
    with tempfile.TemporaryDirectory() as t:
        want = run_helpers(t)
        with open(os.path.join(t, "da ta", "launcher.log"), encoding="utf-8") as f:
            text = f.read()
        lines = text.replace("\r", "").splitlines(keepends=True)
        assert lines[0] == linux.buildinfo.LOG_FIRST and "SECRET" not in text, text
        assert [json.loads(line) for line in lines if line.startswith("[")] == list(want), text
        assert text.count("https://site.example in /home/~/x") == 2, text  # private-check: ok, made up
        assert os.listdir(os.path.join(t, "da ta", "runtime")) == []


def test_the_helpers_of_the_updater_page_never_write_through_a_link():
    for link in (os.link, os.symlink):
        with tempfile.TemporaryDirectory() as t:
            mine = write(os.path.join(t, "mine.txt"), "my own letter\n")
            os.makedirs(os.path.join(t, "da ta"))
            try:
                link(mine, os.path.join(t, "da ta", "launcher.log"))
            except OSError:
                continue       # (Windows without the right to make one)
            run_helpers(t)
            with open(mine, encoding="utf-8") as f:
                assert f.read() == "my own letter\n"
            assert os.listdir(os.path.join(t, "da ta", "runtime")) == []


def test_an_update_from_the_page_goes_on_without_a_log():
    for blocked in ("launcher.log/x", "runtime"):      # a folder where the log should be; no folder for what is said
        with tempfile.TemporaryDirectory() as t:
            write(os.path.join(t, "da ta", *blocked.split("/")), "in the way\n")
            run_helpers(t)
            with open(os.path.join(t, "da ta", *blocked.split("/")), encoding="utf-8") as f:
                assert f.read() == "in the way\n"
            assert os.path.isdir(os.path.join(t, "da ta", "launcher.log")) == (blocked != "runtime")


def test_restart_waits_for_the_rest_of_discord():
    h = staged_home()
    seen = iter([True, True, False])
    lx = h.lx()
    lx.discord_running = lambda p: next(seen, False)
    saved = LU.wait_exit
    LU.wait_exit = lambda pid, **k: None
    try:
        assert LU.apply_staged(h.root, lx, run=h.install, now=2000, after_pid=12345, tell=lambda *a: None) == LU.EXIT_RELAUNCH
    finally:
        LU.wait_exit = saved
    assert len(h.runs) == 1 and h.read("app", "VERSION").strip() == NEW


def test_restart_installs_no_stage_of_another_build():
    h = Home("notify")
    U.write_json(h.paths.request, {"action": "install", **SHOWN})
    h.tick(Web(), now=1000)
    assert h.state()["state"] == "staged" and h.state().get("wanted_for") == {"version": "0.15.0", "build": NEW}
    saved = LU.wait_exit

    def closing(pid, **k):   # while Discord closes, a check finds the release under another build
        U.update_state(h.paths, lambda st: st.update(latest_build=REPLACEMENT))
    LU.wait_exit = closing
    try:
        assert LU.apply_staged(h.root, h.lx(), run=h.install, now=2000, after_pid=12345, tell=lambda *a: None) == 0
    finally:
        LU.wait_exit = saved
    assert not h.runs and h.read("app", "VERSION").strip() == OLD


# ---------------------------------------------------------------- linux.py around it

def test_launcher_text():
    with tempfile.TemporaryDirectory() as t:
        conf = {"python": "/usr/bin/python3", "cli": "/a/linux.py", "phoenix": "/p/discord", "runtime": "/a/libcinder.so",
                "launcher": os.path.join(t, "cinder"), "desktop_id": "none"}
        text = open(linux.write_launcher(conf, t)).read()
    # the updater's exit code is kept before its output goes into the log, and then decides about the restart
    apply = text[text.index("--apply-staged"):].splitlines()
    assert [line.strip() for line in apply[1:3]] == ["rc=$?", 'say "$said"'] and apply[3].strip().startswith(f"[ $rc = {LU.EXIT_RELAUNCH} ] ")
    assert linux.EXIT_RELAUNCH == LU.EXIT_RELAUNCH
    assert f"$age -lt {LU.CHECK_EVERY} ]" in text and linux.CHECK_EVERY == LU.CHECK_EVERY and "--update-check" in text
    assert "|--update-now|--updates|" in text
    # the update comes before the pause and the scan (it may lift the pause and changes the runtime)
    assert text.index("--apply-staged") < text.index('"$data/paused"') < text.index('"$cli" --scan-only')


def test_the_bundle_carries_the_shared_updater():
    sys.path.insert(0, os.path.join(REPO, "install"))
    sys.path.insert(0, os.path.join(REPO, "install", "tests"))
    import make_manifest
    from make_fixtures import ELF_X64, linux_elf, version_js
    with tempfile.TemporaryDirectory() as t:
        for rel, data in (("runtime/out/libcinder.so", linux_elf(ELF_X64 + version_js("0.9.0+test"), library=True)),
                          ("runtime/out/libcinder.so.debug", linux_elf(library=True, debug=True)), ("scanner/out/cinder-scan",
                          b"\x7fELF\x02\x01" + b"\0" * 10 + b"\x02\x00\x3e\x00" + b"\0" * 44), ("LICENSE", b"l"),
                          ("THIRD_PARTY_NOTICES.md", b"n"), ("patcher/linux.py", b"#"), ("patcher/linux_update.py", b"#"),
                          ("launcher/updater.py", b"# shared")):
            write(os.path.join(t, rel), data)
        saved = make_manifest.REPO, make_manifest.cinder_version
        make_manifest.REPO, make_manifest.cinder_version = t, (lambda: ("0.9.0", "0.9.0+test"))
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                make_manifest.collect(os.path.join(t, "dist"))
        finally:
            make_manifest.REPO, make_manifest.cinder_version = saved
        with tarfile.open(os.path.join(t, "dist", "cinder-linux-x86_64.tar.gz")) as tf:
            names = tf.getnames()
            assert "patcher/updater.py" in names and "patcher/linux_update.py" in names, names
            assert tf.extractfile("patcher/updater.py").read() == b"# shared"


def test_a_fresh_install_drops_self_update_state_but_the_self_update_keeps_it():
    sys.path.insert(0, os.path.join(PATCHER, "tests"))
    import linux_home as T
    # (older: a Cinder from before the self-update, installed over a newer one and uninstalled, knew app and not these. No app.prev
    # either, once an update's old app was gone)
    for keep, older in ((False, False), (False, True), (True, False)):
        with T.temp_home() as th:
            if not older:
                write(os.path.join(th.root, "app.prev", "libcinder.so"), b"\x7fELF old")
                write(os.path.join(th.root, "app.prev", "patcher", "linux.py"), "# old")
            write(os.path.join(th.root, "updates", "0.15.0", "staged.json"), "{}")
            write(os.path.join(th.root, "updates", "0.15.0", "bundle", "patcher", "linux.py"), "# staged")
            for f in ("update.json", "update-request.json", "linux.json.prev"):
                write(os.path.join(th.root, f), "{}")
            if keep:
                os.environ["CINDER_SELF_UPDATE"] = "1"
            with contextlib.redirect_stderr(io.StringIO()):
                T.fake_install(th, checkout=False)
            there = [n for n in ("app.prev", "updates", "update.json", "update-request.json", "linux.json.prev")
                     if os.path.exists(os.path.join(th.root, n))]
            assert there == ([] if not keep else ["app.prev", "updates", "update.json", "update-request.json", "linux.json.prev"]), (keep, there)
            assert not os.path.exists(os.path.join(th.root, "app.kept"))
            # the installed app can import linux_update's shared half
            assert os.path.isfile(os.path.join(th.root, "app", "patcher", "updater.py"))


def test_a_fresh_install_leaves_what_is_not_cinders_in_the_updates_places():
    sys.path.insert(0, os.path.join(PATCHER, "tests"))
    import linux_home as T
    with T.temp_home() as th:
        theirs = [write(os.path.join(th.root, d, "x", "notes.txt"), "mine") for d in ("app.prev", "updates")]
        linux.mark(th.root)   # (Cinder's folder, with files of the user's in it; without a proof nothing is installed there)
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            T.fake_install(th, checkout=False)
        assert all(os.path.isfile(p) for p in theirs) and os.path.isfile(os.path.join(th.root, "app", "VERSION"))
        assert os.path.join(th.root, "app.prev") in err.getvalue(), err.getvalue()


def test_uninstall_removes_the_self_update_files():
    sys.path.insert(0, os.path.join(PATCHER, "tests"))
    import linux_home as T
    with T.temp_home() as th:
        with contextlib.redirect_stderr(io.StringIO()):
            T.fake_install(th, checkout=True)
        for d in ("app.prev", "updates/0.15.0"):
            os.makedirs(os.path.join(th.root, d))
        for f in ("update.json", "update.json.lock", "update-request.json", "update.lock", "launcher.json"):
            write(os.path.join(th.root, f), "{}")
        saved = linux.discord_running
        linux.discord_running = lambda p: False
        try:
            with contextlib.redirect_stderr(io.StringIO()):
                linux.uninstall(th.root, purge=False, force=False)
        finally:
            linux.discord_running = saved
        left = set(os.listdir(th.root))
        assert not left & {"app.prev", "updates", "update.json", "update.json.lock", "update-request.json", "update.lock",
                           "launcher.json"}, left


# ---------------------------------------------------------------- the launcher script (Linux)

STAND_IN = """import os, sys
log = os.path.join(os.environ["T"], "calls")
with open(log, "a") as f:
    f.write(" ".join(sys.argv[1:]) + "\\n")
if sys.argv[1:] == ["--apply-staged"] and not os.path.exists(os.path.join(os.environ["T"], "applied")):
    open(os.path.join(os.environ["T"], "applied"), "w").close()
    sys.exit(6)
"""


def test_shell_applies_then_starts_again_and_checks_in_the_background():
    if sys.platform != "linux" or not shutil.which("sh"):
        raise unittest.SkipTest("the shell launcher runs on Linux")
    with tempfile.TemporaryDirectory() as t:
        root = os.path.join(t, "data")
        os.mkdir(root, 0o700)
        phoenix = write(os.path.join(t, "discord"), "#!/bin/sh\necho ran >>\"$T/runs\"\n")
        os.chmod(phoenix, 0o755)
        runtime = write(os.path.join(t, "libcinder.so"), b"\x7fELF")
        write(os.path.join(root, "runtime", "libcinder.so"), b"\x7fELF")
        write(os.path.join(root, "runtime", "vp-symbols.json"), "{}")
        write(os.path.join(root, "runtime", "stamp"), linux.stamp(phoenix, runtime))
        write(os.path.join(root, "install.sh"), "#!/bin/sh\nexit 0\n")
        write(os.path.join(root, "update.json"), json.dumps({"state": "staged"}, indent=1))
        cli = write(os.path.join(t, "stand_in.py"), STAND_IN)
        conf = {"launcher": os.path.join(t, "cinder"), "python": sys.executable, "cli": cli, "phoenix": phoenix,
                "runtime": runtime, "desktop_id": "none"}
        launcher = linux.write_launcher(conf, root)
        env = {k: v for k, v in os.environ.items() if k not in ("LD_PRELOAD", "CINDER_DATA_DIR")}
        env.update(T=t, HOME=t)
        os.utime(os.path.join(root, "update.json"), (time.time() - 7 * 3600, time.time() - 7 * 3600))
        r = subprocess.run([launcher], env=env, capture_output=True, text=True, timeout=60)
        assert r.returncode == 0 and open(os.path.join(t, "runs")).read() == "ran\n", r
        deadline = time.time() + 10
        while time.time() < deadline and "--update-check" not in open(os.path.join(t, "calls")).read():
            time.sleep(0.1)
        calls = open(os.path.join(t, "calls")).read().splitlines()
        # applied (exit 6: the script starts again), applied again (nothing to do), the check in the background
        assert calls.count("--apply-staged") == 2 and "--update-check" in calls, calls


def _updates(h):
    return sorted(os.listdir(h.paths.updates)) if os.path.isdir(h.paths.updates) else []


def test_a_failed_download_leaves_no_folder():
    # the bundle checks out, install.sh (downloaded after it) doesn't: nothing of either is left
    for broken in ("size", "sha"):
        h = Home("auto")
        w = Web()
        good = w.files["install.sh"]
        w.files["install.sh"] = good + b"x" if broken == "size" else b"X" * len(good)
        h.tick(w, now=1000)
        st = h.state()
        assert st["state"] == "failed", st
        assert _updates(h) == [], (broken, _updates(h))


def test_a_failed_download_leaves_the_staged_release_alone():
    h = Home("auto")
    h.tick(Web(), now=1000)
    assert LU.staged(h.paths, "0.15.0") and _updates(h) == ["0.15.0"]
    w = Web(version="0.16.0")
    w.files["install.sh"] = b"X"
    try:
        LU.stage(h.paths, w.manifest, BASE, w.open)
    except ValueError:
        pass
    else:
        raise AssertionError("a bad download was staged")
    assert _updates(h) == ["0.15.0"] and LU.staged(h.paths, "0.15.0")


def test_a_download_that_cannot_be_put_in_place_leaves_the_staged_release_usable():
    # the old stage cannot be moved aside, or the new one cannot take its place
    for stuck in ("0.15.0", ".new-0.15.0"):
        h = Home("auto")
        h.tick(Web(), now=1000)
        rename = U._rename

        def blocked(src, dst, *a, **k):
            if os.path.basename(src) == stuck:
                raise PermissionError("in use")
            return rename(src, dst, *a, **k)
        U._rename = blocked
        try:
            h.tick(Web(build=REPLACEMENT), now=1000 + LU.CHECK_EVERY)
        finally:
            U._rename = rename
        assert h.state()["state"] == "failed" and "in use" in h.state()["error"], (stuck, h.state())
        assert _updates(h) == ["0.15.0"] and LU.staged(h.paths, "0.15.0", NEW), stuck   # as it was
        assert LU.staged(h.paths, "0.15.0", REPLACEMENT) is None
        h.tick(Web(build=REPLACEMENT), now=1000 + 2 * LU.CHECK_EVERY)
        assert h.state()["state"] == "staged" and staged_build(h) == REPLACEMENT, stuck
        assert h.apply(now=2000 + 2 * LU.CHECK_EVERY) == LU.EXIT_RELAUNCH


def next_start(paths):
    U.clean_stages(paths, validate=LU.staged_latest, intact=LU._intact)


def test_a_record_that_fails_leaves_one_download_that_is_ready():
    # the write of the new receipt or of "staged" fails, is lost, or update.json can't be opened from then on
    for what in ("receipt", "staged"):
        for how in ("full disk", "lost", "unreadable"):
            h = Home("auto")
            h.tick(Web(), now=1000)
            U.save_state(h.paths, dict(h.state(), latest_build=REPLACEMENT))      # (what the check before it leaves)
            before, write_json, hit, where = h.state(), U.write_json, [], (what, how)

            def write_(path, obj):
                if path == h.paths.state and not hit and (obj["state"] == "staged" if what == "staged" else
                                                          obj["stage_sha256"] != before["stage_sha256"]):
                    hit.append(how)
                    if how == "full disk":
                        raise OSError(28, "No space left on device")
                    if how == "lost":
                        return None
                return write_json(path, obj)

            def opened(path, *a, **k):
                if hit and how == "unreadable" and path == h.paths.state:
                    raise PermissionError("in use")
                return open(path, *a, **k)
            w = Web(build=REPLACEMENT)
            with mock.patch.object(U, "write_json", write_), mock.patch.object(U, "open", opened, create=True):
                try:
                    LU.stage(h.paths, w.manifest, BASE, w.open)
                except OSError as e:
                    assert "could not record the download" in str(e) or "could not read update.json" in str(e), where
            assert hit, where
            next_start(h.paths)
            assert _updates(h) == ["0.15.0"], (where, _updates(h))
            assert LU.staged(h.paths, "0.15.0", REPLACEMENT if what == "staged" else NEW), where
            assert h.state()["latest_build"] == REPLACEMENT, where      # nothing else in it is lost
            h.tick(w, now=1001)
            h.tick(w, now=1000 + LU.CHECK_EVERY)
            assert h.state()["state"] == "staged" and staged_build(h) == REPLACEMENT, (where, h.state())
            assert h.apply(now=2000 + LU.CHECK_EVERY) == LU.EXIT_RELAUNCH, where


def power_cuts(home, action, after):
    """Runs action, and copies home before and after every step of it that changes a file, also with a deletion
    half done: what is there when the computer goes off at that moment. (An exception would not do: new_stage
    cleans up after one.) Then after(copy, step) for each copy. Returns the steps."""
    copies, base, depth = [], tempfile.mkdtemp(), []

    def copy(step):
        to = os.path.join(base, str(len(copies)))
        copytree(home, to, ignore=shutil.ignore_patterns("*.lock"))     # (Windows doesn't let anybody read those)
        copies.append((to, step))
        return to

    def watched(name, f):
        def call(*a, **k):
            if depth or not str(a[0]).startswith(home):
                return f(*a, **k)
            depth.append(name)
            try:
                step = f"{name} {' '.join(os.path.basename(str(x)) for x in a[:2] if isinstance(x, str))}"
                copy("before " + step)
                if name == "rmtree" and os.path.isdir(a[0]):
                    for half in ("staged.json", "app", "bundle"):       # (in whatever order the names come)
                        part = os.path.join(copy(f"in {step}, without {half}"), os.path.relpath(a[0], home), half)
                        if os.path.isdir(part):
                            rmtree(part)
                        elif os.path.exists(part):
                            os.remove(part)
                try:
                    return f(*a, **k)
                finally:
                    copy("after " + step)
            finally:
                depth.pop()
        return call
    copytree, rmtree = shutil.copytree, shutil.rmtree
    spots = [(shutil, "rmtree"), (os, "makedirs"), (os, "replace"), (U, "write_json")]
    saved = [getattr(o, n) for o, n in spots]
    for (o, n), f in zip(spots, saved):
        setattr(o, n, watched(n, f))
    try:
        with contextlib.suppress(OSError):
            action()
    finally:
        for (o, n), f in zip(spots, saved):
            setattr(o, n, f)
    for to, step in copies:
        after(to, step)
    rmtree(base)
    return [step for _, step in copies]


def test_a_power_cut_at_any_step_of_the_swap_loses_no_download():
    h = Home("auto")
    h.tick(Web(), now=1000)
    U.save_state(h.paths, dict(h.state(), latest_build=REPLACEMENT))      # (what the check before it leaves)
    w, ends = Web(build=REPLACEMENT), []

    def one(root, step):
        paths = U.Paths(root)
        next_start(paths)
        assert os.listdir(paths.updates) == ["0.15.0"], (step, os.listdir(paths.updates))
        s = LU.staged(paths, "0.15.0")      # (checks the receipt and every file)
        assert s, step
        return s["build"]

    def again(root, step):
        made = tempfile.mkdtemp()
        copy = os.path.join(made, "data")
        shutil.copytree(root, copy)
        build = one(copy, step)
        ends.append(build)
        power_cuts(root, lambda: next_start(U.Paths(root)),
                   lambda inner, at: check(one(inner, (step, at)) == build, (step, at)))
        shutil.rmtree(made)

    def check(ok, what):
        assert ok, what
    steps = power_cuts(h.root, lambda: LU.stage(h.paths, w.manifest, BASE, w.open), again)
    assert "after replace 0.15.0 .old-0.15.0" in steps and "after replace .new-0.15.0 0.15.0" in steps, steps
    assert ends == sorted(ends, key=[NEW, REPLACEMENT].index) and set(ends) == {NEW, REPLACEMENT}


CUT = """
import os, sys
sys.path[:0] = sys.argv[1:3]
import test_linux_update as T
T.setUpModule()     # (this process signs and trusts with the made-up key too)
paths, cut, rename = T.U.Paths(sys.argv[3]), int(sys.argv[4]), T.U._rename

def counted(src, dst, *a):
    global cut
    if not cut:
        os._exit(9)
    cut -= 1
    rename(src, dst, *a)
    if not cut:
        os._exit(9)
T.U._rename = counted
w = T.Web(build=T.REPLACEMENT)
T.LU.stage(paths, w.manifest, T.BASE, w.open)
"""


def test_a_killed_process_leaves_the_new_download_ready():
    # really killed after its receipt is recorded: before, between and after the two renames
    here = os.path.dirname(os.path.abspath(__file__))
    for n, left in enumerate(([".new-0.15.0", "0.15.0"], [".new-0.15.0", ".old-0.15.0"], [".old-0.15.0", "0.15.0"])):
        h = Home("notify")
        h.tick(Web(), now=1000)
        U.write_json(h.paths.request, {"action": "install", "version": "0.15.0", "build": NEW})
        h.tick(Web(), now=1001)
        assert h.state()["state"] == "staged", h.state()
        # the release came out again, and the user asked for that one
        U.save_state(h.paths, dict(h.state(), state="available", latest_build=REPLACEMENT, wanted=True,
                                   wanted_for={"version": "0.15.0", "build": REPLACEMENT}))
        r = subprocess.run([sys.executable, "-c", CUT, here, PATCHER, h.root, str(n)], timeout=120)
        assert r.returncode == 9 and _updates(h) == left, (n, r.returncode, _updates(h))
        w = Web(build=REPLACEMENT)
        h.tick(w, now=1002)
        assert not w.asked and _updates(h) == ["0.15.0"], (n, _updates(h))       # nothing is downloaded again
        assert h.state()["state"] == "staged" and LU.staged(h.paths, "0.15.0", REPLACEMENT), (n, h.state())
        assert h.apply(now=1003) == LU.EXIT_RELAUNCH, n       # as the user asked


def test_the_next_start_cleans_a_download_cut_short():
    h = Home("auto")
    h.tick(Web(), now=1000)
    for name in ("0.16.0.new", "0.14.0"):
        os.makedirs(os.path.join(h.paths.updates, name, "files"))
    h.tick(Web(), now=1001)
    assert _updates(h) == ["0.15.0"] and LU.staged(h.paths, "0.15.0")


def _due(h, minutes):
    """What the launcher script says this long after the last round: is a check due?"""
    functions = re.findall(r"(?s)\nfresh\(\) .*?\n}\n", open(h.conf["launcher"]).read())[0]
    write(os.path.join(h.root, "discord.json"), "{}")   # (looked at just now)
    at = os.stat(h.paths.state).st_mtime
    os.utime(h.paths.state, (at - minutes * 60, at - minutes * 60))
    try:
        return subprocess.run(["sh", "-c", f"data='{h.root}'\n{functions}\ncheck_due"], timeout=60).returncode == 0
    finally:
        os.utime(h.paths.state, (at, at))


@unittest.skipUnless(sys.platform == "linux", "the shell launcher runs on Linux")
def test_the_launcher_comes_back_soon_after_a_check_that_did_not_end_well():
    """Discord opens at login, before the network is up, and is quit before six hours have passed. Day after day."""
    def offline(url, timeout=60):
        raise OSError("Name or service not known")
    h = Home("auto")
    LU.tick(h.root, h.lx(), opener=offline, now=1000, tell=lambda *a: None)
    assert h.state()["state"] == "failed" and not _due(h, 10) and _due(h, 30)
    # A look that comes for something else meanwhile (Discord's own end) doesn't put it off.
    LU.tick(h.root, h.lx(), opener=offline, now=1000 + 20 * 60, tell=lambda *a: None)
    assert h.state()["checked_at"] == 1000 and not _due(h, 1) and _due(h, 10)
    h.tick(Web(), now=1000 + 30 * 60)
    assert h.state()["state"] == "staged" and not _due(h, 30) and _due(h, 361)


@unittest.skipUnless(sys.platform == "linux", "the shell launcher runs on Linux")
def test_the_launcher_comes_back_soon_after_a_check_that_was_cut_short():
    """The session ends, and nothing of the check runs any more: what it wrote before has to do."""
    class Gone(BaseException):
        pass
    for at, state in (("manifest.json", "checking"), (LU.BUNDLE, "downloading")):
        h, web = Home("auto"), Web()
        seen = []

        def cut(url, timeout=60, at=at, state=state, h=h, web=web, seen=seen):
            if at in url:
                seen.append((h.state()["state"] == state, _due(h, 10), _due(h, 30)))
                raise Gone
            return web.open(url, timeout)
        with contextlib.suppress(Gone):
            LU.tick(h.root, h.lx(), opener=cut, now=None, tell=lambda *a: None)
        assert seen == [(True, False, True)], (at, seen)


@unittest.skipUnless(sys.platform == "linux", "the shell launcher runs on Linux")
def test_the_launcher_does_not_come_back_soon_with_the_updates_off():
    def offline(url, timeout=60):
        raise OSError("Name or service not known")
    h = Home("off")
    write(h.paths.request, json.dumps({"action": "check"}))
    LU.tick(h.root, h.lx(), opener=offline, now=1000, tell=lambda *a: None)
    assert h.state()["state"] == "failed" and not _due(h, 30) and _due(h, 361)


def test_a_release_that_waits_goes_in_after_a_check_cut_short():
    def cut(url, timeout=60):
        raise SystemExit("the session ends")
    h = staged_home()
    with contextlib.suppress(SystemExit):
        LU.tick(h.root, h.lx(), opener=cut, now=1000 + LU.CHECK_EVERY, tell=lambda *a: None)
    assert h.apply(now=1000 + LU.CHECK_EVERY + 60) == LU.EXIT_RELAUNCH and "looking" not in h.state()


def test_a_start_that_installs_is_not_taken_for_the_check_before_it():
    """That one was cut short and left its mark. Another start has to wait from the first moment (installing_elsewhere)."""
    h = staged_home()
    U.update_state(h.paths, lambda st: st.update(looking=True))
    seen, recover = [], LU._recover
    with mock.patch.object(LU, "_recover", lambda *a: (seen.append("looking" in h.state()), recover(*a))[1]):
        assert h.apply(now=2000) == LU.EXIT_RELAUNCH
    assert seen[0] is False


def test_interrupted_check_keeps_only_the_complete_current_build():
    for damage in (None, "different build", "incomplete"):
        h = staged_home()

        if damage == "incomplete":
            os.remove(os.path.join(h.paths.stage("0.15.0"), "bundle", "cinder-scan"))
        during = "checking" if damage == "incomplete" else "staged"

        def stop(url, timeout=60):
            assert h.state()["state"] == during
            raise SystemExit("check interrupted")

        try:
            LU.check(h.paths, h.root, h.lx(), LU.config(h.paths), DISCORD, opener=stop, now=2000)
        except SystemExit as exc:
            assert str(exc) == "check interrupted"
        assert h.state()["state"] == during
        if damage == "different build":   # (an older Cinder's check: it wrote "checking" over it)
            during = "checking"
            U.save_state(h.paths, dict(h.state(), state=during, latest_build="0.15.0+replacement"))
        os.makedirs(os.path.join(h.paths.updates, ".new-0.16.0"))
        w = Web()
        h.tick(w, now=2001)
        assert not w.asked and not h.runs and h.state()["state"] == during
        assert _updates(h) == ([] if damage else ["0.15.0"]), damage
        if not damage:
            assert LU.staged_latest(h.paths, h.state())
            h.tick(w, now=2001 + LU.CHECK_EVERY)
            assert h.state()["state"] == "staged" and w.asked == [BASE + "/manifest.json"]


@contextlib.contextmanager
def unreadable(h, nth):
    """Only the nth open of update.json fails, as after a moment of wrong permissions. Yields the count of opens."""
    seen = [0]

    def locked(path, *args, **kwargs):
        if path == h.paths.state:
            seen[0] += 1
            if seen[0] == nth:
                raise PermissionError(13, "Permission denied", path)
        return open(path, *args, **kwargs)
    U.open = locked
    try:
        yield seen
    finally:
        del U.open


def _yes(h):
    U.write_json(h.paths.config, {"updates": "notify"})
    U.write_json(h.paths.request, {"action": "install", "version": "0.15.0", "build": NEW})


def _cut_short(h):
    """An install that was killed right after the new release was in."""
    def killed(cmd, env):
        h.install(cmd, env)
        raise SystemExit("killed")
    try:
        LU.apply_staged(h.root, h.lx(), run=killed, now=1500, tell=lambda *a: None)
    except SystemExit:
        pass
    assert h.state()["state"] == "applying"


def _fails(h):
    h.install_rc = 1


READERS = {   # name: (what comes before, the run whose opens fail one after the other)
    "check not due": (None, lambda h: h.tick(Web(), now=2000)),
    "check": (None, lambda h: h.tick(Web(), now=1000 + LU.CHECK_EVERY)),
    "yes": (_yes, lambda h: h.tick(Web(), now=2000)),
    "other build": (None, lambda h: h.tick(Web(build=REPLACEMENT), now=1000 + LU.CHECK_EVERY)),
    "start": (None, lambda h: h.apply(now=2000)),
    "failed install": (_fails, lambda h: h.apply(now=2000)),
    "start after a cut": (_cut_short, lambda h: h.apply(now=2000)),
    "check after a cut": (_cut_short, lambda h: h.tick(Web(), now=2000)),
}


def _ready(h):
    """Whether the download is complete, and what is installed."""
    return [n for n in _updates(h) if LU._intact(os.path.join(h.paths.updates, n), n)] == ["0.15.0"], LU.installed_build(h.root)


def test_an_update_record_that_cannot_be_read_never_costs_the_download():
    for name, (before, run) in READERS.items():
        for nth in range(1, 60):
            h = staged_home()
            if before:
                before(h)
            with unreadable(h, nth) as seen:
                run(h)
            if seen[0] < nth:   # it needs no more opens than that
                break
            where = (name, nth, h.state(), _updates(h))
            whole, have = _ready(h)
            recorded = h.state()["state"] == "idle" and have == NEW
            assert whole or recorded, where   # (also after an install whose end is not recorded)
            assert h.state().get("latest") and h.state().get("checked_at"), where   # not written over with an empty one
            assert os.path.isdir(h.app), where
            if name in ("check not due", "check", "yes"):
                assert LU.staged(h.paths, "0.15.0", NEW), where
            if name == "yes":   # the user's yes counts in this round or in the next one
                assert h.state().get("wanted") or os.path.exists(h.paths.request), where
            # the next starts and checks: nothing is lost, and it goes in
            h.install_rc = 0
            U.write_json(h.paths.config, {"updates": "auto"})
            for i in range(2, 6):
                if h.state()["state"] == "idle" and LU.installed_build(h.root) in (NEW, REPLACEMENT):
                    break
                assert h.state()["state"] != "idle" and os.path.isdir(h.app), (where, h.state())
                h.tick(Web(build=REPLACEMENT if name == "other build" else NEW), now=1000 + i * LU.CHECK_EVERY)
                h.apply(now=1001 + i * LU.CHECK_EVERY)
            else:
                raise AssertionError((where, h.state()))
            assert U.read_json(os.path.join(h.root, "linux.json"))["version"] == LU.installed_build(h.root), where
        else:
            raise AssertionError(f"{name} opens update.json again and again")
        assert nth > 1, name


def test_a_record_that_stays_unreadable_changes_nothing():
    for name, (before, run) in READERS.items():
        h = staged_home()
        if before:
            before(h)
        with open(h.paths.state, "rb") as f:
            record = f.read()
        stage, runs = _ready(h), len(h.runs)

        def denied(path, *args, **kwargs):
            if path == h.paths.state:
                raise PermissionError(13, "Permission denied", path)
            return open(path, *args, **kwargs)
        U.open = denied
        try:
            assert run(h) != LU.EXIT_RELAUNCH, name
        finally:
            del U.open
        with open(h.paths.state, "rb") as f:
            assert f.read() == record, name
        assert _ready(h) == stage and len(h.runs) == runs, name
        assert os.path.exists(h.paths.request) == (name == "yes"), name


def _asked():
    """Mode notify, 0.15.0 found and shown, and the user clicked Install for it."""
    h, w = Home(), Web()
    h.tick(w, now=1000)
    assert h.state()["state"] == "available" and not h.state().get("wanted")
    U.write_json(h.paths.request, {"action": "install", "version": "0.15.0", "build": NEW})
    return h, w


def _downloads(w):
    return sum(url.endswith(".tar.gz") for url in w.asked)


def test_a_click_outlives_a_record_that_cannot_be_read():
    # update.json fails before the request is taken (1), right after it (2), and at each later read
    for nth in range(1, 60):
        h, w = _asked()
        with unreadable(h, nth) as seen:
            h.tick(w, now=1001)
        if seen[0] < nth:
            break
        if nth <= 2:
            assert U.read_json(h.paths.request)["build"] == NEW and _downloads(w) == 0, nth
        h.tick(w, now=1002)
        h.tick(w, now=1000 + LU.RETRY_EVERY + 5)   # (a download that failed is tried again then)
        assert h.state()["state"] == "staged" and staged_build(h) == NEW, (nth, h.state())
        assert _downloads(w) == (1 if nth <= 2 else _downloads(w)), nth
        assert not os.path.exists(h.paths.request) and not [n for n in os.listdir(h.root) if n.endswith(LU.TAKING)], nth
        before = _downloads(w)
        h.tick(w, now=1000 + LU.RETRY_EVERY + 6)
        assert _downloads(w) == before, nth   # once: the click is used up
    assert 2 < nth < 59


def test_a_newer_click_is_not_replaced_by_the_one_given_back():
    for newer in ({"action": "check"}, {"action": "install", "version": "0.15.0", "build": REPLACEMENT}):
        h, w = _asked()
        seen = [0]

        def locked(path, *args, **kwargs):
            if path == h.paths.state:
                seen[0] += 1
                if seen[0] == 2:   # the request is taken; the user clicks again before the read fails
                    assert not os.path.exists(h.paths.request)
                    U.write_json(h.paths.request, newer)
                    raise PermissionError(13, "Permission denied", path)
            return open(path, *args, **kwargs)
        U.open = locked
        try:
            h.tick(w, now=1001)
        finally:
            del U.open
        assert U.read_json(h.paths.request) == newer
        assert not [n for n in os.listdir(h.root) if n.endswith(LU.TAKING)]
        w = Web(build=REPLACEMENT)
        h.tick(w, now=1002)
        wanted = newer["action"] == "install"
        assert h.state()["state"] == ("staged" if wanted else "available") and _downloads(w) == wanted, h.state()


def test_another_check_leaves_an_active_download_alone():
    h = Home("auto")

    class Delayed(Web):
        def open(self, url, timeout=60):
            if url.endswith("/install.sh"):
                assert h.state()["state"] == "downloading"
                h.tick(Web(), now=1001)
            return super().open(url, timeout)

    h.tick(Delayed(), now=1000)
    assert h.state()["state"] == "staged", h.state()
    assert _updates(h) == ["0.15.0"] and LU.staged(h.paths, "0.15.0")


def test_a_click_given_back_without_links_never_replaces_a_newer_one():
    older, newer = {"action": "install", "version": "0.15.0", "build": NEW}, {"action": "check"}
    link, exists = os.link, os.path.exists
    for when in ("none", "before", "after the link failed", "just before it is written", "after"):
        h, asked = Home(), []

        def no_links(src, dst):
            asked.append(dst)
            if when == "after the link failed":
                U.write_json(h.paths.request, newer)
            raise PermissionError(1, "Operation not permitted")

        def looked(path):   # (a look at whether there is one is not enough: the click comes right after it)
            there = exists(path)
            if when == "just before it is written" and path == h.paths.request:
                U.write_json(h.paths.request, newer)
            return there

        def opened(path, *args, **kwargs):
            if when == "just before it is written" and path == h.paths.request and not exists(path):
                U.write_json(h.paths.request, newer)
            return open(path, *args, **kwargs)
        if when == "before":
            U.write_json(h.paths.request, newer)
        os.link, os.path.exists, U.open = no_links, looked, opened
        try:
            U.give_back_request(h.paths, older)
        finally:
            os.link, os.path.exists = link, exists
            del U.open
        if when == "after":
            U.write_json(h.paths.request, newer)
        assert asked == [h.paths.request], when
        assert U.read_json(h.paths.request) == (older if when == "none" else newer), when
        assert not [n for n in os.listdir(h.root) if n.endswith(LU.TAKING)], when


if __name__ == "__main__":  # minimal runner when pytest is not installed
    failed = 0
    setUpModule()
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print(f"ok    {name}")
            except unittest.SkipTest as e:
                print(f"skip  {name}: {e}")
            except Exception as e:
                failed += 1
                print(f"FAIL  {name}: {type(e).__name__}: {e}")
    sys.exit(1 if failed else 0)
