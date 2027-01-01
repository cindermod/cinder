"""The name of Cinder's runtime (buildinfo.RUNTIME_DLL) in the loader of a patched Discord.exe, and maps from before it."""
import os
import struct
import sys

import pytest

pytest.importorskip("pefile")
pytest.importorskip("numpy")
pytest.importorskip("capstone")
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [os.path.dirname(HERE), HERE]
import buildinfo  # noqa: E402
import map_pubkey  # noqa: E402
import mapapply  # noqa: E402
import phxpatch  # noqa: E402
import update  # noqa: E402
import winarm64_patch  # noqa: E402
from test_mapapply import BUILD, EXPECT, PUB, edits, make_map  # noqa: E402
from test_winarm64_patch import image, make_pe  # noqa: E402

NEW, OLD = buildinfo.RUNTIME_DLL, buildinfo.OLD_RUNTIME_DLL


def x64_exe():
    """test_winarm64_patch's made-up program, with the start of an x64 one."""
    pe = bytearray(make_pe())
    call = lambda at, to: struct.pack("<i", to - at)                                             # noqa: E731
    start = b"\x48\x83\xec\x28\xe8" + call(0x1009, 0x1020) + b"\x48\x83\xc4\x28\xe9" + call(0x1012, 0x1030)
    pe[0x1000:0x1000 + len(start)] = start
    return bytes(pe)


@pytest.mark.parametrize("name", [NEW, OLD])
def test_the_x64_loader_holds_the_name(name):
    record = []
    phxpatch.add_entry_loader(x64_exe(), name, record=record)
    section = record[-1]
    body = bytes.fromhex(section["body"])
    text = name.encode("utf-16-le") + b"\0\0"
    at = 11 + struct.unpack_from("<i", body, 7)[0]                  # lea rcx, [rip + name]
    assert body[4:7] == b"\x48\x8d\x0d" and body[at:] == text and len(body) == 48 + len(text)
    assert section["raw_size"] == 512 and len(body) <= 512         # any name this long fits the one page the section gets


def test_the_arm64_loader_holds_the_name():
    section = winarm64_patch.edits(image())[-1]
    body = bytes.fromhex(section["body"])
    assert NEW.encode("utf-16-le") + b"\0\0" in body and section["raw_size"] == 512


@pytest.mark.parametrize("name,used", [(NEW, True), (OLD, False)])
def test_a_map_whose_loader_wants_the_old_name_is_not_used(tmp_path, monkeypatch, capsys, name, used):
    """Discord.exe would look for a file that isn't there, and start without Cinder."""
    changed = edits()
    changed[-1].update(body=(b"\xc3" + name.encode("utf-16-le") + b"\0\0").hex().upper(), raw_size=0x40)
    m, _ = make_map(edits=changed)
    maps = tmp_path / "maps"
    maps.mkdir()
    (maps / mapapply.map_name(EXPECT)).write_bytes(mapapply.canonical_json(m))
    monkeypatch.setattr(map_pubkey, "PUBLIC_KEY", PUB)
    monkeypatch.setattr(update, "map_dirs", lambda out: [str(maps)])
    monkeypatch.setenv("CINDER_MAP_URL", "off")
    (tmp_path / "Discord").mkdir()
    (tmp_path / "Discord" / ".cinder-phoenix").write_text(f"{BUILD}\nstable\n")
    found, _ = update.try_map(str(tmp_path / "Discord"), str(tmp_path), f"phoenix-{BUILD}", None)
    assert (found is not None) == used
    assert (f"runtime was called {OLD}" in capsys.readouterr().out) == (not used)
