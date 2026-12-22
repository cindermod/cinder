"""Replace mode in place in the launcher (docs/in-place.md): what happens to the installed Discord
before it starts, when Discord's repair undoes it, and on --unpatch. Made-up Discord files, a
made-up map key and a made-up package; no network, nothing is started."""
import contextlib
import io
import json
import os
import shutil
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
from test_inplace import app  # noqa: E402,F401  (fixture)
import updater  # noqa: E402

BUILD = "phoenix-2.0.101989"


def database(w, build=(2, 0, 101989), **files):
    files = files or {rel: T.sha(b) for rel, b in T.STOCK.items()}
    how = {rel: {"Bsdiff": {"src_hash": {"Sha256": "0" * 64}, "delta_hash": {"Sha256": "1" * 64}, "hash": {"Sha256": h}}}
           for rel, h in files.items()}
    how["old.dll"] = {"Existing": {"Sha256": T.sha(b"old")}}
    how["gone.dll"] = {"Deleted": {}}
    T.write(os.path.join(w.src, "old.dll"), b"old")
    if os.path.exists(os.path.join(w.source, "installer.db")):
        os.remove(os.path.join(w.source, "installer.db"))
    db = sqlite3.connect(os.path.join(w.source, "installer.db"))
    db.execute("CREATE TABLE IF NOT EXISTS key_values (key TEXT PRIMARY KEY, value TEXT)")
    db.execute("INSERT OR REPLACE INTO key_values VALUES (?, ?)", ("host/phoenix/stable/win/x64", json.dumps(
        [{"host_version": {"version": list(build)}, "distro_manifest": {"files": how}}])))
    db.commit()
    db.close()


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
        self.retry, self.with_cinder, self.mp = [], [], mp
        self.serve()
        self.started, self.boxes, self.answer, self.procs = [], [], cinder.IDYES, {}
        # main() works out every path from LOCAL (use_channel): without this it is the real user's
        mp.setattr(cinder, "LOCAL", str(tmp))
        for name, v in {"CONFIG_PATH": self.path("launcher.json"), "STATE_PATH": self.path("launcher-state.json"),
                        "CINDER_HOME": self.home, "LOG_PATH": self.path("launcher.log"), "CHANNEL": "stable",
                        "DEFAULT_OUT": self.out, "PROGRESS_PATH": self.path("progress.txt"), "LNK_NAME": "Cinder",
                        "DETAIL_PATH": self.path("detail.txt"), "RECORD_PATH": self.path("install.json"),
                        "DISCORD_SOURCE": self.source,
                        "start_detached": self.start,
                        "with_progress": lambda title, text, fn: fn(), "setup_logging": lambda: None,
                        "retry_shortcut": lambda on: self.retry.append(on),
                        "message_box": lambda text, flags, timeout=None: self.boxes.append(text) or self.answer}.items():
            mp.setattr(cinder, name, v)
        mp.setattr(updater, "process_paths", lambda: self.procs)
        mp.setattr(cinder.discord_updates, "newest", lambda channel, *a: (_ for _ in ()).throw(OSError("no network")))
        mp.setattr(cinder, "start_refused", lambda exe: self.refused)
        self.refused = None
        mp.setattr(mapapply, "default_pubkey", lambda: T.PUB)
        mp.setattr(inplace.os, "fsync", lambda fd: None)
        mp.setattr(mapapply, "find_map", self.find_map)
        mp.setattr(im.Build.__init__, "__defaults__", (self.find_map,))
        mp.setattr(cinder.time, "sleep", lambda s: self.slept.append(s))
        self.slept = []
        database(self)

    def start(self, exe, args=()):
        """What Windows would do: no process without the exe; else note what is really starting."""
        if not os.path.exists(exe):
            raise FileNotFoundError(exe)
        self.started.append((exe, self.kind()))
        self.with_cinder.append(os.path.exists(os.path.join(self.src, "vpcore.dll")) and T.read(exe) != T.STOCK["Discord.exe"])

    def serve(self, files=None, latest="2.0.101989"):
        """Discord's server for Build.fetch (None: offline). Returns the addresses asked for."""
        urls = []
        if files is None:
            def opener(req, timeout):
                raise OSError("no network")
        else:
            opener, urls = discord_server(files, latest)
        self.mp.setattr(im.Build.fetch, "__defaults__", (opener,))
        return urls

    def damage(self, how):
        dll, rec = os.path.join(self.src, T.DLL), os.path.join(self.src, inplace.RECORD_NAME)
        if how == "a dll changed":
            T.write(dll, b"damaged")
        elif how == "record unreadable":
            T.write(rec, b"garbage")
        elif how == "record gone":
            os.remove(rec)
        elif how == "record and runtime gone":
            os.remove(rec)
            os.remove(os.path.join(self.src, "vpcore.dll"))
        elif how == "record with wrong bytes":
            T.change_record(self.src, lambda r: r["files"][T.DLL]["edits"][0].update(stock="00"))
        elif how == "record edited":
            T.change_record(self.src, lambda r: r["files"][T.DLL].update(stock_sha256=T.sha(b"evil"), cut=0, edits=[], stock_tail="ZXZpbA=="))
        elif how == "exe gone":
            os.remove(os.path.join(self.src, "Discord.exe"))
        elif how == "someone else's vpcore.dll":
            T.write(os.path.join(self.src, "vpcore.dll"), b"someone else's")

    def path(self, name):
        return os.path.join(self.home, name)

    def config(self, **cfg):
        T.write(self.path("launcher.json"), json.dumps(cfg).encode())

    def stock_files(self):
        for rel, data in T.STOCK.items():
            T.write(os.path.join(self.src, *rel.split("/")), data)

    def find_map(self, expect, dirs, hosted=False, cache_dir=None, deadline=None):
        self.asked += 1
        assert expect == T.EXPECT
        return (self.maps[0], "a map", []) if self.maps else (None, None, ["no map"])

    def kind(self):
        """What the Discord files are right now."""
        if not os.path.exists(os.path.join(self.src, "Discord.exe")):
            return "no exe"
        try:
            t = {rel: T.read(os.path.join(self.src, *rel.split("/"))) for rel in T.STOCK}
        except PermissionError:
            return "unreadable"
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
    asked = w.asked
    monkeypatch.setattr(mapapply, "_sha256", lambda p: pytest.fail(f"hashed {p}"))
    monkeypatch.setattr(inplace, "_transform", lambda *a, **k: pytest.fail("read a file"))
    w.run()
    assert w.started[1] == (exe_of(w), "patched") and w.asked == asked


def test_a_map_that_is_withdrawn_takes_the_patch_out(w):
    w.run()
    T.write(w.runtime, b"runtime 22")
    w.maps = []
    assert w.run("--build-only") == 0 and w.kind() == "stock"       # the watcher's round does it already
    w.run()
    assert w.started[-1] == (exe_of(w), "stock") and not w.with_cinder[-1]


def test_an_unreadable_file_is_never_ready(w, monkeypatch):
    w.run()
    dll, real = os.path.realpath(os.path.join(w.src, T.DLL)), open

    def no(p, *a, **kw):
        if isinstance(p, str) and os.path.realpath(p) == dll:
            raise PermissionError(13, "Permission denied")
        return real(p, *a, **kw)
    monkeypatch.setattr("builtins.open", no)
    a = cinder.parse_args(["--source", w.source, "--out", w.out, "--runtime", w.runtime])
    assert not cinder.in_place_build(w.src, a).current()
    w.run()
    assert "can't read media.dll" in w.boxes[0] and not w.with_cinder[-1]


@pytest.mark.skipif(sys.platform != "win32", reason="Windows' byte locks")
def test_a_file_that_opens_but_cant_be_read_is_never_ready(w):
    import msvcrt
    w.run()
    a = cinder.parse_args(["--source", w.source, "--out", w.out, "--runtime", w.runtime])
    assert cinder.in_place_build(w.src, a).current()
    with open(os.path.join(w.src, T.DLL), "r+b") as f:
        msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
        try:
            assert not cinder.in_place_build(w.src, a).current()
            w.run()
            assert "media.dll" in w.boxes[0] and not w.with_cinder[-1]
        finally:
            f.seek(0)
            msvcrt.locking(f.fileno(), msvcrt.LK_UNLCK, 1)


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
    assert w.run("--build-only") == updater.EXIT_BUSY == 3 and w.run("--unpatch") == 3
    assert cinder.load_config()["in_place"] is True     # refused: it stays an in-place install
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
    assert w.run("--build-only") == 3 and w.run() == 0 and w.kind() == "stock"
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


def test_a_refreshed_map_goes_in_once_discord_is_closed(w):
    """As for a copy of Discord (cinder.refresh_map): a build from an older map gets the newer one."""
    a = cinder.parse_args(["--source", w.source, "--out", w.out, "--runtime", w.runtime])
    symbols = os.path.join(w.src, "vp-symbols.json")
    w.run()
    was, now = T.read(symbols), 1_800_000_000
    cinder.refresh_map(a, BUILD, now)                                   # the same map: nothing newer
    assert cinder.needs_build(a, cinder.load_config(), BUILD) is None
    w.maps = [T.make_map(made=5, symbols={"gateway_peek": {"rva": "0x10", "head": "41574156"}})]
    asked = w.asked
    cinder.refresh_map(a, BUILD, now + 3600)                            # asked an hour ago
    assert w.asked == asked and cinder.needs_build(a, cinder.load_config(), BUILD) is None
    w.procs = {1: exe_of(w)}
    cinder.refresh_map(a, BUILD, now + 7 * 3600)
    assert cinder.needs_build(a, cinder.load_config(), BUILD) and T.read(symbols) == was
    assert w.run("--build-only") == updater.EXIT_BUSY and T.read(symbols) == was       # Discord is open
    w.procs = {}
    assert w.run("--build-only") == 0 and b"gateway_peek" in T.read(symbols) and w.kind() == "patched"
    assert not w.state().get("undone")
    w.maps = [T.make_map(made=1)]                                       # an older one offered later
    cinder.refresh_map(a, BUILD, now + 14 * 3600)
    assert cinder.needs_build(a, cinder.load_config(), BUILD) is None


@pytest.mark.parametrize("newer", [True, False])
@pytest.mark.parametrize("meanwhile", ["put back", "patched anew", "patched with the newer map"])
def test_a_start_while_the_watcher_looks_for_a_map_is_not_forgotten(w, meanwhile, newer):
    """The watcher looks without the launcher's lock, for up to a minute (found in the review of #300)."""
    a = cinder.parse_args(["--source", w.source, "--out", w.out, "--runtime", w.runtime])
    w.run()
    find, busy, maps = w.find_map, [False], [T.make_map(made=5)] if newer else w.maps

    def slow(*x, **kw):
        if not busy[0]:
            busy[0] = True
            if meanwhile == "put back":
                w.run("--stock")
            else:
                w.maps = maps if "newer" in meanwhile else w.maps
                T.write(w.runtime, b"runtime 2")
                w.run()
            busy[0] = "done"
            w.maps = maps
        return find(*x, **kw)
    w.mp.setattr(im.Build.__init__, "__defaults__", (slow,))
    cinder.refresh_map(a, BUILD, 1_800_000_000)
    assert busy == ["done"] and w.state()["map_checked"] == 1_800_000_000
    assert w.state().get("patched", False) == (meanwhile != "put back")
    assert (cinder.needs_build(a, cinder.load_config(), BUILD) is None) == (
        meanwhile == "patched with the newer map" or meanwhile == "patched anew" and not newer)
    for _ in range(3):
        w.run()
        assert w.started[-1] == (exe_of(w), "patched") and not w.state().get("undone")


# --- Discord's own checksums and package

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
    assert im.stock_hashes(w.source, "stable", "2.0.101989") == {**{r: T.sha(b) for r, b in T.STOCK.items()}, "old.dll": T.sha(b"old")}
    assert im.stock_hashes(w.source, "stable", "2.0.1") == {} and im.stock_hashes(w.source, "ptb", "2.0.101989") == {}
    T.write(os.path.join(w.source, "installer.db"), b"not a database at all")
    assert im.stock_hashes(w.source, "stable", "2.0.101989") == {}


DAMAGES = ["a dll changed", "record unreadable", "record gone", "record and runtime gone", "record with wrong bytes", "record edited", "exe gone"]


@pytest.mark.parametrize("damage", DAMAGES)
def test_unpatch_says_done_only_for_a_stock_discord(w, damage):
    """0 means: every file has Discord's own checksum. What can't be undone is fetched, else it's 1."""
    icon = os.path.join(w.src, "old.dll")
    w.run()
    shutil.rmtree(w.path("unpatch"))                                # without the second copy of the record
    w.damage(damage)
    assert w.run("--unpatch") == 1 and w.kind() != "stock"          # offline
    assert T.read(os.path.join(w.src, T.DLL)) in (T.STOCK[T.DLL], T.patched(T.DLL), b"damaged")     # never the record's word
    assert T.read(icon) == b"old"
    urls = w.serve(T.STOCK, latest="2.0.102500")
    assert w.run("--unpatch") == 0
    # a record Cinder can't read stays, like any file it isn't sure about
    assert w.kind() == ("stock with ['cinder-unpatch.json']" if damage == "record unreadable" else "stock")
    assert urls[-1].endswith("/2.0.101989/full.distro") and T.read(icon) == b"old"


def test_unpatch_without_any_checksums_claims_nothing(w):
    w.run()
    os.remove(os.path.join(w.source, "installer.db"))
    w.maps = []
    T.change_record(w.src, lambda r: r["map"].update(signature=None))
    assert w.run("--unpatch") == 1


@pytest.mark.parametrize("damage", ["record unreadable", "record gone", "record of a newer cinder"])
def test_the_second_copy_of_the_record_works_offline(w, damage):
    w.run()
    os.remove(os.path.join(w.source, "installer.db"))       # and without Discord's own records or a map
    w.maps = []
    if damage == "record of a newer cinder":
        T.change_record(w.src, lambda r: r.update(format=2))
    else:
        w.damage(damage)
    assert w.run("--unpatch") == 0 and T.read(exe_of(w)) == T.STOCK["Discord.exe"]
    assert not os.listdir(w.path("unpatch"))


def test_unpatch_leaves_a_build_alone_that_cinder_never_touched(w, monkeypatch):
    monkeypatch.setattr(im, "stock_hashes", lambda *a: pytest.fail("looked at it"))
    assert w.run("--unpatch") == 0


def test_unpatch_is_for_good(w):
    """The watcher and the next start must not patch again (#300 review)."""
    w.run()
    assert w.run("--unpatch") == 0 and not cinder.load_config().get("in_place")
    copies = []
    with mock.patch.object(cinder, "run_patcher", lambda *a, **k: copies.append(1) or (False, "no")):
        w.run("--build-only")
        w.run()
    assert w.kind() == "stock" and len(copies) == 2
    a = cinder.parse_args(["--source", w.source, "--out", w.out, "--runtime", w.runtime])
    assert not cinder.in_place_on(w.source) and cinder.needs_build(a, cinder.load_config(), BUILD) == "not built yet"


def test_unpatch_handles_every_build_and_holds_the_launcher_lock(w, monkeypatch):
    """Discord keeps the older build for a while after an update."""
    older = os.path.join(w.source, "phoenix-2.0.101652")
    w.run()
    shutil.copytree(w.src, older)
    seen, held = [], []
    real_lock, real_stock = cinder.single_instance, im.Build.make_stock

    @contextlib.contextmanager
    def lock(path, timeout=900):
        with real_lock(path, timeout):
            held.append(os.path.basename(path))
            try:
                yield
            finally:
                held.pop()
    monkeypatch.setattr(cinder, "single_instance", lock)
    monkeypatch.setattr(im.Build, "make_stock", lambda self: seen.append((self.name, "launcher.lock" in held)) or real_stock(self))
    monkeypatch.setattr(im, "stock_hashes", lambda *a: {rel: T.sha(b) for rel, b in T.STOCK.items()})
    assert w.run("--unpatch") == 0 and w.kind() == "stock"
    assert T.read(os.path.join(older, "Discord.exe")) == T.STOCK["Discord.exe"]
    assert sorted(seen) == [("phoenix-2.0.101652", True), (BUILD, True)]


@pytest.mark.parametrize("value", [1, "true", "yes", [1], {"a": 1}, None, False, 0])
def test_only_true_turns_in_place_on(w, value):
    w.config(in_place=value)
    with mock.patch.object(cinder, "run_patcher", lambda *a, **k: (False, "no")):
        w.run()
    assert w.kind() == "stock" and not cinder.in_place_on(w.source)


@pytest.mark.parametrize("text", [b"", b"{\"in_place\": tr", b"[]", b"\0" * 40])
def test_a_damaged_launcher_json_does_not_drop_a_patched_discord(w, text):
    copies = []
    w.run()
    T.write(w.path("launcher.json"), text)
    with mock.patch.object(cinder, "run_patcher", lambda *a, **k: copies.append(1) or (False, "no")):
        w.run()
        assert w.started[-1] == (exe_of(w), "patched") and not copies
        assert w.run("--unpatch") == 0 and w.kind() == "stock"
        assert T.read(w.path("launcher.json.damaged")) == text and not cinder.in_place_on(w.source)


def test_a_damaged_launcher_json_never_turns_it_on(w):
    T.write(w.path("launcher.json"), b"garbage")
    with mock.patch.object(cinder, "run_patcher", lambda *a, **k: (False, "no")):
        w.run()
    assert w.kind() == "stock" and not cinder.in_place_on(w.source)


def test_turning_in_place_off_by_hand_undoes_the_patch_before_a_copy_is_made(w):
    w.run()
    w.config()
    seen = []
    with mock.patch.object(cinder, "run_patcher", lambda *a, **k: seen.append(w.kind()) or (False, "no")):
        w.run()
    assert seen == ["stock"]


@pytest.mark.parametrize("wrong", ["other bytes", "missing", "cut short"])
def test_a_wrong_package_changes_nothing(w, wrong):
    w.run()
    w.damage("a dll changed")
    files = {**T.STOCK, T.DLL: b"evil"} if wrong == "other bytes" else {r: b for r, b in T.STOCK.items() if r != T.DLL}
    w.serve(files)
    if wrong == "cut short":
        good, _ = discord_server(T.STOCK)
        w.mp.setattr(im.Build.fetch, "__defaults__", (lambda req, timeout: good(req, timeout) if "manifests" in req.full_url
                                                      else io.BytesIO(good(req, timeout).read()[:200]),))
    a = cinder.parse_args(["--source", w.source, "--out", w.out, "--runtime", w.runtime])
    before = T.tree(w.src)
    done, why = cinder.in_place_build(w.src, a).fetch()
    assert not done and why
    assert T.tree(w.src) == before


def test_the_package_goes_in_exe_first_and_only_while_discord_is_closed(w, monkeypatch):
    w.run()
    w.damage("record and runtime gone")
    shutil.rmtree(w.path("unpatch"))
    a = cinder.parse_args(["--source", w.source, "--out", w.out, "--runtime", w.runtime])
    order, calls, before = [], [], T.tree(w.src)
    real_put, real_need = inplace._Run.put, inplace._need_unlocked

    def need(paths):
        calls.append(1)
        if len(calls) == 2:
            raise inplace.InUse("Discord was started during the download")
        return real_need(paths)
    w.serve(T.STOCK)
    with monkeypatch.context() as mp:
        mp.setattr(inplace, "_need_unlocked", need)
        done, why = cinder.in_place_build(w.src, a).fetch()
    assert not done and "during the download" in why and T.tree(w.src) == before
    monkeypatch.setattr(inplace._Run, "put", lambda run, path, replace=True: order.append(os.path.basename(path)) or real_put(run, path, replace))
    assert cinder.in_place_build(w.src, a).fetch() == (True, "")
    assert order[0] == "Discord.exe" and len(order) == 3


def test_unpacking_stops_at_the_limit():
    """38 KB can unpack to gigabytes: never more than a piece beyond the limit is ever made."""
    brotli = pytest.importorskip("brotli")
    packed = brotli.compress(b"\0" * (300 << 20), quality=1)
    assert len(packed) < 1 << 20
    made = []

    class Counting:
        def __init__(self):
            self.d = brotli.Decompressor()

        def can_accept_more_data(self):
            return self.d.can_accept_more_data()

        def is_finished(self):
            return self.d.is_finished()

        def process(self, data, **kw):
            out = self.d.process(data, **kw)
            made.append(len(out))
            return out
    un = im._Unbrotli(io.BytesIO(packed), limit=5 << 20)
    un.d = Counting()
    with pytest.raises(OSError, match="larger than expected"):
        while un.read(1 << 16):
            pass
    assert sum(made) <= 6 << 20 and max(made) <= 2 << 20
    whole = im._Unbrotli(io.BytesIO(brotli.compress(bytes(range(256)) * 20000)))
    assert b"".join(iter(lambda: whole.read(70001), b"")) == bytes(range(256)) * 20000
    cut = im._Unbrotli(io.BytesIO(packed[:len(packed) // 2]))
    with pytest.raises(OSError, match="ends early"):
        while cut.read(1 << 20):
            pass


@pytest.mark.parametrize("where", ["feed", "package"])
def test_a_redirect_away_from_discord_is_refused(w, where):
    good, _ = discord_server(T.STOCK)
    w.run()
    w.damage("a dll changed")

    class Moved(io.BytesIO):
        def geturl(self):
            return "https://evil.example/full.distro"

    def opener(req, timeout):
        r = good(req, timeout)
        return Moved(r.read()) if ("manifests" in req.full_url) == (where == "feed") else r
    w.mp.setattr(im.Build.fetch, "__defaults__", (opener,))
    a = cinder.parse_args(["--source", w.source, "--out", w.out, "--runtime", w.runtime])
    before = T.tree(w.src)
    done, why = cinder.in_place_build(w.src, a).fetch()
    assert not done and "redirected" in why and T.tree(w.src) == before


def test_a_strange_address_is_refused():
    def opener(req, timeout):
        return io.BytesIO(json.dumps({"full": {"host_version": [2, 0, 1], "url": "https://evil.example/2.0.1/full.distro"}}).encode())
    with pytest.raises(OSError, match="unexpected address"):
        im.package_url("stable", "2.0.1", opener)


@pytest.mark.parametrize("damage", [d for d in DAMAGES if d != "record with wrong bytes"])     # that shows when undoing
def test_damaged_files_are_fetched_only_after_a_yes(w, damage):
    w.run()
    shutil.rmtree(w.path("unpatch"))
    w.damage(damage)
    urls = w.serve(T.STOCK)
    w.answer = 7        # No
    w.run()
    assert not urls and ("is missing" if damage == "exe gone" else "aren't Discord's own any more") in w.boxes[0]
    if damage == "exe gone":
        assert len(w.started) == 1 and "missing" in w.boxes[1]
    else:
        assert not w.with_cinder[-1]
    w.answer = cinder.IDYES
    w.run()
    taken = damage == "exe gone"        # Discord comes back, but isn't patched again before "try again"
    assert urls and w.started[-1] == (exe_of(w), "stock" if taken else "patched") and w.with_cinder[-1] != taken


def test_another_programs_file_blocks_cinder_only_until_the_user_says_so(w):
    w.run()
    w.damage("someone else's vpcore.dll")
    w.answer = 7
    w.run()
    assert "vpcore.dll" in w.boxes[0] and "Rename" in w.boxes[0] and not w.with_cinder[-1]
    assert T.read(os.path.join(w.src, "vpcore.dll")) == b"someone else's"
    w.answer = cinder.IDYES
    w.run()
    assert w.with_cinder[-1] and w.kind() == "patched"
    kept = [n for n in os.listdir(w.src) if n.startswith("vpcore.dll.not-cinder-")]
    assert len(kept) == 1 and T.read(os.path.join(w.src, kept[0])) == b"someone else's"


# --- what the user is told is what starts

def says_without(text):
    return text.startswith("Discord started without Cinder")


@pytest.mark.parametrize("trouble", ["none", "full disk", "helper in use", *DAMAGES[:-1], "someone else's vpcore.dll", "no checksums"])
def test_the_message_always_matches_what_started(w, monkeypatch, trouble):
    """Cinder is paused for this build, so Discord should start without it. Offline, so nothing can
    be fetched: whatever is wrong, the message must be true."""
    w.run()
    w.config(in_place=True, paused="2.0.101989")
    if trouble == "full disk":
        monkeypatch.setattr(inplace.shutil, "disk_usage", lambda p: __import__("shutil")._ntuple_diskusage(1, 1, 0))
    elif trouble == "helper in use":
        real = inplace._need_unlocked

        def need(paths):
            if any(p.endswith("clips.exe") for p in list(paths)):
                raise inplace.InUse("clips.exe is in use")
            return real(paths)
        monkeypatch.setattr(inplace, "_need_unlocked", need)
        clock = iter(range(0, 10 ** 6, 3))
        monkeypatch.setattr(cinder.time, "monotonic", lambda: next(clock))
    elif trouble == "no checksums":
        os.remove(os.path.join(w.source, "installer.db"))
        w.maps = []
        T.change_record(w.src, lambda r: r["map"].update(signature=None))
    elif trouble != "none":
        shutil.rmtree(w.path("unpatch"))
        w.damage(trouble)
    w.run()
    assert len(w.started) == 2 and len(w.boxes) == 1
    assert says_without(w.boxes[0]) == (not w.with_cinder[-1])
    stock = w.kind().startswith("stock")
    assert ("still changed" in w.boxes[0]) == (says_without(w.boxes[0]) and not stock), (w.kind(), w.boxes[0])


def test_a_helper_that_ends_a_moment_later_is_waited_for(w, monkeypatch):
    w.run()
    left, real = [3], inplace._need_unlocked

    def need(paths):
        if left[0]:
            left[0] -= 1
            raise inplace.InUse("clips.exe is in use")
        return real(paths)
    monkeypatch.setattr(inplace, "_need_unlocked", need)
    w.run("--stock")
    assert w.started[-1] == (exe_of(w), "stock") and len(w.slept) == 3


@pytest.mark.parametrize("vpcore", ["ours", "stuck", "open"])
def test_a_start_while_cinder_updates_itself(w, monkeypatch, vpcore):
    """app\\ is being swapped: Discord starts at once, really without Cinder, or it isn't claimed."""
    w.run()
    monkeypatch.setattr(updater, "load_state", lambda paths: {"state": "applying"})
    monkeypatch.setattr(updater, "lock_held", lambda path: True)
    if vpcore == "stuck":
        w.damage("someone else's vpcore.dll")
    elif vpcore == "open":
        w.procs = {1: exe_of(w)}
    w.run()
    assert len(w.started) == 2 and ("without Cinder" in w.boxes[0]) == (vpcore == "ours") == (not w.with_cinder[-1])
    monkeypatch.undo()


class Busy:
    """Another start of Cinder at work on Discord: it holds launcher.lock (really) until wait() is over."""

    def __init__(self, w, monkeypatch, tries=2):
        self.left, self.w = tries, w
        self.held = contextlib.ExitStack()
        self.held.enter_context(cinder.launcher_lock())
        # what the other one does to Discord meanwhile: half and half
        T.write(os.path.join(w.src, T.DLL), T.STOCK[T.DLL])
        self.before = w.started[:]
        real = cinder.single_instance

        def lock(path, timeout=900):
            if path.endswith("launcher.lock") and self.left:
                assert w.started == self.before, "Discord was started while another start was working on it"
                assert w.kind() == "other", "Discord's files were changed while another start was working on them"
                self.left -= 1
                if timeout and not self.left:
                    self.done()
                else:
                    raise TimeoutError("another Cinder launcher is still running")
            return real(path, timeout)
        monkeypatch.setattr(cinder, "single_instance", lock)

    def done(self):
        self.left = 0
        T.write(os.path.join(self.w.src, T.DLL), T.patched(T.DLL))
        self.held.close()


@pytest.mark.parametrize("again", [True, False])
def test_the_last_resort_waits_for_another_start(w, monkeypatch, again):
    """Waited 15 minutes for the other start, and it is still working on Discord."""
    w.run()
    other = Busy(w, monkeypatch, tries=3)       # launch(), then the window twice
    w.answer = {"without Cinder": cinder.IDYES, "Try again": cinder.IDRETRY if again else 2}
    monkeypatch.setattr(cinder, "message_box", lambda text, flags, timeout=None:
                        w.boxes.append(text) or next(v for k, v in w.answer.items() if k in text))
    w.run()
    assert "Try again now?" in w.boxes[1]
    if again:
        assert w.started[-1] == (exe_of(w), "stock") and len(w.started) == 2
    else:
        assert w.started == other.before
    other.held.close()


@pytest.mark.parametrize("flag", [(), ("--retry",), ("--force",)])
@pytest.mark.parametrize("stock", [True, False])
def test_the_crash_question_waits_for_another_start(w, monkeypatch, stock, flag):
    """The answer may come minutes later: the watcher can be at work on Discord by then."""
    class Crashed:
        def wait(self, timeout):
            return 0xC0000005
    a = cinder.parse_args(["--source", w.source, "--out", w.out, "--runtime", w.runtime, *flag])
    w.own_paths()
    with cinder.launcher_lock():
        cinder.launch(a)
    assert cinder.confirm_start((Crashed(), *a.started[1:]), a) == 0xC0000005 and w.boxes == []
    other = Busy(w, monkeypatch, tries=1)
    w.answer = cinder.IDYES if stock else 7
    monkeypatch.setattr(cinder, "start_detached", lambda exe, args=(): w.start(exe, args) or Fine())
    cinder.confirm_start((Crashed(), *a.started[1:]), a)
    assert other.left == 0 and len(w.started) == 2 and w.started[-1] == (exe_of(w), "stock" if stock else "patched")
    assert w.with_cinder[-1] != stock and len(w.boxes) == 1     # one question, and nothing said twice


class Fine:
    def wait(self, timeout):
        raise cinder.subprocess.TimeoutExpired("Discord.exe", timeout)


@pytest.mark.parametrize("ends", ["well", "with the lock free", "never"])
def test_discord_opens_after_cinders_update_when_that_is_patching_it(w, monkeypatch, ends):
    w.run()
    monkeypatch.setattr(updater, "load_state", lambda paths: {"state": "applying"})
    monkeypatch.setattr(updater, "lock_held", lambda path: True)
    other = Busy(w, monkeypatch, tries=1)
    a = ["--source", w.source, "--out", w.out, "--runtime", w.runtime]
    w.own_paths()
    assert cinder.main([*a, "--", "discord://-/channels/@me"]) == 0
    assert w.started == other.before and "opens when that is done" in w.boxes[-1]
    other.done()
    if ends == "with the lock free":            # a second click, after the patching but before the end
        assert cinder.main([*a, "--", "discord://two"]) == 0
        assert len(w.started) == 2 and not w.with_cinder[-1]
    # the applier's end
    app = []
    monkeypatch.setattr(cinder, "start_detached", lambda exe, args=(): app.append((exe, list(args))))
    monkeypatch.setattr(updater, "apply_update", lambda *x, **kw: 0)
    b = cinder.parse_args(a)
    b.apply_update, b.restart, b.discord_build, b.roll_back, b.wait_pid = "1.1.0", False, None, False, 0
    if ends == "never":                         # killed; the next update is hours later
        real = cinder.time.time
        monkeypatch.setattr(cinder.time, "time", lambda: real() + 3 * 3600)
    assert cinder.apply_update(b) == 0
    assert app == ([(os.path.join(w.home, "app", "Cinder.exe"), ["--", "discord://-/channels/@me"])] if ends == "well" else [])
    app.clear()
    cinder.apply_update(b)
    assert app == []                            # once


@pytest.mark.parametrize("applier", ["just done", "killed later"])
def test_a_wish_during_an_update_is_never_lost(w, monkeypatch, applier):
    """The applier is gone, and somebody else's build has the lock (found in the review of #300)."""
    w.run()
    monkeypatch.setattr(updater, "load_state", lambda paths: {"state": "applying"})
    looks = [True, False] if applier == "just done" else [True, True]
    monkeypatch.setattr(updater, "lock_held", lambda path: looks.pop(0) if looks else False)
    other = Busy(w, monkeypatch, tries=2 if applier == "just done" else 1)
    w.run("--", "discord://x")
    if applier == "just done":          # an ordinary start: it waits for its turn
        assert w.started[-1] == (exe_of(w), "patched") and len(w.started) == 2 and w.boxes == []
    else:
        assert w.started == other.before and "opens when that is done" in w.boxes[-1]
        other.done()
        began = []
        monkeypatch.setattr(cinder, "start_detached", lambda exe, args=(): began.append([exe, *args]))
        looks[:] = [True, True]                 # the applier's own build: that one leaves it alone
        assert w.run("--build-only") == 0 and began == [] and cinder.load_state()["open_after"]
        looks.clear()
        assert w.run("--build-only") == 0 and began == [cinder.self_command("--", "discord://x")]
        assert w.run("--build-only") == 0 and len(began) == 1
    assert "open_after" not in cinder.load_state()


@pytest.mark.parametrize("args", [(), ("--stock",)])
def test_an_ordinary_start_fulfils_the_wish_of_a_killed_update(w, monkeypatch, args):
    """Clicked during an update that was then killed; clicked again, and Discord opened. The wish is
    still fresh when they close it, and the watcher's next build must not open Discord by itself."""
    w.run()
    cinder.update_state(lambda st: st.__setitem__("open_after", {"at": cinder.time.time(), "args": ["discord://x"]}))
    w.run(*args)
    n = len(w.started)
    assert n == 2 and "open_after" not in cinder.load_state()
    assert w.run("--build-only") == 0 and len(w.started) == n


@pytest.mark.parametrize("updated", [True, False])
@pytest.mark.parametrize("args", [(), ("--stock",)])
def test_the_exe_goes_away_right_before_it_is_started(w, monkeypatch, args, updated):
    """Discord's own update takes the old build: the new one starts, without a question. With no newer
    build the start fails as before."""
    w.run()
    w.answer, real, seen, new = 7, w.start, [], os.path.join(w.source, "phoenix-2.0.101990")
    w.mp.setattr(im.Build.__init__, "__defaults__", (lambda *a, **k: (None, None, ["no map"]),))    # (none for the new build)

    def start(exe, a=()):
        if not seen:
            seen.append(exe)
            if updated:
                for rel, data in T.STOCK.items():
                    T.write(os.path.join(new, *rel.split("/")), data)
                T.write(os.path.join(w.source, "install-state", "phoenix.toml"), b'next = "2.0.101990"\n')
            os.remove(exe)
        real(exe, a)
    monkeypatch.setattr(cinder, "start_detached", start)
    w.run(*args)
    if updated:
        assert w.started[-1][0] == os.path.join(new, "Discord.exe") and len(w.started) == 2
        assert not any("ran into a problem" in b for b in w.boxes)
    else:
        assert len(w.started) == 1 and "ran into a problem" in w.boxes[-1]


def test_the_doctor_looks_at_the_build_that_is_patched_in_place(w):
    args = ["--source", w.source, "--out", w.out, "--runtime", w.runtime, "--doctor", "--share"]
    ready = lambda: "Build ready: pass" in cinder._doctor_report(cinder.parse_args(args))
    w.own_paths()
    assert not ready()
    w.run()
    assert ready()
    w.damage("a dll changed")
    assert not ready()


def test_another_programs_vpcore_doesnt_keep_anybody_from_a_copy(w, monkeypatch):
    """Never in place, no checksums to be had: nothing says that Cinder changed anything here."""
    w.config()
    w.damage("someone else's vpcore.dll")
    os.remove(os.path.join(w.source, "installer.db"))
    w.maps, copies = [], []
    monkeypatch.setattr(cinder, "run_patcher", lambda *a, **k: copies.append(1) or (False, "no"))
    w.run()
    assert copies == [1]


def test_the_last_resort_start_is_without_cinder(w, monkeypatch):
    """The launcher itself fails: Discord is offered without Cinder, and that is what starts."""
    w.run()
    monkeypatch.setattr(cinder, "launch", lambda a: 1 / 0)
    w.run()
    assert w.started[-1] == (exe_of(w), "stock") and not w.with_cinder[-1] and len(w.boxes) == 1
    # and where that can't be had, it isn't claimed
    w.damage("a dll changed")
    w.run()
    assert "Some of its files are still changed" in w.boxes[-1] and not w.with_cinder[-1]


# --- this PC doesn't take the patched Discord.exe

def test_a_patched_exe_that_windows_refuses_is_put_back_at_once(w):
    """Found out by the watcher right after patching, not when the user clicks Discord's own shortcut."""
    w.refused = "Windows doesn't let the changed Discord.exe start (blocked)"
    assert w.run("--build-only") == 0 and w.kind() == "stock"
    w.refused = None
    w.run("--build-only")
    assert w.kind() == "stock", "patched again although it can't start"
    w.run()
    assert w.started[-1] == (exe_of(w), "stock") and "doesn't let the changed Discord.exe start" in w.boxes[-1] and w.retry[-1]
    w.run("--retry")
    assert w.started[-1] == (exe_of(w), "patched")


@pytest.mark.parametrize("code", [225, 4551, 5])
def test_an_antivirus_that_changes_its_mind_later(w, monkeypatch, code):
    """225: a virus, it says. 4551: Smart App Control. The start itself is refused."""
    real = w.start

    def start(exe, args=()):
        if T.read(exe) != T.STOCK["Discord.exe"]:
            raise OSError(22, "blocked", exe, code)
        real(exe, args)
    monkeypatch.setattr(cinder, "start_detached", start)
    w.run()
    assert w.started == [(exe_of(w), "stock")] and len(w.boxes) == 1 and "ran into a problem" not in w.boxes[0]
    w.run("--build-only")
    assert w.kind() == "stock"
    w.run()
    assert len(w.started) == 2 and w.kind() == "stock"


def test_an_exe_that_was_taken_away_is_not_patched_again(w):
    w.serve(T.STOCK)
    w.run()
    w.damage("exe gone")
    w.run()                     # Yes: download it again
    assert w.started[-1] == (exe_of(w), "stock") and "removed the changed Discord.exe" in w.boxes[-1]
    assert w.run("--build-only") == 0 and w.kind() == "stock"


def test_a_discord_for_arm64_is_left_alone(w):
    pe = b"MZ" + bytes(58) + (64).to_bytes(4, "little") + b"PE\0\0"
    for machine, yes in ((b"\x64\x86", True), (b"\x64\xaa", False)):
        T.write(os.path.join(w.home, "x.exe"), pe + machine + bytes(100))
        assert im._is_x64(os.path.join(w.home, "x.exe")) == yes
    w.mp.setattr(im, "_is_x64", lambda exe: False)
    w.run()
    assert w.started[-1] == (exe_of(w), "stock") and "not x64" in w.boxes[-1]


def test_what_is_written_is_on_the_disk_before_it_gets_its_name(w, monkeypatch):
    """A power cut between the two would leave zeros under the name."""
    order = []
    monkeypatch.setattr(os, "fsync", lambda fd: order.append("disk"))
    real = os.replace
    monkeypatch.setattr(os, "replace", lambda a, b: (order.append(os.path.basename(b)), real(a, b)))
    updater.write_json(w.path("x.json"), {"a": 1})
    cinder.save_state(cinder.load_state(), w.path("y.json"))
    assert order == ["disk", "x.json", "disk", "y.json"]


def test_a_paused_build_goes_back_to_stock_by_itself(w, monkeypatch):
    """Paused is paused, also for a click on Discord's own shortcut."""
    class Stop(Exception):
        pass
    calls = []

    def idle(*_):
        if len(calls) > 3:
            raise Stop
        calls.append(None)
    w.run()
    w.config(in_place=True, paused="2.0.101989")
    monkeypatch.setattr(cinder, "idle", idle)
    monkeypatch.setattr(cinder.subprocess, "call", lambda cmd, **k: calls.append(1) or w.run("--build-only"))
    monkeypatch.setattr(cinder, "refresh_map", lambda *a: None)
    w.procs = {1: exe_of(w)}
    a = cinder.parse_args(["--watch", "--source", w.source, "--out", w.out, "--runtime", w.runtime])
    with pytest.raises(Stop):
        cinder.watch(a)
    assert w.kind() == "patched" and 1 not in calls             # Discord is open: nothing is touched
    w.procs, calls[:] = {}, []
    with pytest.raises(Stop):
        cinder.watch(a)
    assert w.kind() == "stock" and calls.count(1) == 1          # once, not in every round


# --- found in the review of 601c81c9

@pytest.mark.parametrize("lost", ["the record", "all but the second copy of it"])
def test_in_place_off_and_the_record_lost(w, monkeypatch, lost):
    """Whatever still says that Cinder was here counts, not the record alone."""
    def lose():
        w.config(in_place=True)
        w.run()
        w.damage("record gone")
        if lost != "the record":
            os.remove(os.path.join(w.src, "vp-symbols.json"))
            os.remove(os.path.join(w.src, "vpcore.dll"))
            os.remove(w.path("launcher-state.json"))
        assert w.kind() == "patched"
    lose()
    w.config(paused="2.0.101989")
    w.run()
    assert w.started[-1] == (exe_of(w), "stock") and "started without Cinder" in w.boxes[-1]
    lose()
    w.config()                                      # a copy needs stock files too, before it is made
    sources = []
    monkeypatch.setattr(cinder, "run_patcher", lambda *a, **k: sources.append(w.kind()) or (False, "no"))
    w.run()
    assert sources == ["stock"] and w.started[-1] == (exe_of(w), "stock")
    lose()
    assert w.run("--unpatch") == 0 and w.kind() == "stock"


@pytest.mark.parametrize("how", ["start", "--stock", "launcher failed", "keeps moving"])
def test_discord_updates_itself_in_the_middle_of_a_start(w, monkeypatch, how):
    """The old build's folder goes away while Cinder works on it; the new one is there and complete."""
    w.run()
    T.write(w.runtime, b"runtime 2")            # there is something to do
    new, moves = [w.src], []

    def update():
        if not moves or how == "keeps moving":
            moves.append(1)
            old, n = new[0], 101989 + len(moves)
            new[0] = os.path.join(w.source, f"phoenix-2.0.{n}")
            for rel, data in T.STOCK.items():
                T.write(os.path.join(new[0], *rel.split("/")), data)
            T.write(os.path.join(w.source, "install-state", "phoenix.toml"), f'next = "2.0.{n}"\n'.encode())
            shutil.rmtree(old)
    for name in ("prepare", "make_stock"):
        real = getattr(im.Build, name)
        monkeypatch.setattr(im.Build, name, lambda b, real=real: (update(), real(b))[1])
    w.mp.setattr(im.Build.__init__, "__defaults__", (lambda *a, **k: (None, None, ["no map"]),))
    if how == "launcher failed":
        monkeypatch.setattr(cinder, "launch", lambda a: 1 / 0)
    w.run(*(["--stock"] if how == "--stock" else []))
    said = [b for b in w.boxes if "missing" in b or "Download" in b]
    if how == "keeps moving":
        # it gives up looking, and says what it sees: not a launcher error
        assert 4 <= len(moves) < 9 and w.boxes and not any("ran into a problem" in b for b in w.boxes)
    else:
        assert said == [] and w.started[-1][0] == os.path.join(new[0], "Discord.exe") and len(w.started) == 2


def test_the_newest_build_without_its_exe_is_not_passed_over(w):
    """An antivirus took it, and an older build is still there: that is not Discord updating itself."""
    shutil.copytree(w.src, os.path.join(w.source, "phoenix-2.0.101000"))
    w.run()
    w.damage("exe gone")
    w.answer = 7
    w.run()
    assert "Download it again from Discord?" in w.boxes[0] and len(w.started) == 1


def test_a_stock_discord_doesnt_hold_up_a_copy(w, monkeypatch):
    """Patched in place once, long undone: a copy is built while Discord is open, as before."""
    w.run()
    assert w.run("--unpatch") == 0
    copies = []
    monkeypatch.setattr(cinder, "run_patcher", lambda *a, **k: copies.append(1) or (False, "no"))
    w.procs = {1: exe_of(w)}
    w.run()
    assert copies == [1]


@pytest.mark.parametrize("yes", [True, False])
@pytest.mark.parametrize("how", ["--stock", "paused", "crashed", "no runtime", "launcher failed"])
def test_discord_exe_is_gone(w, monkeypatch, how, yes):
    """Every way to a Discord without Cinder offers to get it back; a No says how else."""
    w.run()
    w.damage("exe gone")
    w.serve(T.STOCK)
    args = ["--stock"] if how == "--stock" else []
    if how == "paused":
        w.config(in_place=True, paused="2.0.101989")
    elif how == "crashed":
        crash_twice(w)
    elif how == "no runtime":
        os.remove(w.runtime)
    elif how == "launcher failed":
        monkeypatch.setattr(cinder, "launch", lambda a: 1 / 0)
    monkeypatch.setattr(cinder, "message_box", lambda text, flags, timeout=None:
                        w.boxes.append(text) or (cinder.IDYES if yes or "ran into a problem" in text else 7))
    w.run(*args)
    asked = [b for b in w.boxes if "Download it again from Discord?" in b]
    assert len(asked) == 1 and "discord.com" in asked[0]
    if yes:
        assert w.started[-1] == (exe_of(w), "stock") and len(w.started) == 2
    else:
        assert len(w.started) == 1 and "Reinstall Discord from discord.com" in w.boxes[-1]
        assert not any("started without Cinder" in b for b in w.boxes)


@pytest.mark.parametrize("secs", ["a moment", "for good"])
def test_a_launcher_json_in_use_loses_nothing(w, monkeypatch, secs):
    """An antivirus or install.ps1 has it open."""
    w.config(in_place=True, pin=BUILD, updates="off", check_update="x.ps1")
    before, real, n = T.read(w.path("launcher.json")), open, []

    def busy(p, *x, **k):
        if str(p).endswith("launcher.json") and (secs == "for good" or len(n) < 6):
            n.append(1)
            raise PermissionError(13, "in use", p)
        return real(p, *x, **k)
    w.run()
    a = cinder.parse_args(["--unpatch", "--source", w.source, "--out", w.out, "--runtime", w.runtime])
    with monkeypatch.context() as m:
        m.setattr("builtins.open", busy)
        m.setattr(cinder.shutil, "copyfile", lambda *x: pytest.fail("in use is not damaged"))
        rc = cinder.unpatch(a)
    now = json.loads(T.read(w.path("launcher.json")))
    if secs == "for good":
        assert rc == updater.EXIT_BUSY and T.read(w.path("launcher.json")) == before and w.kind() == "patched"
    else:
        assert rc == 0 and now == {"pin": BUILD, "updates": "off", "check_update": "x.ps1"} and w.kind() == "stock"
    assert not os.path.exists(w.path("launcher.json.damaged"))


def test_cinders_update_is_looked_for_without_its_library(w, monkeypatch):
    """It is what brings the library back."""
    class Stop(Exception):
        pass
    w.run()
    os.remove(w.runtime)
    rounds = []
    monkeypatch.setattr(cinder, "idle", mock.Mock(side_effect=Stop))
    monkeypatch.setattr(cinder.buildinfo, "FROZEN", True)
    monkeypatch.setattr(cinder, "update_round", lambda *a: rounds.append(1))
    monkeypatch.setattr(updater, "clean_stages", lambda p: None)
    with pytest.raises(Stop):
        cinder.watch(cinder.parse_args(["--watch", "--source", w.source, "--out", w.out, "--runtime", w.runtime]))
    assert rounds == [1]


def test_putting_the_files_back_shows_a_window_once(w, monkeypatch):
    titles = []
    monkeypatch.setattr(cinder, "with_progress", lambda title, text, fn: titles.append(text) or fn())
    w.run()
    w.run("--stock")
    w.run("--stock")
    assert [t for t in titles if "Discord's own files back" in t] == ["Putting Discord's own files back..."]


# --- crashes at start

def crash_twice(w, choose_stock=True):
    key = cinder.in_place_crash_key(w.src, T.sha(T.read(w.runtime)))
    cinder.update_state(lambda st: st["crashes"].__setitem__(key, {"count": 2, **({"stock": True} if choose_stock else {})}))


def test_without_cinder_after_crashes_holds(w, monkeypatch):
    """The user's choice: no start and no round of the watcher patches it again."""
    w.run()
    crash_twice(w)
    monkeypatch.setattr(inplace, "patch", lambda *a, **k: pytest.fail("patched again"))
    w.run()
    assert w.started[-1] == (exe_of(w), "stock")
    assert w.run("--build-only") == 0 and w.kind() == "stock"
    a = cinder.parse_args(["--source", w.source, "--out", w.out, "--runtime", w.runtime])
    assert cinder.needs_build(a, cinder.load_config(), BUILD) is None       # the watcher has nothing to do
    w.run()
    assert w.started[-1] == (exe_of(w), "stock")


def test_the_crash_question_comes_before_any_patching(w, monkeypatch):
    crash_twice(w, choose_stock=False)
    monkeypatch.setattr(inplace, "patch", lambda *a, **k: pytest.fail("patched before asking"))
    w.run()
    assert "closed 2 times" in w.boxes[0] and w.started == [(exe_of(w), "stock")]


def test_try_again_after_crashes_patches(w):
    w.run()
    crash_twice(w)
    w.run()
    w.run("--retry")
    assert w.started[-1] == (exe_of(w), "patched")


# --- one file changed behind Cinder's back, a shared Discord

def test_one_stock_dll_put_back_is_noticed(w):
    """Same size, and the time Discord's package gives it."""
    dll = os.path.join(w.src, T.DLL)
    old = 1_700_000_000_000_000_000
    os.utime(dll, ns=(old, old))
    w.run()
    T.write(dll, T.STOCK[T.DLL])
    os.utime(dll, ns=(old, old))
    w.run()
    assert w.started[-1] == (exe_of(w), "patched") and w.state()["undone"] == 1


def test_a_discord_outside_this_users_folder_is_never_patched_in_place(w, tmp_path, monkeypatch):
    """launcher.json's source can name a folder that other Windows users start Discord from too."""
    monkeypatch.setattr(cinder, "LOCAL", str(tmp_path / "Cinder" / "elsewhere"))
    copies = []
    cinder.use_channel("stable")
    T.write(cinder.CONFIG_PATH, json.dumps({"in_place": True}).encode())
    with mock.patch.object(cinder, "run_patcher", lambda *a, **k: copies.append(1) or (False, "no")), \
            mock.patch.object(cinder, "confirm_start", lambda started, a: None):
        cinder.main(["--source", w.source, "--out", w.out, "--runtime", w.runtime])
    assert copies == [1] and w.kind() == "stock"


# --- the watcher and Cinder's own updates

def test_the_watcher_waits_for_discord_to_close(w, monkeypatch):
    calls, rounds = [], []

    class Stop(Exception):
        pass

    def idle(*_):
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

    def idle(*_):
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


@pytest.mark.parametrize("in_place", [True, False])
def test_links_and_shortcuts_are_discords_own_in_place(w, monkeypatch, in_place):
    class Stop(Exception):
        pass
    taken = []
    w.config(in_place=in_place)
    cinder.update_state(lambda st: st.__setitem__("stock_started", "now"))
    monkeypatch.setattr(cinder.buildinfo, "FROZEN", True)
    monkeypatch.setattr(cinder, "reassert_url_handler", lambda *a, **k: taken.append("links"))
    monkeypatch.setattr(cinder, "retake_shortcuts", lambda *a, **k: taken.append("shortcuts"))
    monkeypatch.setattr(cinder, "pick_build", lambda *a: None)
    monkeypatch.setattr(cinder, "update_round", lambda *a: None)
    monkeypatch.setattr(cinder, "idle", mock.Mock(side_effect=Stop))
    with pytest.raises(Stop):
        cinder.watch(cinder.parse_args(["--watch", "--source", w.source, "--out", w.out, "--runtime", w.runtime]))
    assert taken == ([] if in_place else ["links", "shortcuts"])


@pytest.mark.parametrize("in_place", [True, False])
def test_cinders_own_update_is_told_where_discord_runs(w, monkeypatch, in_place):
    """The watcher's round, the applier, and the check just before it swaps app\\."""
    w.config(in_place=in_place)
    want = [w.src] if in_place else []
    a = cinder.parse_args(["--source", w.source, "--out", w.out, "--runtime", w.runtime])
    seen = []
    monkeypatch.setattr(updater, "tick", lambda *x, **kw: seen.append(list(kw["discord_dirs"])))
    cinder.update_round(a, cinder.load_config(), BUILD)
    monkeypatch.setattr(updater, "apply_update", lambda *x, **kw: seen.append(list(kw["discord_dirs"])))
    a.apply_update, a.restart, a.discord_build, a.roll_back, a.wait_pid = "1.1.0", False, None, False, 0
    cinder.apply_update(a)
    assert seen == [want, want]


def test_cinders_own_update_waits_for_a_discord_patched_in_place(tmp_path, monkeypatch):
    paths = updater.Paths(str(tmp_path / "Cinder"))
    folder = str(tmp_path / "Discord" / BUILD)
    procs = {5: os.path.join(folder, "Discord.exe")}
    assert updater.busy(paths, procs) == [] and updater.busy(paths, procs, discord_dirs=[folder])
    # the applier itself
    monkeypatch.setattr(updater, "staged", lambda p, v: {"build": v})
    monkeypatch.setattr(updater, "installed_build", lambda p: "1.0.0")
    monkeypatch.setattr(updater, "recover", lambda p: None)
    monkeypatch.setattr(updater, "swap_in", lambda p, v: pytest.fail("swapped under a running Discord"))
    started = []
    rc = updater.apply_update(paths, "1.1.0", run=lambda cmd: 0, start=lambda *x: started.append(x), procs=procs, discord_dirs=[folder])
    assert rc == 1 and started


@pytest.mark.skipif(sys.platform != "win32", reason="Windows' own locks and read-only attribute")
@pytest.mark.parametrize("how", ["read-only", "locked", "scanned"])
@pytest.mark.parametrize("rel", [T.EXE, T.DLL, *T.ADD, inplace.RECORD_NAME])
def test_a_held_file_stops_discords_own_files_before_the_first_change(app, how, rel):
    """As in patch() and restore(): no Discord half put back, no record left behind."""
    T.patch(app)
    T.write(os.path.join(app, *T.CLIPS.split("/")), b"damaged")
    before = T.tree(app)
    fetch = lambda: inplace.put_stock(app, T.HASHES, [(k, io.BytesIO(v)) for k, v in T.STOCK.items()])
    with T.held(os.path.join(app, *rel.split("/")), how):
        with pytest.raises(inplace.InPlaceError) as e:
            fetch()
    assert os.path.basename(rel) in str(e.value) and "WinError" not in str(e.value)
    assert T.tree(app) == before
    fetch()
    assert T.tree(app) == T.STOCK_TREE


@pytest.mark.skipif(sys.platform != "win32", reason="junctions and short names are Windows'")
@pytest.mark.parametrize("how", ["direct", "junction", "short name", "upper case"])
def test_a_running_discord_is_seen_however_its_folder_is_written(tmp_path, how):
    """Windows reports a process by its real path (found in the review of #300)."""
    import _winapi
    import ctypes
    root = tmp_path / "real drive"
    for v in ("phoenix-2.0.101652", BUILD):
        T.write(str(root / v / "Discord.exe"), T.read(os.path.join(os.environ["SystemRoot"], "System32", "ping.exe")))
    source = str(root)
    if how == "junction":
        source = str(tmp_path / "Discord")
        _winapi.CreateJunction(str(root), source)
    elif how == "short name":
        buf = ctypes.create_unicode_buffer(1024)
        ctypes.windll.kernel32.GetShortPathNameW(source, buf, 1024)
        source = buf.value
    elif how == "upper case":
        source = source.upper()
    import subprocess
    p = subprocess.Popen([os.path.join(source, "phoenix-2.0.101652", "Discord.exe"), "-n", "30", "127.0.0.1"], stdout=subprocess.DEVNULL)
    try:
        procs = {k: v for k, v in updater.process_paths().items() if k == p.pid}
        assert procs and im.discord_open(source, procs)
        assert updater.busy(updater.Paths(str(tmp_path / "Cinder")), procs, discord_dirs=im.phoenix_folders(source))
        assert not im.discord_open(str(tmp_path), procs)
    finally:
        p.kill()
        p.wait()


def test_a_cinder_update_is_not_rolled_back_because_discord_is_open(tmp_path, monkeypatch):
    """--build-only answers EXIT_BUSY when Discord was started meanwhile: the release stays in."""
    paths = updater.Paths(str(tmp_path / "Cinder"))
    monkeypatch.setattr(updater, "staged", lambda p, v: {"build": v})
    monkeypatch.setattr(updater, "installed_build", lambda p: "1.0.0")
    monkeypatch.setattr(updater, "recover", lambda p: None)
    monkeypatch.setattr(updater, "swap_in", lambda p, v: None)
    monkeypatch.setattr(updater, "unpause", lambda p, s: None)
    monkeypatch.setattr(updater, "set_installed", lambda p, v: None)
    monkeypatch.setattr(updater, "roll_back", lambda p: pytest.fail("rolled back"))
    rc, _ = updater._apply(paths, "1.1.0", lambda cmd: updater.EXIT_BUSY, {}, "2.0.101989")
    assert rc == 0 and updater.load_state(paths)["last"]["result"] == "ok"
