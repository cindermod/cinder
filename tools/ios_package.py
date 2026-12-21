"""Build an unsigned "Discord Test" app with Cinder inside, from an IPA you already have (macOS).

It edits a copy: a new bundle id and name, no extensions, the two Cinder frameworks, and one load
command in the main binary so iOS loads CinderLoader. The IPA is never changed. An encrypted
App Store binary is refused: this tool does not decrypt anything. Signing is a separate step.
"""
import argparse
import plistlib
import shutil
import struct
import subprocess
import sys
from pathlib import Path

DISCORD_ID = "com.hammerandchisel.discord"
LOADER = "@rpath/CinderLoader.framework/CinderLoader"
FRAMEWORKS = ("CinderRuntime.framework", "CinderLoader.framework")
# What Loader/Phoenix.m needs in Discord's Phoenix client: its scroll view class, the name of a settings
# row, and the URLSession call its requests go through.
PHOENIX = "PhoenixFatClient.framework"
PHOENIX_NEEDS = {
    "the settings entry": (b"_TtC14LibdiscordHost9ScrollBox\0", b"settings.row.account"),
    "plugins on messages": (b"\0dataTaskWithRequest:completionHandler:\0",),
}
MH_MAGIC_64, CPU_ARM64, MH_EXECUTE = 0xFEEDFACF, 0x0100000C, 2
LC_SEGMENT_64, LC_LOAD_DYLIB, LC_ENCRYPTION_INFO_64 = 0x19, 0xC, 0x2C


class PackageError(Exception):
    pass


def commands(data):
    """(offset, command, size) of each load command, bounds checked."""
    if len(data) < 32:
        raise PackageError("not a Mach-O file")
    magic, cpu, _, _, count, total, _, _ = struct.unpack_from("<8I", data)
    if magic != MH_MAGIC_64 or cpu != CPU_ARM64:
        raise PackageError("expected a thin arm64 Mach-O")
    offset, end, out = 32, 32 + total, []
    if end > len(data):
        raise PackageError("truncated load commands")
    for _ in range(count):
        if offset + 8 > end:
            raise PackageError("malformed load commands")
        command, size = struct.unpack_from("<II", data, offset)
        if size < 8 or size % 8 or offset + size > end:
            raise PackageError("malformed load commands")
        out.append((offset, command, size))
        offset += size
    if offset != end:
        raise PackageError("malformed load commands")
    return out


def require_decrypted(data):
    for offset, command, _ in commands(data):
        if command == LC_ENCRYPTION_INFO_64 and struct.unpack_from("<I", data, offset + 16)[0]:
            raise PackageError("the app is still encrypted by the App Store; use an IPA you can already run unsigned")


def add_load_command(data, name=LOADER):
    """The executable with one LC_LOAD_DYLIB more, written into the header's zero padding."""
    found = commands(data)
    if struct.unpack_from("<I", data, 12)[0] != MH_EXECUTE:
        raise PackageError("expected the app's main executable")
    first = len(data)
    for offset, command, size in found:
        if command == LC_LOAD_DYLIB:
            start = offset + struct.unpack_from("<I", data, offset + 8)[0]
            if data[start:offset + size].split(b"\0")[0] == name.encode():
                raise PackageError("Cinder is already in this app")
        if command == LC_SEGMENT_64:
            for section in range(struct.unpack_from("<I", data, offset + 64)[0]):
                at = struct.unpack_from("<I", data, offset + 72 + section * 80 + 48)[0]
                if at:
                    first = min(first, at)
    text = name.encode() + b"\0"
    size = (24 + len(text) + 7) & ~7
    entry = struct.pack("<6I", LC_LOAD_DYLIB, size, 24, 2, 0x10000, 0x10000) + text.ljust(size - 24, b"\0")
    count, total = struct.unpack_from("<II", data, 16)
    end = 32 + total
    if end + size > first or any(data[end:end + size]):
        raise PackageError("no room for another load command")
    out = bytearray(data)
    out[end:end + size] = entry
    struct.pack_into("<II", out, 16, count + 1, total + size)
    return bytes(out)


def phoenix_missing(data):
    """The parts of Cinder that this Phoenix binary has no place for."""
    return [part for part, names in PHOENIX_NEEDS.items() if not all(name in data for name in names)]


def package(ipa, frameworks, out, bundle_id, name):
    if not name.replace(" ", "").isalnum():
        raise PackageError("use letters, digits and spaces in the app name")
    if out.exists():
        raise PackageError(f"{out} already exists; use a new folder")
    if bundle_id == DISCORD_ID:
        raise PackageError("use your own bundle id, so the App Store Discord stays as it is")
    missing = [f for f in FRAMEWORKS if not (frameworks / f).is_dir()]
    if missing:
        raise PackageError("missing " + ", ".join(missing))
    out.mkdir(parents=True)
    subprocess.run(["ditto", "-x", "-k", str(ipa), str(out)], check=True)
    apps = list((out / "Payload").glob("*.app"))
    if len(apps) != 1:
        raise PackageError("expected one app in the IPA")
    app = apps[0]
    info = plistlib.loads((app / "Info.plist").read_bytes())
    if info.get("CFBundleIdentifier") != DISCORD_ID:
        raise PackageError("use the original Discord IPA")
    executable = info["CFBundleExecutable"]
    if Path(executable).name != executable:
        raise PackageError("unexpected executable name")
    binary = app / executable
    data = binary.read_bytes()
    require_decrypted(data)
    for framework in (app / "Frameworks").glob("*.framework"):
        inner = framework / framework.stem
        if inner.is_file():
            content = inner.read_bytes()
            require_decrypted(content)
            for part in phoenix_missing(content) if framework.name == PHOENIX else ():
                print(f"warning: Phoenix in this Discord has changed, {part} won't work there", file=sys.stderr)
    binary.write_bytes(add_load_command(data))
    binary.chmod(0o755)
    info.update(CFBundleIdentifier=bundle_id, CFBundleName=name, CFBundleDisplayName=name)
    info.pop("CFBundleURLTypes", None)  # discord:// links stay with the real app
    (app / "Info.plist").write_bytes(plistlib.dumps(info, fmt=plistlib.FMT_BINARY))
    for leftover in ("PlugIns", "Watch", "SC_Info", "_CodeSignature", "embedded.mobileprovision"):
        path = app / leftover
        shutil.rmtree(path) if path.is_dir() else path.unlink(missing_ok=True)
    for framework in FRAMEWORKS:
        shutil.copytree(frameworks / framework, app / "Frameworks" / framework, symlinks=True)
    return app.rename(app.with_name(name.replace(" ", "") + ".app"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("ipa", type=Path)
    parser.add_argument("frameworks", type=Path, help="folder with " + " and ".join(FRAMEWORKS))
    parser.add_argument("out", type=Path, help="a new folder")
    parser.add_argument("--bundle-id", default="dev.inimi.DiscordTest")
    parser.add_argument("--name", default="Discord Test")
    args = parser.parse_args()
    try:
        print(package(args.ipa, args.frameworks, args.out, args.bundle_id, args.name))
    except (PackageError, OSError, subprocess.CalledProcessError, plistlib.InvalidFileException) as exc:
        parser.error(str(exc))
