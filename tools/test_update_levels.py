"""Release planning with made-up file lists only."""
import testguard
testguard.start_alone()

import update_levels as levels


def test_installer_and_site_do_not_trigger_a_client_update():
    plan = levels.plan(["CinderInstaller-windows-x86_64.exe", "website/components/release.json"])
    assert plan["level"] is None
    assert plan["checks"] == ["Windows installer", "website"]
    assert levels.plan([])["checks"] == []


def test_urgent_is_independent():
    for urgent in (False, True):
        plan = levels.plan(["manifest.json", "manifest.json.sig"], urgent)
        assert plan["level"] == "L0"
        assert plan["urgent"] is urgent


def test_maps_are_per_channel_platform_and_build():
    targets = ["canary-win-x64-2.0.3", "stable-linux-x64-2.0.3", "stable-osx-arm64-2.0.3", "stable-win-x64-2.0.4"]
    files = ["maps/" + target + ".json" for target in targets]
    plan = levels.plan(files + ["maps/index.json", files[0]])
    assert plan["level"] == "L1"
    assert plan["map_targets"] == targets
    assert len(plan["changes"]["L1"]) == 5
    assert "compare map indexes" in plan["checks"][-1]
    assert "compare map indexes" in levels.plan(["maps/index.json"])["checks"][-1]


def test_highest_level_wins_without_losing_checks():
    files = ["install/compat.json", "maps/ptb-win-x64-2.0.7.json", "runtime/plugins/pinDms/index.tsx"]
    assert levels.plan(files)["level"] == "L2"
    assert levels.plan(["cindercore-windows-x86_64.dll"])["level"] == "L2"
    files.append("launcher/updater.py")
    plan = levels.plan(files)
    assert plan == levels.plan(reversed(files))
    assert plan["level"] == "L3"
    assert plan["map_targets"] == ["ptb-win-x64-2.0.7"]
    assert "map validation" in plan["checks"]
    assert "install, upgrade and rollback" in plan["checks"]


def test_unknown_files_require_full_review():
    for path in ["future/package", "installer/starter.py", "maps/broken.json", "patcher/update.py",
                 "cinder-linux-x86_64.tar.gz", "CinderInstaller-macos-arm64.zip"]:
        assert levels.plan([path])["level"] == "L3"


def test_when_to_keep_the_published_client():
    for path in ["installer/installer.cpp", "manifest.json", "maps/index.json", "website/version.ts"]:
        assert levels.plan([path])["windows_client"] == "keep published client build"
    assert levels.plan(["runtime/core/js.cpp"])["windows_client"] == "review runtime separately"
    assert levels.plan(["installer/version_info.py"])["windows_client"] == "review new client build"
