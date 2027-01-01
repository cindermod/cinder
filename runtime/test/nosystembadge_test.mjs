// Node test: NoSystemBadge. The work is native (plugins/noSystemBadge/native.cpp: the taskbar
// overlay set without its icon, and the tray loader's unread state read as the plain one), so this
// checks the definition is Vencord's, that start() clears a badge already shown, and that the native
// side is keyed to the plugin's name, changes only what it should (state 1 -> 0, an overlay with an
// icon), logs once and forces no redraw. patcher/tests/test_tray_icon_load.py checks the finder.
// Run: node runtime/test/nosystembadge_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { R, bootCinder, bundle, check, done } from "./harness.mjs";

let cleared = 0;
bootCinder({ now: () => 1000, pluginEnabled: () => true });
globalThis.VencordNative = { ...(globalThis.VencordNative ?? {}), pluginHelpers: { NoSystemBadge: { clearOverlay: () => { cleared++; return null; } } } };
const { default: Plugin } = await bundle("plugins/noSystemBadge/index.ts");

check("Vencord's definition", [Plugin.name, Plugin.description, Plugin.authors.map(a => a.name), Plugin.tags],
    ["NoSystemBadge", "Disables the taskbar and system tray unread count badge.", ["rushii"], ["Notifications", "Appearance"]]);
check("no settings (as Vencord's)", Plugin.settings ?? Plugin.options ?? null, null);
Plugin.start();
check("start() clears a badge already shown, once", cleared, 1);
check("no stop(): Phoenix's next update shows it again", typeof Plugin.stop, "undefined");

const native = fs.readFileSync(path.join(R, "plugins/noSystemBadge/native.cpp"), "utf8").replace(/\r/g, "");
check("native side registered under the plugin's name",
    [/static NativePatch reg\{"NoSystemBadge", install, true\}/.test(native), /static NativeHelper clear\{"NoSystemBadge", "clearOverlay", clear_overlay, true\}/.test(native),
     /constexpr char kPlugin\[\] = "NoSystemBadge";/.test(native)], [true, true, true]);
const decls = fs.readFileSync(path.join(R, "../patcher/cinder_symbols.py"), "utf8");
check("tray_icon_load: looked up by the plugin and declared for the patcher",
    [native.includes('cinder_symbol_opt("tray_icon_load")'), decls.includes('("tray_icon_load", "wl", "")')], [true, true]);

// Taskbar: the shell's SetOverlayIcon (vtable slot 18), found from a TaskbarList Cinder makes and releases.
check("SetOverlayIcon is slot 18 of ITaskbarList3", /constexpr size_t kSetOverlayIconSlot = 18;/.test(native), true);
check("the TaskbarList is released and its apartment left",
    [/tb->Release\(\);/.test(native), /if \(SUCCEEDED\(init\)\) CoUninitialize\(\);/.test(native)], [true, true]);
// The COM work only for users who turn the plugin on, and startup never waits long for it.
check("hooked when first on: at startup (at most 2 s) or from start()",
    [/if \(cinder_plugin_enabled\(kPlugin, false\)\) run_taskbar\(false, kHookWaitMs\);/.test(native), /constexpr DWORD kHookWaitMs = 2000;/.test(native),
     /run_taskbar\(true, 0\);/.test(native), /if \(!g_hook_tried\) \{\s*g_hook_tried = true;\s*hook_from\(tb\);/.test(native), /INFINITE/.test(native)],
    [true, true, true, true, false]);
const icons = fs.readFileSync(path.join(R, "ui/theme_icons.cpp"), "utf8").replace(/\r/g, "");
check("only an overlay with an icon is changed, to none, while the plugin is on, also when a theme has a badge",
    [/const bool hidden = icon && cinder_plugin_enabled\(kPlugin, false\);/.test(native), /return theme_icons_overlay\(self, hwnd, icon, description, hidden, g_overlay_orig\);/.test(native),
     /if \(!icon \|\| hidden\) return orig\(self, hwnd, nullptr, /.test(icons)], [true, true, true]);
check("an apartment-threaded TaskbarList (the object, not a COM proxy), its method in explorerframe.dll and pinned",
    [/CoInitializeEx\(nullptr, COINIT_APARTMENTTHREADED\)/.test(native), !/COINIT_MULTITHREADED/.test(native),
     /_wcsicmp\(base, L"explorerframe\.dll"\) != 0/.test(native), /GET_MODULE_HANDLE_EX_FLAG_PIN/.test(native)], [true, true, true, true]);
check("clearing sets the overlay of Phoenix's windows to none",
    [/EnumWindows\(&clear_window, \(LPARAM\)tb\)/.test(native), /->SetOverlayIcon\(h, nullptr, nullptr\);/.test(native), /wcscmp\(cls, L"Zed::Window"\) == 0/.test(native)], [true, true, true]);

// Tray: state 1 (unread) -> 0 (plain) in the stub's saved rdx (core/prehook.cpp: entry_rsp - 0x10).
check("only state 1 changes, to 0",
    [/const bool plain = \(rdx & 0xff\) == 1 && cinder_plugin_enabled\(kPlugin, false\);[\s\S]{0,160}if \(!plain\) return;/.test(native),
     /uintptr_t\* saved = \(uintptr_t\*\)\(entry_rsp - 0x10\);/.test(native), /\*saved &= ~\(uintptr_t\)0xff;/.test(native)],
    [true, true, true]);
const pre = fs.readFileSync(path.join(R, "core/prehook.cpp"), "utf8");
check("prehook stub saves rdx second (entry_rsp - 0x10)", /emit\(\{0x51, 0x52, 0x41, 0x50, 0x41, 0x51\}\);\s+\/\/ push rcx, rdx, r8, r9/.test(pre), true);

check("logs once per session for each", [/g_logged_taskbar\.exchange\(true\)/.test(native), /g_logged_tray\.exchange\(true\)/.test(native)], [true, true]);
check("forces no redraw", /request_redraw|refresh_windows|InvalidateRect|RedrawWindow/.test(native.replace(/^\s*\/\/.*$/gm, "")), false);
// Linux has a side of its own (test/nosystembadge_native_test.cpp runs it); on macOS its two functions aren't looked for.
check("a side for Linux, and nothing to hook on macOS", [/#else\n\/\/ \(macOS: neither function is found there yet/.test(native), /\("(?:tray_icon_load|app_badge_sum)", "\w*m/.test(decls)], [true, false]);
check("app_badge_sum: looked up on Linux and declared there", [native.includes('cinder_symbol_opt("app_badge_sum")'), decls.includes('("app_badge_sum", "l", "")')], [true, true]);

done();
