"""Tests for tools/discord_manifests.py, with no network: python -m pytest tools/test_discord_manifests.py"""
import testguard
testguard.start_alone()   # before the code under test works out its paths
import hashlib
import io
import json
import os
import sys
import tempfile
import threading
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import discord_manifests as dm  # noqa: E402

BASE = "https://stable.dl2.discordapp.net/distro/phoenix/stable/win/x64/2.0.101989"
MANIFEST = {
    "full": {"host_version": [2, 0, 101989], "package_sha256": "4872f0c8" + "0" * 56, "package_size": 231400509,
             "url": BASE + "/full.distro"},
    "deltas": [{"host_version": [2, 0, 101989], "package_sha256": "25ee2956" + "0" * 56, "package_size": 111696632,
                "url": BASE + "/from/2.0.101652"}],
    "modules": {}, "required_modules": [], "metadata_version": None, "required_update": True,
}


def fake_fetch(served):
    """fetch(url) that serves `served` {(channel, platform, arch): manifest} and 404s the rest."""
    def fetch(url):
        q = dict(p.split("=") for p in url.split("?", 1)[1].split("&"))
        key = (q["channel"], q["platform"], q["arch"])
        if key not in served:
            raise urllib.error.HTTPError(url, 404, "Not Found", {}, None)
        return served[key]
    return fetch


def test_parse_manifest():
    b = dm.parse_manifest("stable", "win", "x64", MANIFEST)
    assert b == {"channel": "stable", "platform": "win", "arch": "x64", "build": "2.0.101989",
                 "package_sha256": MANIFEST["full"]["package_sha256"], "size": 231400509, "url": BASE + "/full.distro",
                 "deltas": [{"from": "2.0.101652", "package_sha256": MANIFEST["deltas"][0]["package_sha256"],
                             "size": 111696632, "url": BASE + "/from/2.0.101652"}]}
    assert dm.version_of("2.0.1") == "2.0.1"


def refused(call, says):
    try:
        call()
    except dm.Refused as e:
        assert says in str(e), e
    else:
        assert False, says


def test_nothing_in_a_manifest_is_believed():
    good = MANIFEST["full"]
    for change, says in (({"host_version": "x/../../../escaped"}, "build number"), ({"host_version": "2.0.1\n"}, "build number"),
                         ({"host_version": "C:1"}, "build number"), ({"host_version": []}, "build number"),
                         ({"url": "file:///etc/passwd"}, "address"), ({"url": 5}, "address"),
                         ({"url": BASE.replace("https", "http")}, "address"),
                         ({"url": "https://media.discordapp.net/attachments/1/2/full.distro"}, "address"),   # users' files
                         ({"url": "https://stable.dl2.discordapp.net.evil.example/x"}, "address"),
                         ({"url": "https://evil.example/https://stable.dl2.discordapp.net/x"}, "address"),
                         ({"url": "https://stable.dl2.discordapp.net@evil.example/x"}, "address"),
                         ({"url": "https://evil.example\\@stable.dl2.discordapp.net/x"}, "address"),
                         ({"url": "https://stable.dl2.discordapp.net:8443/x"}, "address"),
                         ({"url": "https://dl.discordapp.net/attachments/1/2/full.distro"}, "address"),
                         ({"url": BASE + "/a b"}, "address"), ({"url": BASE + "/x\r\nHost: evil"}, "address"),
                         ({"package_sha256": "../x"}, "sha256"), ({"package_sha256": None}, "sha256"),
                         ({"package_size": None}, "size"), ({"package_size": 0}, "size"), ({"package_size": True}, "size"),
                         ({"package_size": 1 << 40}, "size"), ({"package_size": "5"}, "size")):
        refused(lambda: dm.parse_manifest("stable", "win", "x64", {"full": good | change}), says)
    for odd in ([], {"full": 3}, {"full": good, "deltas": ["x"]}, {"full": good, "deltas": 5}):     # one bad answer is one row
        builds, skipped = dm.poll(("stable",), ("win",), ("x64",), fetch=lambda url: odd)
        assert not builds and "bad manifest" in skipped[0]["error"]


class Web:
    """A web server on this machine that stands in for Discord's: answer(handler) for each request."""

    def __init__(self, answer):
        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                answer(self)

            def log_message(self, *a):
                pass

        class Quick(HTTPServer):
            def server_bind(self):                    # without looking the machine's name up, which can take long
                self.socket.bind(self.server_address)
                self.server_address = self.socket.getsockname()
                self.server_name, self.server_port = "localhost", self.server_address[1]
        self.server = Quick(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_port}/"

    def __enter__(self):
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        return self

    def __exit__(self, *a):
        self.server.shutdown()
        self.server.server_close()


def test_requests_and_redirects_stay_with_discord():
    refused(lambda: dm.fetch_json("http://updates.discord.com/x"), "not an address")
    refused(lambda: dm.fetch_json(BASE), "not an address")                              # the package servers have no manifests
    refused(lambda: dm._open(urllib.request.Request("file:///etc/passwd")), "not an address")
    asked, to = [], []

    def answer(h):
        asked.append(h.path)
        if h.path == "/":
            h.send_response(302)
            h.send_header("Location", to[0])
        else:
            h.send_response(200)
        h.end_headers()
        if h.path != "/":
            h.wfile.write(b"believed")
    real = dm.allowed
    with Web(answer) as web:
        # the first request may go to this server; where it redirects to is checked as always
        dm.allowed = lambda url, host: url == web.url or real(url, host)
        try:
            for bad in (web.url + "evil", "https://evil.example/x", "http://updates.discord.com/x", "https://media.discordapp.net/x"):
                to[:] = [bad]
                refused(lambda: dm.fetch_json(web.url), "redirects to")
            assert asked == ["/"] * 4
            to[:] = [web.url + "ok"]
            dm.allowed = lambda url, host: url.startswith(web.url)
            with dm._open(urllib.request.Request(web.url)) as r:                         # an allowed one is followed
                assert r.read() == b"believed"
        finally:
            dm.allowed = real


def test_long_answers_are_cut_off():
    sent = []

    def answer(h):
        h.send_response(200)
        h.end_headers()
        try:
            if h.path == "/deep":
                h.wfile.write(b"[" * 200000)
                return
            for _ in range(400):                                                         # 100 MB, if anybody takes it
                h.wfile.write(b" " * (1 << 18))
                sent.append(1 << 18)
        except OSError:
            pass
    real = dm.allowed
    with Web(answer) as web, tempfile.TemporaryDirectory() as d:
        dm.allowed = lambda url, host: True
        try:
            refused(lambda: dm.fetch_json(web.url), "more than 1 MB")
            try:
                dm.fetch_json(web.url + "deep")
                assert False
            except ValueError:
                pass
            build = {"channel": "stable", "platform": "win", "arch": "x64", "build": "2.0.1", "size": 13000,
                     "package_sha256": "0" * 64, "url": web.url}
            refused(lambda: dm.download(build, d), "longer than the 13000 bytes")
        finally:
            dm.allowed = real
        assert os.listdir(d) == [] and sum(sent) < 40 << 20                              # what was on its way, not all of it
    body = b"x" * 5000                                                                   # what was there is of another package
    with tempfile.TemporaryDirectory() as d:
        with open(os.path.join(d, "stable-win-x64-2.0.1.distro.part"), "wb") as f:
            f.write(b"y" * 9000)
        assert open(dm.download(build | {"size": 5000, "package_sha256": hashlib.sha256(body).hexdigest()}, d, Server(body)), "rb").read() == body


def test_poll_skips_and_new():
    canary = json.loads(json.dumps(MANIFEST))
    canary["full"]["host_version"] = [2, 0, 102028]
    canary["full"]["package_sha256"] = "9bc56aa8" + "0" * 56
    served = {("stable", "win", "x64"): MANIFEST, ("canary", "win", "x64"): canary, ("ptb", "linux", "x64"): {"bad": 1}}
    builds, skipped = dm.poll(fetch=fake_fetch(served))
    assert [(b["channel"], b["build"]) for b in builds] == [("stable", "2.0.101989"), ("canary", "2.0.102028")]
    assert len(skipped) == 3 * 3 * 2 - 2
    assert {"channel": "stable", "platform": "linux", "arch": "arm64", "http": 404} in skipped
    assert [s for s in skipped if "error" in s] == [{"channel": "ptb", "platform": "linux", "arch": "x64",
                                                      "error": "bad manifest: 'full'"}]
    state = dm.mark_new(builds, {"seen": []})
    assert all(b["new"] for b in builds)
    builds2, _ = dm.poll(fetch=fake_fetch(served))
    dm.mark_new(builds2, state)
    assert not any(b["new"] for b in builds2)
    # the same build number with another package (a rebuild) is new
    rebuilt = json.loads(json.dumps(MANIFEST))
    rebuilt["full"]["package_sha256"] = "1" * 64
    builds3, _ = dm.poll(fetch=fake_fetch({("stable", "win", "x64"): rebuilt}))
    dm.mark_new(builds3, state)
    assert builds3[0]["new"]


def test_state_file():
    with tempfile.TemporaryDirectory() as d:
        path = os.path.join(d, "state.json")
        assert dm.load_state(path) == {"seen": []}
        dm.save_state(path, {"seen": ["a"], "other": 1})
        assert dm.load_state(path) == {"seen": ["a"], "other": 1}


class FakeResponse(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *a):
        self.close()


def test_download_verifies():
    body = b"distro bytes" * 1000
    good = {"channel": "stable", "platform": "win", "arch": "x64", "build": "2.0.1",
            "package_sha256": hashlib.sha256(body).hexdigest(), "url": "https://example.invalid/full.distro"}
    opener = lambda req: FakeResponse(body)
    with tempfile.TemporaryDirectory() as d:
        path = dm.download(good, d, opener)
        assert os.path.basename(path) == "stable-win-x64-2.0.1.distro"
        assert open(path, "rb").read() == body
        bad = {**good, "build": "2.0.2", "package_sha256": "0" * 64}
        try:
            dm.download(bad, d, opener)
            assert False, "a hash mismatch fails"
        except ValueError:
            pass
        assert sorted(os.listdir(d)) == ["stable-win-x64-2.0.1.distro"]   # nothing half-written left


class Server:
    """Serves body with Range support, and cuts the connection after the given byte counts."""

    def __init__(self, body, cuts=(), ranges=True):
        self.body, self.cuts, self.ranges, self.asked = body, list(cuts), ranges, []

    def __call__(self, req):
        start = req.get_header("Range")
        self.asked.append(start)
        first = int(start[len("bytes="):-1]) if start and self.ranges else 0
        if first >= len(self.body):
            raise urllib.error.HTTPError(req.full_url, 416, "no such range", {}, None)
        end = first + self.cuts.pop(0) if self.cuts else len(self.body)
        r = FakeResponse(self.body[first:end])
        r.status = 206 if start and self.ranges else 200
        return r


def test_download_goes_on_where_it_stopped():
    body = bytes(range(256)) * 40
    build = {"channel": "stable", "platform": "win", "arch": "x64", "build": "2.0.1", "size": len(body),
             "package_sha256": hashlib.sha256(body).hexdigest(), "url": "https://example.invalid/full.distro"}
    waits = []
    with tempfile.TemporaryDirectory() as d:
        server = Server(body, cuts=[100, 200])
        assert open(dm.download(build, d, server, wait=waits.append), "rb").read() == body
        assert server.asked == [None, "bytes=100-", "bytes=300-"] and len(waits) == 2
    with tempfile.TemporaryDirectory() as d:                # a server that ignores ranges sends all of it again
        assert open(dm.download(build, d, Server(body, [100], ranges=False), wait=waits.append), "rb").read() == body
    part = "stable-win-x64-2.0.1.distro.part"
    with tempfile.TemporaryDirectory() as d:                # it never gets through: what came stays for the next run
        try:
            dm.download(build, d, Server(body, [10] * 9), tries=3, wait=waits.append)
            assert False, "a connection that keeps breaking fails"
        except ConnectionError:
            pass
        assert os.path.getsize(os.path.join(d, part)) == 30
        assert open(dm.download(build, d, Server(body)), "rb").read() == body
    for size in (len(body), None):                          # the rest of another package: from the start again
        with tempfile.TemporaryDirectory() as d:
            with open(os.path.join(d, part), "wb") as f:
                f.write(b"x" * (len(body) if size is None else 50))
            assert open(dm.download({**build, "size": size}, d, Server(body)), "rb").read() == body


def test_download_gives_up_on_a_refusal():
    def refuse(req):
        raise urllib.error.HTTPError(req.full_url, 404, "gone", {}, None)
    with tempfile.TemporaryDirectory() as d:
        try:
            dm.download({"channel": "stable", "platform": "win", "arch": "x64", "build": "2.0.1", "package_sha256": "0",
                         "url": "https://example.invalid/x"}, d, refuse, wait=lambda s: 1 / 0)
            assert False
        except urllib.error.HTTPError:
            pass


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print(f"ok    {name}")
