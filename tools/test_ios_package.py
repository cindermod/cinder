import struct

import pytest

import ios_package as pkg


def macho(*, crypt=0, pad=256, filetype=2, cpu=pkg.CPU_ARM64, dirty=False):
    """A minimal arm64 executable: one segment with one section, then encryption info."""
    size = 72 + 80 + 24
    first = 32 + size + pad
    section = b"__text".ljust(16, b"\0") + b"__TEXT".ljust(16, b"\0") + struct.pack("<QQ8I", 0, 4, first, 0, 0, 0, 0, 0, 0, 0)
    segment = struct.pack("<II16sQQQQ4I", 0x19, 152, b"__TEXT", 0, 0, 0, 0, 5, 5, 1, 0) + section
    info = struct.pack("<6I", 0x2C, 24, first, 4, crypt, 0)
    header = struct.pack("<8I", 0xFEEDFACF, cpu, 0, filetype, 2, size, 0, 0)
    return header + segment + info + (b"\1" if dirty else b"\0") * pad + b"CODE"


def test_adds_one_command_and_keeps_the_code():
    before = macho()
    after = pkg.add_load_command(before)
    assert len(after) == len(before) and after.endswith(b"CODE")
    old, new = pkg.commands(before), pkg.commands(after)
    assert new[:-1] == old
    offset, command, size = new[-1]
    assert command == pkg.LC_LOAD_DYLIB
    assert after[offset + 24:offset + size].split(b"\0")[0] == pkg.LOADER.encode()
    assert after[32:offset] == before[32:offset]


@pytest.mark.parametrize("data, message", [
    (macho(pad=8), "no room"),
    (macho(dirty=True), "no room"),
    (macho(filetype=6), "main executable"),
    (macho(cpu=0x01000007), "arm64"),
    (macho()[:40], "truncated"),
    (b"", "Mach-O"),
])
def test_refuses_unsafe_input(data, message):
    with pytest.raises(pkg.PackageError, match=message):
        pkg.add_load_command(data)


def test_refuses_a_second_time():
    with pytest.raises(pkg.PackageError, match="already"):
        pkg.add_load_command(pkg.add_load_command(macho()))


def test_refuses_an_encrypted_app():
    pkg.require_decrypted(macho())
    with pytest.raises(pkg.PackageError, match="encrypted"):
        pkg.require_decrypted(macho(crypt=1))


def test_never_reuses_discords_bundle_id(tmp_path):
    with pytest.raises(pkg.PackageError, match="own bundle id"):
        pkg.package(tmp_path / "x.ipa", tmp_path, tmp_path / "out", pkg.DISCORD_ID, "Discord")
    assert not (tmp_path / "out").exists()


def test_name_cannot_leave_the_output_folder(tmp_path):
    with pytest.raises(pkg.PackageError, match="letters"):
        pkg.package(tmp_path / "x.ipa", tmp_path, tmp_path / "out", "dev.example.Test", "../Discord")


def test_tells_which_phoenix_parts_have_no_place():
    names = [name for part in pkg.PHOENIX_NEEDS.values() for name in part]
    assert pkg.phoenix_missing(macho() + b"".join(names)) == []
    assert pkg.phoenix_missing(macho() + b"".join(n for n in names if b"settings.row" not in n)) == ["the settings entry"]
    assert pkg.phoenix_missing(macho()) == list(pkg.PHOENIX_NEEDS)
