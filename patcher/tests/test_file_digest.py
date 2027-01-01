"""The full file check at startup, including the fallback on older Python versions."""
import hashlib
import io
import os
import sys
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import buildinfo  # noqa: E402


class ShortReads(io.RawIOBase):
    def __init__(self, data):
        self.source = io.BytesIO(data)

    def readable(self):
        return True

    def readinto(self, buf):
        return self.source.readinto(memoryview(buf)[:65537])


def check_files():
    block = bytes(range(256)) * 1024
    for data in (b"", b"small", block, block * 3 + b"end"):
        stream = ShortReads(data)
        with patch("builtins.open", return_value=stream) as opened:
            assert buildinfo.sha256_file("sample") == hashlib.sha256(data).hexdigest()
        opened.assert_called_once_with("sample", "rb")
        assert stream.closed


def test_file_digest():
    check_files()


def test_older_python():
    class Older:
        sha256 = staticmethod(hashlib.sha256)

    with patch.object(buildinfo, "hashlib", Older):
        check_files()
