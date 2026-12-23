"""launcher/brokenlist.py: the signed list of what a Discord version broke. Temporary folders, a made-up
key and a server that is a function: no network, no Discord. Run with `python -m pytest launcher/tests`
or `python launcher/tests/test_brokenlist.py`."""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import base64, contextlib, hashlib, io, json, os, sys, time, unittest, urllib.error

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), "patcher"))
import brokenlist as bl  # noqa: E402
import ed25519  # noqa: E402
import mapapply  # noqa: E402

SEED = hashlib.sha256(b"off list test key").digest()
PUB = base64.b64encode(ed25519.public_key(SEED)).decode()
OTHER = hashlib.sha256(b"someone else's key").digest()
BASE = {"CINDER_MAP_URL": "https://maps.example/maps"}
ENTRY = {"platform": "windows", "build": "2.0.7", "plugins": ["PinDMs"], "why": "Moved", "fixed_in": "0.56.0"}


def signed(made=100, entries=(ENTRY,), seed=SEED, message=bl.signing_bytes, **more):
    m = {"format": 1, "kind": bl.KIND, "made": made, "entries": list(entries), **more}
    m["signature"] = "ed25519:" + base64.b64encode(ed25519.sign(seed, message(m))).decode()
    return json.dumps(m).encode()


class Server:
    """An opener: answers with body, or raises it; asked holds the addresses."""
    def __init__(self, body, delay=0.0):
        self.body, self.delay, self.asked = body, delay, []

    def __call__(self, req, timeout):
        self.asked.append(req)
        time.sleep(self.delay)
        if isinstance(self.body, Exception):
            raise self.body
        return contextlib.closing(io.BytesIO(self.body))


def start(home, server, env=BASE, installed=(0, 55, 0)):
    asking = bl.begin(str(home), env=env, pubkey=PUB, opener=server, installed=installed)
    asking.wait()
    return asking


def core(home):
    path = os.path.join(str(home), bl.FOR_CORE)
    return json.load(open(path))["entries"] if os.path.exists(path) else None


def refused(raw, why):
    try:
        bl.parse(raw, PUB)
    except bl.ListError as e:
        assert why in str(e), str(e)
    else:
        raise AssertionError(f"taken, though: {why}")


def test_a_signed_list_reaches_the_runtime(tmp_path):
    server = Server(signed())
    start(tmp_path, server)
    assert core(tmp_path) == [{"platform": "windows", "build": "2.0.7", "plugins": ["PinDMs"], "why": "Moved"}]
    [req] = server.asked
    assert req.full_url == "https://maps.example/maps/broken.json" and req.data is None
    assert dict(req.header_items()) == {"User-agent": "cinder-patch-map"}     # nothing about the user


def test_only_the_map_keys_lists_count():
    bl.parse(signed(), PUB)
    refused(signed(seed=OTHER), "doesn't verify")
    refused(signed().replace(b"PinDMs", b"Others"), "doesn't verify")
    refused(json.dumps({"format": 1, "kind": bl.KIND, "made": 1, "entries": []}).encode(), "unsigned")
    refused(signed(kind="map"), "not a format 1 list")
    refused(signed(format=2), "not a format 1 list")
    for made in (0, -1, True, None, "5", 1.5):
        refused(signed(made=made), "when it was made")
    refused(signed(entries=[ENTRY] * 201), "too many")
    refused(b"", "not JSON")
    refused(b"[" * 40000, "not JSON")
    refused(b"\xff\xfe", "not JSON")
    refused(b"[]", "not a format 1 list")
    refused(signed() + b" " * bl.MAX_BYTES, "more than")
    refused(signed(extra=[1.5]), "doesn't verify")


def test_a_map_never_passes_as_a_list_or_the_other_way_round():
    # the same key, the bytes a map's signature covers
    refused(signed(message=mapapply.signing_bytes), "doesn't verify")
    m = json.loads(signed(discord={"build": "2.0.7", "platform": "win", "arch": "x64", "channel": "stable"}, status="verified",
                          cinder_min="0.1.0", files={}))
    assert not mapapply.check_signature(m, PUB)
    try:
        mapapply.check_map(m, {}, PUB)
    except mapapply.MapError as e:
        assert "signature" in str(e)
    else:
        raise AssertionError("a list was taken as a map")


def test_an_older_list_never_replaces_a_newer_one(tmp_path):
    start(tmp_path, Server(signed(made=200)))
    start(tmp_path, Server(signed(made=100, entries=[])))
    assert len(core(tmp_path)) == 1 and bl.kept(str(tmp_path), PUB)["made"] == 200
    start(tmp_path, Server(signed(made=201, entries=[])))          # a newer one takes it back
    assert core(tmp_path) is None


def test_without_an_answer_the_last_list_stays(tmp_path):
    start(tmp_path, Server(signed()))
    for body in (OSError("no network"), ValueError("odd"), b"<html>", b"", signed(seed=OTHER, made=300), b"x" * (1 << 20)):
        start(tmp_path, Server(body))
        assert len(core(tmp_path)) == 1, body


def test_nothing_at_all_changes_nothing(tmp_path):
    for body in (b"{", signed(seed=OTHER), OSError("no network")):
        assert os.listdir(str(tmp_path)) == []
        start(tmp_path, Server(body))
        assert set(os.listdir(str(tmp_path))) <= {bl.DOWN}


def test_a_list_changed_on_disk_is_dropped(tmp_path):
    start(tmp_path, Server(signed()))
    path = os.path.join(str(tmp_path), bl.KEPT)
    with open(path, "wb") as f:
        f.write(signed().replace(b"PinDMs", b"Others"))
    start(tmp_path, Server(OSError()))
    assert core(tmp_path) is None


def test_an_update_that_fixes_it_ends_the_entry(tmp_path):
    start(tmp_path, Server(signed()))
    for installed, on in (((0, 55, 9), 1), ((0, 56, 0), None), ((0, 100, 0), None)):
        start(tmp_path, Server(OSError()), installed=installed)
        assert (core(tmp_path) and len(core(tmp_path))) == on, installed
    odd = [{**ENTRY, "fixed_in": x} for x in ("soon", 5, None)] + [{k: v for k, v in ENTRY.items() if k != "fixed_in"}, "text"]
    start(tmp_path, Server(signed(made=300, entries=odd)), installed=(9, 0, 0))
    assert len(core(tmp_path)) == 4


def test_off_asks_nothing_and_turns_nothing_off(tmp_path):
    start(tmp_path, Server(signed()))
    server = Server(signed(made=300))
    start(tmp_path, server, env={"CINDER_MAP_URL": "off"})
    assert server.asked == [] and core(tmp_path) is None
    start(tmp_path, server, env={"CINDER_MAP_URL": str(tmp_path)})      # maps from a folder: the list there is stays
    assert server.asked == [] and len(core(tmp_path)) == 1


def test_a_slow_server_holds_the_start_up_for_two_seconds_at_most(tmp_path):
    ask, bl.ASK_SECS = bl.ASK_SECS, 0.2
    try:
        assert ask <= 2
        t = time.monotonic()
        asking = start(tmp_path, Server(signed(), delay=1.0))
        assert time.monotonic() - t < 0.8 and core(tmp_path) is None
        asking.thread.join(10)                      # the late answer is there for the next start
        assert len(core(tmp_path)) == 1
    finally:
        bl.ASK_SECS = ask


def test_a_server_that_is_down_holds_only_the_first_start_up(tmp_path):
    ask, bl.ASK_SECS, down, bl.DOWN_SECS = bl.ASK_SECS, 0.6, bl.DOWN_SECS, 0.1
    note = tmp_path / bl.DOWN

    def took(server):
        t = time.monotonic()
        asking = start(tmp_path, server)
        t = time.monotonic() - t
        asking.thread.join(10)
        return t
    try:
        assert down <= 0.3
        slow = Server(signed(), delay=1.0)
        assert took(slow) >= 0.55 and bl.is_down(str(tmp_path))
        first = note.read_text()
        assert took(slow) < 0.4 and len(slow.asked) == 2                # still asked
        assert note.read_text() == first                                # the hour isn't started again
        note.write_text(str(int(time.time()) - bl.DOWN_FOR - 1))        # an hour later
        assert took(slow) >= 0.55
        assert took(Server(signed(made=300))) < 0.4 and not note.exists()    # it answers again
        took(Server(OSError("no network")))
        assert took(Server(signed(made=301), delay=0.3)) < 0.25 and not note.exists()   # later than this start waits, but in time
        took(Server(OSError("no network")))
        assert bl.is_down(str(tmp_path))
        took(Server(urllib.error.HTTPError("x", 404, "no list", {}, None)))  # it is there, only the list isn't
        assert not note.exists()
        for odd in ("", "soon", str(int(time.time()) + 9999)):          # damaged, or from a clock that was ahead
            note.write_text(odd)
            assert not bl.is_down(str(tmp_path))
    finally:
        bl.ASK_SECS, bl.DOWN_SECS = ask, down


def test_a_folder_that_cant_be_written_stops_nothing(tmp_path):
    start(os.path.join(str(tmp_path), "not there", "\0"), Server(signed()))
    os.makedirs(os.path.join(str(tmp_path), bl.FOR_CORE))               # a folder where the file goes
    os.makedirs(os.path.join(str(tmp_path), bl.KEPT))
    start(tmp_path, Server(signed()))


def test_mark_follows_what_is_off_in_this_build(tmp_path):
    home = str(tmp_path)
    assert bl.mark(home, "2.0.7") == ""
    start(tmp_path, Server(signed()))
    one = bl.mark(home, "2.0.7")
    assert one and bl.mark(home, "2.0.8") == ""
    start(tmp_path, Server(signed(made=300, entries=[ENTRY, {**ENTRY, "build": "2.0.8"}])))
    assert bl.mark(home, "2.0.7") == one                                 # another build's entry: the same
    start(tmp_path, Server(signed(made=400, entries=[{**ENTRY, "plugins": ["PinDMs", "GifPaste"]}])))
    assert bl.mark(home, "2.0.7") not in ("", one)


if __name__ == "__main__":  # minimal runner when pytest is not installed
    import inspect, pathlib, tempfile, traceback
    failed = 0
    for n, f in [(n, f) for n, f in sorted(globals().items()) if n.startswith("test_") and callable(f)]:
        with tempfile.TemporaryDirectory() as d:
            try:
                f(*([pathlib.Path(d)] if inspect.signature(f).parameters else []))
                print(f"PASS {n}")
            except unittest.SkipTest as e:
                print(f"SKIP {n}: {e}")
            except Exception:
                failed += 1
                print(f"FAIL {n}")
                traceback.print_exc()
    print("all passed" if not failed else f"{failed} failed")
    sys.exit(1 if failed else 0)
