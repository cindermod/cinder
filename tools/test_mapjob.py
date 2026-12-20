"""tools/mapjob.py, the scheduled map job, with a fake fetch, key and upload (no network, no scan)."""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mapjob  # noqa: E402
import mapkey  # noqa: E402
import mapapply  # noqa: E402

SEED = mapkey.seed_from_password("job test password")
PUB = mapkey.public_key(SEED)


def a_map(build, status, channel="stable"):
    return {"format": 1, "status": status,
            "discord": {"build": build, "platform": "win", "arch": "x64", "channel": channel},
            "cinder_min": "0.39.0", "files": {"Discord.exe": {"stock_sha256": "ab" * 32, "patched_sha256": "cd" * 32}},
            "edits": [], "symbols": {}, "fields": {}, "missing": [], "checks": {}, "signature": None}


def fake_fetch(made, calls=None):
    """A fetch that 'builds' the given maps unless out has them, as mappipeline.fetch does."""
    def fetch(out, work, channels, cinder_min, **kw):
        if calls is not None:
            calls.append(kw)
        done = []
        for m in made:
            name = mapapply.map_name(m["discord"])
            if os.path.isfile(os.path.join(out, name)):
                done.append((name, "has a map already"))
                continue
            with open(os.path.join(out, name), "w") as f:
                json.dump(m, f)
            done.append((name, m["status"]))
        done.append(("stable-win-arm64-2.0.1.json", "not scannable: win arm64"))
        return done
    return fetch


def test_a_run_builds_signs_and_publishes(tmp_path, monkeypatch):
    import map_pubkey
    monkeypatch.setattr(map_pubkey, "PUBLIC_KEY", PUB)
    root, sent, calls = tmp_path / "job", [], []
    made = [a_map("2.0.1", "verified-static"), a_map("2.0.9", "experimental", "canary")]
    code, s = mapjob.run(str(root), "0.39.0", platforms=("win",), key_store="", to="maps@inimi-dev:/srv/cinder/maps",
                         fetch=fake_fetch(made, calls), load_key=lambda p: SEED, upload=lambda t, to: sent.append(to))
    assert code == 1                                         # the experimental canary map needs a finder fix
    assert calls == [{"platforms": ("win",)}]
    assert s["signed"] == ["stable-win-x64-2.0.1.json"] and s["published"] == ["stable-win-x64-2.0.1.json"]
    assert sent == ["maps@inimi-dev:/srv/cinder/maps"]
    assert sorted(os.listdir(root / "tree")) == ["index.json", "stable-win-x64-2.0.1.json"]
    assert os.listdir(root / "experimental") == ["canary-win-x64-2.0.9.json"]          # never signed
    assert json.loads((root / "experimental" / "canary-win-x64-2.0.9.json").read_text())["signature"] is None
    assert not (root / "job.lock").exists() and json.loads((root / "last-run.json").read_text())["exit"] == 1
    # the next run: the signed map is kept, the experimental one is tried again
    made[1] = a_map("2.0.9", "verified-static", "canary")
    code, s = mapjob.run(str(root), "0.39.0", key_store="", fetch=fake_fetch(made), load_key=lambda p: SEED)
    assert code == 0 and s["targets"]["stable-win-x64-2.0.1.json"] == "has a map already"
    assert s["signed"] == ["canary-win-x64-2.0.9.json"] and len(s["published"]) == 2


def test_without_a_key_maps_wait_unsigned(tmp_path, monkeypatch):
    import map_pubkey
    monkeypatch.setattr(map_pubkey, "PUBLIC_KEY", PUB)
    root = tmp_path / "job"
    code, s = mapjob.run(str(root), "0.39.0", fetch=fake_fetch([a_map("2.0.1", "verified-static")]))
    assert code == 2 and "no --key-store" in s["problems"][0] and s["published"] == []
    assert json.loads((root / "maps" / "stable-win-x64-2.0.1.json").read_text())["signature"] is None

    def no_key(p):
        raise mapkey.KeyStoreError("no stored signing key")
    code, s = mapjob.run(str(root), "0.39.0", key_store="", fetch=fake_fetch([]), load_key=no_key)
    assert code == 2 and "signing" in s["problems"][0]


def test_a_failed_upload_is_exit_2(tmp_path, monkeypatch):
    import map_pubkey
    monkeypatch.setattr(map_pubkey, "PUBLIC_KEY", PUB)

    def boom(tree, to):
        raise OSError("ssh: connect to host inimi-dev: timed out")
    code, s = mapjob.run(str(tmp_path / "job"), "0.39.0", key_store="", to="x:/y",
                         fetch=fake_fetch([a_map("2.0.1", "verified-static")]), load_key=lambda p: SEED, upload=boom)
    assert code == 2 and "timed out" in s["problems"][0]


def test_one_run_at_a_time(tmp_path):
    root = tmp_path / "job"
    root.mkdir()
    (root / "job.lock").write_text("123 now\n")
    code, _ = mapjob.run(str(root), "0.39.0", fetch=lambda *a, **k: [])
    assert code == 3 and (root / "job.lock").exists()
    os.utime(root / "job.lock", (0, 0))                     # a lock from a run that died long ago
    code, _ = mapjob.run(str(root), "0.39.0", key_store="", fetch=lambda *a, **k: [], load_key=lambda p: SEED)
    assert code == 0 and not (root / "job.lock").exists()


def test_prune_keeps_the_newest_stock_build(tmp_path):
    for b in ("2.0.99", "2.0.101989", "2.0.102033"):
        (tmp_path / "stock" / "win-x64" / "DiscordCanary" / f"phoenix-{b}").mkdir(parents=True)
    removed = mapjob.prune_stock(str(tmp_path))
    assert sorted(removed) == ["win-x64/DiscordCanary/phoenix-2.0.101989", "win-x64/DiscordCanary/phoenix-2.0.99"]
    assert os.listdir(tmp_path / "stock" / "win-x64" / "DiscordCanary") == ["phoenix-2.0.102033"]
