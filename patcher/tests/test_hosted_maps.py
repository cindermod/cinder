"""patcher/mapapply.py's hosted map tree (docs/patch-maps.md, "Hosted maps"): index.json and the
maps from a server on 127.0.0.1, checked like local maps, cached, and never in the way of an install
when the server is down, slow, wrong or has no map. A made-up key; no real network."""
import contextlib
import hashlib
import http.server
import json
import os
import socket
import sys
import threading
import time

import pytest

import mapapply
import map_pubkey
from test_mapapply import BUILD, EXPECT, PUB, SEED, STOCK, make_map, sha, sign  # noqa: F401

LINUX = {"build": None, "platform": "linux", "arch": "x64", "channel": None}


def index_entry(name, m, raw):
    return {"name": name, "discord": m["discord"], "status": m["status"], "signed": bool(m.get("signature")),
            "sha256": hashlib.sha256(raw).hexdigest(),
            "files": {rel: h["stock_sha256"] for rel, h in m["files"].items()}}


def tree(root, maps, index=None):
    """root/maps/<name>.json for each map and root/maps/index.json (or the given index). Returns
    {name: bytes}."""
    d = os.path.join(root, "maps")
    os.makedirs(d, exist_ok=True)
    out, entries = {}, []
    for m in maps:
        name = mapapply.map_name(m["discord"])
        raw = json.dumps(m).encode()
        with open(os.path.join(d, name), "wb") as f:
            f.write(raw)
        out[name] = raw
        entries.append(index_entry(name, m, raw))
    with open(os.path.join(d, "index.json"), "w") as f:
        json.dump({"format": 1, "maps": entries} if index is None else index, f)
    return out


@contextlib.contextmanager
def serve(root, delay=0.0, broken=()):
    """An HTTP server for root on 127.0.0.1; yields its base URL for /maps. delay: seconds every
    answer waits first (a slow server). broken: parts of paths whose answer ends in the middle, as when the
    connection drops. Counts the requests in .hits."""
    hits = []

    class H(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *a, **k):
            super().__init__(*a, directory=root, **k)

        def do_GET(self):
            hits.append(self.path)
            if delay:
                time.sleep(delay)
            if any(part in self.path for part in broken):
                self.send_response(200)
                self.send_header("Content-Length", "1000")
                self.end_headers()
                self.wfile.write(b"{")
                self.close_connection = True
                return
            super().do_GET()

        def log_message(self, *a):
            pass

    class Server(http.server.ThreadingHTTPServer):
        def handle_error(self, request, client_address):
            """A client that gave up on a slow answer is what those tests are about. Its trace would come seconds
            later, on the stderr of whatever test runs then."""
            if not isinstance(sys.exc_info()[1], ConnectionError):
                super().handle_error(request, client_address)

    srv = Server(("127.0.0.1", 0), H)
    srv.daemon_threads = True
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    try:
        base = f"http://127.0.0.1:{srv.server_address[1]}/maps"
        base_hits = hits
        yield base, base_hits
    finally:
        srv.shutdown()
        srv.server_close()


def env(base):
    return {"CINDER_MAP_URL": base}


def test_map_source():
    assert mapapply.map_source({}) == ("off", None)          # conftest: no default server in tests
    assert mapapply.map_source({"CINDER_MAP_URL": "off"}) == ("off", None)
    assert mapapply.map_source({"CINDER_MAP_URL": "https://x.test/maps/"}) == ("base", "https://x.test/maps")
    assert mapapply.map_source({"CINDER_MAP_URL": "https://x.test/m.json?v=1"}) == ("map", "https://x.test/m.json?v=1")
    assert mapapply.map_source({"CINDER_MAP_URL": "C:/maps"}) == ("path", "C:/maps")


def test_default_base(monkeypatch):
    monkeypatch.setattr(mapapply, "DEFAULT_MAP_BASE", "https://cinder.inimi.dev/maps")
    assert mapapply.map_source({}) == ("base", "https://cinder.inimi.dev/maps")
    assert mapapply.map_source({"CINDER_MAP_URL": "none"}) == ("off", None)


def test_hosted_map_is_checked_used_and_cached(tmp_path):
    m, _ = make_map()
    raws = tree(str(tmp_path / "srv"), [m])
    cache = tmp_path / "builds" / "maps"
    with serve(str(tmp_path / "srv")) as (base, hits):
        found, where, why = mapapply.find_map(EXPECT, [str(cache)], pubkey=PUB, env=env(base), hosted=True,
                                              cache_dir=str(cache))
        assert found == m and where == f"{base}/{mapapply.map_name(EXPECT)}" and why == []
        assert hits == ["/maps/index.json", "/maps/" + mapapply.map_name(EXPECT)]
    assert (cache / mapapply.map_name(EXPECT)).read_bytes() == raws[mapapply.map_name(EXPECT)]
    # the server is gone: the cached copy is found locally, with no network
    found, where, why = mapapply.find_map(EXPECT, [str(cache)], pubkey=PUB, env=env(base), hosted=True,
                                          cache_dir=str(cache))
    assert found == m and where == str(cache / mapapply.map_name(EXPECT)) and why == []


def test_hosted_is_off_unless_asked(tmp_path):
    m, _ = make_map()
    tree(str(tmp_path / "srv"), [m])
    with serve(str(tmp_path / "srv")) as (base, hits):
        found, _, _ = mapapply.find_map(EXPECT, [], pubkey=PUB, env=env(base))             # hosted=False
        assert found is None and hits == []
        found, _, _ = mapapply.find_map(EXPECT, [], pubkey=PUB, env={"CINDER_MAP_URL": "off"}, hosted=True)
        assert found is None and hits == []


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def test_server_down_falls_back_fast(tmp_path):
    t = time.monotonic()
    found, where, why = mapapply.find_map(EXPECT, [], pubkey=PUB, env=env(f"http://127.0.0.1:{free_port()}/maps"),
                                          hosted=True, cache_dir=str(tmp_path))
    assert found is None and where is None and len(why) == 1 and why[0].startswith("hosted maps:")
    assert time.monotonic() - t < mapapply.HOSTED_DEADLINE + 1
    assert os.listdir(tmp_path) == []


def test_slow_server_is_given_up(tmp_path):
    m, _ = make_map()
    tree(str(tmp_path / "srv"), [m])
    with serve(str(tmp_path / "srv"), delay=20) as (base, _):
        t = time.monotonic()
        found, _, why = mapapply.find_map(EXPECT, [], pubkey=PUB, env=env(base), hosted=True, deadline=0.5)
        took = time.monotonic() - t
    assert found is None and "hosted maps:" in why[0] and took < 15   # before the answer at 20 s, also on a busy machine


def test_no_map_for_this_build(tmp_path):
    m, _ = make_map()
    tree(str(tmp_path / "srv"), [m])
    with serve(str(tmp_path / "srv")) as (base, hits):
        found, _, why = mapapply.find_map({**EXPECT, "build": "2.0.1"}, [], pubkey=PUB, env=env(base), hosted=True)
    assert found is None and "has no signed map" in why[0] and hits == ["/maps/index.json"]


def test_bad_hosted_maps_are_refused_and_not_cached(tmp_path):
    m, _ = make_map()
    forged = {**m, "status": "experimental"}                  # signature no longer verifies
    cache = tmp_path / "cache"
    tree(str(tmp_path / "srv"), [forged])
    with serve(str(tmp_path / "srv")) as (base, _):
        found, _, why = mapapply.find_map(EXPECT, [], pubkey=PUB, env=env(base), hosted=True, cache_dir=str(cache))
    assert found is None and "signed with the key" in why[0] and not cache.exists()
    # the index's sha256 doesn't match the file it points at
    raws = tree(str(tmp_path / "srv2"), [m])
    idx = json.load(open(tmp_path / "srv2" / "maps" / "index.json"))
    idx["maps"][0]["sha256"] = "0" * 64
    json.dump(idx, open(tmp_path / "srv2" / "maps" / "index.json", "w"))
    with serve(str(tmp_path / "srv2")) as (base, _):
        found, _, why = mapapply.find_map(EXPECT, [], pubkey=PUB, env=env(base), hosted=True, cache_dir=str(cache))
    assert found is None and "index.json" in why[0] and raws


def test_signed_map_under_another_name_is_refused(tmp_path):
    """A validly signed map for another build, served under this build's name: check_map refuses it
    (the discord block), so a server can't swap maps between builds."""
    m, _ = make_map()
    other = sign({**m, "discord": {**m["discord"], "build": "2.0.1"}})
    root = tmp_path / "srv"
    tree(str(root), [m])
    (root / "maps" / mapapply.map_name(EXPECT)).write_text(json.dumps(other))
    idx = json.load(open(root / "maps" / "index.json"))
    idx["maps"][0].pop("sha256")
    json.dump(idx, open(root / "maps" / "index.json", "w"))
    with serve(str(root)) as (base, _):
        found, _, why = mapapply.find_map(EXPECT, [], pubkey=PUB, env=env(base), hosted=True)
    assert found is None and "build" in why[0]


def test_index_names_are_rebuilt_not_trusted():
    m, _ = make_map()
    raw = json.dumps(m).encode()
    good = index_entry(mapapply.map_name(EXPECT), m, raw)
    evil = [{**good, "name": "../../evil.json"},
            {**good, "discord": {**good["discord"], "build": "../x"}, "name": "stable-win-x64-../x.json"},
            {**good, "signed": False}]
    assert mapapply._hosted_names({"format": 1, "maps": evil}, EXPECT) == []
    assert mapapply._hosted_names({"format": 1, "maps": evil + [good]}, EXPECT) == [(good["name"], good["sha256"])]
    with pytest.raises(ValueError):
        mapapply._hosted_names({"maps": "x"}, EXPECT)


def test_oversized_index_is_refused(tmp_path, monkeypatch):
    m, _ = make_map()
    tree(str(tmp_path / "srv"), [m])
    monkeypatch.setattr(mapapply, "MAX_INDEX_BYTES", 10)
    with serve(str(tmp_path / "srv")) as (base, _):
        found, _, why = mapapply.find_map(EXPECT, [], pubkey=PUB, env=env(base), hosted=True)
    assert found is None and "bytes" in why[0]


def linux_map(binary, build):
    m = {"format": 1, "status": "verified-static",
         "discord": {"build": build, "platform": "linux", "arch": "x64", "channel": "stable"},
         "cinder_min": "0.36.0",
         "files": {"bin/discord-phoenix": {"stock_sha256": sha(binary), "patched_sha256": sha(binary)}},
         "edits": [], "symbols": {"gateway_peek": {"rva": "0x1040", "head": "4157"}}, "fields": {"x": 1},
         "missing": [], "checks": {}, "signature": None}
    return sign(m)


def test_linux_picks_the_map_by_the_binarys_hash(tmp_path, monkeypatch):
    """linux.py doesn't know the build or channel: the index's stock hashes pick the map, and the
    map is cached in <root>/maps."""
    import linux
    import platform
    phoenix = tmp_path / "discord-phoenix"
    phoenix.write_bytes(STOCK)
    mine, other = linux_map(STOCK, "2.0.101989"), linux_map(b"another binary", "2.0.102000")
    tree(str(tmp_path / "srv"), [mine, other])
    monkeypatch.setattr(map_pubkey, "PUBLIC_KEY", PUB)
    monkeypatch.setattr(platform, "machine", lambda: "x86_64")
    root = tmp_path / "data"
    with serve(str(tmp_path / "srv")) as (base, hits):
        monkeypatch.setenv("CINDER_MAP_URL", base)
        got = linux.map_symbols(str(phoenix), sha(STOCK), str(root))
        assert hits == ["/maps/index.json", "/maps/stable-linux-x64-2.0.101989.json"]   # not the other build's
    assert got["symbols"] == {"gateway_peek": {"rva": 0x1040, "head": "4157"}}
    assert "signed patch map" in linux.PATCH_SOURCE[0]
    assert (root / "maps" / "stable-linux-x64-2.0.101989.json").is_file()
    names = mapapply._hosted_names(json.load(open(tmp_path / "srv" / "maps" / "index.json")), LINUX,
                                   {"discord-phoenix": sha(b"another binary")})
    assert [n for n, _ in names] == ["stable-linux-x64-2.0.102000.json"]


def test_installer_build_step_uses_a_hosted_map(tmp_path, monkeypatch):
    """update.try_map (Cinder.exe --build-only) asks the hosted tree when no local map fits and
    caches what it takes in <builds>/maps; with the server down it finds nothing (the scan runs)."""
    import update
    from test_mapapply import install
    source = tmp_path / "Discord"
    src = source / f"phoenix-{BUILD}"
    install(str(src))
    m, _ = make_map()
    tree(str(tmp_path / "srv"), [m])
    out = tmp_path / "builds"
    monkeypatch.setattr(map_pubkey, "PUBLIC_KEY", PUB)
    monkeypatch.setattr(update, "map_dirs", lambda o: [os.path.join(o, "maps")])
    with serve(str(tmp_path / "srv")) as (base, _):
        monkeypatch.setenv("CINDER_MAP_URL", base)
        found, where = update.try_map(str(source), str(out), f"phoenix-{BUILD}", str(src))
    assert found == m and where and where.startswith(base)
    assert (out / "maps" / mapapply.map_name(EXPECT)).is_file()
    (out / "maps" / mapapply.map_name(EXPECT)).unlink()
    monkeypatch.setenv("CINDER_MAP_URL", f"http://127.0.0.1:{free_port()}/maps")
    found, where = update.try_map(str(source), str(out), f"phoenix-{BUILD}", str(src))
    assert found is None and where is None
