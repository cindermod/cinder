"""tools/mapverify.py: the live launch gate (attestation -> "verified"), on made-up files. Nothing
is launched: the attestation stands in for what the live check records."""
import base64
import hashlib
import json
import os
import sys

import pytest

pytestmark = pytest.mark.usefixtures("runtime_artifacts")

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mappipeline as mp  # noqa: E402
import mapverify as mv  # noqa: E402
import ed25519  # noqa: E402
import mapapply  # noqa: E402

PASS = {k: "pass" for k in mv.LIVE_CHECKS}
EXE, DLL = b"patched exe", b"media core"


def sha(b):
    return hashlib.sha256(b).hexdigest()


def a_map(status="verified-static"):
    from patchmap import runtime_for
    return {"runtime": runtime_for("win", "x64"), "format": 1, "status": status,
            "discord": {"build": "2.0.101989", "platform": "win", "arch": "x64", "channel": "stable"},
            "cinder_min": "0.39.0",
            "files": {"Discord.exe": {"stock_sha256": sha(b"stock"), "patched_sha256": sha(EXE)},
                      "modules/x/discord_media_core.dll": {"stock_sha256": sha(DLL), "patched_sha256": sha(DLL)}},
            "edits": [], "symbols": {"gateway_peek": {"rva": "0x10", "head": "41"}}, "fields": {"f": 1},
            "missing": [], "checks": {"static": "static gate passed"}, "signature": None}


def installed(tmp_path, exe=EXE):
    d = tmp_path / "builds" / "phoenix-2.0.101989"
    (d / "modules" / "x").mkdir(parents=True)
    (d / "Discord.exe").write_bytes(exe)
    (d / "modules" / "x" / "discord_media_core.dll").write_bytes(DLL)
    return str(d)


def test_a_passing_launch_promotes_the_map(tmp_path):
    m = a_map()
    att = mv.attest(m, installed(tmp_path), PASS, "sandbox live check", "0.39.0", when="2026-12-20T10:00:00Z")
    assert att["result"] == "pass" and att["problems"] == []
    assert att["map"]["content_sha256"] == mv.content_sha256(m)
    new = mv.promote(m, att)
    assert new["status"] == "verified" and new["signature"] is None
    live = new["checks"]["live"]
    assert live["result"] == "pass" and live["by"] == "sandbox live check" and live["when"] == "2026-12-20T10:00:00Z"
    assert new["checks"]["static"] == "static gate passed"
    assert mv.content_sha256(new) == mv.content_sha256(m)          # promotion changes only status and checks
    mapapply.check_plain(new)
    assert mv.live_ok(new)[0] and mv.live_ok(m) == (True, "no live claim")
    assert not mv.live_ok({**m, "status": "verified"})[0]


@pytest.mark.parametrize("change, why", [
    (lambda m, a: a["checks"].update(gateway="fail: no event in 60 s"), "didn't pass"),
    (lambda m, a: a["checks"].pop("symbols"), "didn't pass"),
    (lambda m, a: m["symbols"].update(extra={"rva": "0x20", "head": "55"}), "another version"),
    (lambda m, a: m["discord"].update(channel="ptb"), "is for"),
    (lambda m, a: a["files"].update({"Discord.exe": "0" * 64}), "patched files"),
    (lambda m, a: a.update(kind="something else"), "not a format 1"),
    (lambda m, a: a.update(by=""), "no 'by'"),
    (lambda m, a: a.update(when=1.5), "float"),
])
def test_refused_attestations(tmp_path, change, why):
    m = a_map()
    att = mv.attest(m, installed(tmp_path), PASS, "sandbox", "0.39.0")
    change(m, att)
    with pytest.raises(mv.GateError, match=why):
        mv.promote(m, att)


def test_a_launch_of_another_build_fails(tmp_path):
    m = a_map()
    att = mv.attest(m, installed(tmp_path, exe=b"a different build"), PASS, "sandbox", "0.39.0")
    assert att["result"] == "fail" and "Discord.exe: not this map's patched file" in att["problems"]
    with pytest.raises(mv.GateError):
        mv.promote(m, att)
    with pytest.raises(mv.GateError, match="not in"):
        mv.attest(m, str(tmp_path / "nothing"), PASS, "sandbox", "0.39.0")


def test_only_verified_static_maps_are_promoted(tmp_path):
    m = a_map("experimental")
    att = mv.attest(m, installed(tmp_path), PASS, "sandbox", "0.39.0")
    with pytest.raises(mv.GateError, match="only a verified-static"):
        mv.promote(m, att)


def test_cli_and_signed_maps_are_never_rewritten(tmp_path, capsys):
    maps = tmp_path / "maps"
    maps.mkdir()
    m = a_map()
    path = maps / "stable-win-x64-2.0.101989.json"
    path.write_text(json.dumps(m))
    build = installed(tmp_path)
    att = tmp_path / "att.json"
    args = ["attest", str(path), "--installed", build, "--by", "sandbox", "--cinder", "0.39.0", "-o", str(att)]
    assert mp.main(args + [f"--check={k}=pass" for k in mv.LIVE_CHECKS if k != "gateway"]
                   + ["--check", "gateway=fail: none"]) == 1
    assert mp.main(["promote", str(path), "--attestation", str(att)]) == 1
    assert json.loads(path.read_text())["status"] == "verified-static"
    assert mp.main(args + [f"--check={k}=pass" for k in mv.LIVE_CHECKS]) == 0
    assert mp.main(["promote", str(path), "--attestation", str(att)]) == 0
    assert json.loads(path.read_text())["status"] == "verified"
    index = json.loads((maps / "index.json").read_text())
    assert index["maps"][0]["status"] == "verified"
    # a signed map: never rewritten in place, but promotable into another folder
    seed = hashlib.sha256(b"k").digest()
    sig = ed25519.sign(seed, mapapply.signing_bytes(m))
    path.write_text(json.dumps({**m, "signature": "ed25519:" + base64.b64encode(sig).decode()}))
    assert mp.main(["promote", str(path), "--attestation", str(att)]) == 1
    assert "never overwritten" in capsys.readouterr().err
    out = tmp_path / "promoted"
    assert mp.main(["promote", str(path), "--attestation", str(att), "--out", str(out)]) == 0
    got = json.loads((out / "stable-win-x64-2.0.101989.json").read_text())
    assert got["status"] == "verified" and got["signature"] is None


def test_an_attestation_next_to_its_map_is_not_a_map(tmp_path):
    # The reviewer, #201: write_index took <name>.live.json (format 1 too) for a map with discord/status null
    maps = tmp_path / "maps"
    maps.mkdir()
    m = a_map()
    (maps / "stable-win-x64-2.0.101989.json").write_text(json.dumps(m))
    att = mv.attest(m, installed(tmp_path), PASS, "sandbox", "0.39.0")
    (maps / "stable-win-x64-2.0.101989.live.json").write_text(json.dumps(att))
    (maps / "stray.json").write_text(json.dumps({**att, "kind": None}))       # format 1, but no discord block
    index = mp.write_index(str(maps))
    assert [e["name"] for e in index] == ["stable-win-x64-2.0.101989.json"]
    assert [os.path.basename(p) for p, _ in mp.unsigned_maps(str(maps))] == ["stable-win-x64-2.0.101989.json"]
    assert mp.main(["promote", str(maps / "stable-win-x64-2.0.101989.json"),
                    "--attestation", str(maps / "stable-win-x64-2.0.101989.live.json")]) == 0
    index = json.loads((maps / "index.json").read_text())["maps"]
    assert [(e["name"], e["status"]) for e in index] == [("stable-win-x64-2.0.101989.json", "verified")]


def test_publish_wants_live_evidence_for_a_verified_map(tmp_path):
    import mappublish
    seed = hashlib.sha256(b"publish live test").digest()
    pub = base64.b64encode(ed25519.public_key(seed)).decode()

    def signed(m):
        return {**m, "signature": "ed25519:" + base64.b64encode(ed25519.sign(seed, mapapply.signing_bytes(m))).decode()}
    src = tmp_path / "src"
    src.mkdir()
    claim = signed(a_map("verified"))                              # signed before the rule, or by hand
    (src / "stable-win-x64-2.0.101989.json").write_text(json.dumps(claim))
    m, why = mappublish.publishable(str(src / "stable-win-x64-2.0.101989.json"), pub)
    assert m is None and why.startswith("no live evidence")
    done, refused = mappublish.publish([str(src)], str(tmp_path / "tree"), pubkey=pub)
    assert done == [] and "no live evidence" in refused[0][1]
    att = mv.attest(a_map(), installed(tmp_path), PASS, "sandbox", "0.39.0")
    (src / "stable-win-x64-2.0.101989.live.json").write_text(json.dumps(att))   # never published itself
    (src / "stable-win-x64-2.0.101989.json").write_text(json.dumps(signed(mv.promote(a_map(), att))))
    done, refused = mappublish.publish([str(src)], str(tmp_path / "tree"), pubkey=pub, min_status="verified")
    assert done == ["stable-win-x64-2.0.101989.json"] and refused == []
    assert sorted(os.listdir(tmp_path / "tree")) == ["index.json", "stable-win-x64-2.0.101989.json"]
