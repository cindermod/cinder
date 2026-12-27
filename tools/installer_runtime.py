"""Read the QuickJS mark of the DLL packed by installer/build.py, without running the installer."""
import hashlib
import os
import re
import struct
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "patcher"))
from buildinfo import RUNTIME_DLL  # noqa: E402

QJS_MARK = re.compile(rb"CINDER-QUICKJS-COMMIT:([0-9a-f]{40}(?:-dirty)?|unknown)")


def has_probes(data):
    """Whether a runtime was built with the research probes (runtime\\build.cmd probes): only then it names their file."""
    return b"probes.txt" in data or "probes.txt".encode("utf-16-le") in data


def packed_dll(raw, hashes=None):
    """Walk CNDRPAK1 in memory. Ignore marks in the launcher or other dependencies."""
    if raw[:8] != b"CNDRPAK1":
        raise ValueError("invalid installer archive")
    pos = 8
    dll = None
    while True:
        length, = struct.unpack_from("<I", raw, pos)
        pos += 4
        if not length:
            break
        if length > 1024:
            raise ValueError("invalid installer path")
        name = raw[pos:pos + length]
        pos += length
        size, = struct.unpack_from("<Q", raw, pos)
        pos += 8
        if size > len(raw) - pos:
            raise ValueError("truncated installer file")
        if hashes is not None:
            path = name.decode("utf-8")
            if path in hashes:
                raise ValueError("duplicate installer entry")
            hashes[path] = hashlib.sha256(memoryview(raw)[pos:pos + size]).hexdigest()
        if name.lower() == RUNTIME_DLL.encode():
            if dll is not None:
                raise ValueError(f"duplicate {RUNTIME_DLL}")
            dll = raw[pos:pos + size]
        pos += size
    if not dll or pos != len(raw):
        raise ValueError("missing runtime or unexpected installer data")
    return dll


def runtime_stamp(raw, payload):
    """RCDATA 3 links the actual packed DLL's mark to the compressed bytes in RCDATA 1."""
    match = QJS_MARK.search(packed_dll(raw))
    return hashlib.sha256(payload).digest() + (match.group() if match else b"")


def _unpack_windows(payload, size):
    # Same Windows buffer-mode LZMS API as installer.cpp's inflate().
    import ctypes
    cab = ctypes.WinDLL("cabinet")
    handle = ctypes.c_void_p()
    if not cab.CreateDecompressor(5, None, ctypes.byref(handle)):
        raise OSError("CreateDecompressor failed")
    try:
        out = ctypes.create_string_buffer(size)
        got = ctypes.c_size_t()
        if not cab.Decompress(handle, payload, ctypes.c_size_t(len(payload)), out,
                              ctypes.c_size_t(size), ctypes.byref(got)) or got.value != size:
            raise OSError("could not decompress the installer")
        return out.raw
    finally:
        cab.CloseDecompressor(handle)


def runtime_evidence(payload, stamp, hashes=None):
    """Windows checks the DLL directly. Other hosts require the matching build-time stamp."""
    if len(payload) <= 16 or payload[:8] != b"CNDRLZMS":
        raise ValueError("missing installer payload")
    size, = struct.unpack_from("<Q", payload, 8)
    if not 12 <= size <= 512 * 1024 * 1024:
        raise ValueError("invalid installer payload size")
    if stamp and stamp[:32] != hashlib.sha256(payload).digest():
        raise ValueError("runtime stamp belongs to another payload")
    if os.name == "nt":
        raw = _unpack_windows(payload[16:], size)
        if stamp and runtime_stamp(raw, payload) != stamp:
            raise ValueError("runtime stamp differs from the packed DLL")
        return packed_dll(raw, hashes)
    if hashes is not None:
        raise ValueError("verify the packed application files on Windows")
    if not stamp:
        raise ValueError("rebuild with an installer stamp or check the installer on Windows")
    if stamp[32:] and not QJS_MARK.fullmatch(stamp[32:]):
        raise ValueError("malformed installer runtime stamp")
    return stamp[32:]
