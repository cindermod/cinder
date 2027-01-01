// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// On Windows, oneko's window: a small one of Cinder's own that the mouse goes through, above Discord's, with the
// cat of cat.h in it. Nothing of Discord's is hooked or read, so it works on every build. It has no
// owner window: an owner in another thread would tie Discord's input to this one. So it is only shown
// while a window of Discord's is in front, and waits hidden otherwise.
//
// On Linux the cat is drawn into Discord's own window, over everything (ui/over_window.h): a program can't place a window
// next to another one's on Wayland. When it moves is stroll.h's.
#if defined(_WIN32)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <memory>
#include <random>
#include "core/plugins.h"
#include "plugins/oneko/cat.h"
#include "plugins/oneko/runner.h"

#include "core/log.h"
#pragma comment(lib, "user32.lib")
#pragma comment(lib, "gdi32.lib")

namespace {

struct Stop {
    HANDLE event = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    ~Stop() { if (event) CloseHandle(event); }
    bool ok() const { return event != nullptr; }
    void set() { SetEvent(event); }
};
using Runner = oneko::Runner<Stop>;
Runner g_runner;

// The picture for UpdateLayeredWindow.
struct Canvas {
    HDC dc = CreateCompatibleDC(nullptr);
    HBITMAP bitmap = nullptr;
    HGDIOBJ before = nullptr;
    uint32_t* bits = nullptr;
    int scale = 0;
    bool size(int s) {
        if (s == scale) return bits != nullptr;
        drop();
        scale = s;
        BITMAPINFO bi{};
        bi.bmiHeader = {sizeof bi.bmiHeader, oneko::kSize * s, -oneko::kSize * s, 1, 32, BI_RGB, 0, 0, 0, 0, 0};
        void* p = nullptr;
        bitmap = dc ? CreateDIBSection(dc, &bi, DIB_RGB_COLORS, &p, nullptr, 0) : nullptr;
        bits = bitmap ? (uint32_t*)p : nullptr;
        if (bitmap) before = SelectObject(dc, bitmap);
        return bits != nullptr;
    }
    void drop() {
        if (bitmap) { SelectObject(dc, before); DeleteObject(bitmap); }
        bitmap = nullptr;
        bits = nullptr;
    }
    ~Canvas() { drop(); if (dc) DeleteDC(dc); }
};

// The window of Discord's that is in front and not minimised, or null.
HWND front() {
    HWND w = GetForegroundWindow();
    DWORD pid = 0;
    if (!w || !GetWindowThreadProcessId(w, &pid) || pid != GetCurrentProcessId()) return nullptr;
    HWND root = GetAncestor(w, GA_ROOTOWNER);
    if (root) w = root;
    wchar_t cls[32] = {};   // (not a window of Cinder's own)
    if (!GetClassNameW(w, cls, 32) || wcscmp(cls, L"Zed::Window") != 0) return nullptr;
    return IsWindowVisible(w) && !IsIconic(w) ? w : nullptr;
}

DWORD WINAPI walk(void* arg) {
    const std::unique_ptr<Runner::Ref> run((Runner::Ref*)arg);
    struct End { const Runner::Ref& run; ~End() { g_runner.ended(run); } } end{*run};
    // Positions in real pixels, on a screen with any scaling.
    SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    const std::vector<uint8_t> sheet = oneko::sheet();
    WNDCLASSW wc{};
    wc.lpfnWndProc = DefWindowProcW;
    wc.hInstance = GetModuleHandleW(nullptr);
    wc.lpszClassName = L"CinderOneko";
    RegisterClassW(&wc);   // (does nothing from the second time on)
    HWND win = sheet.empty() ? nullptr : CreateWindowExW(WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST,
        L"CinderOneko", L"", WS_POPUP, 0, 0, 1, 1, nullptr, nullptr, GetModuleHandleW(nullptr), nullptr);
    if (!win) {
        vp_log("oneko: no window for the cat (%lu)", GetLastError());
        (*run)->up.set_value(false);
        return 0;
    }
    (*run)->up.set_value(true);
    vp_log("oneko: the cat is there");
    {
        Canvas canvas;
        oneko::Cat cat;
        std::minstd_rand rng(GetTickCount());
        auto random = [&](int n) { return (int)(rng() % (unsigned)n); };
        bool shown = false;
        oneko::Picture drawn{-1, -1};
        int drawn_scale = 0;
        POINT at{};
        for (;;) {
            DWORD w = MsgWaitForMultipleObjects(1, &(*run)->stop.event, FALSE, 100, QS_ALLINPUT);
            if (w == WAIT_OBJECT_0 || w == WAIT_FAILED) break;
            MSG m;
            while (PeekMessageW(&m, nullptr, 0, 0, PM_REMOVE)) DispatchMessageW(&m);
            if (!IsWindow(win)) break;   // something closed it: the next "on" makes a new one
            if (w != WAIT_TIMEOUT) continue;
            HWND discord = front();
            RECT area;
            POINT corner{}, mouse;
            UINT dpi = discord ? GetDpiForWindow(discord) : 0;
            const int scale = oneko::scale_for(dpi);
            if (!dpi || !GetClientRect(discord, &area) || !ClientToScreen(discord, &corner) || area.right < 64 * scale || area.bottom < 64 * scale || !canvas.size(scale)) {
                if (shown) { ShowWindow(win, SW_HIDE); shown = false; }
                continue;
            }
            // As a page sees it: a mouse outside of the window was last seen where it left.
            if (GetCursorPos(&mouse)) {
                mouse.x -= corner.x;
                mouse.y -= corner.y;
                if (PtInRect(&area, mouse)) { cat.mouse_x = (double)mouse.x / scale; cat.mouse_y = (double)mouse.y / scale; }
            }
            cat.step((double)area.right / scale, (double)area.bottom / scale, random);
            const int side = oneko::kSize * scale;
            POINT to{corner.x + (LONG)std::lround((cat.x - 16) * scale), corner.y + (LONG)std::lround((cat.y - 16) * scale)};
            if (shown && cat.picture == drawn && drawn_scale == scale && to.x == at.x && to.y == at.y) continue;
            oneko::draw(sheet, cat.picture, scale, canvas.bits);
            SIZE size{side, side};
            POINT from{};
            BLENDFUNCTION blend{AC_SRC_OVER, 0, 255, AC_SRC_ALPHA};
            if (!UpdateLayeredWindow(win, nullptr, &to, &size, canvas.dc, &from, 0, &blend, ULW_ALPHA)) continue;
            drawn = cat.picture;
            drawn_scale = scale;
            at = to;
            if (!shown) { ShowWindow(win, SW_SHOWNOACTIVATE); shown = true; }
        }
    }
    DestroyWindow(win);
    return 0;
}

nlohmann::json show(const nlohmann::json& args) {
    const bool on = args.is_array() && !args.empty() && args[0].is_boolean() && args[0].get<bool>();
    if (!on) { g_runner.off(); return true; }
    return g_runner.on([](const Runner::Ref& run) {
        auto* arg = new Runner::Ref(run);
        HANDLE t = CreateThread(nullptr, 0, walk, arg, 0, nullptr);
        if (!t) { delete arg; return false; }
        CloseHandle(t);
        return true;
    });
}

}  // namespace

static NativeHelper h{"oneko", "show", show, true};

#elif defined(__linux__)
#include <atomic>
#include <cmath>
#include <map>
#include <memory>
#include <mutex>
#include <random>
#include <system_error>
#include <utility>
#include <vector>
#include <thread>
#include "core/inline_icons.h"
#include "core/log.h"
#include "core/plugins.h"
#include "core/symbols.h"
#include "core/features.h"
#include "core/thread_name.h"
#include "platform/linux/os.h"
#include "plugins/oneko/runner.h"
#include "plugins/oneko/stroll.h"
#include "ui/over_window.h"
#include "ui/ui_scale.h"

namespace {

struct Stop {
    oneko::Stroll stroll{&over_window_redraw, &os_app_focused, std::random_device{}()};
    bool ok() const { return true; }
    void set() { stroll.stop(); }
};
using Runner = oneko::Runner<Stop>;
Runner g_runner;
std::mutex g_mu;
Runner::Ref g_cat;   // the one that is drawn, under g_mu
std::atomic<bool> g_installed{false};

Runner::Ref cat() {
    std::lock_guard<std::mutex> lk(g_mu);
    return g_cat;
}

// The cat's pictures as Phoenix draws them, each made when it is first shown. Every pixel is 2 x 2: sharp on a screen at
// 100 % and 200 %, close to it between. UI thread.
constexpr int kScale = 2;
std::map<int, OwnPicture*> g_pictures;
const OwnPicture* picture(oneko::Picture p) {
    const auto [it, added] = g_pictures.try_emplace(p.row * oneko::kColumns + p.column, nullptr);
    if (added) {
        static const std::vector<uint8_t> sheet = oneko::sheet();
        std::vector<uint32_t> pixels(size_t(oneko::kSize * kScale) * (oneko::kSize * kScale));
        if (!sheet.empty()) {
            oneko::draw(sheet, p, kScale, pixels.data());
            it->second = own_picture(pixels.data(), oneko::kSize * kScale, oneko::kSize * kScale);
        }
    }
    return it->second;
}

void paint(void* window, float width, float height) {
    const Runner::Ref run = cat();
    if (!run) return;
    const float zoom = ui_scale();   // the cat walks as on a page: it, its steps and its window follow Discord's zoom
    const oneko::Stroll::Seen seen = run->stop.stroll.frame(width / zoom, height / zoom);
    const float side = (float)oneko::kSize * zoom, bounds[4] = {std::round((float)seen.x * zoom), std::round((float)seen.y * zoom), side, side};
    const OwnPicture* p = picture(seen.picture);
    if (!p || !own_picture_paint(p, window, bounds)) return;
    static const void* logged = nullptr;
    if (std::exchange(logged, run.get()) != run.get()) vp_log("oneko: the cat is there");
}
void gone() {
    for (const auto& [_, p] : g_pictures) own_picture_free(p);
    g_pictures.clear();
}
void mouse(float x, float y) {
    const float zoom = ui_scale();
    if (const Runner::Ref run = cat()) run->stop.stroll.mouse(x / zoom, y / zoom);
}
constexpr OverWindow kOver{&paint, &mouse, &gone};

nlohmann::json show(const nlohmann::json& args) {
    const bool on = args.is_array() && !args.empty() && args[0].is_boolean() && args[0].get<bool>();
    if (!on) {
        over_window_set(nullptr);
        { std::lock_guard<std::mutex> lk(g_mu); g_cat.reset(); }
        g_runner.off();
        return true;
    }
    if (!g_installed) return false;
    const bool there = g_runner.on([](const Runner::Ref& run) {
        try {
            std::thread([run] {
                cinder_thread_name("cinder-oneko");
                run->up.set_value(true);
                run->stop.stroll.run();
                g_runner.ended(run);
            }).detach();
        } catch (const std::system_error&) { return false; }
        std::lock_guard<std::mutex> lk(g_mu);
        g_cat = run;
        return true;
    });
    if (there) over_window_set(&kOver);
    return there;
}

void install() {
    // (all named here, so that the log and `cinder --status` say each one that is missing)
    const bool draw = cinder_symbol_opt("window_draw_roots"), events = cinder_symbol_opt("window_dispatch_event"), pictures = inline_pictures_on();
    g_installed = draw && events && pictures && over_window_install();
    cinder_feature_says(g_installed);
    if (!g_installed) vp_log("oneko: off, this version of Discord has no place for the cat that Cinder knows");
}

}  // namespace

static NativeHelper h{"oneko", "show", show, true};
static NativePatch reg{"oneko", install, true};
#endif
