import os
from pathlib import Path
import plistlib
import struct
import subprocess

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


def raw(*load_commands, body=b""):
    """An arm64 executable made of the given load commands."""
    joined = b"".join(load_commands)
    return struct.pack("<8I", 0xFEEDFACF, pkg.CPU_ARM64, 0, 2, len(load_commands), len(joined), 0, 0) + joined + body


@pytest.mark.parametrize("command", [
    struct.pack("<II", pkg.LC_ENCRYPTION_INFO_64, 8),
    struct.pack("<II", pkg.LC_SEGMENT_64, 8),
    struct.pack("<II", pkg.LC_LOAD_DYLIB, 8),
    struct.pack("<II16sQQQQ4I", pkg.LC_SEGMENT_64, 72, b"__TEXT", 0, 0, 0, 0, 5, 5, 100000, 0),
    struct.pack("<II", 1, 12) + b"\0" * 4,
])
@pytest.mark.parametrize("body", [b"", b"\0" * 512])
def test_refuses_damaged_load_commands(command, body):
    for step in (pkg.require_decrypted, pkg.add_load_command):
        with pytest.raises(pkg.PackageError, match="malformed"):
            step(raw(command, body=body))


INFO = {"CFBundleIdentifier": pkg.DISCORD_ID, "CFBundleExecutable": "Discord", "CFBundleName": "Discord",
        "CFBundleShortVersionString": "359.0", "CFBundleVersion": "127764", "CFBundleURLTypes": [{}], "Kept": 1}


def framework(app, name, binary, executable=None, **files):
    folder = app / "Frameworks" / name
    folder.mkdir(parents=True)
    (folder / (executable or folder.stem)).write_bytes(binary)
    (folder / "Info.plist").write_bytes(plistlib.dumps({"CFBundleExecutable": executable or folder.stem}))
    for file, content in files.items():
        (folder / file).mkdir()
        (folder / file / "x").write_bytes(content)


@pytest.fixture
def pack(tmp_path, monkeypatch):
    """Runs package() on a small Discord app. `change(app)` alters it first."""
    built = tmp_path / "built"
    for name in pkg.FRAMEWORKS:
        (built / name).mkdir(parents=True)
        (built / name / Path(name).stem).write_bytes(b"cinder")

    def run(change=lambda app: None, bundle_id="dev.example.Test", info=INFO, tried=None, recorder=False):
        def ditto(args, check):
            assert args[:3] == ["ditto", "-x", "-k"] and check
            app = Path(args[-1]) / "Payload/Discord.app"
            app.mkdir(parents=True)
            (app / "Info.plist").write_bytes(plistlib.dumps(info))
            (app / "Discord").write_bytes(macho())
            framework(app, "Media.framework", macho(filetype=6))
            change(app)
        monkeypatch.setattr(pkg.subprocess, "run", ditto)
        return pkg.package(tmp_path / "x.ipa", built, tmp_path / "out", bundle_id, "Discord Test", tried, recorder)

    run.out = tmp_path / "out"
    return run


def test_package(pack, capsys):
    def change(app):
        for folder in ("PlugIns/A.appex", "Extensions/B.appex", "AppClips/C.app", "Watch/D.app", "SC_Info", "_CodeSignature"):
            (app / folder).mkdir(parents=True)
            (app / folder / "x").write_bytes(macho(crypt=1))  # what goes away may be encrypted
        (app / "embedded.mobileprovision").write_bytes(b"x")
        framework(app, "Other.framework", macho(filetype=6), SC_Info=b"x")
        (app / "picture.png").write_bytes(b"\x89PNG")
        (app / "tiny").write_bytes(b"x")

    app = pack(change)
    assert app == pack.out / "Payload/DiscordTest.app"
    files = {p.relative_to(app).as_posix() for p in app.rglob("*") if p.is_file()}
    assert files == {
        "Discord", "Info.plist", "picture.png", "tiny",
        "Frameworks/Media.framework/Media", "Frameworks/Media.framework/Info.plist",
        "Frameworks/Other.framework/Other", "Frameworks/Other.framework/Info.plist",
        "Frameworks/CinderRuntime.framework/CinderRuntime", "Frameworks/CinderLoader.framework/CinderLoader"}
    assert (app / "Discord").read_bytes() == pkg.add_load_command(macho())
    assert os.name == "nt" or os.access(app / "Discord", os.X_OK)
    info = plistlib.loads((app / "Info.plist").read_bytes())
    assert info == {**{k: v for k, v in INFO.items() if k != "CFBundleURLTypes"}, "CFBundleIdentifier": "dev.example.Test",
                    "CFBundleName": "Discord Test", "CFBundleDisplayName": "Discord Test"}
    assert capsys.readouterr().err == "", "a tested version needs no warning"


def test_a_test_build_says_what_it_tries(pack, capsys):
    tried = pkg.trials(["gateway.inject=PreviewMessage", "gateway.rewrite=iLoveSpam", "gateway.inject=PreviewMessage", "gateway.inject=Other"])
    assert tried == {"gateway.inject": ["PreviewMessage", "Other"], "gateway.rewrite": ["iLoveSpam"]}
    info = plistlib.loads((pack(tried=tried) / "Info.plist").read_bytes())
    assert info["CinderTry"] == tried
    assert capsys.readouterr().err.startswith("TEST BUILD")


def test_a_normal_build_has_no_recorder(pack, tmp_path, capsys):
    with pytest.raises(pkg.PackageError, match="--recorder wants"):
        pack(recorder=True)
    binary = tmp_path / "built/CinderLoader.framework/CinderLoader"
    binary.write_bytes(b"cinder\0CINDER_RECORD_NAME\0")
    with pytest.raises(pkg.PackageError, match="have the recorder"):
        pack()
    assert not pack.out.exists()
    assert pack(recorder=True).is_dir()
    assert capsys.readouterr().err.startswith("TEST BUILD")


def test_the_recorder_is_only_in_its_own_build():
    loader = Path(__file__).parent.parent / "runtime/platform/ios/Loader"
    source = (loader / "Recorder.m").read_text(encoding="utf-8")
    code = [line for line in source.splitlines() if line.strip() and not line.startswith("//")]
    assert code[0] == "#if CINDER_RECORDER" and code[-1] == "#endif" and sum(line.startswith("#endif") for line in code) == 1
    assert pkg.RECORDER.decode() in source
    ios = loader.parent
    for path in [*ios.glob("*.yml"), *ios.glob("*.sh"), *(p for p in loader.iterdir() if p.name != "Recorder.m")]:
        assert "CINDER_RECORDER" not in path.read_text(encoding="utf-8"), path.name


def test_nothing_is_tried_without_being_asked_for(pack):
    # Not even when the app that comes in says so.
    info = plistlib.loads((pack(info={**INFO, "CinderTry": {"gateway.inject": ["X"]}}) / "Info.plist").read_bytes())
    assert "CinderTry" not in info and pkg.trials(None) == {}


@pytest.mark.parametrize("value", ["gateway.inject", "gateway.inject=", "http.request=X", "gateway.inject=a b", "=X", ""])
def test_refuses_to_try_anything_else(value):
    with pytest.raises(pkg.PackageError, match="--try wants"):
        pkg.trials([value])


def test_the_loader_leaves_out_the_same_features():
    loader = (Path(__file__).parent.parent / "runtime/platform/ios/Loader/Loader.m").read_text(encoding="utf-8")
    line = next(line for line in loader.splitlines() if "notReady = " in line)
    assert tuple(part for part in line.split('"')[1::2]) == pkg.NOT_READY


@pytest.mark.parametrize("version, build", [("400.0", "127764"), ("359.0", "127765"), (None, None)])
def test_warns_about_an_untested_version(pack, capsys, version, build):
    info = {k: v for k, v in {**INFO, "CFBundleShortVersionString": version, "CFBundleVersion": build}.items() if v}
    assert pack(info=info).is_dir()
    said = capsys.readouterr().err
    assert said.startswith("WARNING") and f"{version} ({build})" in said and "359.0 (127764)" in said


@pytest.mark.parametrize("change, message", [
    (lambda app: (app / "Discord").write_bytes(macho(crypt=1)), "^Discord: .*encrypted"),
    (lambda app: framework(app, "Foo.framework", macho(crypt=1, filetype=6)), "Foo.framework/Foo: .*encrypted"),
    (lambda app: framework(app, "Foo.framework", macho(crypt=1, filetype=6), "Bar"), "Foo.framework/Bar: .*encrypted"),
    (lambda app: (app / "Frameworks/a.dylib").write_bytes(macho(crypt=1, filetype=6)), "a.dylib: .*encrypted"),
    (lambda app: (app / "Frameworks/b.dylib").write_bytes(bytes.fromhex("cafebabe") + b"\0" * 60), "b.dylib: .*arm64"),
    (lambda app: (app / "Discord").unlink(), "main executable is missing"),
    (lambda app: (app / "Info.plist").unlink(), "original Discord IPA"),
    (lambda app: (app / "Info.plist").write_bytes(b"not a plist"), "original Discord IPA"),
    (lambda app: (app / "Info.plist").write_bytes(plistlib.dumps([])), "original Discord IPA"),
    (lambda app: (app / "Info.plist").write_bytes(plistlib.dumps({**INFO, "CFBundleIdentifier": "com.example.other"})), "original Discord IPA"),
    (lambda app: (app / "Info.plist").write_bytes(plistlib.dumps({"CFBundleIdentifier": pkg.DISCORD_ID})), "main executable is missing"),
    (lambda app: (app / "Info.plist").write_bytes(plistlib.dumps({**INFO, "CFBundleExecutable": "../Discord"})), "main executable is missing"),
    (lambda app: (app.parent / "Second.app").mkdir(), "one app"),
    (lambda app: (app / "Discord").write_bytes(pkg.add_load_command(macho())), "already"),
])
def test_refuses_and_cleans_up(pack, change, message):
    with pytest.raises(pkg.PackageError, match=message):
        pack(change)
    assert not pack.out.exists()


def test_cleans_up_when_unpacking_fails(pack):
    def fail(app):
        raise subprocess.CalledProcessError(1, "ditto")
    with pytest.raises(subprocess.CalledProcessError):
        pack(fail)
    assert not pack.out.exists()


@pytest.mark.parametrize("name", ["Info.plist", "Discord", "Frameworks", "extra"])
def test_never_writes_through_a_link(pack, tmp_path, name):
    outside = tmp_path / "outside"

    def change(app):
        target = app / name
        if target.exists():
            target.rename(outside)
        else:
            outside.write_bytes(b"x")
        try:
            target.symlink_to(outside, target_is_directory=outside.is_dir())
        except OSError:
            pytest.skip("this account can't make links")

    with pytest.raises(pkg.PackageError, match="symbolic links"):
        pack(change)
    assert outside.exists() and not pack.out.exists()
    if outside.is_file() and name == "Info.plist":
        assert plistlib.loads(outside.read_bytes()) == INFO


@pytest.mark.parametrize("bundle_id, message", [
    ("Com.HammerAndChisel.Discord", "own bundle id"), (pkg.DISCORD_ID, "own bundle id"),
    ("test", "looks like"), ("dev.example.a b", "looks like"), ("dev..x", "looks like"), ("", "looks like")])
def test_refuses_the_bundle_id(pack, bundle_id, message):
    with pytest.raises(pkg.PackageError, match=message):
        pack(bundle_id=bundle_id)
    assert not pack.out.exists()


@pytest.mark.parametrize("left_out, missing", [(b"", []), (b"settings.row.account", ["the settings entry"]), (None, list(pkg.PHOENIX_NEEDS))])
def test_tells_which_phoenix_parts_have_no_place(pack, capsys, left_out, missing):
    names = [] if left_out is None else [name for part in pkg.PHOENIX_NEEDS.values() for name in part if name != left_out]
    pack(lambda app: framework(app, "PhoenixFatClient.framework", macho(filetype=6) + b"".join(names)))
    said = capsys.readouterr().err
    assert [part for part in pkg.PHOENIX_NEEDS if part in said] == missing
    assert said.count("WARNING") == len(missing)
