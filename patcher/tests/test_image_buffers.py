"""An immutable snapshot can serve both readers without retaining a second copy."""
import io
import os
import struct
import sys
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import macho  # noqa: E402
import phxpatch as p  # noqa: E402


def test_readers_share_an_immutable_snapshot():
    raw = b"prefix" + bytes(range(256)) + b"before-before"
    header = SimpleNamespace(ImageBase=0, SizeOfImage=len(raw))
    sections = [SimpleNamespace(Name=b".text", VirtualAddress=6, PointerToRawData=6, Misc_VirtualSize=0, SizeOfRawData=256),
                SimpleNamespace(Name=b".rdata", VirtualAddress=262, PointerToRawData=262, Misc_VirtualSize=0, SizeOfRawData=13)]
    reader = SimpleNamespace(OPTIONAL_HEADER=header, sections=sections)
    with patch("builtins.open", return_value=io.BytesIO(raw)), patch.object(p.pefile, "PE", return_value=reader) as parse:
        image = p.Image("sample")
    assert parse.call_args.kwargs["data"] == raw
    assert isinstance(parse.call_args.kwargs["data"], bytes)
    snapshot = p._text_bytes(image)
    assert snapshot == raw[6:262] and image.text.base is snapshot and not image.text.flags.writeable
    assert image.strings("before") == [262, 269]
    image.data[6] = 123
    assert image.text[0] == snapshot[0] == 0
    assert parse.call_args.kwargs["data"] == raw
    image.write(262, b"change")
    assert image.strings("before") == [269]
    assert image.strings("change") == [262]


def test_macos_text_keeps_full_words_and_survives_edits():
    raw = bytearray(256)
    struct.pack_into("<8I", raw, 0, 0xFEEDFACF, macho.CPU_TYPE_ARM64, 0, 2, 1, 152, 0, 0)
    struct.pack_into("<II16s4Q4I", raw, 32, macho.LC_SEGMENT_64, 152, b"__TEXT", 0, 256, 0, 256, 5, 5, 1, 0)
    struct.pack_into("<16s16sQQI", raw, 104, b"__text", b"__TEXT", 192, 11, 192)
    raw[192:203] = bytes(range(11))
    with patch("builtins.open", return_value=io.BytesIO(raw)):
        image = macho.MachOImage("sample")
    image.data[192] = 123
    assert image.text.tobytes() == bytes(range(8))
    assert not image.text.flags.writeable
