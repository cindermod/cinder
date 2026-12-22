"""Signed fixes on top of linux.py's scan (fixes.py, docs/build-fixes.md): what a fix may change, that it
never overrules a scanner that answers differently, that a start never depends on the server, and that a
fix that comes out later reaches Discord's next start. The stand-in scanner is test_linux_scan.py's; the
server is a real one on localhost."""
import base64, contextlib, copy, functools, hashlib, http.server, json, os, platform, shutil, subprocess, sys, threading, time

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
sys.path.insert(0, HERE)
import ed25519  # noqa: E402
import fixes  # noqa: E402
import linux  # noqa: E402
import map_pubkey  # noqa: E402
import mapapply  # noqa: E402
from test_build_id import BID, elf, note  # noqa: E402
from test_linux_scan import runs, setup  # noqa: E402

SEED = hashlib.sha256(b"throwaway test key, not Cinder's").digest()
PUB = base64.b64encode(ed25519.public_key(SEED)).decode()
ID = BID.hex()
NAME = f"linux-x64-{ID}.json"
# the stand-in scanner finds a at 0x1000, b at 0x1001 and the field f = 8, and misses c
H1, H2 = "4157" * 8, "55" * 16
CORRECT = {"symbol": "a", "scan": "0x1000", "use": {"rva": "0x2000", "head": H1}, "why": "it took the caller"}
ADD = {"symbol": "c", "scan": None, "use": {"rva": "0x3000", "head": H2}, "why": "not found on this build"}
OFF = {"symbol": "b", "scan": "0x1001", "use": None, "why": "crashes when a menu opens"}
FIELD = {"field": "f", "scan": 8, "use": 16, "why": "the struct grew"}
SCAN = {"version": "linux-x", "symbols": {"a": {"rva": 0x1000, "head": "55"}, "b": {"rva": 0x1001, "head": "41"}},
        "fields": {"f": 8}}


def doc(*fs, serial=1, **over):
    return {"format": 1, "kind": "cinder-fixes", "serial": serial, "fixes": list(fs), "signature": None,
            "build": {"platform": "linux", "arch": "x64", "id": ID, "discord": "2.0.101989"}, **over}


def sign(d, seed=SEED):
    d = {k: v for k, v in d.items() if k != "signature"}
    return {**d, "signature": "ed25519:" + base64.b64encode(ed25519.sign(seed, mapapply.signing_bytes(d))).decode()}


# --- what a fix does

def test_a_fix_corrects_adds_and_turns_off_and_leaves_the_scan_alone():
    before = copy.deepcopy(SCAN)
    m, applied = fixes.apply(SCAN, doc(CORRECT, ADD, OFF, FIELD))
    assert m["symbols"] == {"a": {"rva": 0x2000, "head": H1}, "c": {"rva": 0x3000, "head": H2}}
    assert m["fields"] == {"f": 16} and m["version"] == "linux-x"
    assert [a[:2] for a in applied] == [("a", "corrected"), ("c", "added"), ("b", "off"), ("f", "corrected")]
    assert SCAN == before and fixes.apply(SCAN, None) == (SCAN, [])


@pytest.mark.parametrize("answer", [0x2000, 0x4000, None])
def test_a_fix_never_overrules_another_answer(answer):
    """A scanner that got it right, found something else or found nothing isn't the one the fix is about."""
    scan = {**SCAN, "symbols": {"a": {"rva": answer, "head": "cc"}} if answer else {}}
    assert fixes.apply(scan, doc(CORRECT)) == (scan, [])


def test_each_wrong_answer_can_have_its_own_fix():
    other = {**CORRECT, "scan": "0x5000"}
    assert fixes.apply(SCAN, doc(other, CORRECT))[0]["symbols"]["a"]["rva"] == 0x2000
    scan = {**SCAN, "symbols": {"a": {"rva": 0x5000, "head": "cc"}}}
    assert fixes.apply(scan, doc(other, CORRECT))[0]["symbols"]["a"]["rva"] == 0x2000


def test_before_ends_a_fix_at_a_cinder_version():
    d = doc({**OFF, "before": "0.55.0"})
    got = {v: bool(fixes.apply(SCAN, d, v)[1]) for v in ("0.54.9", "0.9.0", "0.55.0", "0.55.0+abc", "1.0.0", None, "dev")}
    assert got == {"0.54.9": True, "0.9.0": True, "0.55.0": False, "0.55.0+abc": False, "1.0.0": False, None: True, "dev": True}


# --- what a file must be

@pytest.mark.parametrize("bad", [
    {**CORRECT, "use": {"rva": "0x1000", "head": H1}},        # changes nothing
    {**CORRECT, "use": {"rva": "0x0", "head": H1}}, {**CORRECT, "use": {"rva": "0x2000", "head": ""}},
    {**CORRECT, "use": {"rva": "0x2000", "head": H1 + "5"}}, {**CORRECT, "use": {"rva": "0x2000", "head": "55" * 7}}, {**CORRECT, "use": {"rva": 0x2000, "head": H1}},
    {**CORRECT, "scan": 0x1000}, {**CORRECT, "scan": "1000"}, {**CORRECT, "why": " "}, {**CORRECT, "extra": 1},
    {**CORRECT, "symbol": "../a"}, {**CORRECT, "field": "f"}, {**OFF, "scan": None}, {**OFF, "before": "soon"},
    {**FIELD, "use": "0x10"}, {**FIELD, "use": True}, {"symbol": "a"}, "a", None])
def test_one_malformed_fix_refuses_the_file(bad):
    with pytest.raises(fixes.FixError):
        fixes.check(sign(doc(ADD, bad)), "linux", "x64", ID, pubkey=PUB)


def test_a_file_must_be_signed_and_for_this_build():
    good = sign(doc(CORRECT))
    fixes.check(good, "linux", "x64", ID, pubkey=PUB)
    other = {"platform": "linux", "arch": "x64", "id": "0" * 40}
    for d in ({**good, "serial": 2}, doc(CORRECT), sign(doc(CORRECT), b"\1" * 32), sign(doc(CORRECT, build=other)),
              sign(doc(CORRECT, format=2)), sign(doc(CORRECT, kind="x")), sign(doc(CORRECT, serial=0)),
              sign(doc(CORRECT, serial=True)), sign(doc(CORRECT, CORRECT)), sign(doc(fixes=None)), sign(doc(CORRECT, extra=1)),
              sign(doc(*({**CORRECT, "symbol": f"s{i}"} for i in range(257)))), [], None):
        with pytest.raises(fixes.FixError):
            fixes.check(d, "linux", "x64", ID, pubkey=PUB)


# --- starting Discord

class World:
    """A Discord build, the stand-in scanner and a fixes server for linux.prepare."""

    def __init__(self, tmp, mp):
        self.tmp, self.delay, self.hits = str(tmp), 0, []
        self.phoenix, self.cache = setup(self.tmp)
        with open(self.phoenix, "wb") as f:
            f.write(elf(note(3, b"GNU\0", BID)))
        self.runtime = os.path.join(self.tmp, "libcinder.so")
        with open(self.runtime, "wb") as f:
            f.write(b"\x7fELF" + b"\0" * 60)
        self.root, self.tree = os.path.dirname(self.cache), os.path.join(self.tmp, "srv")
        self.rt = os.path.join(self.root, "runtime")
        os.makedirs(self.tree)
        self.lines = []
        mp.setattr(linux, "REPO", self.tmp)
        mp.setattr(linux, "log", self.lines.append)
        mp.setattr(linux, "discord_running", lambda p: False)
        mp.setattr(platform, "machine", lambda: "x86_64")
        mp.setattr(map_pubkey, "PUBLIC_KEY", PUB)

    def put(self, d):
        with open(os.path.join(self.tree, NAME), "w") as f:
            f.write(d if isinstance(d, str) else json.dumps(d))

    def start(self, **kw):
        del self.lines[:]
        linux.prepare(self.phoenix, self.runtime, self.root, **kw)
        return self.symbols()

    def symbols(self):
        with open(os.path.join(self.rt, "vp-symbols.json")) as f:
            return {n: s["rva"] for n, s in json.load(f)["symbols"].items()}

    def said(self, text):
        return any(text in line for line in self.lines)

    def age(self, name):
        os.utime(os.path.join(self.rt, name), (1, 1))


@pytest.fixture
def w(tmp_path, monkeypatch):
    if os.name == "nt":
        pytest.skip("the stand-in cinder-scan is a #! script")
    old = os.environ.get("CINDER_SCAN")
    world = World(tmp_path, monkeypatch)

    class Handler(http.server.SimpleHTTPRequestHandler):
        def do_GET(self):
            world.hits.append(self.path)
            time.sleep(world.delay)
            with contextlib.suppress(OSError):
                super().do_GET()

        def log_message(self, *a):
            pass
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=world.tree))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    world.base = f"http://127.0.0.1:{srv.server_port}"
    monkeypatch.setenv("CINDER_FIXES", world.base)
    yield world
    srv.shutdown()
    srv.server_close()
    os.environ.pop("CINDER_SCAN", None) if old is None else os.environ.__setitem__("CINDER_SCAN", old)


SCANNED = {"a": 0x1000, "b": 0x1001}


def test_no_fixes_is_the_usual_answer(w):
    assert w.start() == SCANNED and w.hits == [f"/{NAME}"] and runs(w.tmp) == 1
    assert os.path.exists(os.path.join(w.rt, linux.FIXES_CHECKED)) and not w.said("fixes:")
    assert open(os.path.join(w.rt, "patch-source.txt")).read() == "Cinder scanned this Discord build itself\n"


def test_a_fix_is_used_at_once_and_said(w):
    w.put(sign(doc(CORRECT, ADD, OFF)))
    assert w.start() == {"a": 0x2000, "c": 0x3000}
    assert w.said("[a] corrected by a fix for this Discord build: it took the caller")
    assert w.said("[b] off by a fix") and not w.said("[c] not found")
    assert "    b off: crashes when a menu opens" in open(os.path.join(w.rt, "patch-source.txt")).read()
    cached = json.load(open(w.cache))[ID]["map"]["symbols"]
    assert {n: s["rva"] for n, s in cached.items()} == SCANNED          # the cache holds what the scan said


def test_without_the_server_the_scan_and_the_kept_fixes_do(w, monkeypatch):
    monkeypatch.setenv("CINDER_FIXES", "http://127.0.0.1:9")
    assert w.start() == SCANNED and not os.path.exists(os.path.join(w.rt, linux.FIXES_CHECKED))
    monkeypatch.setenv("CINDER_FIXES", w.base)
    w.put(sign(doc(CORRECT)))
    assert w.start()["a"] == 0x2000
    monkeypatch.setenv("CINDER_FIXES", "http://127.0.0.1:9")
    assert w.start()["a"] == 0x2000 and runs(w.tmp) == 1


def test_a_slow_server_costs_a_start_a_second_at_most(w, monkeypatch):
    monkeypatch.setattr(linux, "FIXES_WAIT", 0.2)
    w.put(sign(doc(CORRECT)))
    w.delay = 3
    t = time.monotonic()
    assert w.start() == SCANNED and time.monotonic() - t < 2
    w.delay = 0
    assert linux.check_fixes(w.phoenix, w.root) and w.symbols()["a"] == 0x2000 and runs(w.tmp) == 1


@pytest.mark.parametrize("raw", ["<html>", "[]", '{"kind": "cinder-fixes"}', json.dumps(sign(doc(CORRECT), b"\2" * 32)),
                                 json.dumps({**sign(doc(CORRECT)), "serial": 9}), "[" * 100000])
def test_a_bad_file_changes_nothing(w, raw):
    w.put(raw)
    assert w.start() == SCANNED and w.said("refused")
    assert not os.path.exists(os.path.join(w.root, "fixes", NAME))


def test_only_a_newer_file_replaces_the_kept_one(w):
    """Whoever controls the server has every file ever signed, and can leave one out."""
    w.put(sign(doc(CORRECT, serial=2)))
    assert w.start()["a"] == 0x2000
    w.put(sign(doc(OFF, serial=1)))
    assert w.start() == {"a": 0x2000, "b": 0x1001}
    os.remove(os.path.join(w.tree, NAME))
    assert w.start()["a"] == 0x2000
    w.put(sign(doc(serial=3)))          # how a fix is withdrawn
    assert w.start() == SCANNED


def test_a_fixed_scanner_wins_over_the_kept_fix(w):
    """The case full maps get wrong: the user updates to a Cinder that finds the right function."""
    w.put(sign(doc(CORRECT)))
    assert w.start()["a"] == 0x2000
    scanner = os.environ["CINDER_SCAN"]
    text = open(scanner).read().replace('"a": {"rva": 4096', '"a": {"rva": 8208')
    with open(scanner, "w") as f:
        f.write(text)
    assert w.start()["a"] == 0x2010 and runs(w.tmp) == 2


def test_a_local_file_needs_no_signature_and_is_not_kept(w, monkeypatch):
    path = os.path.join(w.tmp, "mine.json")
    json.dump(doc(CORRECT), open(path, "w"))
    monkeypatch.setenv("CINDER_FIXES", path)
    assert w.start()["a"] == 0x2000 and w.hits == [] and not os.path.exists(os.path.join(w.root, "fixes"))
    monkeypatch.setenv("CINDER_FIXES", "off")
    assert w.start() == SCANNED and w.hits == []


def test_a_later_fix_ends_a_crash_loop(w):
    """Discord crashed with Cinder until Cinder gave up; the fix comes out; the next start has Cinder."""
    w.start()
    key = linux.stamp(w.phoenix, w.runtime)
    look = lambda: linux.check_fixes(w.phoenix, w.root, 3.0)  # noqa: E731
    told = []
    tell = lambda *a: told.append(a[0])  # noqa: E731
    assert linux.exited(w.root, key, 139, 5, tell, look) == 0
    assert linux.exited(w.root, key, 139, 5, tell, look) == linux.EXIT_STOCK and linux.read_stock(w.root)
    w.put(sign(doc(OFF)))
    assert linux.check_fixes(w.phoenix, w.root) is True
    assert w.symbols() == {"a": 0x1000} and linux.read_stock(w.root) is None and not linux.load_state(w.root)["crashes"]
    assert linux.check_fixes(w.phoenix, w.root) is False                # nothing new: nothing touched
    # and when it is out already as Discord crashes, no second crash is needed
    w.put(sign(doc(OFF, CORRECT, serial=2)))
    assert linux.exited(w.root, key, 139, 5, tell, look) == 0 and told[-1] == "Cinder has a fix for this"
    assert w.symbols() == {"a": 0x2000} and runs(w.tmp) == 1


def test_status_tells_where_the_symbols_come_from(w, capsys):
    w.put(sign(doc(CORRECT)))
    w.start()
    linux.save_conf(w.root, {"phoenix": w.phoenix, "version": "test", "runtime": w.runtime})
    linux.status(w.root)
    out = capsys.readouterr().out
    assert "2 symbols, 1 fields, scanned " in out and "             a corrected: it took the caller\n" in out


def test_the_launcher_picks_a_later_fix_up_in_the_background(tmp_path):
    """The real shell launcher, with a program that has a build-id standing in for Discord: the first start
    scans and asks; the next ones don't ask again until the last answer is old; then a fix that came out
    since is there for the start after, also when Cinder had stopped starting with Discord."""
    true = shutil.which("true")
    if os.name == "nt" or not sys.platform.startswith("linux") or not linux.phoenix_build_id(true):
        pytest.skip("Linux with a build-id in `true` only")
    t = str(tmp_path)
    old = os.environ.get("CINDER_SCAN")
    phoenix, cache = setup(t)
    scanner = os.environ["CINDER_SCAN"]
    os.environ.pop("CINDER_SCAN") if old is None else os.environ.__setitem__("CINDER_SCAN", old)
    shutil.copy(true, phoenix)
    root, rt, runtime = os.path.dirname(cache), os.path.join(os.path.dirname(cache), "runtime"), os.path.join(t, "libcinder.so")
    shutil.copy(true, runtime)
    fix, bid = os.path.join(t, "fix.json"), linux.phoenix_build_id(phoenix)
    with open(fix, "w") as f:
        json.dump(doc(build={"platform": "linux", "arch": "x64", "id": bid}), f)
    conf = {"version": "t", "python": sys.executable, "cli": os.path.join(os.path.dirname(HERE), "linux.py"), "phoenix": phoenix,
            "runtime": runtime, "launcher": os.path.join(t, "cinder"), "desktop_id": ""}
    linux.save_conf(root, conf)
    linux.write_launcher(conf, root)
    env = {**os.environ, "CINDER_SCAN": scanner, "CINDER_FIXES": fix, "CINDER_DATA_DIR": root, "HOME": t,
           "PATH": "/usr/bin:/bin", "DBUS_SESSION_BUS_ADDRESS": "none:"}

    def start():
        r = subprocess.run([conf["launcher"]], env=env, capture_output=True, text=True, timeout=60)
        assert r.returncode == 0, r.stderr + open(os.path.join(root, "launcher.log")).read()

    def symbols():
        with open(os.path.join(rt, "vp-symbols.json")) as f:
            return {n: s["rva"] for n, s in json.load(f)["symbols"].items()}

    def wait_for(want):
        end = time.monotonic() + 20
        while symbols() != want and time.monotonic() < end:
            time.sleep(0.05)
        return symbols()

    start()
    assert symbols() == SCANNED and runs(t) == 1
    checked = os.path.join(rt, linux.FIXES_CHECKED)
    with open(checked, "w"):    # a local file is no answer from the server, so nothing marked it
        pass
    with open(fix, "w") as f:
        json.dump(doc(CORRECT, build={"platform": "linux", "arch": "x64", "id": bid}), f)
    start()
    time.sleep(1)
    assert symbols() == SCANNED                                     # asked a moment ago
    os.utime(checked, (1, 1))
    linux.write_stock(root, linux.stamp(phoenix, runtime), "Discord closed 2 times")
    start()
    assert wait_for({**SCANNED, "a": 0x2000})["a"] == 0x2000 and runs(t) == 1
    end = time.monotonic() + 10
    while linux.read_stock(root) and time.monotonic() < end:
        time.sleep(0.05)
    assert linux.read_stock(root) is None
