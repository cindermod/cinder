// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// BetterUploadButton: the composer's "+" uploads on a click and opens its menu on a right click,
// as Vencord's (which swaps the button's onClick and onDoubleClick).
//
// Phoenix: the "+" ("ta-attach", in composer_render(out, view, ...)) calls
// plus_clicked(view: &mut ChatPaneView, click_count, window, cx) (composer_plus_clicked: 0x6e2a6a5
// on 2.0.101321, 0x7264390 on 2.0.101652), which uploads on a double click (count 2) and otherwise
// opens or closes the menu. A left click is passed on as a double click. The button only takes the
// left button; its bounds are kept in an Rc cell in the view (field composer_plus_bounds, 0x410 on
// both builds; +0x10: origin x, y, size w, h in window pixels), which the menu is anchored to. A
// right press inside them is answered with a left click at the same spot, passed on as a plain
// click, so it opens the menu as before.
//
// Linux: the same functions with the same arguments (scanner/src/finders/upload.rs). The right press
// and its release reach Phoenix as the left button's (platform/linux/input.cpp).
#include <windows.h>
#include "core/seh.h"
#include <atomic>
#include <cstdint>
#include <cstring>
#include "MinHook.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"

#include "core/log.h"
#include "core/hook_batch.h"
#ifdef __linux__
#include "platform/linux/input.h"

// composer_render's hook only notes its second argument, the view, and how many places were opened
// before (platform/linux/open_channel.cpp), and goes on to the function with every argument as it was,
// so the others don't matter. (r11 is free at a function's start.)
extern "C" {
extern __attribute__((visibility("hidden"))) std::atomic<uint32_t> cinder_places_opened;
__attribute__((visibility("hidden"))) std::atomic<uint32_t> cinder_plus_place{0};
__attribute__((visibility("hidden"))) std::atomic<uint8_t*> cinder_plus_view{nullptr};
__attribute__((visibility("hidden"))) void* cinder_plus_render = nullptr;   // the original
__attribute__((visibility("hidden"), naked)) void cinder_plus_render_hook() {
    __asm__("movq %rsi, cinder_plus_view(%rip)\n\t"
            "movl cinder_places_opened(%rip), %r11d\n\tmovl %r11d, cinder_plus_place(%rip)\n\t"
            "jmp *cinder_plus_render(%rip)");
}
}
#endif

namespace {

using u64 = uint64_t;
using plus_t = u64(__fastcall*)(void* view, u64 count, void* window, void* cx);
plus_t g_plus_orig = nullptr;
std::atomic<ULONGLONG> g_right_at{0};
int64_t g_bounds_cell = 0;   // composer_plus_bounds
int g_logs = 0;
#ifdef __linux__
std::atomic<uint8_t*>& g_view = cinder_plus_view;
#else
using render_t = void*(__fastcall*)(void*, void*, void*, void*, u64, u64, u64, u64, u64, u64, u64, u64);
render_t g_render_orig = nullptr;
std::atomic<uint8_t*> g_view{nullptr};
HHOOK g_mouse = nullptr;
#endif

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
#ifdef __linux__
    // Something else was opened since the "+" was drawn, and it may have none (Friends, a forum) or cover it (Settings):
    // what is at that place in the window now gets its right click. A chat draws its "+" again at the latest when the pointer comes to it.
    if (cinder_plus_place.load(std::memory_order_relaxed) != cinder_places_opened.load(std::memory_order_relaxed)) return false;
#endif
    SEH_TRY {
        const uint8_t* cell = *(const uint8_t* const*)(view + g_bounds_cell);
        if (!cell) return false;
#ifdef __linux__
        // An Rc: {strong, weak, value}, that nobody counts on any more once its view is gone.
        const uint64_t strong = *(const uint64_t*)cell, weak = *(const uint64_t*)(cell + 8);
        if (!strong || strong > 0xFFFF || !weak || weak > 0xFFFF) return false;
#endif
        memcpy(b, cell + 0x10, 16);
        return b[2] > 0 && b[3] > 0 && b[2] < 200 && b[3] < 200;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
}

// Whether a right press at x, y (window pixels) is on the "+".
bool on_plus(float x, float y) {
    float b[4];
    if (!enabled() || !plus_bounds(b)) return false;
    if (g_logs < 6) { g_logs++; vp_log("BetterUploadButton: right press at %.0f,%.0f, + at %.0f,%.0f %.0fx%.0f", x, y, b[0], b[1], b[2], b[3]); }
    if (!(x >= b[0] && y >= b[1] && x < b[0] + b[2] && y < b[1] + b[3])) return false;
    g_right_at = GetTickCount64();
    return true;
}

#ifndef __linux__
LRESULT CALLBACK mouse_proc(int code, WPARAM msg, LPARAM lp) {
    if (code == HC_ACTION && msg == WM_RBUTTONDOWN && enabled()) {
        const MOUSEHOOKSTRUCT* m = (const MOUSEHOOKSTRUCT*)lp;
        POINT pt = m->pt;
        HWND w = m->hwnd;
        if (w && ScreenToClient(w, &pt)) {
            float scale = GetDpiForWindow(w) / 96.0f;
            if (on_plus(pt.x / scale, pt.y / scale)) {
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
#endif

u64 __fastcall plus_hook(void* view, u64 count, void* window, void* cx) {
    if (!enabled()) return g_plus_orig(view, count, window, cx);
#ifdef __linux__
    // Without the right click nothing would open the menu any more: the "+" stays Discord's.
    if (!linux_right_click_as_left(&on_plus)) return g_plus_orig(view, count, window, cx);
#endif
    if (GetTickCount64() - g_right_at.load() < 1500) { g_right_at = 0; return g_plus_orig(view, 1, window, cx); }
    return g_plus_orig(view, count == 1 ? 2 : count, window, cx);
}

void start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return;
    uint8_t* plus = cinder_symbol_opt("composer_plus_clicked");
    uint8_t* render = cinder_symbol_opt("composer_render");
    if (!plus || !render) { vp_log("BetterUploadButton: the composer's + button not found on this build"); return; }
    g_bounds_cell = cinder_field("composer_plus_bounds", 0x410);
    if (g_bounds_cell == kNoField) { vp_log("BetterUploadButton: the + button's bounds not found on this build"); return; }
#ifdef __linux__
    if (!linux_right_click_as_left(&on_plus)) {
        cinder_symbol_opt("gpui_input");   // asked for here too: `cinder --status` names it when it is what is missing
        vp_log("BetterUploadButton: right clicks can't be rewritten on this build, the + button stays Discord's");
        return;
    }
    HookUnit both;   // a click that uploads, without the menu on a right click, would take the menu away
#endif
    MH_STATUS st = MH_CreateHook(plus, (void*)&plus_hook, (void**)&g_plus_orig);
    if (st == MH_OK) st = cinder_enable_hook(plus);
#ifdef __linux__
    if (st == MH_OK) st = MH_CreateHook(render, (void*)&cinder_plus_render_hook, &cinder_plus_render);
#else
    if (st == MH_OK) st = MH_CreateHook(render, (void*)&render_hook, (void**)&g_render_orig);
#endif
    if (st == MH_OK) st = cinder_enable_hook(render);
#ifdef __linux__
    if (st != MH_OK) cinder_hooks_unit_fail();
#endif
    vp_log("BetterUploadButton: hooks %s", MH_StatusToString(st));
}

}  // namespace

static NativePatch reg{"BetterUploadButton", start, true};
