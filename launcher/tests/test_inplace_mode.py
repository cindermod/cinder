"""Replace mode in place in the launcher (docs/in-place.md): what happens to the installed Discord
before it starts, when Discord's repair undoes it, and on --unpatch. Made-up Discord files, a
made-up map key and a made-up package; no network, nothing is started."""
import io
import json
import os
import sqlite3
import sys
import tarfile
from unittest import mock

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
sys.path[:0] = [os.path.join(REPO, "launcher"), os.path.join(REPO, "patcher"), os.path.join(REPO, "patcher", "tests")]
if sys.platform != "win32":
    import types
    sys.modules.setdefault("msvcrt", types.SimpleNamespace(LK_NBLCK=2, LK_UNLCK=0, locking=lambda fd, mode, n: None))
import cinder  # noqa: E402
import inplace  # noqa: E402
import inplace_mode as im  # noqa: E402
import mapapply  # noqa: E402
import test_inplace as T  # noqa: E402  (its made-up build and map)
import updater  # noqa: E402

BUILD = "phoenix-2.0.101989"


class World:
    """A Discord folder with one stock build, a Cinder home, and a launcher that starts nothing."""

    def __init__(self, tmp, mp):
        self.source, self.home = str(tmp / "Discord"), str(tmp / "Cinder")
        self.src, self.out = os.path.join(self.source, BUILD), os.path.join(self.home, "builds")
        self.stock_files()
        T.write(os.path.join(self.source, "install-state", "phoenix.toml"), b'next = "2.0.101989"\n')
        self.runtime = os.path.join(self.home, "app", "vpcore.dll")
        T.write(self.runtime, b"runtime 1")
        self.config(in_place=True)
        self.maps, self.asked = [T.MAP], 0
        self.retry = []
        self.started, self.boxes, self.answer, self.procs = [], [], cinder.IDYES, {}
        # main() works out every path from LOCAL (use_channel): without this it is the real user's
        mp.setattr(cinder, "LOCAL", str(tmp))
        for name, v in {"CONFIG_PATH": self.path("launcher.json"), "STATE_PATH": self.path("launcher-state.json"),
                        "CINDER_HOME": self.home, "LOG_PATH": self.path("launcher.log"), "CHANNEL": "stable",
                        "DEFAULT_OUT": self.out, "PROGRESS_PATH": self.path("progress.txt"), "LNK_NAME": "Cinder",
                        "DETAIL_PATH": self.path("detail.txt"), "RECORD_PATH": self.path("install.json"),
                        "DISCORD_SOURCE": self.source,
                        "start_detached": lambda exe, args=(): self.started.append((exe, self.kind()))  or None,
                        "with_progress": lambda title, text, fn: fn(), "setup_logging": lambda: None,
                        "retry_shortcut": lambda on: self.retry.append(on),
                        "message_box": lambda text, flags, timeout=None: self.boxes.append(text) or self.answer}.items():
            mp.setattr(cinder, name, v)
        mp.setattr(updater, "process_paths", lambda: self.procs)
        mp.setattr(mapapply, "default_pubkey", lambda: T.PUB)
        mp.setattr(inplace.os, "fsync", lambda fd: None)
        mp.setattr(im.prepare, "__defaults__", (self.find_map,))

    def path(self, name):
        return os.path.join(self.home, name)

    def config(self, **cfg):
        T.write(self.path("launcher.json"), json.dumps(cfg).encode())

    def stock_files(self):
        for rel, data in T.STOCK.items():
            T.write(os.path.join(self.src, *rel.split("/")), data)

    def find_map(self, expect, dirs, hosted, cache_dir):
        self.asked += 1
        assert expect == T.EXPECT and hosted
        return (self.maps[0], "a map", []) if self.maps else (None, None, ["no map"])

    def kind(self):
        """What the Discord files are right now."""
        t = {rel: T.read(os.path.join(self.src, *rel.split("/"))) for rel in T.STOCK}
        if t == T.STOCK:
            left = [n for n in ("vpcore.dll", "vp-symbols.json", inplace.RECORD_NAME) if os.path.exists(os.path.join(self.src, n))]
            return "stock" if not left else f"stock with {left}"
        return "patched" if t == {rel: T.patched(rel) for rel in T.STOCK} else "other"

    def run(self, *args):
        self.own_paths()
        a = ["--source", self.source, "--out", self.out, "--runtime", self.runtime, *args]
        with mock.patch.object(cinder, "confirm_start", lambda started, a: None):
            return cinder.main(a)

    def own_paths(self):
        cinder.use_channel("stable")
        for name in ("CINDER_HOME", "CONFIG_PATH", "STATE_PATH", "DEFAULT_OUT", "LOG_PATH", "PROGRESS_PATH", "RECORD_PATH"):
            assert getattr(cinder, name).startswith(os.path.dirname(self.home)), name
        cinder.DISCORD_SOURCE = self.source

    def state(self):
        return cinder.load_state()["in_place"].get(self.src, {})


@pytest.fixture
def w(tmp_path, monkeypatch):
    return World(tmp_path, monkeypatch)


def exe_of(w):
    return os.path.join(w.src, "Discord.exe")


def test_a_start_patches_discord_and_starts_it_from_its_own_folder(w):
    assert w.run() == 0
    assert w.started == [(exe_of(w), "patched")] and not w.boxes
    assert T.read(os.path.join(w.src, "vpcore.dll")) == b"runtime 1"
    assert json.loads(T.read(os.path.join(w.src, "vp-symbols.json")))["version"] == BUILD
    assert not os.path.exists(w.out) or not [n for n in os.listdir(w.out) if n.startswith("phoenix-")]


def test_the_next_start_reads_no_discord_file(w, monkeypatch):
    w.run()
    monkeypatch.setattr(mapapply, "_sha256", lambda p: pytest.fail(f"hashed {p}"))
    monkeypatch.setattr(inplace, "_transform", lambda *a, **k: pytest.fail("read a file"))
    w.run()
    assert w.started[1] == (exe_of(w), "patched") and w.asked == 1


def test_a_new_runtime_goes_in(w):
    w.run()
    T.write(w.runtime, b"runtime 22")
    w.run()
    assert T.read(os.path.join(w.src, "vpcore.dll")) == b"runtime 22" and w.kind() == "patched"
    assert not w.state().get("undone")


def test_without_a_map_discord_starts_stock_and_says_why(w):
    w.maps = []
    w.run()
    assert w.started == [(exe_of(w), "stock")]
    assert "no signed patch map" in w.boxes[0]
    w.maps = [T.MAP]                    # the map is out: patched at the next start
    w.run()
    assert w.started[-1] == (exe_of(w), "patched")


def test_without_in_place_discords_files_are_never_touched(w):
    w.config()
    with mock.patch.object(cinder, "run_patcher", lambda *a, **k: (False, "no")):
        w.run()
    assert w.kind() == "stock" and w.asked == 0


@pytest.mark.parametrize("why", ["paused", "--stock", "crashes"])
def test_starting_without_cinder_undoes_the_patch_first(w, why):
    w.run()
    args = []
    if why == "paused":
        w.config(in_place=True, paused="2.0.101989")
    elif why == "--stock":
        args = ["--stock"]
    else:
        key = "|".join((os.path.normcase(os.path.abspath(w.src)), "in place", T.sha(b"runtime 1")[:16]))
        cinder.update_state(lambda st: st["crashes"].__setitem__(key, {"count": 2, "stock": True}))
    w.run(*args)
    assert w.started[-1] == (exe_of(w), "stock")


def test_a_running_discord_is_never_touched(w):
    w.procs = {1: exe_of(w)}
    assert w.run() == 0
    assert w.started == [(exe_of(w), "stock")]          # it only hands its link over
    assert w.run("--build-only") == 1 and w.run("--unpatch") == 3
    assert w.kind() == "stock" and w.asked == 0
    w.procs = {}
    w.run()
    w.procs = {1: exe_of(w)}
    w.run("--stock")
    assert w.started[-1] == (exe_of(w), "patched")      # not undone under a running Discord


def test_an_older_discord_still_open_keeps_the_new_build_stock(w):
    """Phoenix checks the new build's signature before it restarts into it."""
    old = os.path.join(w.source, "phoenix-2.0.101652", "Discord.exe")
    T.write(old, b"old")
    w.procs = {1: old}
    assert w.run("--build-only") == 1 and w.run() == 0 and w.kind() == "stock"
    w.procs = {1: os.path.join(w.source, "app-1.0.9275", "Discord.exe")}       # the Electron app: no matter
    assert w.run("--build-only") == 0 and w.kind() == "patched"


def test_discords_repair_is_respected_after_the_second_time(w):
    w.run()
    w.stock_files()                                     # its updater put the files back
    w.run()
    assert w.started[-1] == (exe_of(w), "patched") and not w.boxes and not w.retry
    w.stock_files()
    for _ in range(3):
        w.run()
        assert w.started[-1] == (exe_of(w), "stock")
    assert len([b for b in w.boxes if "keep coming back" in b]) == 1 and w.retry[-1]
    asked = w.asked
    assert w.run("--build-only") == 0 and w.asked == asked and w.kind() == "stock"
    w.run("--retry")                                    # the user asked for it
    assert w.started[-1] == (exe_of(w), "patched")


def test_a_run_of_ours_cut_short_is_not_counted_as_a_repair(w, monkeypatch):
    real = os.replace

    def cut(a, b):
        if b.endswith("Discord.exe"):
            raise KeyboardInterrupt
        return real(a, b)
    for _ in range(3):
        with monkeypatch.context() as mp:
            mp.setattr(inplace.os, "replace", cut)
            with pytest.raises(KeyboardInterrupt):
                w.run()
        w.run()
        assert w.started[-1] == (exe_of(w), "patched")
        w.run("--stock")
    assert not w.state().get("undone")


def test_an_update_of_the_runtime_cut_short_is_not_counted_as_a_repair(w, monkeypatch):
    w.run()
    real = os.replace

    def cut(a, b):
        if b.endswith("vpcore.dll"):
            raise KeyboardInterrupt
        return real(a, b)
    for n in range(3):
        T.write(w.runtime, b"runtime" + b"!" * n)
        with monkeypatch.context() as mp:
            mp.setattr(inplace.os, "replace", cut)
            with pytest.raises(KeyboardInterrupt):
                w.run()
        w.run()
        assert w.started[-1] == (exe_of(w), "patched") and not w.state().get("undone")


def test_a_newer_map_for_the_same_build_replaces_the_old_patch(w):
    w.run()
    w.maps = [T.make_map([*T.edits()[:-1], T.edit(T.CLIPS, 200, b"\xdd")])]
    T.write(w.runtime, b"runtime 22")
    w.run()
    clips = os.path.join(w.src, *T.CLIPS.split("/"))
    assert mapapply._sha256(clips) == w.maps[0]["files"][T.CLIPS]["patched_sha256"]
    assert w.run("--unpatch") == 0 and w.kind() == "stock"


# --- Discord's own checksums and package

def database(w, build=(2, 0, 101989), **files):
    files = files or {rel: T.sha(b) for rel, b in T.STOCK.items()}
    how = {rel: {"Bsdiff": {"src_hash": {"Sha256": "0" * 64}, "delta_hash": {"Sha256": "1" * 64}, "hash": {"Sha256": h}}}
           for rel, h in files.items()}
    how["old.dll"] = {"Existing": {"Sha256": T.sha(b"old")}}
    how["gone.dll"] = {"Deleted": {}}
    T.write(os.path.join(w.src, "old.dll"), b"old")
    db = sqlite3.connect(os.path.join(w.source, "installer.db"))
    db.execute("CREATE TABLE IF NOT EXISTS key_values (key TEXT PRIMARY KEY, value TEXT)")
    db.execute("INSERT OR REPLACE INTO key_values VALUES (?, ?)", ("host/phoenix/stable/win/x64", json.dumps(
        [{"host_version": {"version": list(build)}, "distro_manifest": {"files": how}}])))
    db.commit()
    db.close()


def discord_server(files, latest="2.0.101989"):
    brotli = pytest.importorskip("brotli")
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w") as t:
        for name, data in {"delta_manifest.json": b"{}", "files/unrelated.txt": b"x",
                           **{f"files/{k}": v for k, v in files.items()}}.items():
            ti = tarfile.TarInfo(name)
            ti.size = len(data)
            t.addfile(ti, io.BytesIO(data))
    package, urls = brotli.compress(buf.getvalue()), []

    def opener(req, timeout):
        urls.append(req.full_url)
        if "manifests/latest" in req.full_url:
            url = f"https://stable.dl2.discordapp.net/distro/phoenix/stable/win/x64/{latest}/full.distro"
            return io.BytesIO(json.dumps({"full": {"host_version": latest.split("."), "url": url}}).encode())
        return io.BytesIO(package)
    return opener, urls


def test_stock_hashes_come_from_discords_database(w):
    assert im.stock_hashes(w.source, "stable", "2.0.101989") == {}
    database(w)
    assert im.stock_hashes(w.source, "stable", "2.0.101989") == {**{r: T.sha(b) for r, b in T.STOCK.items()}, "old.dll": T.sha(b"old")}
    assert im.stock_hashes(w.source, "stable", "2.0.1") == {} and im.stock_hashes(w.source, "ptb", "2.0.101989") == {}
    T.write(os.path.join(w.source, "installer.db"), b"not a database at all")
    assert im.stock_hashes(w.source, "stable", "2.0.101989") == {}


@pytest.mark.parametrize("latest", ["2.0.101989", "2.0.102500"])
@pytest.mark.parametrize("damage", ["file", "record", "no record"])
def test_unpatch_fetches_what_it_cannot_undo(w, monkeypatch, damage, latest):
    database(w)
    w.run()
    if damage == "file":
        T.write(os.path.join(w.src, T.DLL), b"damaged")
    elif damage == "record":
        T.write(os.path.join(w.src, inplace.RECORD_NAME), b"garbage")
    else:
        os.remove(os.path.join(w.src, inplace.RECORD_NAME))
    opener, urls = discord_server(T.STOCK, latest)
    monkeypatch.setattr(im.put_stock_files, "__defaults__", (opener,))
    rc = w.run("--unpatch")
    assert rc == 0 and w.kind() == "stock"
    assert urls[-1].endswith("/2.0.101989/full.distro")


@pytest.mark.parametrize("wrong", ["other bytes", "missing", "cut short", "offline"])
def test_a_wrong_package_changes_nothing(w, monkeypatch, wrong):
    database(w)
    w.run()
    T.write(os.path.join(w.src, T.DLL), b"damaged")
    before = T.tree(w.src)
    files = {**T.STOCK, T.DLL: b"evil"} if wrong == "other bytes" else {r: b for r, b in T.STOCK.items() if r != T.DLL}
    opener, _ = discord_server(files)
    good, _ = discord_server(T.STOCK)

    def opened(req, timeout):
        if wrong == "offline":
            raise OSError("no network")
        if wrong == "cut short" and "manifests" not in req.full_url:
            return io.BytesIO(good(req, timeout).read()[:200])
        return opener(req, timeout)
    done, why = im.put_stock_files(w.src, w.source, "stable", opened)
    assert not done and why
    assert T.tree(w.src) == before


def test_a_strange_address_is_refused():
    def opener(req, timeout):
        return io.BytesIO(json.dumps({"full": {"host_version": [2, 0, 1], "url": "https://evil.example/2.0.1/full.distro"}}).encode())
    with pytest.raises(OSError, match="unexpected address"):
        im.package_url("stable", "2.0.1", opener)


def test_damaged_files_are_fetched_only_after_a_yes(w, monkeypatch):
    database(w)
    w.run()
    T.write(os.path.join(w.src, T.DLL), b"damaged")
    opener, urls = discord_server(T.STOCK)
    monkeypatch.setattr(cinder, "in_place_fetch", lambda src, a: im.put_stock_files(src, w.source, "stable", opener))
    w.answer = 7        # No
    w.run()
    assert not urls and "neither Discord's own nor Cinder's" in w.boxes[0]
    assert T.read(exe_of(w)) == T.STOCK["Discord.exe"]         # nothing loads Cinder
    w.answer = cinder.IDYES
    w.run()
    assert urls and w.started[-1] == (exe_of(w), "patched")


# --- the watcher and Cinder's own updates

def test_the_watcher_waits_for_discord_to_close(w, monkeypatch):
    calls, rounds = [], []

    class Stop(Exception):
        pass

    def idle(_):
        rounds.append(1)
        if len(rounds) == 2:
            w.procs = {}
        if len(rounds) == 5:
            raise Stop

    def call(cmd, **kw):
        calls.append(len(rounds))
        return w.run("--build-only")
    monkeypatch.setattr(cinder, "idle", idle)
    monkeypatch.setattr(cinder.subprocess, "call", call)
    monkeypatch.setattr(cinder, "reassert_url_handler", lambda *a, **k: None)
    w.procs = {1: exe_of(w)}
    a = cinder.parse_args(["--watch", "--source", w.source, "--out", w.out, "--runtime", w.runtime])
    with pytest.raises(Stop):
        cinder.watch(a)
    assert calls == [2] and w.kind() == "patched"


def test_the_watcher_does_not_retry_a_missing_map_every_round(w, monkeypatch):
    calls, rounds, now = [], [], [10 * 3600.0]

    class Stop(Exception):
        pass

    def idle(_):
        rounds.append(1)
        if len(rounds) == 3:
            now[0] += 3600
        if len(rounds) == 5:
            raise Stop
    monkeypatch.setattr(cinder, "idle", idle)
    monkeypatch.setattr(cinder.time, "time", lambda: now[0])
    monkeypatch.setattr(cinder.subprocess, "call", lambda cmd, **kw: calls.append(len(rounds)) or w.run("--build-only"))
    monkeypatch.setattr(cinder, "reassert_url_handler", lambda *a, **k: None)
    w.maps = []
    a = cinder.parse_args(["--watch", "--source", w.source, "--out", w.out, "--runtime", w.runtime])
    with pytest.raises(Stop):
        cinder.watch(a)
    assert calls == [0, 3] and w.kind() == "stock"


def test_an_update_of_cinder_waits_for_a_discord_patched_in_place(tmp_path):
    paths = updater.Paths(str(tmp_path / "Cinder"))
    procs = {5: str(tmp_path / "Discord" / BUILD / "Discord.exe")}
    assert updater.busy(paths, procs) == []
    assert updater.busy(paths, procs, discord_dirs=[str(tmp_path / "Discord")])
