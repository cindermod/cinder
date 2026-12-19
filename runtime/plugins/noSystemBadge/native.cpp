// NoSystemBadge: no unread badge on the taskbar button, and the plain tray icon instead of the
// unread one, as Vencord's stubs out Discord's setBadge and setSystemTrayIcon.
//
// Taskbar: Phoenix puts its unread count on the taskbar button with ITaskbarList3::SetOverlayIcon
// (badges/badge-N.ico: 0x9f6bed3 -> the vtable call in 0x9cada2a on 2.0.101989, the taskbar object
// from its lazy getter 0x9e0fbca). The method is the shell's (explorerframe.dll), the same code for
// every TaskbarList object in the process: it is found from one Cinder makes and releases (on a
// thread of its own, in a single-threaded apartment: the class is ThreadingModel=Apartment, so a
// multithreaded apartment would get a COM proxy, whose methods are combase's generic thunks), and
// hooked there once. A method that is not in the class's own DLL (explorerframe.dll) is refused.
// While the plugin is on, an overlay that has an icon is set with none; clearing (no icon) passes
// as it is. Phoenix sets the
// badge again on its next unread change, so turning the plugin off shows it again then.
// When the plugin starts, the overlay of the last window Phoenix set one on is cleared once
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
#include "core/plugins.h"
#include "core/log.h"

#ifdef _WIN32
#include <windows.h>
#include <shobjidl.h>
#include <atomic>
#include <thread>
#include <cstdint>
#include "MinHook.h"
#include "core/prehook.h"
#include "core/settings.h"
#include "core/symbols.h"

namespace {

constexpr char kPlugin[] = "NoSystemBadge";
// CLSID_TaskbarList {56FDF344-FD6D-11d0-958A-006097C9A090}, here so uuid.lib is not needed.
constexpr GUID kClsidTaskbarList = {0x56fdf344, 0xfd6d, 0x11d0, {0x95, 0x8a, 0x00, 0x60, 0x97, 0xc9, 0xa0, 0x90}};
constexpr size_t kSetOverlayIconSlot = 18;   // IUnknown 3, ITaskbarList 5, ITaskbarList2 1, ITaskbarList3 9

using SetOverlayIconFn = HRESULT(STDMETHODCALLTYPE*)(ITaskbarList3* self, HWND hwnd, HICON icon, LPCWSTR description);
SetOverlayIconFn g_overlay_orig = nullptr;
void* g_overlay_fn = nullptr;
std::atomic<HWND> g_last_hwnd{nullptr};
std::atomic<bool> g_logged_taskbar{false}, g_logged_tray{false};

HRESULT STDMETHODCALLTYPE overlay_hook(ITaskbarList3* self, HWND hwnd, HICON icon, LPCWSTR description) {
    if (hwnd) g_last_hwnd.store(hwnd, std::memory_order_relaxed);
    if (icon && cinder_plugin_enabled(kPlugin, false)) {
        if (!g_logged_taskbar.exchange(true)) vp_log("NoSystemBadge: the taskbar badge was left out (logged once)");
        return g_overlay_orig(self, hwnd, nullptr, nullptr);
    }
    return g_overlay_orig(self, hwnd, icon, description);
}

// Runs fn(taskbar) on a new thread with its own single-threaded COM apartment (the object itself,
// not a proxy) and a TaskbarList it releases after; false when one could not be made.
template <typename F> bool with_taskbar(F fn) {
    struct Ctx { F* fn; bool ok; } ctx{&fn, false};
    HANDLE t = CreateThread(nullptr, 0, [](void* p) -> DWORD {
        Ctx* c = (Ctx*)p;
        HRESULT init = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
        ITaskbarList3* tb = nullptr;
        if (SUCCEEDED(CoCreateInstance(kClsidTaskbarList, nullptr, CLSCTX_INPROC_SERVER, __uuidof(ITaskbarList3), (void**)&tb)) && tb) {
            c->ok = (*c->fn)(tb);
            tb->Release();
        }
        if (SUCCEEDED(init)) CoUninitialize();
        return 0;
    }, &ctx, 0, nullptr);
    if (!t) return false;
    WaitForSingleObject(t, INFINITE);   // ctx lives on this stack
    CloseHandle(t);
    return ctx.ok;
}

void hook_taskbar() {
    void* fn = nullptr;
    // The method's DLL is pinned while the object still holds it, so COM never unloads the code the
    // hook patches (Phoenix makes its own TaskbarList only later, at its first badge or progress).
    with_taskbar([&](ITaskbarList3* tb) {
        void* m = (*(void***)tb)[kSetOverlayIconSlot];
        HMODULE dll = nullptr;
        if (!m || !GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT, (LPCWSTR)m, &dll))
            return false;
        wchar_t path[MAX_PATH] = {};
        GetModuleFileNameW(dll, path, MAX_PATH);
        const wchar_t* base = wcsrchr(path, L'\\');
        base = base ? base + 1 : path;
        if (_wcsicmp(base, L"explorerframe.dll") != 0) {   // a proxy (combase) or something else: not hooked
            vp_log("NoSystemBadge: SetOverlayIcon is in %ls, not explorerframe.dll; the taskbar badge stays", base);
            return false;
        }
        if (!GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_PIN, (LPCWSTR)m, &dll)) return false;
        fn = m;
        return true;
    });
    if (!fn) { vp_log("NoSystemBadge: SetOverlayIcon not found, the taskbar badge stays"); return; }
    MH_STATUS st = MH_CreateHook(fn, (void*)&overlay_hook, (void**)&g_overlay_orig);
    if (st == MH_OK) st = MH_EnableHook(fn);
    if (st == MH_OK) g_overlay_fn = fn;
    vp_log("NoSystemBadge: SetOverlayIcon hook: %s", MH_StatusToString(st));
}

// Tray: state 1 (unread) -> 0 (plain) for the loader's call. The stub saved rdx at entry_rsp - 0x10
// (core/prehook.cpp: it pushes rcx, rdx, r8, r9 below the return address).
void* g_tray_tramp = nullptr;
void __cdecl on_tray_load(uintptr_t, uintptr_t, uintptr_t rdx, uintptr_t, uintptr_t, uintptr_t entry_rsp) {
    if ((rdx & 0xff) != 1 || !cinder_plugin_enabled(kPlugin, false)) return;
    uintptr_t* saved = (uintptr_t*)(entry_rsp - 0x10);
    *saved &= ~(uintptr_t)0xff;
    if (!g_logged_tray.exchange(true)) vp_log("NoSystemBadge: the tray's unread icon was drawn as the plain one (logged once)");
}

void hook_tray() {
    uint8_t* exe = cinder_exe_base();
    uint8_t* fn = cinder_symbol_opt("tray_icon_load");
    if (!exe || !fn) { vp_log("NoSystemBadge: tray icon loader not found on this build, the tray's unread icon stays"); return; }
    void* stub = make_prehook_stub((void*)&on_tray_load, 0, &g_tray_tramp);
    if (!stub) { vp_log("NoSystemBadge: no pre-hook stub, the tray's unread icon stays"); return; }
    MH_STATUS st = MH_CreateHook(fn, stub, &g_tray_tramp);
    if (st == MH_OK) st = MH_EnableHook(fn);
    vp_log("NoSystemBadge: tray icon loader pre-hook @ +%#llx: %s", (unsigned long long)(fn - exe), MH_StatusToString(st));
}

void install() {
    hook_taskbar();
    hook_tray();
}

// index.ts start(): clears the badge Phoenix last set, if any, once. Afterwards the hook keeps it off.
// The shell call runs on a thread of its own, so the JS thread never waits on explorer.
nlohmann::json clear_overlay(const nlohmann::json&) {
    HWND hwnd = g_last_hwnd.load(std::memory_order_relaxed);
    if (!g_overlay_fn || !hwnd || !IsWindow(hwnd)) return false;
    std::thread([hwnd] {
        bool ok = with_taskbar([hwnd](ITaskbarList3* tb) { return SUCCEEDED(tb->HrInit()) && SUCCEEDED(tb->SetOverlayIcon(hwnd, nullptr, nullptr)); });
        if (!ok) vp_log("NoSystemBadge: clearing the taskbar badge failed");
    }).detach();
    return true;
}

}  // namespace

// Portable: the taskbar hook uses no Phoenix offsets (the shell's own method), and the tray hook
// only the loader from the map, whose use of the state register the patcher checks on each build
// (2.0.101321, 2.0.101652 and 2.0.101989).
static NativePatch reg{"NoSystemBadge", install, true};
static NativeHelper clear{"NoSystemBadge", "clearOverlay", clear_overlay, true};

#else
// Linux and macOS: nothing yet (no taskbar overlay; the tray loader is a Windows symbol).
static NativePatch reg{"NoSystemBadge", [] { vp_log("NoSystemBadge: Windows only for now, off on this platform"); }, true};
#endif
