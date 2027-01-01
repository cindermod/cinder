// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// ui/over_window.h on Linux.
//
// gpui's Window::draw_roots draws the window's view, then the menus and modals that were put off, the dragged item and
// the tooltip. What is painted when it returns goes into the same scene after all of them, so it is on top, with no
// element, layout or hitbox of its own: the mouse goes through it, and Discord's views are drawn from their caches.
// The mouse's place comes from Window::dispatch_event, which each input event goes through and which keeps it in the
// Window (field window_mouse). Both hooks cost one load while nothing is drawn over the window.
#include "ui/over_window.h"
#include <windows.h>
#include <atomic>
#include <cstdint>
#include <cstring>
#include "core/log.h"
#include "core/symbols.h"

void modal_redraw_once();   // ui/modal.cpp
void* modal_window();

namespace {

using DrawRoots = void (*)(void* window, void* app);
struct EventResult { uint64_t a, d; };   // DispatchEventResult, in eax and edx
using DispatchEvent = EventResult (*)(void* window, const void* input, void* app);

DrawRoots g_draw = nullptr;
DispatchEvent g_dispatch = nullptr;
size_t g_viewport = 0, g_mouse = 0;   // in the Window: its size and the mouse's place, two f32 each
std::atomic<const OverWindow*> g_over{nullptr};

bool main_window(void* window) {
    void* main = modal_window();   // null: not known yet, or closed
    return !main || main == window;
}

void tell_mouse(const OverWindow* over, void* window) {
    float at[2];
    memcpy(at, (const uint8_t*)window + g_mouse, sizeof at);
    over->mouse(at[0], at[1]);
}

void draw_hook(void* window, void* app) {
    g_draw(window, app);
    const OverWindow* over = g_over.load(std::memory_order_acquire);
    static const OverWindow* drawn = nullptr;
    if (drawn && drawn != over) drawn->gone();
    drawn = over;
    if (!over || !main_window(window)) return;
    float size[2];
    memcpy(size, (const uint8_t*)window + g_viewport, sizeof size);
    if (!(size[0] >= 1 && size[1] >= 1 && size[0] < 32768 && size[1] < 32768)) return;
    over->paint(window, size[0], size[1]);
    tell_mouse(over, window);   // (it may have been there before this was drawn)
}

EventResult dispatch_hook(void* window, const void* input, void* app) {
    const EventResult r = g_dispatch(window, input, app);
    const OverWindow* over = g_over.load(std::memory_order_acquire);
    if (over && main_window(window)) tell_mouse(over, window);
    return r;
}

size_t in_window(int64_t at) { return at > 0 && at < 0x10000 && at % 4 == 0 ? (size_t)at : 0; }

}  // namespace

bool over_window_install() {
    uint8_t* draw = cinder_symbol_opt("window_draw_roots");
    uint8_t* dispatch = cinder_symbol_opt("window_dispatch_event");
    g_viewport = in_window(cinder_field_opt("ui_window_viewport", 0));
    g_mouse = in_window(cinder_field_opt("window_mouse", 0));
    if (!draw || !dispatch || !g_viewport || !g_mouse) {
        vp_log("over window: off, not found on this build:%s%s%s%s", draw ? "" : " window_draw_roots", dispatch ? "" : " window_dispatch_event",
               g_viewport ? "" : " ui_window_viewport", g_mouse ? "" : " window_mouse");
        return false;
    }
    return cinder_hook("window_draw_roots", (void*)&draw_hook, (void**)&g_draw) &&
           cinder_hook("window_dispatch_event", (void*)&dispatch_hook, (void**)&g_dispatch);
}

void over_window_set(const OverWindow* what) {
    if (g_over.exchange(what, std::memory_order_acq_rel) != what) modal_redraw_once();
}

void over_window_redraw() { modal_redraw_once(); }
