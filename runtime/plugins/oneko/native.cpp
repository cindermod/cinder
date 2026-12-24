// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// oneko's window: a small one of Cinder's own that the mouse goes through, above Discord's, with the
// cat of cat.h in it. Nothing of Discord's is hooked or read, so it works on every build. It has no
// owner window: an owner in another thread would tie Discord's input to this one. So it is only shown
// while a window of Discord's is in front, and waits hidden otherwise.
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
#else
// Linux, macOS: no window for the cat yet. Recorded, so that the plugin's page says it does nothing here.
#include "core/plugins.h"
static NativePatch reg{"oneko", [] { return false; }, true};
#endif
