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


def index(*names):
    return {"format": 1, "maps": [
        {"name": name + ".json", "signed": True, "sha256": "a" * 64,
         "discord": dict(zip(("channel", "platform", "arch", "build"), name.split("-")))}
        for name in names]}


def test_map_index_changes_include_replacements_and_withdrawals():
    a, b, c, d = "stable-win-x64-2.0.7", "ptb-linux-x64-2.0.8", "stable-osx-arm64-2.0.7", "canary-win-x64-2.0.7"
    old, new = index(a, b, c), index(b, d, a)
    new["maps"][0]["sha256"] = "b" * 64
    report = levels.plan([], indexes=(old, new))
    assert report["level"] == "L1" and report["map_targets"] == sorted([b, c, d])
    assert "map signature verification" in report["checks"]
    assert "verify fallback for withdrawn maps" in report["checks"]
    assert levels.plan([], indexes=(old, index(b, a, c)))["level"] is None
    mixed = levels.plan(["runtime/core/js.cpp"], indexes=(old, new))
    assert mixed["level"] == "L2" and mixed["map_targets"] == report["map_targets"]
    assert "update from previous release" in mixed["checks"]


def test_an_unclear_index_cannot_produce_a_shorter_plan():
    a = "stable-win-x64-2.0.7"
    unsigned, mismatch, missing = index(a), index(a), index(a)
    unsigned["maps"][0]["signed"] = False
    mismatch["maps"][0]["discord"]["channel"] = "ptb"
    del missing["maps"][0]["sha256"]
    numeric = index(a)
    numeric["maps"][0]["sha256"] = 10 ** 63
    for bad in [index(a, a), unsigned, mismatch, missing, numeric, {}]:
        try:
            levels.plan([], indexes=(index(), bad))
        except ValueError:
            continue
        raise AssertionError("an invalid index was accepted")


def test_regression_files_for_each_level_are_present_and_independent():
    paths = ["manifest.json", "maps/stable-win-x64-2.0.7.json", "runtime/ui/themes.cpp", "launcher/updater.py"]
    mixed = levels.plan(paths)["test_files"]
    assert list(mixed) == ["L0", "L1", "L2", "L3"]
    for i, path in enumerate(paths):
        level = f"L{i}"
        assert levels.plan([path], urgent=True)["test_files"] == {level: mixed[level]}
        assert mixed[level] and all((levels.ROOT / name).is_file() for name in mixed[level])
    assert levels.plan(["website/version.ts"])["test_files"] == {}


def test_per_build_checks_distinguish_withdrawn_and_changed_maps():
    a, b, c, d = "stable-win-x64-2.0.7", "ptb-linux-x64-2.0.8", "stable-osx-arm64-2.0.7", "canary-win-x64-2.0.7"
    old, new = index(a, b, c), index(b, d, a)
    new["maps"][0]["sha256"] = "b" * 64
    report = levels.plan([], indexes=(old, new))
    rows = {row["target"]: row for row in report["map_checks"]}
    assert list(rows) == report["map_targets"] == sorted([b, c, d])
    assert rows[b]["action"] == "changed" and rows[d]["action"] == "added"
    assert rows[c]["action"] == "withdrawn" and "check fallback on this build" in rows[c]["checks"]
    assert all("live start on this build" in rows[target]["checks"] for target in (b, d))
    assert "verify signature" not in rows[c]["checks"]
    for comparison in (None, (old, new)):
        rows = levels.plan(["maps/" + a + ".json"], indexes=comparison)["map_checks"]
        row = next(item for item in rows if item["target"] == a)
        assert row["action"] == "unconfirmed"
        assert "confirm target against both indexes" in row["checks"]


def test_withdrawal_alone_checks_fallback_without_requesting_a_missing_file():
    old, new = index("stable-win-x64-2.0.7"), index()
    report = levels.plan([], indexes=(old, new))
    assert report["level"] == "L1"
    assert report["checks"] == ["verify fallback for withdrawn maps"]
    assert levels.plan(["manifest.json"], indexes=(old, new))["checks"] == [
        "signed release list", "verify fallback for withdrawn maps"]


def test_reconnect_changes_keep_focused_regressions_even_in_a_full_release():
    files = ["runtime/js/cinder/stores.js", "runtime/core/js_memory.h", "runtime/js/cinder/lookups.js",
             "runtime/js/cinder/credits.js", "launcher/updater.py"]
    plan = levels.plan(files)
    assert plan == levels.plan(reversed(files))
    assert plan["level"] == "L3" and "L3" in plan["test_files"]
    selected = plan["test_files"]["L2"]
    assert len(set(selected)) == len(selected)
    assert all((levels.ROOT / path).is_file() for path in selected)
    assert "runtime/test/stores_memory_test.sh" in selected
    assert "runtime/test/js_memory_test.sh" in selected
    assert "runtime/test/credit_arrival_test.mjs" in selected
    assert any("ten large synthetic sign-ins" in item for item in plan["checks"])
    for path in levels.STORE_SOURCES:
        assert levels.plan([path])["test_files"]["L2"] == selected


def test_a_credit_change_keeps_account_checks_without_extra_memory_runs():
    for path in levels.LOOKUP_SOURCES | levels.SESSION_SOURCES:
        plan = levels.plan([path], urgent=True)
        assert plan["level"] == "L2"
        selected = plan["test_files"]["L2"]
        assert "runtime/test/accountswitch_test.mjs" in selected
        assert "runtime/test/lookups_test.mjs" in selected
        assert "runtime/test/stores_memory_test.sh" not in selected
    assert levels.plan(["runtime/ui/themes.cpp"])["test_files"]["L2"] == list(levels.TEST_FILES["L2"])
    assert levels.plan(["runtime/test/session_stores_test.mjs"])["test_files"] == {}


def test_interaction_checks_match_plugin_directories_and_shared_dispatchers():
    def focused(*paths):
        return levels.plan(paths)["test_files"]["L2"][len(levels.TEST_FILES["L2"]):]

    units = focused("runtime/plugins/unitConverter/converter.ts")
    assert "runtime/test/unitconverter_test.mjs" in units
    assert "runtime/test/message_menus_test.mjs" in units
    assert "runtime/test/whoreacted_test.mjs" not in units
    assert not focused("runtime/plugins/unitConverterExtra/index.tsx")
    assert set(units) < set(focused("runtime/js/@api/ContextMenu.js"))
    sends = focused("runtime/js/@api/MessageEvents.js")
    assert "runtime/test/chat_buttons_test.mjs" not in sends
    assert sorted(sends + ["runtime/test/chat_buttons_test.mjs"]) == focused("runtime/plugins/silentMessageToggle/index.tsx")
    assert "runtime/test/desktopcancel_test.mjs" in sends
    assert "runtime/test/later_test.mjs" in sends
    assert "runtime/test/pindms_test.mjs" not in sends


def test_combined_interactions_keep_the_baseline_and_each_test_once():
    plugins = [f"runtime/plugins/{name}/index.tsx" for name in levels.PLUGIN_CHECKS]
    files = plugins + ["runtime/js/cinder/ui.js", "runtime/js/cinder.js", "launcher/updater.py"]
    plan = levels.plan(files)
    assert plan == levels.plan(reversed(files + plugins))
    assert plan["level"] == "L3" and "L3" in plan["test_files"]
    selected = plan["test_files"]["L2"]
    assert len(set(selected)) == len(selected)
    assert set(levels.TEST_FILES["L2"]) < set(selected)
    assert all((levels.ROOT / path).is_file() for path in selected)
    assert levels.interaction_checks(set(plugins)) == levels.interaction_checks({"runtime/js/cinder/ui.js"})
    for plugin in plugins:
        assert levels.interaction_checks({plugin})
        assert set(levels.interaction_checks({plugin})) <= set(selected)


def test_user_plugin_release_checks_follow_the_changed_feature():
    def focused(*paths):
        return set(levels.plan(paths)["test_files"]["L2"]) - set(levels.TEST_FILES["L2"])

    lifetime = focused("runtime/js/cinder/userplugins.js")
    assert {"runtime/test/userplugins_test.mjs", "runtime/test/user_modules_test.sh",
            "runtime/test/watch_folder_test.cmd", "runtime/test/user_plugins_test.sh"} <= lifetime
    imports = focused("runtime/core/user_zips.h")
    assert {"runtime/test/dev_files_test.cmd", "runtime/test/user_zips_test.sh", "runtime/test/user_pick_test.sh"} <= imports
    assert focused("runtime/core/user_address.h") == focused("runtime/core/user_pick.h") == imports
    assert focused("runtime/core/user_remove.h") == lifetime | imports
    editor = focused("runtime/types/user/newPlugin.tsx")
    assert {"runtime/test/plugin_types_test.mjs", "runtime/test/new_plugin_test.mjs"} <= editor
    assert editor == focused("runtime/types/@api/Settings.d.ts") == focused("runtime/tools/new-plugin.mjs")
    native = focused("runtime/core/native_plugins.cpp")
    assert {"runtime/test/native_plugins_test.cmd", "runtime/test/user_native_test.sh",
            "runtime/test/broken_test.sh"} <= native
    assert native.isdisjoint(lifetime | imports | editor)
    assert focused("runtime/core/plugin_notes.h") == lifetime
    assert focused("runtime/core/plugin_start_notes.h") == native | lifetime
    assert focused("runtime/core/plugin_data.h") == lifetime | (imports & editor)
    assert focused("runtime/core/starter_click.h") == imports & editor
    for name in ("run_tool.h", "run_tool.cpp", "broken.h", "broken.cpp"):
        assert focused("runtime/core/" + name) == native
    assert "runtime/test/native_plugins_test.cmd" in focused("runtime/core/zip_read.cpp")
    assert "runtime/test/broken_test.sh" in focused("runtime/core/platform_win.cpp")
    for path in ["runtime/js/@components/CodeBlock.js", "runtime/ui/settings_ui.cpp"]:
        assert focused(path) == {"runtime/test/userplugins_test.mjs"}
    stores = focused("runtime/js/cinder/stores.js")
    assert "runtime/test/userplugins_test.mjs" in stores
    assert stores.isdisjoint(native | imports | editor)
    assert not focused("runtime/core/user_plugins_extra.h", "runtime/types-old/user/file.d.ts")
    combined = focused("runtime/core/dev_files.h")
    assert combined == lifetime | imports | editor | native == focused("runtime/core/user_folder.h")
    assert all((levels.ROOT / path).is_file() for path in combined)


def test_user_plugin_checks_are_additive_and_only_list_tests():
    paths = ["runtime/core/user_plugins.h", "runtime/core/user_remove.h", "runtime/types/user/tsconfig.json",
             "runtime/core/native_plugins.cpp", "runtime/js/cinder/stores.js", "launcher/updater.py"]
    plan = levels.plan(paths)
    assert plan == levels.plan(reversed(paths + paths))
    assert plan["level"] == "L3" and "L3" in plan["test_files"]
    selected = plan["test_files"]["L2"]
    assert selected[:len(levels.TEST_FILES["L2"])] == list(levels.TEST_FILES["L2"])
    assert len(selected) == len(set(selected))
    assert set(levels.user_plugin_checks(set(paths))) <= set(selected)
    assert "runtime/test/session_stores_test.mjs" in selected
    assert levels.plan(["runtime/test/userplugins_test.mjs", "website/test_site.py"])["test_files"] == {}


def test_windows_shortcut_checks_do_not_require_a_runtime_change():
    for path in ["launcher/shortcut.py", "launcher/cinder.py", "launcher/updater.py"]:
        plan = levels.plan([path])
        assert list(plan["test_files"]) == ["L3"]
        selected = plan["test_files"]["L3"]
        assert {"launcher/tests/test_shortcuts.py", "launcher/tests/test_icon_after_update.py"} <= set(selected)
        assert ("launcher/tests/test_sign_in_entry.py" in selected) == (path == "launcher/cinder.py")
    assert levels.plan(["launcher/cinder_mac.py"])["test_files"]["L3"] == list(levels.TEST_FILES["L3"])


def test_installer_checks_do_not_request_a_client_rebuild():
    for path in ("installer/installer.cpp", "installer/manifest.xml",
                 "CinderInstaller-windows-x86_64.exe", "CinderInstaller-windows-aarch64.exe"):
        plan = levels.plan([path])
        assert plan["level"] is None and not plan["changes"]
        assert plan["windows_client"] == "keep published client build"
        assert list(plan["test_files"]) == ["Windows installer"]
        assert {"launcher/tests/test_installer_swap.py", "launcher/tests/test_uninstall_last.py",
                "launcher/tests/test_uninstall_lists.py", "installer/tests/phoenix_test.cmd"} <= set(plan["test_files"]["Windows installer"])


def test_windows_script_and_installer_keep_startup_and_rollback_cases():
    script = "install/install.ps1"
    files = levels.plan([script])["test_files"]
    assert list(files) == ["L3"]
    expected = {"install/tests/test_discord_startup.ps1", "install/tests/test_restore_shortcuts.ps1",
                "install/tests/test_entry_points_last.ps1", "install/tests/test_swap_recovery.ps1",
                "launcher/tests/test_app_swap.py", "launcher/tests/test_uninstall_lists.py"}
    assert expected <= set(files["L3"])
    paths = [script, "installer/installer.cpp", "launcher/cinder.py", "launcher/shortcut.py",
             "launcher/updater.py", "runtime/plugins/updater/index.tsx", "runtime/core/updater_native.cpp"]
    plan = levels.plan(paths)
    assert plan == levels.plan(reversed(paths + paths))
    assert plan["level"] == "L3" and plan["windows_client"] == "review new client build"
    selected = [name for group in plan["test_files"].values() for name in group]
    for path in paths:
        for group in levels.plan([path])["test_files"].values():
            assert set(group) <= set(selected)
    for name in expected | {"launcher/tests/test_shortcuts.py", "runtime/test/updater_toast_test.mjs"}:
        assert selected.count(name) == 1
    assert all((levels.ROOT / name).is_file() for name in selected)


def test_updater_advice_follows_the_plugin_and_its_native_input():
    for path in ("runtime/plugins/updater/index.tsx", "runtime/plugins/updater/helper.ts", "runtime/core/updater_native.cpp"):
        plan = levels.plan([path])
        assert plan["level"] == "L2" and list(plan["test_files"]) == ["L2"]
        assert {"runtime/test/updater_test.mjs", "runtime/test/updater_toast_test.mjs"} <= set(plan["test_files"]["L2"])
    assert levels.plan(["runtime/plugins/updaterExtra/index.ts"])["test_files"]["L2"] == list(levels.TEST_FILES["L2"])
    assert levels.plan(["launcher/tests/test_shortcuts.py", "install/tests/test_discord_startup.ps1",
                        "installer/tests/phoenix_test.cmd", "runtime/test/updater_toast_test.mjs"])["test_files"] == {}


def test_chat_button_checks_follow_the_shared_renderer():
    case = "runtime/test/chat_buttons_test.mjs"
    assert (levels.ROOT / case).is_file()
    for path in ["runtime/js/@api/ChatButtons.js", "runtime/js/cinder/ui.js", "runtime/ui/ui_inject.cpp",
                 "runtime/js/@api/Settings.js", "runtime/js/@webpack/common.js",
                 "runtime/plugins/translate/index.tsx", "runtime/plugins/silentMessageToggle/helpers.ts"]:
        assert case in levels.plan([path])["test_files"]["L2"]
    for path in ["runtime/plugins/unitConverter/index.tsx", "runtime/plugins/translateMore/index.tsx"]:
        assert case not in levels.plan([path])["test_files"]["L2"]
