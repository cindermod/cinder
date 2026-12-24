"""tools/mappublish.py: the hostable map tree (index.json + signed maps only) and its upload, and a
client (mapapply.find_map) reading that tree from a server on 127.0.0.1. A made-up key."""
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


def test_a_map_with_strange_reasons_is_not_published(tmp_path):
    src, tree = str(tmp_path / "maps"), str(tmp_path / "tree")
    good = {"menu_items_push": "Cinder uses menu_items_grow instead"}
    put(src, signed({**a_map(), "not_in_this_build": good}))
    for i, bad in enumerate((None, [], {}, "x", {"menu_items_push": 1}, {"menu_items_push": "x" * 201}, {"A": "x"})):
        put(src, signed({**a_map(build=f"2.0.{i}"), "not_in_this_build": bad}))
    put(src, signed({**a_map(build="2.0.99"), "not_in_this_build": good, "missing": ["menu_items_push"]}))
    done, refused = mappublish.publish([src], tree, pubkey=PUB)
    assert done == [mapapply.map_name(a_map()["discord"])] and len(refused) == 8 and all("not_in_this_build" in w for _, w in refused)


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


def test_an_older_map_never_replaces_a_refreshed_one(tmp_path):
    """The job's maps/ folder still has the map a refreshed one replaced in the tree."""
    old_dir, new_dir, tree = str(tmp_path / "maps"), str(tmp_path / "rebuilt"), str(tmp_path / "tree")
    old, new = put(old_dir, signed(a_map())), put(new_dir, signed({**a_map(), "made": 2000}))
    name = os.path.basename(old)
    in_tree = lambda: open(os.path.join(tree, name), "rb").read()   # noqa: E731
    assert mappublish.publish([old_dir], tree, pubkey=PUB) == ([name], [])
    assert mappublish.publish([new_dir], tree, pubkey=PUB) == ([name], []) and in_tree() == open(new, "rb").read()
    assert mappublish.publish([old_dir], tree, pubkey=PUB) == ([], [(old, mappublish.OLDER)])
    assert in_tree() == open(new, "rb").read()
    [e] = json.load(open(os.path.join(tree, "index.json")))["maps"]
    assert e["sha256"] == mp.pm.sha256_file(new)
    # the same map promoted (same "made") goes out; anything takes the place of one that can't be published
    promoted = put(old_dir, signed({**a_map(status="verified-static"), "made": 2000, "checks": {"static": "again"}}))
    assert mappublish.publish([old_dir], tree, pubkey=PUB) == ([name], []) and in_tree() == open(promoted, "rb").read()
    put(tree, {**a_map(), "made": 9000})                                   # unsigned, dropped in
    assert mappublish.publish([new_dir], tree, pubkey=PUB) == ([name], []) and in_tree() == open(new, "rb").read()


def test_stale_maps_are_listed(tmp_path, capsys):
    import cinder_symbols
    names = cinder_symbols.declared("w")
    tree = str(tmp_path / "tree")
    put(tree, {**a_map(), "missing": names})                               # looked for all, found none
    put(tree, {**a_map(build="2.0.9"), "missing": names[2:], "symbols": {names[0]: {"rva": "0x1", "head": "00"}}, "made": 7})
    put(tree, {"format": 1, "maps": []}, "index.json")
    want = [{"name": "stable-win-x64-2.0.9.json", "made": 7, "not_looked_for": [names[1]]}]
    assert mp.stale_maps(tree) == want
    assert mp.main(["stale", tree]) == 0
    assert capsys.readouterr().out == f"stable-win-x64-2.0.9.json: never looked for {names[1]}\n1 stale map(s) in {tree}\n"
    assert mp.main(["stale", tree, "--json"]) == 0 and json.loads(capsys.readouterr().out) == want


def published_tree(tmp_path):
    """A tree publish() made from one signed map, next to an unsigned one it refused."""
    src, tree = str(tmp_path / "src"), str(tmp_path / "tree")
    put(src, signed(a_map()))
    put(src, a_map(channel="ptb", build="2.0.101966"))
    done, refused = mappublish.publish([src], tree, pubkey=PUB)
    assert done == ["stable-win-x64-2.0.101989.json"] and len(refused) == 1
    return tree


def sent(cmds):
    """The basenames each command sends (its arguments between the options and the destination)."""
    return [sorted(os.path.basename(a) for a in c[1:-1] if not a.startswith("-")) for c in cmds]


def upload(tree, have_rsync, **kw):
    ran, seen = [], []

    def run(c, check):
        ran.append(c)
        # what the command would send: the staged files, read while the staging folder exists
        for a in c[1:-1]:
            if os.path.isfile(a):
                seen.append(os.path.basename(a))
    mappublish.upload(tree, "maps@example.com:/srv/maps", run=run, have_rsync=have_rsync, pubkey=PUB, **kw)
    return ran, seen


def test_upload_sends_the_index_last(tmp_path):
    tree = published_tree(tmp_path)
    for rsync in (True, False):
        ran, _ = upload(tree, rsync)
        assert [c[0] for c in ran] == ["rsync" if rsync else "scp"] * 2
        assert sent(ran) == [["stable-win-x64-2.0.101989.json"], ["index.json"]]
        assert ran[0][-1] == "maps@example.com:/srv/maps/"


def test_upload_sends_only_what_the_index_lists(tmp_path):
    # the unsigned ptb map publish() refused, copied into the tree by hand, and a stray file: neither is
    # in index.json, so neither is sent (by name for scp, nor by a wildcard for rsync)
    tree = published_tree(tmp_path)
    put(tree, a_map(channel="ptb", build="2.0.101966"))
    with open(os.path.join(tree, "notes.json"), "w") as f:
        f.write("{}")
    for rsync in (True, False):
        ran, seen = upload(tree, rsync)
        assert sent(ran) == [["stable-win-x64-2.0.101989.json"], ["index.json"]]
        assert "ptb-win-x64-2.0.101966.json" not in seen and "notes.json" not in seen
        assert not any("*" in a for c in ran for a in c)            # no wildcard, no --include/--exclude
        assert all(os.path.dirname(a) != os.path.abspath(tree) for c in ran for a in c[1:-1] if os.path.isabs(a))


def test_upload_takes_every_name_a_map_can_have(tmp_path):
    long = "2." + "9" * 62                                   # a build as long as mapapply._TOKEN allows
    src, tree = str(tmp_path / "src"), str(tmp_path / "tree")
    put(src, signed(a_map(build=long, channel="c" * 64)))
    done, _ = mappublish.publish([src], tree, pubkey=PUB)
    assert len(done) == 1
    ran, _ = upload(tree, True)
    assert sent(ran) == [done, ["index.json"]]


def test_upload_refuses_a_tree_whose_index_does_not_check(tmp_path):
    tree = published_tree(tmp_path)
    index = os.path.join(tree, "index.json")
    good = open(index).read()
    cases = {
        "no index": None,
        "not an index": "{}",
        "a map changed after publish": good,
        "a name with a path": good.replace('"stable-win-x64-2.0.101989.json"', '"../stable-win-x64-2.0.101989.json"'),
        "an unsigned map listed": None,
    }
    for why, text in cases.items():
        t = str(tmp_path / why.replace(" ", "-"))
        import shutil
        shutil.copytree(tree, t)
        idx = os.path.join(t, "index.json")
        if why == "no index":
            os.remove(idx)
        elif why == "a map changed after publish":
            with open(os.path.join(t, "stable-win-x64-2.0.101989.json"), "a") as f:
                f.write(" ")
        elif why == "an unsigned map listed":
            path = put(t, a_map(channel="ptb", build="2.0.101966"))
            m = json.load(open(idx))
            m["maps"].append(mappublish.index_entry(os.path.basename(path), a_map(channel="ptb", build="2.0.101966"), path))
            with open(idx, "w") as f:
                json.dump(m, f)
        else:
            with open(idx, "w") as f:
                f.write(text)
        ran = []
        with pytest.raises(mappublish.UploadError):
            mappublish.upload(t, "h:/x", run=lambda c, check: ran.append(c), have_rsync=True, pubkey=PUB)
        assert ran == [], why                                         # nothing sent, not even part of it


def test_upload_checks_the_bytes_it_sends(tmp_path, monkeypatch):
    # the tree was checked, then copied; a publish rewriting a map in between got its new
    # bytes sent unchecked. Now the staged copy is what gets checked.
    import shutil
    tree = published_tree(tmp_path)
    real = shutil.copyfile

    def copy_while_publish_rewrites(src, dst):
        real(src, dst)
        if src.endswith("stable-win-x64-2.0.101989.json"):
            m = json.load(open(dst))
            m["status"] = "supported"                        # changed after the tree was checked
            with open(dst, "w") as f:
                json.dump(m, f)
        return dst
    monkeypatch.setattr(mappublish.shutil, "copyfile", copy_while_publish_rewrites)
    ran = []
    out = str(tmp_path / "staged")
    with pytest.raises(mappublish.UploadError, match="changed since"):
        mappublish.stage(tree, out, pubkey=PUB)
    assert os.listdir(out) == []                                 # nothing left half staged
    with pytest.raises(mappublish.UploadError):
        mappublish.upload(tree, "h:/x", run=lambda c, check: ran.append(c), have_rsync=True, pubkey=PUB)
    assert ran == []


def test_upload_failure_stops_before_the_index(tmp_path):
    import subprocess
    tree = published_tree(tmp_path)
    ran = []

    def run(c, check):
        ran.append(c)
        raise subprocess.CalledProcessError(1, c)
    with pytest.raises(subprocess.CalledProcessError):
        mappublish.upload(tree, "h:/x", run=run, have_rsync=True, pubkey=PUB)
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
