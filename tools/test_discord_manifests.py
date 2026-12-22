"""Tests for tools/discord_manifests.py, with no network: python -m pytest tools/test_discord_manifests.py"""
import hashlib
import io
import json
import os
import sys
import tempfile
import urllib.error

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
