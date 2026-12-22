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
    code, s = mapjob.run(str(root), "0.39.0", platforms=("win",), key_store="", to="maps@example.com:/srv/maps",
                         fetch=fake_fetch(made, calls), load_key=lambda p: SEED, upload=lambda t, to: sent.append(to))
    assert code == 1                                         # the experimental canary map needs a finder fix
    assert calls == [{"platforms": ("win",)}]
    assert s["signed"] == ["stable-win-x64-2.0.1.json"] and s["published"] == ["stable-win-x64-2.0.1.json"]
    assert sent == ["maps@example.com:/srv/maps"]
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
        raise OSError("ssh: connect to host example.com: timed out")
    code, s = mapjob.run(str(tmp_path / "job"), "0.39.0", key_store="", to="x:/y",
                         fetch=fake_fetch([a_map("2.0.1", "verified-static")]), load_key=lambda p: SEED, upload=boom)
    assert code == 2 and "timed out" in s["problems"][0]


def last_run(root):
    with open(os.path.join(root, "last-run.json")) as f:
        return json.load(f)


def test_a_fetch_that_raises_is_recorded(tmp_path):
    # The reviewer, #202: the run used to write exit 0 / no problems to last-run.json and leave the
    # exception to whoever reads the log
    root = str(tmp_path / "job")

    def fetch(*a, **k):
        raise OSError("discord.com: name resolution failed")
    logged = []
    code, s = mapjob.run(root, "0.39.0", key_store="", fetch=fetch, load_key=lambda p: SEED, log=logged.append)
    assert code == 4
    last = last_run(root)
    assert last["exit"] == 4 and any("name resolution failed" in p for p in last["problems"])
    assert not os.path.exists(os.path.join(root, "job.lock"))
    assert any("Traceback" in line for line in logged)


def test_publish_refusals_are_recorded(tmp_path, monkeypatch):
    import map_pubkey
    monkeypatch.setattr(map_pubkey, "PUBLIC_KEY", PUB)
    root = tmp_path / "job"
    (root / "maps").mkdir(parents=True)
    # a map signed with another key, put in maps/ by hand: publish refuses it, and that isn't
    # "waiting for a signature"
    other = mapkey.seed_from_password("someone else")
    m = a_map("2.0.9", "verified-static", channel="ptb")
    import ed25519, base64
    m["signature"] = "ed25519:" + base64.b64encode(ed25519.sign(other, mapapply.signing_bytes(m))).decode()
    with open(root / "maps" / mapapply.map_name(m["discord"]), "w") as f:
        json.dump(m, f)
    code, s = mapjob.run(str(root), "0.39.0", key_store="", fetch=fake_fetch([a_map("2.0.1", "verified-static")]),
                         load_key=lambda p: SEED)
    assert code == 2
    assert s["published"] == ["stable-win-x64-2.0.1.json"]
    assert any("ptb-win-x64-2.0.9.json" in n and "doesn't verify" in n for n in s["not_published"])
    assert any("ptb-win-x64-2.0.9.json" in p for p in last_run(root)["problems"])


def test_the_job_lists_stale_maps_and_keeps_refreshed_ones(tmp_path, monkeypatch):
    """A stale map in the tree is named in last-run.json; one rebuilt elsewhere and published stays,
    though maps/ still has the one it replaced: that is no problem (exit 0)."""
    import cinder_symbols
    import map_pubkey
    import mappipeline as mp
    monkeypatch.setattr(map_pubkey, "PUBLIC_KEY", PUB)
    root, names = tmp_path / "job", cinder_symbols.declared("w")
    job = lambda: mapjob.run(str(root), "0.39.0", key_store="", load_key=lambda p: SEED,   # noqa: E731
                             fetch=fake_fetch([{**a_map("2.0.1", "verified-static"), "missing": names[1:]}]))
    code, s = job()
    assert code == 0 and s["stale"] == {"stable-win-x64-2.0.1.json": names[:1]} == last_run(root)["stale"]
    rebuilt = tmp_path / "rebuilt"
    rebuilt.mkdir()
    with open(rebuilt / "stable-win-x64-2.0.1.json", "w") as f:
        json.dump({**a_map("2.0.1", "verified-static"), "missing": names, "made": 2000}, f)
    mp.sign_all(str(rebuilt), SEED)
    mapjob.mappublish.publish([str(rebuilt)], str(root / "tree"))
    code, s = job()
    assert code == 0 and s["stale"] == {} and s["problems"] == []
    assert any("older than the map in the tree" in n for n in s["not_published"])


def test_waiting_maps_are_listed_but_not_problems(tmp_path):
    # without a key, the unsigned maps' refusals are expected: listed, exit 2 for the missing key only
    root = str(tmp_path / "job")
    code, s = mapjob.run(root, "0.39.0", fetch=fake_fetch([a_map("2.0.1", "verified-static")]))
    assert code == 2 and len(s["problems"]) == 1 and "no --key-store" in s["problems"][0]
    assert any("unsigned" in n for n in s["not_published"])


def test_the_lock_goes_even_if_last_run_cannot_be_written(tmp_path):
    root = tmp_path / "job"
    (root / "last-run.json").mkdir(parents=True)          # can't be replaced by a file
    logged = []
    code, s = mapjob.run(str(root), "0.39.0", key_store="", fetch=lambda *a, **k: [], load_key=lambda p: SEED,
                         log=logged.append)
    assert code == 4 and s["exit"] == 4                     # the reviewer, #202: the summary said exit 0
    assert any("last-run.json not written" in p for p in s["problems"])
    assert not (root / "job.lock").exists() and not (root / "last-run.json.part").exists()
    assert any("last-run.json not written" in line for line in logged)


def test_a_verified_map_without_live_evidence_is_a_problem(tmp_path, monkeypatch):
    # #201: the job neither signs nor publishes it, and says so (exit 2), rather than skipping it as
    # if it were an experimental map
    import map_pubkey
    monkeypatch.setattr(map_pubkey, "PUBLIC_KEY", PUB)
    root = str(tmp_path / "job")
    code, s = mapjob.run(root, "0.39.0", key_store="", load_key=lambda p: SEED,
                         fetch=fake_fetch([a_map("2.0.1", "verified-static"), a_map("2.0.2", "verified", channel="ptb")]))
    assert code == 2
    assert s["signed"] == ["stable-win-x64-2.0.1.json"] and s["published"] == ["stable-win-x64-2.0.1.json"]
    assert any("ptb-win-x64-2.0.2.json" in p and "checks.live" in p for p in s["problems"])


def test_one_run_at_a_time(tmp_path):
    root = tmp_path / "job"
    root.mkdir()
    (root / "job.lock").write_text("123 now\n")
    code, _ = mapjob.run(str(root), "0.39.0", fetch=lambda *a, **k: [])
    assert code == 3 and (root / "job.lock").exists()
    os.utime(root / "job.lock", (0, 0))                     # a lock from a run that died long ago
    code, _ = mapjob.run(str(root), "0.39.0", key_store="", fetch=lambda *a, **k: [], load_key=lambda p: SEED)
    assert code == 0 and not (root / "job.lock").exists()


def test_prune_deletes_only_the_older_builds_the_job_made(tmp_path):
    made, where = mapjob.NotedFolders(str(tmp_path / "stock")), tmp_path / "stock" / "win-x64" / "DiscordCanary"

    def unpack(dest):
        os.makedirs(os.path.join(dest, "modules"))
        for rel in ("DiscordCanary.exe", "modules/clips.exe"):
            with open(os.path.join(dest, rel), "w") as f:
                f.write("stock")
    for b in ("2.0.99", "2.0.101989", "2.0.102000", "2.0.102033"):
        made.fill(f"win-x64/DiscordCanary/phoenix-{b}", unpack)
    (where / "phoenix-2.0.102000" / "modules" / "notes.txt").write_text("somebody's")
    (where / "phoenix-2.0.5").mkdir()                                   # not the job's
    (where / "phoenix-2.0.5" / "Discord.exe").write_text("somebody's")
    (where / "backup").mkdir()
    (tmp_path / "stock" / "readme.txt").write_text("somebody's")
    (tmp_path / "stock" / "win-x64" / "readme.txt").write_text("somebody's")
    removed, stayed = mapjob.prune_stock(str(tmp_path))
    at = "win-x64/DiscordCanary/phoenix-"
    assert sorted(removed) == [at + "2.0.101989", at + "2.0.99"] and sorted(stayed) == [at + "2.0.102000", at + "2.0.5"]
    assert sorted(os.listdir(where)) == ["backup", "phoenix-2.0.102000", "phoenix-2.0.102033", "phoenix-2.0.5"]
    assert (where / "phoenix-2.0.102000" / "modules" / "notes.txt").exists() and (where / "phoenix-2.0.5" / "Discord.exe").exists()
    assert sorted(os.listdir(where / "phoenix-2.0.102033")) == ["DiscordCanary.exe", "modules"]
    assert (tmp_path / "stock" / "readme.txt").exists() and (tmp_path / "stock" / "win-x64" / "readme.txt").exists()
    assert mapjob.prune_stock(str(tmp_path / "nothing")) == ([], [])
