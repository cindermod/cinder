"""Target-specific runtime records for signed patch maps.

The payload is inside the map signature. This module validates data only. It never
loads a shared library, chooses a download URL or writes to an installation.
"""
import base64
import hashlib
import struct

NAMES = {"win": "vpcore.dll", "linux": "libcinder.so", "android": "libcinder.so",
         "osx": "libcinder.dylib", "ios": "CinderRuntime"}
MAX_RUNTIME = 12 * 1024 * 1024  # base64 plus JSON must still fit the 16 MiB map limit


def runtime_name(platform, arch):
    if not isinstance(platform, str) or platform not in NAMES or arch not in ("x64", "arm64"):
        raise ValueError("unsupported runtime target")
    return NAMES[platform]


def _matches(data, platform, arch):
    """Check OS and CPU from the library itself. In particular arm64 macOS and
    arm64 Simulator libraries cannot stand in for an iPhone build."""
    arm = arch == "arm64"
    if platform == "win":
        offset = struct.unpack_from("<I", data, 60)[0]
        if offset < 64 or data[:2] != b"MZ" or data[offset:offset + 4] != b"PE\0\0":
            return False
        machine, flags, magic = struct.unpack_from("<H16xHH", data, offset + 4)
        return machine == (0xaa64 if arm else 0x8664) and flags & 0x2000 and magic == 0x20b
    if platform in ("linux", "android"):
        if data[:6] != b"\x7fELF\x02\x01" or len(data) < 64:
            return False
        kind, machine = struct.unpack_from("<HH", data, 16)
        # Android NDK shared objects carry .note.android.ident. Do not select
        # Linux by CPU alone when both targets use the same ELF machine ID.
        android = b".note.android.ident\0" in data
        return kind == 3 and machine == (183 if arm else 62) and android == (platform == "android")
    magic, cpu, _, kind, count, size = struct.unpack_from("<6I", data)
    if magic != 0xfeedfacf or cpu != (0x100000c if arm else 0x1000007) or kind != 6:
        return False
    offset = 32
    end = offset + size
    if end > len(data) or count > size // 8:
        return False
    found = False
    for _ in range(count):
        command, length = struct.unpack_from("<II", data, offset)
        if length < 8 or offset + length > end:
            return False
        if command == 0x32:  # LC_BUILD_VERSION
            if length < 24 or found or struct.unpack_from("<I", data, offset + 8)[0] != (2 if platform == "ios" else 1):
                return False
            found = True
        offset += length
    return found and offset == end


def package(platform, arch, data):
    name = runtime_name(platform, arch)
    try:
        valid = 0 < len(data) <= MAX_RUNTIME and _matches(data, platform, arch)
    except struct.error:
        valid = False
    if not valid:
        raise ValueError(f"invalid or mismatched runtime for {platform}/{arch}")
    return {"platform": platform, "arch": arch, "name": name, "size": len(data),
            "sha256": hashlib.sha256(data).hexdigest(), "base64": base64.b64encode(data).decode("ascii")}


def unpack(m):
    """Validate the entire record against the map target. Check the map signature
    separately before treating any bytes as trusted."""
    record, target = m.get("runtime"), m.get("discord")
    if not isinstance(record, dict) or not isinstance(target, dict):
        raise ValueError("missing bundled runtime")
    text = record.get("base64")
    if not isinstance(text, str) or len(text) > MAX_RUNTIME * 4 // 3:
        raise ValueError("invalid runtime payload")
    try:
        data = base64.b64decode(text, validate=True)
    except ValueError as exc:
        raise ValueError("invalid runtime encoding") from exc
    if type(record.get("size")) is not int or record != package(target.get("platform"), target.get("arch"), data):
        raise ValueError("runtime target, size or digest mismatch")
    return data


# Only an artifact gap on these targets may become an explicit status.
# Existing release targets must fail if staging was accidentally skipped.
OPTIONAL = frozenset({("win", "arm64"), ("osx", "x64"), ("linux", "arm64"),
                      ("android", "arm64"), ("ios", "arm64")})


def unavailable(platform, arch):
    runtime_name(platform, arch)
    if (platform, arch) not in OPTIONAL:
        raise ValueError(f"missing Cinder runtime for {platform}/{arch}")
    return {"platform": platform, "arch": arch, "status": "unavailable"}


def validate(m, *, allow_legacy=False):
    """Return index metadata without library bytes. Only old maps omit the key."""
    if allow_legacy and "runtime" not in m:
        return None
    record, target = m.get("runtime"), m.get("discord")
    if isinstance(record, dict) and record.get("status") == "unavailable" and isinstance(target, dict):
        if record != unavailable(target.get("platform"), target.get("arch")):
            raise ValueError("invalid unavailable runtime record")
        return record.copy()
    unpack(m)
    return {k: record[k] for k in ("platform", "arch", "name", "size", "sha256")}
