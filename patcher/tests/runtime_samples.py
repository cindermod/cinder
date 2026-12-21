"""Inert headers for tests. These contain no executable code."""
import struct


def headers():
    pe = bytearray(256)
    pe[:2] = b"MZ"
    struct.pack_into("<I", pe, 60, 128)
    struct.pack_into("<4sH16xHH", pe, 128, b"PE\0\0", 0x8664, 0x2000, 0x20b)
    yield "win", "x64", "vpcore.dll", bytes(pe)
    elf = bytearray(64)
    struct.pack_into("<6s10xHH", elf, 0, b"\x7fELF\x02\x01", 3, 62)
    yield "linux", "x64", "libcinder.so", bytes(elf)
    struct.pack_into("<H", elf, 18, 183)
    yield "android", "arm64", "libcinder.so", bytes(elf) + b".note.android.ident\0"
    for platform, target, name in (("ios", 2, "CinderRuntime"), ("osx", 1, "libcinder.dylib")):
        macho = struct.pack("<14I", 0xfeedfacf, 0x100000c, 0, 6, 1, 24, 0, 0, 0x32, 24, target, 0, 0, 0)
        yield platform, "arm64", name, macho


def sample(platform):
    import mapruntime
    return next(mapruntime.package(os, cpu, data) for os, cpu, _, data in headers() if os == platform)
