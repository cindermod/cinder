"""tools/mapkey.py and the signing commands that use it (sign --all, --key-store, key-setup), with
a throwaway key: never Cinder's."""
import base64
import hashlib
import json
import os
import stat
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mapkey  # noqa: E402
import mappipeline as mp  # noqa: E402
import mapapply  # noqa: E402

PASSWORD = "throwaway test password"
SEED = mapkey.seed_from_password(PASSWORD)
PUB = mapkey.public_key(SEED)


def test_seed_is_derived_as_sign_does():
    assert SEED == hashlib.sha256(PASSWORD.encode()).digest()


def test_file_store_round_trip(tmp_path):
    path = str(tmp_path / "ks" / "key")
    assert mapkey.store(SEED, path, pubkey=PUB, dpapi=False) == path
    assert mapkey.load(path, pubkey=PUB, dpapi=False, env={}) == SEED
    if os.name != "nt":
        assert stat.S_IMODE(os.stat(path).st_mode) == 0o600
        assert stat.S_IMODE(os.stat(os.path.dirname(path)).st_mode) == 0o700
    with pytest.raises(mapkey.KeyStoreError, match="isn't the one"):
        mapkey.load(path, pubkey=mapkey.public_key(b"\1" * 32), dpapi=False, env={})


def test_store_refuses_the_wrong_password(tmp_path):
    with pytest.raises(mapkey.KeyStoreError, match="nothing was stored"):
        mapkey.store(mapkey.seed_from_password("wrong"), str(tmp_path / "k"), pubkey=PUB, dpapi=False)
    assert not (tmp_path / "k").exists()


@pytest.mark.skipif(os.name == "nt", reason="POSIX file modes")
def test_a_key_file_others_can_read_is_refused(tmp_path):
    path = str(tmp_path / "ks" / "key")
    mapkey.store(SEED, path, pubkey=PUB, dpapi=False)
    os.chmod(path, 0o644)
    with pytest.raises(mapkey.KeyStoreError, match="read by others"):
        mapkey.load(path, pubkey=PUB, dpapi=False, env={})


def test_systemd_credential_first(tmp_path):
    cred = tmp_path / "creds"
    cred.mkdir()
    (cred / mapkey.CREDENTIAL).write_bytes(base64.b64encode(SEED))
    assert mapkey.load(pubkey=PUB, env={"CREDENTIALS_DIRECTORY": str(cred)}) == SEED


def test_missing_store_says_how_to_make_one(tmp_path):
    with pytest.raises(mapkey.KeyStoreError, match="key-setup"):
        mapkey.load(str(tmp_path / "none"), pubkey=PUB, dpapi=False, env={})


@pytest.mark.skipif(os.name != "nt", reason="Windows DPAPI")
def test_dpapi_round_trip(tmp_path):
    path = str(tmp_path / "key.dpapi")
    mapkey.store(SEED, path, pubkey=PUB)
    raw = open(path, "rb").read()
    assert SEED not in raw and base64.b64encode(SEED) not in raw
    assert mapkey.load(path, pubkey=PUB, env={}) == SEED
    with open(path, "r+b") as f:                     # a damaged blob doesn't open
        f.seek(len(raw) - 4)
        f.write(b"\0\0\0\0")
    with pytest.raises(mapkey.KeyStoreError):
        mapkey.load(path, pubkey=PUB, env={})


def a_map(build, status):
    return {"format": 1, "status": status,
            "discord": {"build": build, "platform": "win", "arch": "x64", "channel": "stable"},
            "cinder_min": "0.39.0", "files": {}, "edits": [], "symbols": {}, "fields": {}, "missing": [],
            "checks": {}, "signature": None}


def maps_folder(tmp_path):
    d = tmp_path / "maps"
    d.mkdir()
    for build, status in (("2.0.1", "verified-static"), ("2.0.2", "experimental"), ("2.0.3", "verified")):
        m = a_map(build, status)
        (d / mapapply.map_name(m["discord"])).write_text(json.dumps(m))
    return d


def test_sign_all_skips_experimental(tmp_path):
    d = maps_folder(tmp_path)
    done = dict((os.path.basename(p), w) for p, w in mp.sign_all(str(d), SEED, PUB))
    assert done["stable-win-x64-2.0.1.json"] == "signed" and done["stable-win-x64-2.0.3.json"] == "signed"
    assert done["stable-win-x64-2.0.2.json"].startswith("not signed: status 'experimental'")
    for n, signed in (("2.0.1", True), ("2.0.2", False), ("2.0.3", True)):
        m = json.loads((d / f"stable-win-x64-{n}.json").read_text())
        assert bool(m["signature"]) == signed and (not signed or mapapply.check_signature(m, PUB))
    assert mp.sign_all(str(d), SEED, PUB) == [(str(d / "stable-win-x64-2.0.2.json"),
                                               "not signed: status 'experimental' (only verified-static, verified, supported are)")]


def test_stored_key_never_signs_an_experimental_map(tmp_path):
    d = maps_folder(tmp_path)
    with pytest.raises(PermissionError, match="not signed automatically"):
        mp.sign_with_seed(str(d / "stable-win-x64-2.0.2.json"), SEED, PUB, mp.SIGNABLE)
    assert json.loads((d / "stable-win-x64-2.0.2.json").read_text())["signature"] is None


def test_cli_key_setup_and_unattended_sign(tmp_path, monkeypatch, capsys):
    import map_pubkey
    monkeypatch.setattr(map_pubkey, "PUBLIC_KEY", PUB)
    monkeypatch.setattr(mp.getpass, "getpass", lambda prompt: PASSWORD)
    store = str(tmp_path / "ks" / "key")
    monkeypatch.setattr(mapkey, "default_path", lambda: store)
    assert mp.main(["key-setup"]) == 0
    out = capsys.readouterr().out
    assert store in out and PASSWORD not in out and base64.b64encode(SEED).decode() not in out
    d = maps_folder(tmp_path)
    monkeypatch.setattr(mp.getpass, "getpass", lambda prompt: pytest.fail("the job must not prompt"))
    assert mp.main(["sign", "--all", str(d), "--key-store"]) == 0
    out = capsys.readouterr().out
    assert out.count(": signed") == 2 and "experimental" in out
    assert mp.main(["sign", str(d / "stable-win-x64-2.0.2.json"), "--key-store"]) == 1
    assert mp.main(["sign", "--all", str(d), "--key-store", str(tmp_path / "none")]) == 2


def test_cli_sign_all_asks_once(tmp_path, monkeypatch, capsys):
    import map_pubkey
    monkeypatch.setattr(map_pubkey, "PUBLIC_KEY", PUB)
    asked = []
    monkeypatch.setattr(mp.getpass, "getpass", lambda prompt: asked.append(prompt) or PASSWORD)
    d = maps_folder(tmp_path)
    assert mp.main(["sign", "--all", str(d)]) == 0
    assert len(asked) == 1
