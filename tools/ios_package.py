"""Build an unsigned "Discord Test" app with Cinder inside, from an IPA you already have (macOS).

It edits a copy: a new bundle id and name, no extensions, the two Cinder frameworks, and one load
command in the main binary so iOS loads CinderLoader. The IPA is never changed. An encrypted
App Store binary is refused: this tool does not decrypt anything. Signing is a separate step.
"""
import argparse
import plistlib
import re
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
PHOENIX = "Frameworks/PhoenixFatClient.framework/PhoenixFatClient"
PHOENIX_NEEDS = {
    "the settings entry": (b"_TtC14LibdiscordHost9ScrollBox\0", b"settings.row.account"),
    "changing messages": (b"\0dataTaskWithRequest:completionHandler:\0",),
    "showing the changed text at once": (b"_TtC14LibdiscordHost8InputBox\0", b"\0chatInput\0", b"8Handlers\0", b"\0hardwareEnterPressed\0"),
}
# What Loader.m leaves out for now (notReady there).
NOT_READY = ("gateway.inject", "gateway.rewrite")
# Only in a loader that was built with CINDER_RECORDER=1 (Loader/Recorder.m).
RECORDER = b"CINDER_RECORD_NAME"
# (version, build) the loader was checked with. host.js is bytecode for this engine and jsi.h its interface.
TESTED = {("359.0", "127764")}
# Parts of the original that can't be signed with another account, or that only its signature needs.
LEFTOVERS = ("PlugIns", "Extensions", "AppClips", "Watch", "SC_Info", "_CodeSignature", "embedded.mobileprovision")
MH_MAGIC_64, CPU_ARM64, MH_EXECUTE = 0xFEEDFACF, 0x0100000C, 2
LC_SEGMENT_64, LC_LOAD_DYLIB, LC_ENCRYPTION_INFO_64 = 0x19, 0xC, 0x2C
FIXED_SIZE = {LC_SEGMENT_64: 72, LC_LOAD_DYLIB: 24, LC_ENCRYPTION_INFO_64: 20}
MACHO_MAGICS = {bytes.fromhex(x) for x in ("cffaedfe", "cefaedfe", "feedfacf", "feedface", "cafebabe", "cafebabf")}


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
        if size < FIXED_SIZE.get(command, 8) or size % 8 or offset + size > end:
            raise PackageError("malformed load commands")
        if command == LC_SEGMENT_64 and size < 72 + 80 * struct.unpack_from("<I", data, offset + 64)[0]:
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


def check_binaries(app):
    """Every program and library that stays in the app has to be readable, whatever it is called."""
    for path in sorted(app.rglob("*")):
        if not path.is_file():
            continue
        with path.open("rb") as stream:
            if stream.read(4) not in MACHO_MAGICS:
                continue
            stream.seek(0)
            data = stream.read()
        try:
            require_decrypted(data)
        except PackageError as exc:
            raise PackageError(f"{path.relative_to(app).as_posix()}: {exc}") from None


def phoenix_missing(data):
    """The parts of Cinder that this Phoenix binary has no place for."""
    return [part for part, names in PHOENIX_NEEDS.items() if not all(name in data for name in names)]


def remove(path):
    shutil.rmtree(path) if path.is_dir() else path.unlink(missing_ok=True)


def trials(values):
    """--try feature=Plugin, as Loader.m reads it from the app: {feature: [plugins]}."""
    tried = {}
    for value in values or ():
        feature, _, plugin = value.partition("=")
        if feature not in NOT_READY or not re.fullmatch(r"[A-Za-z0-9]+", plugin):
            raise PackageError("--try wants " + " or ".join(f"{f}=PluginName" for f in NOT_READY))
        tried.setdefault(feature, [])
        if plugin not in tried[feature]:
            tried[feature].append(plugin)
    return tried


def convert(out, frameworks, bundle_id, name, tried=None, recorder=False):
    """Turn the unpacked original in `out` into the test app. Returns its folder."""
    # An IPA has no links. One could make the steps below write outside `out`.
    if any(path.is_symlink() for path in out.rglob("*")):
        raise PackageError("the IPA contains symbolic links")
    apps = [path for path in (out / "Payload").glob("*.app") if path.is_dir()]
    if len(apps) != 1:
        raise PackageError("expected one app in the IPA")
    app = apps[0]
    try:
        info = plistlib.loads((app / "Info.plist").read_bytes())
    except (OSError, ValueError, plistlib.InvalidFileException):
        info = None
    if not isinstance(info, dict) or info.get("CFBundleIdentifier") != DISCORD_ID:
        raise PackageError("use the original Discord IPA")
    executable = info.get("CFBundleExecutable")
    if not isinstance(executable, str) or Path(executable).name != executable or not (app / executable).is_file():
        raise PackageError("the app's main executable is missing")
    version = (info.get("CFBundleShortVersionString"), info.get("CFBundleVersion"))
    if version not in TESTED:
        tested = ", ".join(f"{v} ({b})" for v, b in sorted(TESTED))
        print(f"WARNING: Discord {version[0]} ({version[1]}) was not tested with Cinder, only {tested}. It may crash "
              "at the start, or leave messages and settings alone. See the README before you install it.", file=sys.stderr)
    for leftover in LEFTOVERS:
        remove(app / leftover)
    for nested in list(app.rglob("SC_Info")):
        remove(nested)
    check_binaries(app)
    if (app / PHOENIX).is_file():
        for part in phoenix_missing((app / PHOENIX).read_bytes()):
            print(f"WARNING: Discord's Phoenix client has changed: {part} won't work there.", file=sys.stderr)
    binary = app / executable
    binary.write_bytes(add_load_command(binary.read_bytes()))
    binary.chmod(0o755)
    info.update(CFBundleIdentifier=bundle_id, CFBundleName=name, CFBundleDisplayName=name)
    info.pop("CFBundleURLTypes", None)  # discord:// links stay with the real app
    info.pop("CinderTry", None)
    if tried:
        info["CinderTry"] = tried
        print("TEST BUILD: tries " + ", ".join(f"{f} with {' and '.join(p)}" for f, p in tried.items())
              + ". Don't give it to anybody else.", file=sys.stderr)
    if recorder:
        print("TEST BUILD: has the recorder of request kinds. Don't give it to anybody else.", file=sys.stderr)
    (app / "Info.plist").write_bytes(plistlib.dumps(info, fmt=plistlib.FMT_BINARY))
    for framework in FRAMEWORKS:
        shutil.copytree(frameworks / framework, app / "Frameworks" / framework, symlinks=True)
    return app.rename(app.with_name(name.replace(" ", "") + ".app"))


def package(ipa, frameworks, out, bundle_id, name, tried=None, recorder=False):
    if not name.replace(" ", "").isalnum():
        raise PackageError("use letters, digits and spaces in the app name")
    if out.exists():
        raise PackageError(f"{out} already exists; use a new folder")
    if not re.fullmatch(r"[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+", bundle_id):
        raise PackageError("a bundle id looks like com.example.DiscordTest")
    if bundle_id.lower() == DISCORD_ID:  # iOS ignores case
        raise PackageError("use your own bundle id, so the App Store Discord stays as it is")
    missing = [f for f in FRAMEWORKS if not (frameworks / f).is_dir()]
    if missing:
        raise PackageError("missing " + ", ".join(missing))
    has = any(RECORDER in path.read_bytes() for f in FRAMEWORKS for path in (frameworks / f).rglob("*") if path.is_file())
    if has != recorder:
        raise PackageError("these frameworks have the recorder of test builds in them; build them without CINDER_RECORDER, or say --recorder"
                           if has else "--recorder wants frameworks that were built with CINDER_RECORDER=1")
    out.mkdir(parents=True)
    try:
        subprocess.run(["ditto", "-x", "-k", str(ipa), str(out)], check=True)
        return convert(out, frameworks, bundle_id, name, tried, recorder)
    except BaseException:
        shutil.rmtree(out, ignore_errors=True)  # nothing half done to install by mistake
        raise


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("ipa", type=Path)
    parser.add_argument("frameworks", type=Path, help="folder with " + " and ".join(FRAMEWORKS))
    parser.add_argument("out", type=Path, help="a new folder")
    parser.add_argument("--bundle-id", default="dev.inimi.DiscordTest")
    parser.add_argument("--name", default="Discord Test")
    parser.add_argument("--try", dest="tried", action="append", metavar="FEATURE=PLUGIN",
                        help="only for our own test builds: switch on a feature that isn't ready, for one plugin (docs/gateway-trial.md)")
    parser.add_argument("--recorder", action="store_true", help="only for our own test builds: the frameworks have Loader/Recorder.m in them")
    args = parser.parse_args()
    try:
        print(package(args.ipa, args.frameworks, args.out, args.bundle_id, args.name, trials(args.tried), args.recorder))
    except (PackageError, OSError, subprocess.CalledProcessError, plistlib.InvalidFileException) as exc:
        parser.error(str(exc))
