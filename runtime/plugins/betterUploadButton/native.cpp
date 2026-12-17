// BetterUploadButton: the composer's "+" uploads on a click and opens its menu on a right click,
// as Vencord's (which swaps the button's onClick and onDoubleClick).
//
// Phoenix (2.0.101321): the "+" ("ta-attach", in the composer render 0x6e371d5(out, view, ...))
// calls plus_clicked(view: &mut ChatPaneView, click_count, window, cx) 0x6e2a6a5, which uploads on
// a double click (count 2) and otherwise opens or closes the menu. A left click is passed on as a
// double click. The button only takes the left button; its bounds are kept in a cell at
// [view+0x410] (+0x10: origin x, y, size w, h in window pixels), which the menu is anchored to. A
// right press inside them is answered with a left click at the same spot, passed on as a plain
// click, so it opens the menu as before.
#include <windows.h>
#include "core/seh.h"
#include <atomic>
#include <cstdint>
#include <cstring>
#include "MinHook.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"

extern void vp_log(const char* fmt, ...);
extern uint8_t* cinder_exe_base();

namespace {

using u64 = uint64_t;
using plus_t = u64(__fastcall*)(void* view, u64 count, void* window, void* cx);
using render_t = void*(__fastcall*)(void*, void*, void*, void*, u64, u64, u64, u64, u64, u64, u64, u64);
plus_t g_plus_orig = nullptr;
render_t g_render_orig = nullptr;
std::atomic<uint8_t*> g_view{nullptr};
std::atomic<ULONGLONG> g_right_at{0};
HHOOK g_mouse = nullptr;
int g_logs = 0;

struct Fn { const char* sym; uintptr_t rva; uint8_t head[16]; };
const Fn kPlus = {"composer_plus_clicked", 0x6e2a6a5, {0x41,0x57,0x41,0x56,0x56,0x57,0x53,0x48,0x83,0xec,0x20,0x83,0x39,0x01,0x75,0x40}};
const Fn kRender = {"composer_render", 0x6e371d5, {0x55,0x41,0x57,0x41,0x56,0x41,0x55,0x41,0x54,0x56,0x57,0x53,0xb8,0x38,0x2c,0x00}};
constexpr size_t kBoundsCell = 0x410;

bool enabled() {
    static ULONGLONG last = 0;
    static bool on = false;
    ULONGLONG now = GetTickCount64();
    if (now - last > 1000) { last = now; on = cinder_plugin_enabled("BetterUploadButton", false); }
    return on;
}

bool plus_bounds(float b[4]) {
    uint8_t* view = g_view.load();
    if (!view) return false;
    SEH_TRY {
        const uint8_t* cell = *(const uint8_t* const*)(view + kBoundsCell);
        if (!cell) return false;
        memcpy(b, cell + 0x10, 16);
        return b[2] > 0 && b[3] > 0 && b[2] < 200 && b[3] < 200;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
}

LRESULT CALLBACK mouse_proc(int code, WPARAM msg, LPARAM lp) {
    if (code == HC_ACTION && msg == WM_RBUTTONDOWN && enabled()) {
        const MOUSEHOOKSTRUCT* m = (const MOUSEHOOKSTRUCT*)lp;
        POINT pt = m->pt;
        HWND w = m->hwnd;
        float b[4];
        if (w && ScreenToClient(w, &pt) && plus_bounds(b)) {
            float scale = GetDpiForWindow(w) / 96.0f;
            float x = pt.x / scale, y = pt.y / scale;
            if (g_logs < 6) { g_logs++; vp_log("BetterUploadButton: right press at %.0f,%.0f, + at %.0f,%.0f %.0fx%.0f", x, y, b[0], b[1], b[2], b[3]); }
            if (x >= b[0] && y >= b[1] && x < b[0] + b[2] && y < b[1] + b[3]) {
                g_right_at = GetTickCount64();
                LPARAM at = MAKELPARAM(pt.x, pt.y);
                PostMessageW(w, WM_LBUTTONDOWN, MK_LBUTTON, at);
                PostMessageW(w, WM_LBUTTONUP, 0, at);
                return 1;   // the right press itself goes nowhere
            }
        }
    }
    return CallNextHookEx(g_mouse, code, msg, lp);
}

void* __fastcall render_hook(void* out, void* view, void* a2, void* a3, u64 s0, u64 s1, u64 s2, u64 s3, u64 s4, u64 s5, u64 s6, u64 s7) {
    g_view = (uint8_t*)view;
    if (!g_mouse) {
        g_mouse = SetWindowsHookExW(WH_MOUSE, mouse_proc, nullptr, GetCurrentThreadId());
        vp_log("BetterUploadButton: right-click watch %s", g_mouse ? "on" : "FAILED");
    }
    return g_render_orig(out, view, a2, a3, s0, s1, s2, s3, s4, s5, s6, s7);
}

u64 __fastcall plus_hook(void* view, u64 count, void* window, void* cx) {
    if (!enabled()) return g_plus_orig(view, count, window, cx);
    if (GetTickCount64() - g_right_at.load() < 1500) { g_right_at = 0; return g_plus_orig(view, 1, window, cx); }
    return g_plus_orig(view, count == 1 ? 2 : count, window, cx);
}

uint8_t* find(uint8_t* exe, const Fn& f) {
    uint8_t* p = cinder_symbol_opt(f.sym);
    if (!p && memcmp(exe + f.rva, f.head, 16) == 0) p = exe + f.rva;
    return p;
}

void start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return;
    uint8_t* plus = find(exe, kPlus);
    uint8_t* render = find(exe, kRender);
    if (!plus || !render) { vp_log("BetterUploadButton: the composer's + button not found on this build"); return; }
    MH_STATUS st = MH_CreateHook(plus, (void*)&plus_hook, (void**)&g_plus_orig);
    if (st == MH_OK) st = MH_EnableHook(plus);
    if (st == MH_OK) st = MH_CreateHook(render, (void*)&render_hook, (void**)&g_render_orig);
    if (st == MH_OK) st = MH_EnableHook(render);
    vp_log("BetterUploadButton: hooks %s", MH_StatusToString(st));
}

}  // namespace

static NativePatch reg{"BetterUploadButton", start};
