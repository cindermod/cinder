"""tools/mapkey.py and the signing commands that use it (sign --all, --key-store, key-setup), with
a made-up key: never Cinder's."""
import base64
import json
import os
import stat
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mapkey  # noqa: E402
import mappipeline as mp  # noqa: E402
import mapapply  # noqa: E402
import test_mapshape as shapes  # noqa: E402

SEED = bytes(range(32))
ENCODED = base64.b64encode(SEED).decode()
PUB = mapkey.public_key(SEED)


@pytest.fixture(autouse=True)
def not_the_real_place(tmp_path, monkeypatch):
    """A key stored elsewhere leaves a note at the usual place: never at this machine's."""
    monkeypatch.setattr(mapkey, "default_path", lambda: str(tmp_path / "usual" / "key"))


def test_only_32_bytes_in_base64_are_a_key():
    assert mapkey.parse_seed(ENCODED) == SEED
    for text in ("", "a password", "AA==", "A" * 44, ENCODED + "\n", ENCODED[:-2] + "9=", ENCODED[:-1], "é" * 44):
        with pytest.raises(mapkey.KeyStoreError) as e:
            mapkey.parse_seed(text)
        assert not text or text not in str(e.value)


def test_file_store_round_trip(tmp_path):
    path = str(tmp_path / "ks" / "key")
    assert mapkey.store(SEED, path, pubkey=PUB, dpapi=False) == path
    assert mapkey.load(path, pubkey=PUB, dpapi=False, env={}) == SEED
    if os.name != "nt":
        assert stat.S_IMODE(os.stat(path).st_mode) == 0o600
        assert stat.S_IMODE(os.stat(os.path.dirname(path)).st_mode) == 0o700
    with pytest.raises(mapkey.KeyStoreError, match="isn't the one"):
        mapkey.load(path, pubkey=mapkey.public_key(b"\1" * 32), dpapi=False, env={})


def test_store_refuses_the_wrong_key(tmp_path):
    with pytest.raises(mapkey.KeyStoreError, match="nothing was stored"):
        mapkey.store(bytes(32), str(tmp_path / "k"), pubkey=PUB, dpapi=False)
    assert not (tmp_path / "k").exists()


@pytest.mark.skipif(os.name == "nt", reason="POSIX file modes")
def test_a_key_file_others_can_read_is_refused(tmp_path):
    path = str(tmp_path / "ks" / "key")
    mapkey.store(SEED, path, pubkey=PUB, dpapi=False)
    os.chmod(path, 0o644)
    with pytest.raises(mapkey.KeyStoreError, match="read by others"):
        mapkey.load(path, pubkey=PUB, dpapi=False, env={})


def posix_store(monkeypatch, tmp_path, path):
    """store() as on POSIX (on any host): chmod recorded, not done; every folder ours."""
    chmods = []
    checked = []
    monkeypatch.setattr(mapkey, "default_path", lambda: os.path.abspath(path))      # so there is no note to write
    monkeypatch.setattr(mapkey, "_posix", lambda: True)
    monkeypatch.setattr(mapkey.os, "chmod", lambda p, mode: chmods.append((os.path.abspath(p), mode)))
    real_check = mapkey._check_folder
    monkeypatch.setattr(mapkey, "_check_folder", lambda f: checked.append(os.path.abspath(f)))
    mapkey.store(SEED, path, pubkey=PUB, dpapi=False)
    return chmods, checked, real_check


def test_an_existing_folder_is_checked_not_chmodded(tmp_path, monkeypatch):
    # the key put straight into a folder of the user's that holds other things: its
    # mode must stay as it is
    home = tmp_path / "home"
    home.mkdir()
    chmods, checked, _ = posix_store(monkeypatch, tmp_path, str(home / "key"))
    assert chmods == [] and checked == [str(home)]
    assert (home / "key").exists()


def test_a_new_folder_is_made_private(tmp_path, monkeypatch):
    path = str(tmp_path / "a" / "map-signing" / "key")
    chmods, checked, _ = posix_store(monkeypatch, tmp_path, path)
    assert chmods == [(str(tmp_path / "a" / "map-signing"), 0o700)]     # the new dedicated folder only
    assert checked == []


def test_a_bare_file_name_goes_in_the_current_folder(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    chmods, checked, _ = posix_store(monkeypatch, tmp_path, "key")
    assert chmods == [] and checked == [str(tmp_path)]
    assert (tmp_path / "key").exists()
    monkeypatch.undo()
    if os.name == "nt":
        assert mapkey.load(str(tmp_path / "key"), pubkey=PUB, dpapi=False, env={}) == SEED


def test_check_folder_refuses_shared_folders(monkeypatch):
    from types import SimpleNamespace
    with monkeypatch.context() as m:
        m.setattr(mapkey, "_posix", lambda: True)
        m.setattr(mapkey.os, "getuid", lambda: 1000, raising=False)
        for st, why in ((SimpleNamespace(st_uid=0, st_mode=0o40700), "another user"),
                        (SimpleNamespace(st_uid=1000, st_mode=0o40775), "written by others"),
                        (SimpleNamespace(st_uid=1000, st_mode=0o41777), "written by others")):
            m.setattr(mapkey.os, "stat", lambda f, st=st: st)
            with pytest.raises(mapkey.KeyStoreError, match=why):
                mapkey._check_folder("/somewhere")
        m.setattr(mapkey.os, "stat", lambda f: SimpleNamespace(st_uid=1000, st_mode=0o40755))
        mapkey._check_folder("/home/runner")                       # the user's own, not writable by others


@pytest.mark.skipif(os.name == "nt", reason="POSIX file modes")
def test_posix_folder_modes_for_real(tmp_path, monkeypatch):
    own = tmp_path / "own"
    own.mkdir(mode=0o755)
    os.chmod(own, 0o755)
    mapkey.store(SEED, str(own / "key"), pubkey=PUB, dpapi=False)
    assert stat.S_IMODE(os.stat(own).st_mode) == 0o755                 # left as it was
    shared = tmp_path / "shared"
    shared.mkdir()
    os.chmod(shared, 0o777)
    with pytest.raises(mapkey.KeyStoreError, match="written by others"):
        mapkey.store(SEED, str(shared / "key"), pubkey=PUB, dpapi=False)
    assert stat.S_IMODE(os.stat(shared).st_mode) == 0o777 and not (shared / "key").exists()
    os.chmod(tmp_path, 0o700)
    monkeypatch.chdir(own)
    mapkey.store(SEED, "key2", pubkey=PUB, dpapi=False)
    assert mapkey.load(str(own / "key2"), pubkey=PUB, dpapi=False, env={}) == SEED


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
    return shapes.a_map(shapes.WIN, build=build, status=status)


def maps_folder(tmp_path):
    d = tmp_path / "maps"
    d.mkdir()
    for build, status in (("2.0.1", "verified-static"), ("2.0.2", "experimental"), ("2.0.3", "verified")):
        m = a_map(build, status)
        if status == "verified":                    # as mapverify.promote writes it
            m["checks"]["live"] = LIVE
        (d / mapapply.map_name(m["discord"])).write_text(json.dumps(m))
    return d


LIVE = {"result": "pass", "by": "sandbox live check", "cinder": "0.39.0", "when": "2026-12-20T10:00:00Z",
        "checks": "launch=pass runtime=pass symbols=pass gateway=pass", "attestation_sha256": "ef" * 32}


@pytest.mark.parametrize("status", ["verified", "supported"])
def test_a_verified_claim_without_live_evidence_is_never_signed(tmp_path, status):
    # sign_with_seed only checked the status, so a map that just said "verified" got signed
    d = tmp_path / "maps"
    d.mkdir()
    m = a_map("2.0.4", status)
    path = d / mapapply.map_name(m["discord"])
    for live in (None, {**LIVE, "result": "fail: no gateway event"}, {k: v for k, v in LIVE.items() if k != "attestation_sha256"}):
        m["checks"] = {**a_map("2.0.4", status)["checks"], **({"live": live} if live else {})}
        path.write_text(json.dumps(m))
        for statuses in (mp.SIGNABLE, None):                     # the stored key, and `sign MAP` by hand
            with pytest.raises(PermissionError, match="checks.live"):
                mp.sign_with_seed(str(path), SEED, PUB, statuses)
        done = dict(mp.sign_all(str(d), SEED, PUB))
        assert "checks.live" in done[str(path)]
        assert json.loads(path.read_text())["signature"] is None
    m["checks"]["live"] = LIVE
    path.write_text(json.dumps(m))
    assert mp.sign_all(str(d), SEED, PUB) == [(str(path), "signed")]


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
    monkeypatch.setattr(mapkey.getpass, "getpass", lambda prompt: ENCODED)
    store = str(tmp_path / "ks" / "key")
    monkeypatch.setattr(mapkey, "default_path", lambda: store)
    assert mp.main(["key-setup"]) == 0
    out = capsys.readouterr().out
    assert store in out and ENCODED not in out
    d = maps_folder(tmp_path)
    monkeypatch.setattr(mapkey.getpass, "getpass", lambda prompt: pytest.fail("the job must not prompt"))
    assert mp.main(["sign", "--all", str(d), "--key-store"]) == 0
    out = capsys.readouterr().out
    assert out.count(": signed") == 2 and "experimental" in out
    assert mp.main(["sign", str(d / "stable-win-x64-2.0.2.json"), "--key-store"]) == 1
    assert mp.main(["sign", "--all", str(d), "--key-store", str(tmp_path / "none")]) == 2


@pytest.mark.parametrize("status", ["verified", "supported"])
def test_cli_sign_all_fails_on_a_verified_map_without_live_evidence(tmp_path, monkeypatch, capsys, status):
    # `sign --all` took any result with "status" in it for a skip, so the live-evidence
    # refusal ("... status 'verified' without a passing checks.live ...") still exited 0
    import map_pubkey
    monkeypatch.setattr(map_pubkey, "PUBLIC_KEY", PUB)
    store = str(tmp_path / "ks" / "key")
    mapkey.store(SEED, store, pubkey=PUB, dpapi=False)
    monkeypatch.setattr(mapkey, "load", lambda path=None, **k: SEED)
    d = tmp_path / "maps"
    d.mkdir()
    for build, st in (("2.0.1", "verified-static"), ("2.0.2", "experimental")):
        m = a_map(build, st)
        (d / mapapply.map_name(m["discord"])).write_text(json.dumps(m))
    assert mp.main(["sign", "--all", str(d), "--key-store", store]) == 0     # signed + an experimental skip
    capsys.readouterr()
    claim = a_map("2.0.3", status)                                           # empty checks: no live launch
    path = d / mapapply.map_name(claim["discord"])
    path.write_text(json.dumps(claim))
    assert mp.main(["sign", "--all", str(d), "--key-store", store]) == 1
    out = capsys.readouterr().out
    assert "checks.live" in out and json.loads(path.read_text())["signature"] is None
    monkeypatch.setattr(mapkey.getpass, "getpass", lambda prompt: ENCODED)     # by hand, too
    assert mp.main(["sign", "--all", str(d)]) == 1
    assert mp.main(["sign", str(path)]) == 1
    assert json.loads(path.read_text())["signature"] is None


def test_only_maps_like_the_ones_cinders_tools_make_are_signed(tmp_path, monkeypatch, capsys):
    """One refused map, or one in a strange form, and the others are signed all the same."""
    import map_pubkey
    monkeypatch.setattr(map_pubkey, "PUBLIC_KEY", PUB)
    monkeypatch.setattr(mapkey.getpass, "getpass", lambda prompt: ENCODED)
    d = tmp_path / "maps"
    d.mkdir()
    more = a_map("2.0.1", "verified-static")
    more["edits"].append({**more["edits"][4], "rva": "0x3000", "offset": "0x2400"})
    listed, odd = a_map("2.0.2", ["verified-static"]), {**a_map("2.0.3", "verified-static"), "files": ["x"]}
    channel = a_map("2.0.4", "verified-static")
    for name, m in (("stable-win-x64-2.0.1.json", more), ("stable-win-x64-2.0.2.json", listed), ("stable-win-x64-2.0.3.json", odd),
                    ("stable-win-x64-2.0.4.json", {**channel, "discord": {**channel["discord"], "channel": ["stable"]}}),
                    ("stable-win-x64-2.0.5.json", {**channel, "checks": ["live"], "status": "verified"}),
                    ("stable-win-x64-2.0.9.json", a_map("2.0.9", "verified-static"))):
        (d / name).write_text(json.dumps(m))
    (d / "deep.json").write_text("[" * 100000)
    (d / "status.json").write_text(json.dumps({**channel, "status": "\x1b[2J"}))
    assert mp.main(["sign", "--all", str(d)]) == 1
    out = capsys.readouterr().out
    assert "\x1b" not in out
    assert "krisp-host-check isn't what the patcher does" in out and out.count(": signed") == 1
    signed = [n for n in range(1, 10) if (p := d / f"stable-win-x64-2.0.{n}.json").exists() and json.loads(p.read_text())["signature"]]
    assert signed == [9]
    one = str(d / "stable-win-x64-2.0.1.json")
    assert mp.main(["sign", one]) == 1 and "krisp" in capsys.readouterr().err and json.loads(open(one).read())["signature"] is None
    for more_args in (["--all", str(d)], [one, "--key-store"]):                          # never without looking at the one map
        with pytest.raises(SystemExit):
            mp.main(["sign", "--unchecked", *more_args])
    assert mp.main(["sign", one, "--unchecked"]) == 0 and json.loads(open(one).read())["signature"]


def test_cli_sign_all_asks_once(tmp_path, monkeypatch, capsys):
    import map_pubkey
    monkeypatch.setattr(map_pubkey, "PUBLIC_KEY", PUB)
    asked = []
    monkeypatch.setattr(mapkey.getpass, "getpass", lambda prompt: asked.append(prompt) or ENCODED)
    d = maps_folder(tmp_path)
    assert mp.main(["sign", "--all", str(d)]) == 0
    assert len(asked) == 1


def test_key_check_only_says_whether_it_is_the_right_key(tmp_path, monkeypatch, capsys):
    import map_pubkey
    monkeypatch.setattr(map_pubkey, "PUBLIC_KEY", PUB)
    asked = []
    for typed, code in ((f" {ENCODED} ", 0), (base64.b64encode(bytes(32)).decode(), 1), ("a password", 1), ("", 1)):
        monkeypatch.setattr(mapkey.getpass, "getpass", lambda prompt, typed=typed: asked.append(prompt) or typed)
        assert mp.main(["key-check"]) == code
        out = capsys.readouterr()
        assert out.out.startswith("ALL GOOD: " if code == 0 else "STOP: ") and not out.err
        assert not typed.strip() or typed.strip() not in out.out
    assert all(mapkey.KEY_ITEM in prompt for prompt in asked)
    assert not list(tmp_path.iterdir())              # nothing stored, no note


def test_a_wrong_key_signs_and_stores_nothing(tmp_path, monkeypatch, capsys):
    import map_pubkey
    monkeypatch.setattr(map_pubkey, "PUBLIC_KEY", PUB)
    d = maps_folder(tmp_path)
    before = {p: p.read_bytes() for p in d.iterdir()}
    for typed in ("a password", base64.b64encode(bytes(32)).decode()):
        monkeypatch.setattr(mapkey.getpass, "getpass", lambda prompt, typed=typed: typed)
        for command in (["sign", "--all", str(d)], ["sign", str(d / "stable-win-x64-2.0.1.json")], ["key-setup"]):
            assert mp.main(command) == 1
            out = capsys.readouterr()
            assert "nothing was s" in out.err and typed not in out.err and not out.out
    assert {p: p.read_bytes() for p in d.iterdir()} == before and list(tmp_path.iterdir()) == [d]


def test_a_terminal_that_would_show_the_key_is_refused(monkeypatch, capsys):
    import warnings

    def shows(prompt):
        warnings.warn("Can not control echo on the terminal.", mapkey.getpass.GetPassWarning)
        pytest.fail("read the key where everybody sees it")
    monkeypatch.setattr(mapkey.getpass, "getpass", shows)
    assert mp.main(["key-check"]) == 1 and "can't hide" in capsys.readouterr().out


def test_a_map_with_the_old_keys_signature_is_not_passed_over(tmp_path):
    """After a change of the key: `sign --all` said nothing about it, and publish left it out."""
    d = maps_folder(tmp_path)
    path = next(p for p, m in mp.folder_maps(str(d)) if m["status"] == "verified-static" and not m["signature"])
    mp.sign_with_seed(path, bytes(32), mapkey.public_key(bytes(32)))
    results = dict(mp.sign_all(str(d), SEED, PUB))
    assert "another key" in results[path] and not mp.skipped(results[path])
    assert not mapapply.check_signature(json.loads(open(path).read()), PUB)
