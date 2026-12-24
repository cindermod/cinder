"""The app's exe per Discord channel (buildinfo.app_exe): Discord.exe, DiscordPTB.exe, DiscordCanary.exe.

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_app_exe.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import json, os, sys, tempfile

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REPO = os.path.dirname(PATCHER)
sys.path.insert(0, PATCHER)
sys.path.insert(0, os.path.join(REPO, "tools"))
import buildinfo  # noqa: E402
import patchmap  # noqa: E402


def _touch(path, data=b"x"):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(data)


def _packaging(folder, exe):
    _touch(os.path.join(folder, "discord-packaging.json"), json.dumps({"runtime_executable": exe}).encode())


def test_channel_of_install_folders():
    for name, ch in (("Discord", "stable"), ("DiscordPTB", "ptb"), ("DiscordCanary", "canary"),
                     ("discordptb", "ptb"), ("phoenix", "stable")):
        assert buildinfo.channel_of(os.path.join("C:\\", "x", name)) == ch
    assert buildinfo.channel_source("ptb").endswith("DiscordPTB")


def test_exe_from_the_folder_name():
    with tempfile.TemporaryDirectory() as d:
        for ch, exe in buildinfo.CHANNEL_EXES.items():
            folder = os.path.join(d, buildinfo.CHANNEL_DIRS[ch], "phoenix-2.0.1")
            _touch(os.path.join(folder, exe))
            _touch(os.path.join(folder, "DiscordHookHelper.exe"))      # a helper is never the app
            assert buildinfo.app_exe(folder) == exe


def test_packaging_json_wins_over_the_folder_name():
    with tempfile.TemporaryDirectory() as d:
        folder = os.path.join(d, "Discord", "phoenix-2.0.1")           # Cinder-owned or renamed folder
        _touch(os.path.join(folder, "DiscordPTB.exe"))
        _packaging(folder, "DiscordPTB.exe")
        assert buildinfo.app_exe(folder) == "DiscordPTB.exe"


def test_packaging_json_that_points_elsewhere_is_ignored():
    with tempfile.TemporaryDirectory() as d:
        folder = os.path.join(d, "DiscordCanary", "phoenix-2.0.1")
        _touch(os.path.join(folder, "DiscordCanary.exe"))
        for bad in ("..\\evil.exe", "../evil.exe", "missing.exe", "notes.txt", 7):
            _packaging(folder, bad)
            assert buildinfo.app_exe(folder) == "DiscordCanary.exe"
        _touch(os.path.join(folder, "discord-packaging.json"), b"{not json")
        assert buildinfo.app_exe(folder) == "DiscordCanary.exe"


def test_any_channel_exe_when_the_folder_name_says_nothing():
    with tempfile.TemporaryDirectory() as d:
        folder = os.path.join(d, "stock", "phoenix-2.0.1")
        _touch(os.path.join(folder, "DiscordPTB.exe"))
        assert buildinfo.app_exe(folder) == "DiscordPTB.exe"
        assert buildinfo.app_exe(os.path.join(d, "nothing", "phoenix-2.0.1")) == "Discord.exe"


def test_installed_versions_find_ptb_builds():
    with tempfile.TemporaryDirectory() as d:
        src = os.path.join(d, "DiscordPTB")
        _touch(os.path.join(src, "phoenix-2.0.101966", "DiscordPTB.exe"))
        _touch(os.path.join(src, "phoenix-2.0.101900", "Discord.exe.partial"))   # incomplete
        assert buildinfo.installed_versions(src) == [((2, 0, 101966), "phoenix-2.0.101966")]
        assert buildinfo.pick_version(src) == "phoenix-2.0.101966"


def test_patchmap_symbol_checks_use_the_channel_exe():
    m = {"discord": {"platform": "win", "channel": "ptb"},
         "files": {"discord_media_core.dll": {}, "DiscordPTB.exe": {}}}
    assert patchmap._exe_of(m, None) == "DiscordPTB.exe"
    m["files"] = {"Discord.exe": {}}
    assert patchmap._exe_of(m, None) == "Discord.exe"
    assert patchmap._exe_of({"discord": {"platform": "win", "channel": "canary"}, "files": {}}, None) == "DiscordCanary.exe"
    assert patchmap._exe_of({"discord": {"platform": "linux", "channel": "stable"}, "files": {}}, None) == "Discord"


def test_phxpatch_patches_the_channel_exes_as_the_app():
    from types import SimpleNamespace
    import phxpatch
    stable = phxpatch.symbol_names(SimpleNamespace(path=os.path.join("C:\\", "x", "Discord.exe"), is_elf=False))
    assert len(stable) > 100
    for exe in ("DiscordPTB.exe", "DiscordCanary.exe"):
        img = SimpleNamespace(path=os.path.join("C:\\", "x", exe), is_elf=False)
        assert phxpatch.file_key(img) == "discord.exe"
        assert phxpatch.symbol_names(img) == stable
    assert phxpatch.file_key(SimpleNamespace(path="discord_media_core.dll")) == "discord_media_core.dll"


if __name__ == "__main__":
    for k, v in list(globals().items()):
        if k.startswith("test_"):
            v()
    print("ok")
