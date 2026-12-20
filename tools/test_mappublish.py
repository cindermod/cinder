"""tools/mappublish.py: the hostable map tree (index.json + signed maps only) and its upload, and a
client (mapapply.find_map) reading that tree from a server on 127.0.0.1. A throwaway key."""
import base64
import hashlib
import json
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mappipeline as mp  # noqa: E402
import mappublish  # noqa: E402
import ed25519  # noqa: E402
import mapapply  # noqa: E402

SEED = hashlib.sha256(b"publish test key").digest()
PUB = base64.b64encode(ed25519.public_key(SEED)).decode()
OTHER = hashlib.sha256(b"someone else's key").digest()


def a_map(build="2.0.101989", status="verified-static", channel="stable"):
    return {"format": 1, "status": status,
            "discord": {"build": build, "platform": "win", "arch": "x64", "channel": channel},
            "cinder_min": "0.39.0", "files": {"Discord.exe": {"stock_sha256": "ab" * 32, "patched_sha256": "cd" * 32}},
            "edits": [], "symbols": {}, "fields": {}, "missing": [], "checks": {"static": "ok"}, "signature": None}


def signed(m, seed=SEED):
    sig = ed25519.sign(seed, mapapply.signing_bytes(m))
    return {**m, "signature": "ed25519:" + base64.b64encode(sig).decode()}


def put(d, m, name=None):
    os.makedirs(d, exist_ok=True)
    path = os.path.join(d, name or mapapply.map_name(m["discord"]))
    with open(path, "w") as f:
        f.write(json.dumps(m, indent=1) + "\n")
    return path


def test_only_maps_signed_with_the_key_are_published(tmp_path):
    src, tree = str(tmp_path / "maps"), str(tmp_path / "tree")
    good = put(src, signed(a_map()))
    put(src, a_map(build="2.0.2"))                                         # unsigned
    put(src, signed(a_map(build="2.0.3"), OTHER))                          # another key
    put(src, signed(a_map(build="2.0.4", status="experimental")))         # below verified-static
    put(src, signed(a_map(build="2.0.5")), "stable-win-x64-2.0.6.json")   # named for another build
    with open(os.path.join(src, "stable-win-x64-2.0.101989.debug.jsonc"), "w") as f:
        f.write("// debug\n")
    done, refused = mappublish.publish([src], tree, pubkey=PUB)
    assert done == ["stable-win-x64-2.0.101989.json"]
    assert sorted(os.listdir(tree)) == ["index.json", "stable-win-x64-2.0.101989.json"]
    why = {os.path.basename(p): w for p, w in refused}
    assert why["stable-win-x64-2.0.2.json"] == "unsigned"
    assert "doesn't verify" in why["stable-win-x64-2.0.3.json"]
    assert "below verified-static" in why["stable-win-x64-2.0.4.json"]
    assert "named stable-win-x64-2.0.6.json" in why["stable-win-x64-2.0.6.json"]
    assert open(os.path.join(tree, done[0]), "rb").read() == open(good, "rb").read()   # bytes as they are
    index = json.load(open(os.path.join(tree, "index.json")))
    [e] = index["maps"]
    assert e["name"] == done[0] and e["signed"] is True and e["sha256"] == mp.pm.sha256_file(good)
    assert e["files"] == {"Discord.exe": "ab" * 32}
    # experimental maps go out only when asked for
    done, _ = mappublish.publish([src], tree, pubkey=PUB, min_status="experimental")
    assert "stable-win-x64-2.0.4.json" in done


def test_old_maps_stay_and_bad_ones_never_get_indexed(tmp_path):
    src, tree = str(tmp_path / "maps"), str(tmp_path / "tree")
    put(src, signed(a_map()))
    mappublish.publish([src], tree, pubkey=PUB)
    src2 = str(tmp_path / "maps2")
    put(src2, signed(a_map(build="2.0.102033", channel="canary")))
    put(tree, a_map(build="2.0.9"))                                        # someone dropped an unsigned map in
    done, _ = mappublish.publish([src2], tree, pubkey=PUB)
    names = [e["name"] for e in json.load(open(os.path.join(tree, "index.json")))["maps"]]
    assert names == ["canary-win-x64-2.0.102033.json", "stable-win-x64-2.0.101989.json"]


def test_upload_sends_the_index_last(tmp_path):
    tree = str(tmp_path / "tree")
    put(tree, signed(a_map()))
    with open(os.path.join(tree, "index.json"), "w") as f:
        f.write("{}")
    ran = []
    mappublish.upload(tree, "maps@inimi-dev:/srv/cinder/maps", run=lambda c, check: ran.append(c), have_rsync=True)
    assert ran[0][0] == "rsync" and "--exclude" in ran[0] and ran[0][-1] == "maps@inimi-dev:/srv/cinder/maps/"
    assert ran[1][-2].endswith("index.json") and len(ran) == 2
    ran.clear()
    mappublish.upload(tree, "maps@inimi-dev:/srv/cinder/maps", run=lambda c, check: ran.append(c), have_rsync=False)
    assert ran[0][0] == "scp" and ran[0][-2].endswith("stable-win-x64-2.0.101989.json")
    assert ran[-1][-2].endswith("index.json")


def test_upload_failure_stops_before_the_index(tmp_path):
    import subprocess
    tree = str(tmp_path / "tree")
    put(tree, signed(a_map()))
    ran = []

    def run(c, check):
        ran.append(c)
        raise subprocess.CalledProcessError(1, c)
    with pytest.raises(subprocess.CalledProcessError):
        mappublish.upload(tree, "h:/x", run=run, have_rsync=True)
    assert len(ran) == 1


def test_a_client_reads_the_published_tree(tmp_path, monkeypatch):
    """publish's tree served over HTTP is what mapapply.find_map's hosted lookup reads."""
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "patcher", "tests"))
    from test_hosted_maps import serve
    src, root = str(tmp_path / "maps"), tmp_path / "www"
    m = signed(a_map())
    put(src, m)
    put(src, a_map(build="2.0.2"))
    mappublish.publish([src], str(root / "maps"), pubkey=PUB)
    expect = dict(m["discord"])
    with serve(str(root)) as (base, hits):
        found, where, why = mapapply.find_map(expect, [], pubkey=PUB, env={"CINDER_MAP_URL": base}, hosted=True,
                                              cache_dir=str(tmp_path / "cache"))
    assert found == m and where.endswith("/stable-win-x64-2.0.101989.json"), why
    found, _, why = mapapply.find_map({**expect, "build": "2.0.2"}, [], pubkey=PUB,
                                      env={"CINDER_MAP_URL": base}, hosted=True)
    assert found is None


def test_cli(tmp_path, monkeypatch, capsys):
    import map_pubkey
    src, tree = str(tmp_path / "maps"), str(tmp_path / "tree")
    put(src, signed(a_map()))
    put(src, a_map(build="2.0.2"))
    monkeypatch.setattr(map_pubkey, "PUBLIC_KEY", PUB)
    assert mp.main(["publish", src, "--out", tree]) == 0
    out = capsys.readouterr().out
    assert "published 1 map(s)" in out and "not published" in out and "unsigned" in out
