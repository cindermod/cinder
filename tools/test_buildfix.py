"""tools/buildfix.py: a fix made from a scan and a real ELF, checked, signed and published, and then
taken by patcher/fixes.py as Cinder takes it."""
import base64, json, os, sys

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "patcher", "tests"))
import buildfix  # noqa: E402
import ed25519  # noqa: E402
import fixes  # noqa: E402
import map_pubkey  # noqa: E402
from test_build_id import BID, elf, note  # noqa: E402

SEED = b"\7" * 32
SCAN = {"version": "x", "symbols": {"menu_item": {"rva": 0x10, "head": "00"}}, "fields": {"row_id": 8}}
NAME = f"linux-x64-{BID.hex()}.json"


@pytest.fixture
def binary(tmp_path, monkeypatch):
    raw = bytearray(elf(note(3, b"GNU\0", BID)))
    raw[64 + 32:64 + 48] = (0x100).to_bytes(8, "little") * 2        # the PT_LOAD maps the first 0x100 bytes
    path = tmp_path / "discord-phoenix"
    path.write_bytes(bytes(raw))
    monkeypatch.setattr(buildfix, "scan", lambda *a: SCAN)
    monkeypatch.setattr(buildfix.cinder_symbols, "is_declared", lambda n: n in ("menu_item", "menu_next"))
    monkeypatch.setattr(map_pubkey, "PUBLIC_KEY", base64.b64encode(ed25519.public_key(SEED)).decode())
    monkeypatch.setenv("CINDER_MAP_SIGNING_KEY", base64.b64encode(SEED).decode())
    monkeypatch.chdir(tmp_path)
    return str(path)


def read(path=os.path.join("fixes", NAME)):
    with open(path) as f:
        return json.load(f)


def test_add_check_sign_publish(binary, capsys):
    f = os.path.join("fixes", NAME)
    assert buildfix.main(["add", binary, "menu_item", "--use", "0x40", "--why", "took the caller"]) == 0
    head = open(binary, "rb").read()[0x40:0x50].hex()
    assert read()["fixes"] == [{"symbol": "menu_item", "scan": "0x10", "use": {"rva": "0x40", "head": head}, "why": "took the caller"}]
    buildfix.main(["add", binary, "menu_next", "--use", "0x50", "--why", "missed"])
    buildfix.main(["add", binary, "row_id", "--field", "--use", "16", "--why", "the struct grew", "--before", "0.55.0"])
    assert read()["serial"] == 1 and [x["scan"] for x in read()["fixes"]] == ["0x10", None, 8]
    with pytest.raises(SystemExit):                                 # unsigned files are not published
        buildfix.main(["publish", f, "--out", "tree"])
    buildfix.main(["sign", f])
    buildfix.main(["publish", f, "--out", "tree"])
    fixes.check(read(os.path.join("tree", NAME)), "linux", "x64", BID.hex())
    with pytest.raises(SystemExit):                                 # nor the same serial again
        buildfix.main(["publish", f, "--out", "tree"])
    capsys.readouterr()
    assert buildfix.main(["check", f, binary]) == 0
    assert capsys.readouterr().out.splitlines() == ["menu_item: applies", "menu_next: applies", "row_id: applies"]
    # a change after signing takes the next serial and needs a new signature
    buildfix.main(["add", binary, "menu_item", "--off", "--why", "crashes"])
    assert read()["serial"] == 2 and read()["signature"] is None and len(read()["fixes"]) == 3


def test_check_says_when_a_fix_is_done_or_wrong(binary, capsys, monkeypatch):
    f = os.path.join("fixes", NAME)
    buildfix.main(["add", binary, "menu_item", "--use", "0x40", "--why", "x", "--replaces", "0x10", "--replaces", "none"])
    capsys.readouterr()
    monkeypatch.setattr(buildfix, "scan", lambda *a: {**SCAN, "symbols": {"menu_item": {"rva": 0x40, "head": "00"}}})
    assert buildfix.main(["check", f, binary]) == 0
    assert set(capsys.readouterr().out.splitlines()) == {"menu_item: not needed: this scanner finds the same"}
    d = read()
    d["fixes"][0]["use"]["head"] = "ff" * 16
    buildfix.write(f, d)
    assert buildfix.main(["check", f, binary]) == 1 and "WRONG" in capsys.readouterr().out


@pytest.mark.parametrize("args", [["menu_itme", "--off"], ["menu_item", "--use", "0x999999"], ["menu_item", "--use", "0x10"],
                                  ["menu_next", "--off"]])
def test_add_refuses_what_cannot_be_a_fix(binary, args):
    with pytest.raises(SystemExit):
        buildfix.main(["add", binary, *args, "--why", "x"])
    assert not os.path.exists("fixes")


def test_only_cinders_key_signs(binary, monkeypatch):
    buildfix.main(["add", binary, "menu_item", "--off", "--why", "x"])
    monkeypatch.setenv("CINDER_MAP_SIGNING_KEY", base64.b64encode(b"\1" * 32).decode())
    with pytest.raises(SystemExit):
        buildfix.main(["sign", os.path.join("fixes", NAME)])
    assert read()["signature"] is None
