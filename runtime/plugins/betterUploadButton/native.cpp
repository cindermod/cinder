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
// Linux: the same function and cell (composer_plus_clicked, composer_plus_bounds; cinder-scan). There
// is no mouse hook: an empty box over the chat bar (ui/ui_inject.cpp) hears the right presses there,
// and Phoenix's own "run this on the chat pane, if it is still there" (chat_pane_update) then looks at
// the button's place and calls plus_clicked with a plain click, as the button's own listener does.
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
bool click_actions_can_listen();                                                                  // ui/click_actions.cpp
bool click_actions_add_right_press(uint8_t* div, uint64_t data, void (*handler)(uint64_t data, float x, float y, void* window, void* app));
void ui_inject_watch_chat_bar(bool (*note)(uint64_t cx), void (*box)(uint8_t* div));                // ui/ui_inject.cpp
#endif

namespace {

using u64 = uint64_t;
using plus_t = u64(__fastcall*)(void* view, u64 count, void* window, void* cx);
plus_t g_plus_orig = nullptr;
int64_t g_bounds_cell = 0;   // composer_plus_bounds

bool enabled() {
    static ULONGLONG last = 0;
    static bool on = false;
    ULONGLONG now = GetTickCount64();
    if (now - last > 1000) { last = now; on = cinder_plugin_enabled("BetterUploadButton", false); }
    return on;
}

// The button's place in window pixels (x, y, w, h), as it was last drawn.
bool plus_bounds(const uint8_t* view, float b[4]) {
    if (!view) return false;
    SEH_TRY {
        const uint8_t* cell = *(const uint8_t* const*)(view + g_bounds_cell);
        if (!cell) return false;
        memcpy(b, cell + 0x10, 16);
        return b[2] > 0 && b[3] > 0 && b[2] < 200 && b[3] < 200;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
}
bool inside(const float b[4], float x, float y) { return x >= b[0] && y >= b[1] && x < b[0] + b[2] && y < b[1] + b[3]; }

#ifdef __linux__
using update_t = void (*)(const void* weak_pane, void* window, void* app, const void* env, const void* const* vtable);
update_t g_update = nullptr;
const uint8_t* g_pane_type = nullptr;   // ChatPaneView's TypeId, the end of its handles
uint8_t g_pane[0x20];                   // the last chat bar's pane (UI thread only): {id, weak pointer, TypeId}

struct RightPress { float x, y; };
// The closure: call(&env, pane, window, cx).
void open_menu(const RightPress* at, void* view, void* window, void* cx) {
    float b[4];
    if (!plus_bounds((const uint8_t*)view, b)) {
        static bool told = false;
        if (!told) { told = true; vp_log("BetterUploadButton: the + button's place can't be read, a right click does nothing"); }
        return;
    }
    if (!inside(b, at->x, at->y)) return;
    static bool logged = false;
    if (!logged) { logged = true; vp_log("BetterUploadButton: right press at %.0f,%.0f, + at %.0f,%.0f %.0fx%.0f", at->x, at->y, b[0], b[1], b[2], b[3]); }
    g_plus_orig(view, 1, window, cx);
}
const void* const kOpenMenu[6] = {nullptr, (void*)sizeof(RightPress), (void*)alignof(RightPress), (void*)&open_menu, (void*)&open_menu, (void*)&open_menu};

// `id`: the pane whose chat bar heard it.
void right_press(u64 id, float x, float y, void* window, void* app) {
    if (!enabled() || !window || !app || memcmp(g_pane, &id, sizeof id) != 0) return;
    const RightPress at{x, y};
    g_update(g_pane, window, app, &at, kOpenMenu);
}

bool copy_handle(u64 cx, uint8_t out[0x20]) {
    SEH_TRY { memcpy(out, (const uint8_t*)cx + 8, 0x20); return true; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}
// Each chat bar build, cx being the pane's Context {App, weak handle}: whether to listen.
bool on_chat_bar(u64 cx) {
    uint8_t h[0x20];
    if (!enabled() || !copy_handle(cx, h) || memcmp(h + 0x10, g_pane_type, 16) != 0) return false;
    memcpy(g_pane, h, sizeof h);
    return true;
}
void on_box(uint8_t* div) {
    u64 id;
    memcpy(&id, g_pane, sizeof id);
    click_actions_add_right_press(div, id, &right_press);
}

u64 plus_hook(void* view, u64 count, void* window, void* cx) {
    return g_plus_orig(view, enabled() && count == 1 ? 2 : count, window, cx);
}

bool start() {
    uint8_t* plus = cinder_symbol_opt("composer_plus_clicked");
    g_update = (update_t)cinder_symbol_opt("chat_pane_update");
    g_pane_type = cinder_symbol_opt("chat_pane_type_id");
    g_bounds_cell = cinder_field_opt("composer_plus_bounds", kNoField);
    // All of it or nothing: without the right click the menu could not be opened any more.
    if (!plus || !g_update || !g_pane_type || g_bounds_cell <= 0 || !click_actions_can_listen()) {
        vp_log("BetterUploadButton: the composer's + button not found on this build");
        return false;
    }
    MH_STATUS st = MH_CreateHook(plus, (void*)&plus_hook, (void**)&g_plus_orig);
    if (st == MH_OK) st = cinder_enable_hook(plus);
    if (st == MH_OK) ui_inject_watch_chat_bar(&on_chat_bar, &on_box);
    vp_log("BetterUploadButton: hook %s", MH_StatusToString(st));
    return st == MH_OK;
}
#else
using render_t = void*(__fastcall*)(void*, void*, void*, void*, u64, u64, u64, u64, u64, u64, u64, u64);
render_t g_render_orig = nullptr;
std::atomic<uint8_t*> g_view{nullptr};
std::atomic<ULONGLONG> g_right_at{0};
HHOOK g_mouse = nullptr;
int g_logs = 0;

LRESULT CALLBACK mouse_proc(int code, WPARAM msg, LPARAM lp) {
    if (code == HC_ACTION && msg == WM_RBUTTONDOWN && enabled()) {
        const MOUSEHOOKSTRUCT* m = (const MOUSEHOOKSTRUCT*)lp;
        POINT pt = m->pt;
        HWND w = m->hwnd;
        float b[4];
        if (w && ScreenToClient(w, &pt) && plus_bounds(g_view.load(), b)) {
            float scale = GetDpiForWindow(w) / 96.0f;
            float x = pt.x / scale, y = pt.y / scale;
            if (g_logs < 6) { g_logs++; vp_log("BetterUploadButton: right press at %.0f,%.0f, + at %.0f,%.0f %.0fx%.0f", x, y, b[0], b[1], b[2], b[3]); }
            if (inside(b, x, y)) {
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

bool start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return false;
    uint8_t* plus = cinder_symbol_opt("composer_plus_clicked");
    uint8_t* render = cinder_symbol_opt("composer_render");
    if (!plus || !render) { vp_log("BetterUploadButton: the composer's + button not found on this build"); return false; }
    g_bounds_cell = cinder_field("composer_plus_bounds", 0x410);
    if (g_bounds_cell == kNoField) { vp_log("BetterUploadButton: the + button's bounds not found on this build"); return false; }
    MH_STATUS st = MH_CreateHook(plus, (void*)&plus_hook, (void**)&g_plus_orig);
    if (st == MH_OK) st = cinder_enable_hook(plus);
    if (st == MH_OK) st = MH_CreateHook(render, (void*)&render_hook, (void**)&g_render_orig);
    if (st == MH_OK) st = cinder_enable_hook(render);
    vp_log("BetterUploadButton: hooks %s", MH_StatusToString(st));
    return st == MH_OK;
}

#endif

}  // namespace

static NativePatch reg{"BetterUploadButton", start, true};
