"""Plan release checks from source changes and published file names. Does not publish or skip CI.

    python tools/update_levels.py --map-indexes old/index.json new/index.json
    python tools/update_levels.py --base v1.0.1
    python tools/update_levels.py --urgent maps/stable-win-x64-2.0.7.json
"""
import argparse
import json
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MAP = re.compile(r"(stable|ptb|canary)-(win|linux|osx)-(x64|arm64)-[0-9]+[.][0-9]+[.][0-9]+[.]json")
CHECKS = {
    "L0": ("signed release list",),
    "L1": ("map validation", "map signature verification", "live start on each added or changed Discord map"),
    "L2": ("runtime and plugins", "native integration", "live start", "update from previous release",
           "scan changed Windows DLLs"),
    "L3": ("full release checks", "install, upgrade and rollback", "live start"),
}


# These are the focused regression tests to check on isolated runners. They
# supplement the ordinary CI jobs and the checks against actual release files.
TEST_FILES = {
    "L0": ("launcher/tests/test_release_signing.py", "tools/test_release.py"),
    "L1": ("tools/test_mapshape.py", "tools/test_mapsign.py", "tools/test_mapverify.py",
           "tools/test_map_rollover.py"),
    "L2": ("runtime/test/pluginhost_test.mjs", "launcher/tests/test_update_content.py",
           "patcher/tests/test_linux_update.py", "tools/test_release.py"),
    "L3": ("launcher/tests/test_updater.py", "launcher/tests/test_updater_stage.py",
           "launcher/tests/test_updater_steps.py", "patcher/tests/test_linux_steps.py",
           "patcher/tests/test_linux_update.py", "tools/test_release.py"),
}


# Shared state can survive a reconnect. A startup check alone misses retained records
# and requests that finish for an earlier session. These are isolated runner inputs.
STORE_SOURCES = {"runtime/js/cinder/stores.js", "runtime/js/cinder.js",
                 "runtime/core/js.cpp", "runtime/core/js_memory.h"}
LOOKUP_SOURCES = {"runtime/js/cinder/credits.js", "runtime/js/cinder/lookups.js",
                  "runtime/js/cinder/userLook.js", "runtime/js/cinder/rest.js",
                  "runtime/js/@components/UserLook.js"}
SESSION_SOURCES = {"runtime/js/cinder/accounts.js"}


def session_checks(paths, tests, extra):
    stores = STORE_SOURCES & paths
    if not stores and paths.isdisjoint(LOOKUP_SOURCES | SESSION_SOURCES):
        return
    files = ["accountswitch_test.mjs", "two_accounts_test.mjs", "session_stores_test.mjs"]
    if stores:
        files.extend(["flux_steps_test.mjs", "stores_bounds_test.mjs", "stores_memory_test.sh",
                      "js_memory_test.sh", "relationshipnotifier_start_test.mjs"])
        extra.add("compare peak and retained memory across ten large synthetic sign-ins")
        extra.add("check plugin recovery after reconnecting in a long desktop session")
    files.extend(["lookups_test.mjs", "credit_arrival_test.mjs", "userlook_test.mjs"])
    tests["L2"].extend("runtime/test/" + name for name in files)


# A shared dispatcher change can affect several plugins at once. Keep the
# smaller selections for individual plugins, including their helper files.
SEND = ("guardorder", "desktopcancel", "silentmessage", "later", "sendtimestamps")
MENU = ("menus", "message_menus", "menu_details")
CHAT_BUTTONS = {"betterFormatting", "jumpToTop", "previewMessage", "sendTimestamps",
                "silentMessageToggle", "silentTyping", "translate"}
PLUGIN_CHECKS = {
    "silentMessageToggle": SEND,
    "sendTimestamps": SEND,
    "pinDms": ("pindms",),
    "whoReacted": MENU + ("whoreacted",),
    "unitConverter": MENU + ("unitconverter",),
    "fullSearchContext": MENU + ("fullsearchcontext",),
    "inRole": MENU + ("inrole",),
    "blockKeywords": ("blockkeywords", "keywordnotify"),
    "keywordNotify": ("blockkeywords", "keywordnotify"),
    "toneIndicators": ("toneindicators",),
}


def interaction_checks(paths):
    selected = set()
    shared = bool(paths & (STORE_SOURCES | SESSION_SOURCES))
    ui = "runtime/js/cinder/ui.js" in paths
    menus = "runtime/js/@api/ContextMenu.js" in paths
    buttons = {"runtime/js/@api/ChatButtons.js", "runtime/js/@api/Settings.js",
               "runtime/js/@webpack/common.js", "runtime/ui/ui_inject.cpp"}
    if shared or ui or paths & buttons or any(
            path.startswith(f"runtime/plugins/{name}/") for path in paths for name in CHAT_BUTTONS):
        selected.add("chat_buttons")
    if "runtime/js/@api/MessageEvents.js" in paths:
        selected.update(SEND)
    for plugin, names in PLUGIN_CHECKS.items():
        if shared or ui or (menus and "menus" in names) or any(
                path.startswith(f"runtime/plugins/{plugin}/") for path in paths):
            selected.update(names)
    return [f"runtime/test/{name}_test.mjs" for name in sorted(selected)]


# File approval, editing and native reload use different parts of the user plugin host.
# Name the actual isolated runner entry points, including both desktop wrappers.
def user_plugin_checks(paths):
    shared = {
        "runtime/core/plugins.cpp", "runtime/core/plugins.h", "runtime/core/dev_files.h",
        "runtime/core/user_plugins.h", "runtime/core/user_folder.h", "runtime/ui/native_page.cpp",
    }
    broad = bool(paths & shared)
    files = set()
    ui = {"runtime/ui/settings_ui.cpp", "runtime/js/cinder/ui.js", "runtime/js/@webpack/common.js",
          "runtime/js/@utils/modal.js", "runtime/js/@components/Button.js", "runtime/js/@components/CodeBlock.js"}
    if paths & (STORE_SOURCES | SESSION_SOURCES | ui):
        files.add("userplugins_test.mjs")
    if broad or paths & {
        "runtime/js/cinder/userplugins.js", "runtime/js/@api/PluginManager.js",
        "runtime/core/plugin_notes.h", "runtime/core/plugin_start_notes.h",
        "runtime/core/user_modules.h", "runtime/core/user_questions.h", "runtime/core/plugin_data.h",
        "runtime/core/platform.h", "runtime/core/platform_win.cpp",
        "runtime/platform/linux/platform_linux.cpp", "runtime/platform/mac/platform_mac.mm",
        "runtime/core/user_remove.h", "runtime/core/user_add.h",
    }:
        files.update(("userplugins_test.mjs", "user_plugins_test.cmd", "user_plugins_test.sh",
                      "user_modules_test.sh", "watch_folder_test.cmd", "watch_folder_test.sh"))
    if paths & {"runtime/core/starter_click.h", "runtime/core/plugin_data.h"}:
        files.update(("dev_files_test.cmd", "dev_files_test.sh"))
    if broad or paths & {
        "runtime/core/user_add.h", "runtime/core/user_link.h", "runtime/core/user_remove.h",
        "runtime/core/user_zips.h", "runtime/core/zip_read.h", "runtime/core/zip_read.cpp",
        "runtime/core/user_address.h", "runtime/core/user_pick.h",
    }:
        files.update(("dev_files_test.cmd", "dev_files_test.sh", "user_zips_test.cmd", "user_zips_test.sh",
                      "user_pick_test.cmd", "user_pick_test.sh"))
    if broad or "runtime/tools/new-plugin.mjs" in paths or any(p.startswith("runtime/types/") for p in paths):
        files.update(("dev_files_test.cmd", "dev_files_test.sh", "new_plugin_test.mjs", "plugin_types_test.mjs"))
    if broad or paths & {
        "runtime/core/run_tool.cpp", "runtime/core/run_tool.h", "runtime/core/broken.cpp", "runtime/core/broken.h",
        "runtime/core/user_native.cpp", "runtime/core/user_native.h", "runtime/core/plugin_start_notes.h",
        "runtime/core/native_plugins.cpp", "runtime/core/native_plugins.h",
        "runtime/core/plugin_api.cpp", "runtime/core/plugin_api.h",
    }:
        files.update(("native_plugins_test.cmd", "native_plugins_test.sh", "user_native_test.cmd",
                      "user_native_test.sh", "broken_test.cmd", "broken_test.sh"))
    if paths & {"runtime/core/zip_read.h", "runtime/core/zip_read.cpp", "runtime/core/js_bundle.h"}:
        files.update(("native_plugins_test.cmd", "native_plugins_test.sh"))
    if paths & {"runtime/core/settings.cpp", "runtime/core/settings.h", "runtime/core/symbols.cpp",
                "runtime/core/symbols.h", "runtime/core/platform.h", "runtime/core/platform_win.cpp",
                "runtime/platform/linux/platform_linux.cpp", "runtime/platform/mac/platform_mac.mm"}:
        files.update(("broken_test.cmd", "broken_test.sh"))
    return ["runtime/test/" + name for name in sorted(files)]


def startup_checks(paths, tests, extra):
    """The installer can change without a new client. Keep its checks separate in that case."""
    if paths & {"launcher/cinder.py", "launcher/updater.py", "launcher/shortcut.py"}:
        tests["L3"].extend(["launcher/tests/test_shortcuts.py", "launcher/tests/test_icon_after_update.py"])
    if "launcher/cinder.py" in paths:
        tests["L3"].append("launcher/tests/test_sign_in_entry.py")
    if "install/install.ps1" in paths:
        tests["L3"].extend(["install/tests/test_discord_startup.ps1", "install/tests/test_restore_shortcuts.ps1",
                           "install/tests/test_entry_points_last.ps1", "install/tests/test_swap_recovery.ps1",
                           "launcher/tests/test_app_swap.py", "launcher/tests/test_uninstall_lists.py"])
    if "Windows installer" in extra:
        tests["Windows installer"] = ["launcher/tests/test_installer_swap.py", "launcher/tests/test_uninstall_last.py",
                                      "installer/tests/phoenix_test.cmd"]
        if "install/install.ps1" not in paths:
            tests["Windows installer"].append("launcher/tests/test_uninstall_lists.py")
    if "runtime/core/updater_native.cpp" in paths or any(p.startswith("runtime/plugins/updater/") for p in paths):
        tests["L2"].extend(["runtime/test/updater_test.mjs", "runtime/test/updater_toast_test.mjs"])


def map_checks(target, before, after):
    """Distinguish a replacement from the absence of a map on the new server."""
    name = target + ".json"
    old = before.get(name)
    new = after.get(name)
    if old and not new:
        action = "withdrawn"
        checks = ["verify withdrawal from the index", "check fallback on this build"]
    elif new and old != new:
        action = "changed" if old else "added"
        checks = ["validate map", "verify signature", "live start on this build"]
    else:
        # A supplied file name can precede publication, or contradict the indexes.
        action = "unconfirmed"
        checks = ["confirm target against both indexes", "validate map", "verify signature",
                  "live start on this build"]
    return {"target": target, "action": action, "checks": checks}


def classify(path):
    """Return the minimum review level and any separately tested download."""
    if path.startswith(("docs/", "website/", "runtime/test/", "installer/tests/", "install/tests/",
                        "launcher/tests/", "patcher/tests/", "tools/test_")):
        return None, "website" if path.startswith("website/") else "documentation or tests"
    if "/" not in path and path.endswith(".md"):
        return None, "documentation or tests"
    if path in ("install/compat.json", "manifest.json", "manifest.txt", "manifest.json.sig", "manifest.txt.sig"):
        return "L0", None
    if path == "maps/index.json" or MAP.fullmatch(path.removeprefix("maps/")):
        return "L1", None
    if path.startswith("runtime/") or re.fullmatch(r"cindercore-windows-(x86_64|aarch64)[.]dll", path):
        return "L2", None
    if path in ("installer/installer.cpp", "installer/manifest.xml") or re.fullmatch(r"CinderInstaller-windows-(x86_64|aarch64)[.]exe", path):
        return None, "Windows installer"
    # Includes packaging, shared helpers, launcher, patcher, bundles and unrecognised paths.
    return "L3", None


def map_entries(index):
    """Read published index entries for planning only. A flag is no proof of a signature."""
    if not isinstance(index, dict) or type(index.get("format")) is not int or index["format"] != 1 or not isinstance(index.get("maps"), list):
        raise ValueError("expected a format 1 map index")
    entries = {}
    for entry in index["maps"]:
        if not isinstance(entry, dict) or not isinstance(entry.get("name"), str) or not MAP.fullmatch(entry["name"]):
            raise ValueError("invalid map name")
        name, discord = entry["name"], entry.get("discord")
        if name in entries:
            raise ValueError(f"duplicate entry for {name}")
        if not isinstance(discord, dict) or any(discord.get(k) != part for k, part in
                zip(("channel", "platform", "arch", "build"), name[:-5].split("-"))):
            raise ValueError(f"wrong target for {name}")
        digest = entry.get("sha256")
        if entry.get("signed") is not True or not isinstance(digest, str) or not re.fullmatch("[0-9a-f]{64}", digest):
            raise ValueError(f"missing signature flag or checksum for {name}")
        entries[name] = entry
    return entries


def plan(paths, urgent=False, indexes=None):
    by_level = {}
    extra = set()
    targets = set()
    before, after = {}, {}
    paths = set(paths)
    if indexes is not None:
        before, after = map(map_entries, indexes)
        delta = {name for name in before.keys() | after.keys() if before.get(name) != after.get(name)}
        paths.update("maps/" + name for name in delta)
        if delta:
            paths.add("maps/index.json")
        if before.keys() - after.keys():
            extra.add("verify fallback for withdrawn maps")
    for path in sorted(paths):
        level, check = classify(path)
        if level:
            by_level.setdefault(level, []).append(path)
        if check:
            extra.add(check)
        if level == "L1" and path != "maps/index.json":
            targets.add(path.removeprefix("maps/")[:-5])
    if indexes is None and "maps/index.json" in by_level.get("L1", []):
        extra.add("compare map indexes to identify affected builds")
    # Keep the more specific checks too, even for a release with a higher level.
    tests = {level: list(TEST_FILES[level]) for level in sorted(by_level)}
    session_checks(paths, tests, extra)
    if "L2" in tests:
        tests["L2"].extend(interaction_checks(paths))
        tests["L2"].extend(user_plugin_checks(paths))
    startup_checks(paths, tests, extra)
    per_build = [map_checks(target, before, after) for target in sorted(targets)]
    withdrawn_only = bool(per_build) and all(row["action"] == "withdrawn" for row in per_build)
    checks = list(dict.fromkeys(check for level in sorted(by_level)
                                if level != "L1" or not withdrawn_only for check in CHECKS[level]))
    # Rebuilding embeds a new version into Cinder.exe. For a metadata or installer
    # change keep the existing client release and its signed files together.
    client = "review new client build" if "L3" in by_level else (
        "review runtime separately" if "L2" in by_level else "keep published client build")
    return {"windows_client": client, "level": max(by_level, default=None), "urgent": urgent, "map_targets": sorted(targets),
            "test_files": tests, "map_checks": per_build,
            "checks": checks + sorted(extra), "changes": by_level}


def changed(base, head):
    def commit(ref):
        return subprocess.check_output(["git", "rev-parse", "--verify", "--end-of-options", ref + "^{commit}"],
                                       cwd=ROOT, text=True).strip()

    # With rename detection off, both the old and new locations count.
    raw = subprocess.check_output(["git", "diff", "--no-renames", "--name-only", "-z", commit(base), commit(head), "--"], cwd=ROOT)
    return [p.decode("utf-8", "surrogateescape") for p in raw.split(bytes([0])) if p]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", help="compare this commit to --head")
    parser.add_argument("--head", help="defaults to HEAD")
    parser.add_argument("--map-indexes", nargs=2, type=Path, metavar=("OLD", "NEW"), help="compare two local published map indexes")
    parser.add_argument("--urgent", action="store_true", help="flag urgency independently of the level")
    parser.add_argument("paths", nargs="*", help="repository or download paths, with forward slashes")
    args = parser.parse_args()
    if (args.base and args.paths) or (args.head and not args.base) or not (args.base or args.paths or args.map_indexes):
        parser.error("give paths, --base REF [--head REF] or --map-indexes OLD NEW")
    paths = changed(args.base, args.head or "HEAD") if args.base else args.paths
    try:
        indexes = [json.loads(p.read_text(encoding="utf-8")) for p in args.map_indexes] if args.map_indexes else None
        print(json.dumps(plan(paths, args.urgent, indexes), indent=2))
    except (OSError, ValueError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
