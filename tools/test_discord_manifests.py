"""Tests for tools/discord_manifests.py, with no network: python -m pytest tools/test_discord_manifests.py"""
import testguard
testguard.start_alone()   # before the code under test works out its paths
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


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print(f"ok    {name}")
