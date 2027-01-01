// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// NoSystemBadge: no unread badge on the taskbar button, and the plain tray icon instead of the
// unread one, as Vencord's stubs out Discord's setBadge and setSystemTrayIcon (the tray: unread only;
// the in-call, muted and deafened icons stay).
//
// Taskbar: Phoenix puts its unread count on the taskbar button with ITaskbarList3::SetOverlayIcon
// (badges/badge-N.ico: 0x9f6bed3 -> the vtable call in 0x9cada2a on 2.0.101989, the taskbar object
// from its lazy getter 0x9e0fbca). The method is the shell's (explorerframe.dll), the same code for
// every TaskbarList object in the process: it is found from one Cinder makes and releases (on a
// thread of its own, in a single-threaded apartment: the class is ThreadingModel=Apartment, so a
// multithreaded apartment would get a COM proxy, whose methods are combase's generic thunks), and
// hooked there once. A method that is not in the class's own DLL (explorerframe.dll) is refused.
// That is done the first time the plugin is on: at startup if it is (waiting at most kHookWaitMs,
// then carrying on without), else when it is turned on. Users who never turn it on pay nothing.
// While the plugin is on, an overlay that has an icon is set with none; clearing (no icon) passes
// as it is. Phoenix sets the badge again on its next unread change, so turning the plugin off shows
// it again then. When the plugin starts, the overlays of Phoenix's windows are cleared once
// (clearOverlay, from index.ts).
//
// Tray: the tray icon loader (tray_icon_load, phxpatch._tray_icon_load) picks its file by a state
// byte in dl: 0 tray.png, 1 tray-unread.png, then connected, speaking, muted and deafened. The
// patcher checks that the loader reads that register only for the pick. A pre-hook stub
// (core/prehook.h) turns state 1 into 0 for that call while the plugin is on; the other states are
// left alone. Both callers (2.0.101989: 0x9b5ae69 when the tray icon is made, 0x9b5c9e8 on an
// update) work the state out from the tray's flags (in a call, speaking, muted, deafened, unread;
// unread is state 1 only outside a call) and keep the flags, not the state: the update path loads a
// new image only when the flags differ from the kept ones. So nothing keyed by the state sees the
// 1 -> 0 change, and turning the plugin on or off shows at Phoenix's next change of those flags.
//
// Linux (2.0.101989 to 2.0.102204; scanner/src/finders/theme_media.rs and badge.rs): the tray icon
// loader takes the same state in sil and only picks its picture by it. Its one hook is the themes'
// (platform/linux/theme_tray.cpp), which asks tray_state here first: 0 for 1. The number on the app's
// icon goes to the desktop as com.canonical.Unity.LauncherEntry's count, made from what all
// accounts' badges come to (app_badge_sum -> its kind in eax, 0 nothing, 1 a dot, 2 a count, and the
// count in edx), which nothing else asks. While the plugin is on the answer is nothing: the desktop
// is told to hide the count, as with no unread messages. Both show again at Phoenix's next change.
#include "core/features.h"
#include "core/plugins.h"
#include "core/log.h"

#ifdef _WIN32
#include <windows.h>
#include <shobjidl.h>
#include <atomic>
#include <mutex>
#include <cstdint>
#include "MinHook.h"
#include "core/prehook.h"
#include "core/settings.h"
#include "core/symbols.h"
#include "core/hook_batch.h"
#include "ui/theme_icons.h"

namespace {

constexpr char kPlugin[] = "NoSystemBadge";
// CLSID_TaskbarList {56FDF344-FD6D-11d0-958A-006097C9A090}, here so uuid.lib is not needed.
constexpr GUID kClsidTaskbarList = {0x56fdf344, 0xfd6d, 0x11d0, {0x95, 0x8a, 0x00, 0x60, 0x97, 0xc9, 0xa0, 0x90}};
// 3 IUnknown + 5 ITaskbarList + 1 ITaskbarList2 + SetProgressValue..ThumbBarSetImageList (9 of
// ITaskbarList3's 12): SetOverlayIcon is 18.
constexpr size_t kSetOverlayIconSlot = 18;
constexpr DWORD kHookWaitMs = 2000;

using SetOverlayIconFn = HRESULT(STDMETHODCALLTYPE*)(ITaskbarList3* self, HWND hwnd, HICON icon, LPCWSTR description);
SetOverlayIconFn g_overlay_orig = nullptr;
void* g_overlay_fn = nullptr;
std::atomic<bool> g_logged_taskbar{false}, g_logged_tray{false};

// What isn't hidden goes on to the theme that is on, which can have a badge of its own (ui/theme_icons.h).
HRESULT STDMETHODCALLTYPE overlay_hook(ITaskbarList3* self, HWND hwnd, HICON icon, LPCWSTR description) {
    const bool hidden = icon && cinder_plugin_enabled(kPlugin, false);
    if (hidden && !g_logged_taskbar.exchange(true)) vp_log("NoSystemBadge: the taskbar badge was left out (logged once)");
    return theme_icons_overlay(self, hwnd, icon, description, hidden, g_overlay_orig);
}

// Hooks SetOverlayIcon from `tb`. The method's DLL is pinned (COM never unloads the code the hook
// patches).
void hook_from(ITaskbarList3* tb) {
    void* m = (*(void***)tb)[kSetOverlayIconSlot];
    HMODULE dll = nullptr;
    if (!m || !GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT, (LPCWSTR)m, &dll)) {
        vp_log("NoSystemBadge: SetOverlayIcon not found, the taskbar badge stays");
        return;
    }
    wchar_t path[MAX_PATH] = {};
    GetModuleFileNameW(dll, path, MAX_PATH);
    const wchar_t* base = wcsrchr(path, L'\\');
    base = base ? base + 1 : path;
    if (_wcsicmp(base, L"explorerframe.dll") != 0) {   // a proxy (combase) or something else: not hooked
        vp_log("NoSystemBadge: SetOverlayIcon is in %ls, not explorerframe.dll; the taskbar badge stays", base);
        return;
    }
    if (!GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_PIN, (LPCWSTR)m, &dll)) return;
    MH_STATUS st = MH_CreateHook(m, (void*)&overlay_hook, (void**)&g_overlay_orig);
    if (st == MH_OK) st = cinder_enable_hook(m, "SetOverlayIcon");
    if (st == MH_OK) g_overlay_fn = m;
    vp_log("NoSystemBadge: SetOverlayIcon hook: %s", MH_StatusToString(st));
}

// Phoenix's top-level windows (gpui's "Zed::Window" class): their overlays set to none.
BOOL CALLBACK clear_window(HWND h, LPARAM tb) {
    DWORD pid = 0;
    wchar_t cls[32];
    if (GetWindowThreadProcessId(h, &pid) && pid == GetCurrentProcessId() && GetClassNameW(h, cls, 32) && wcscmp(cls, L"Zed::Window") == 0)
        ((ITaskbarList3*)tb)->SetOverlayIcon(h, nullptr, nullptr);
    return TRUE;
}

// The taskbar work, on a thread of its own with a single-threaded COM apartment (the object itself,
// not a proxy) and a TaskbarList it releases after: hooks SetOverlayIcon the first time, then
// (p != null) clears the overlays already shown.
std::mutex g_work_mu;
bool g_hook_tried = false;
DWORD WINAPI taskbar_work(void* p) {
    std::lock_guard<std::mutex> lk(g_work_mu);
    HRESULT init = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
    ITaskbarList3* tb = nullptr;
    if (SUCCEEDED(CoCreateInstance(kClsidTaskbarList, nullptr, CLSCTX_INPROC_SERVER, __uuidof(ITaskbarList3), (void**)&tb)) && tb) {
        if (!g_hook_tried) {
            g_hook_tried = true;
            hook_from(tb);
        }
        if (p && g_overlay_fn && SUCCEEDED(tb->HrInit())) EnumWindows(&clear_window, (LPARAM)tb);
        tb->Release();
    } else if (!g_hook_tried) {
        g_hook_tried = true;
        vp_log("NoSystemBadge: no TaskbarList, the taskbar badge stays");
    }
    if (SUCCEEDED(init)) CoUninitialize();
    return 0;
}

// Starts the taskbar work; waits at most wait_ms (0: not at all) for it.
void run_taskbar(bool clear, DWORD wait_ms) {
    HANDLE t = CreateThread(nullptr, 0, &taskbar_work, clear ? (void*)1 : nullptr, 0, nullptr);
    if (!t) return;
    if (wait_ms && WaitForSingleObject(t, wait_ms) == WAIT_TIMEOUT)
        vp_log("NoSystemBadge: the taskbar is slow to answer; carrying on, the badge hook comes when it does");
    CloseHandle(t);
}

// Tray: state 1 (unread) -> 0 (plain) for the loader's call. The stub saved rdx at entry_rsp - 0x10
// (core/prehook.cpp: it pushes rcx, rdx, r8, r9 below the return address).
void* g_tray_tramp = nullptr;
void __cdecl on_tray_load(uintptr_t, uintptr_t, uintptr_t rdx, uintptr_t, uintptr_t, uintptr_t entry_rsp) {
    const bool plain = (rdx & 0xff) == 1 && cinder_plugin_enabled(kPlugin, false);
    theme_icons_tray_state(plain ? 0 : (int)(rdx & 0xff));   // (a theme's icon for the state that is shown)
    if (!plain) return;
    uintptr_t* saved = (uintptr_t*)(entry_rsp - 0x10);
    *saved &= ~(uintptr_t)0xff;
    if (!g_logged_tray.exchange(true)) vp_log("NoSystemBadge: the tray's unread icon was drawn as the plain one (logged once)");
}

bool g_tray_in = false;
void hook_tray() {
    if (g_tray_in) return;
    uint8_t* exe = cinder_exe_base();
    uint8_t* fn = cinder_symbol_opt("tray_icon_load");
    if (!exe || !fn) { vp_log("NoSystemBadge: tray icon loader not found on this build, the tray's unread icon stays"); return; }
    void* stub = make_prehook_stub((void*)&on_tray_load, 0, &g_tray_tramp);
    if (!stub) { vp_log("NoSystemBadge: no pre-hook stub, the tray's unread icon stays"); return; }
    MH_STATUS st = MH_CreateHook(fn, stub, &g_tray_tramp);
    if (st == MH_OK) st = cinder_enable_hook(fn);
    g_tray_in = st == MH_OK;
    vp_log("NoSystemBadge: tray icon loader pre-hook @ +%#llx: %s", (unsigned long long)(fn - exe), MH_StatusToString(st));
}

void install() {
    hook_tray();
    cinder_feature_says(true);   // the taskbar needs nothing of Discord's, and its hook may come later
    if (cinder_plugin_enabled(kPlugin, false)) run_taskbar(false, kHookWaitMs);   // else when turned on
}

// index.ts start(): hooks SetOverlayIcon if that was not done yet, and clears the badges already
// shown, once; afterwards the hook keeps them off. On a thread of its own: the JS thread never waits
// on explorer.
nlohmann::json clear_overlay(const nlohmann::json&) {
    run_taskbar(true, 0);
    return nullptr;
}

}  // namespace

// For a theme's icons (ui/theme_icons.cpp): the same two hooks, the tray's before Discord makes its tray icon.
bool tray_state_hook() { hook_tray(); return g_tray_in; }
void taskbar_overlay_hook() { run_taskbar(false, 0); }

// Portable: the taskbar hook uses no Phoenix offsets (the shell's own method), and the tray hook
// only the loader from the map, whose use of the state register the patcher checks on each build
// (2.0.101321, 2.0.101652 and 2.0.101989).
static NativePatch reg{"NoSystemBadge", install, true};
static NativeHelper clear{"NoSystemBadge", "clearOverlay", clear_overlay, true};

#else
// (macOS: neither function is found there yet, so nothing goes in.)
#include <windows.h>
#include <atomic>
#include <cstdint>
#include "MinHook.h"
#include "core/settings.h"
#include "core/symbols.h"
#include "ui/theme_icons.h"

namespace {

constexpr char kPlugin[] = "NoSystemBadge";
std::atomic<bool> g_logged_count{false}, g_logged_tray{false};

int tray_state(int state) {
    if (state != 1 || !cinder_plugin_enabled(kPlugin, false)) return state;
    if (!g_logged_tray.exchange(true)) vp_log("NoSystemBadge: the tray's unread icon was drawn as the plain one (logged once)");
    return 0;
}

struct Badge { uint64_t kind, count; };   // u32 each, in eax and edx
using sum_t = Badge (*)(void* badges);
sum_t g_sum_orig = nullptr;

Badge sum_hook(void* badges) {
    Badge b = g_sum_orig(badges);   // it also frees the list it is given
    if ((uint32_t)b.kind == 0 || !cinder_plugin_enabled(kPlugin, false)) return b;
    if (!g_logged_count.exchange(true)) vp_log("NoSystemBadge: the count on the app's icon was left out (logged once)");
    return {0, 0};
}

// Each alone: without one, the other still works.
void start() {
    if (!cinder_exe_base()) return;
    uint8_t* load = cinder_symbol_unchecked("tray_icon_load");   // (the themes' hook is in already, so its first bytes aren't Discord's)
    if (load && theme_icons_tray_shows(&tray_state)) cinder_features::hooked(load);   // (this plugin's as well, for cinder --status)
    else vp_log("NoSystemBadge: tray icon loader not found on this build, the tray's unread icon stays");
    if (cinder_symbol_opt("app_badge_sum")) cinder_hook("app_badge_sum", (void*)&sum_hook, (void**)&g_sum_orig);
    else vp_log("NoSystemBadge: the app icon's count not found on this build, it stays");
}

}  // namespace

// Portable: no offsets, only the two functions of the map and their arguments and answers.
static NativePatch reg{"NoSystemBadge", start, true};

#endif
