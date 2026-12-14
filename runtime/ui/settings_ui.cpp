// Cinder Settings window. Runs on its own thread with its own message loop, so it never
// touches or blocks Phoenix's threads; every entry point (thread, window procs, start) is
// SEH-guarded so a bug here disables the window instead of crashing Phoenix.
// Everything is custom-drawn (GDI text + GDI+ shapes) in Discord's dark palette, and laid
// out from the plugin registry: one card per plugin with an enable switch, click to expand
// its options. Paint records clickable rects ("hits"); input just looks them up.
#include "ui/settings_ui.h"
#include "core/plugins.h"
#include "core/settings.h"
#include <windows.h>
#include <windowsx.h>
#include <shellapi.h>
#include <dwmapi.h>
#include <gdiplus.h>
#include <atomic>
#include <cctype>
#include <cstring>
#include <cwctype>
#include <string>
#include <vector>

#pragma comment(lib, "user32.lib")
#pragma comment(lib, "gdi32.lib")
#pragma comment(lib, "shell32.lib")
#pragma comment(lib, "dwmapi.lib")
#pragma comment(lib, "gdiplus.lib")

void vp_log(const char* fmt, ...);

using json = nlohmann::json;

namespace {

constexpr int kHotkeyId = 0xC1D0;
constexpr UINT kMsgShow = WM_APP + 1;
constexpr UINT_PTR kTimerId = 1;
const wchar_t kWndClass[] = L"CinderSettings";
const wchar_t kHostClass[] = L"CinderSettingsHost";

// Discord dark theme
constexpr COLORREF kBg = RGB(0x31, 0x33, 0x38), kCard = RGB(0x2b, 0x2d, 0x31), kCardHover = RGB(0x2e, 0x30, 0x35),
                   kTitlebar = RGB(0x1e, 0x1f, 0x22), kDivider = RGB(0x3f, 0x41, 0x47), kHeader = RGB(0xf2, 0xf3, 0xf5),
                   kText = RGB(0xdb, 0xde, 0xe1), kSubtle = RGB(0xb5, 0xba, 0xc1), kMuted = RGB(0x94, 0x9b, 0xa4),
                   kAccent = RGB(0x58, 0x65, 0xf2), kOff = RGB(0x80, 0x84, 0x8e), kKnob = RGB(0xff, 0xff, 0xff),
                   kScrollbar = RGB(0x1a, 0x1b, 0x1e), kError = RGB(0xf2, 0x3f, 0x43);

HINSTANCE g_inst;
std::atomic<HWND> g_host{};
HWND g_wnd;
LONG g_started;
std::atomic<bool> g_show_pending{false};
std::atomic<int> g_expand_pending{-1};

enum HitKind { kEnable, kExpand, kOption };
struct Hit { RECT r; HitKind kind; int plugin, option; };

struct {
    UINT dpi = 96;
    HFONT title{}, name{}, body{}, label{}, caption{};
    int scroll = 0, content = 0, view = 0;
    std::vector<char> expanded;
    std::vector<Hit> hits;
    POINT mouse{-1, -1};   // client coords, (-1,-1) when outside
    int hover = -1, pressed = -1;
    unsigned gen = 0;
    bool write_failed = false, tracking = false;
} S;

int px(int v) { return MulDiv(v, (int)S.dpi, 96); }

std::wstring widen(const std::string& s) {
    int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), nullptr, 0);
    std::wstring w(n, L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), w.data(), n);
    return w;
}

// "showDeleted" -> "Show Deleted", like Vencord's wordsToTitle(wordsFromCamel(key))
std::wstring title_of(const char* key) {
    std::wstring s;
    for (const char* c = key; *c; c++) {
        if (c == key) s += (wchar_t)towupper((unsigned char)*c);
        else { if (isupper((unsigned char)*c)) s += L' '; s += (wchar_t)*c; }
    }
    return s;
}

// ---- settings access
bool enabled_of(const PluginDef& p) { return cinder_setting_bool(p.name, "enabled", p.enabledByDefault); }

json value_of(const PluginDef& p, const PluginOption& o) {
    json v = cinder_setting(p.name, o.key);
    bool ok = o.type == OptionType::Boolean ? v.is_boolean()
            : o.type == OptionType::Number  ? v.is_number()
            : o.type == OptionType::String  ? v.is_string()
                                            : !v.is_null();
    return ok ? v : o.def;
}

// ---- fonts and drawing helpers
HFONT make_font(int size, const wchar_t* face, int weight = FW_NORMAL) {
    return CreateFontW(-px(size), 0, 0, 0, weight, 0, 0, 0, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS,
                       CLEARTYPE_QUALITY, DEFAULT_PITCH, face);
}

void free_fonts() {
    for (HFONT* f : {&S.title, &S.name, &S.body, &S.label, &S.caption})
        if (*f) { DeleteObject(*f); *f = nullptr; }
}

void make_fonts() {
    free_fonts();
    S.title = make_font(20, L"Segoe UI", FW_BOLD);
    S.name = make_font(16, L"Segoe UI Semibold");
    S.label = make_font(15, L"Segoe UI Semibold");
    S.body = make_font(14, L"Segoe UI");
    S.caption = make_font(13, L"Segoe UI");
}

int text_h(HDC dc, HFONT f, const std::wstring& s, int width) {
    SelectObject(dc, f);
    RECT r{0, 0, width, 0};
    DrawTextW(dc, s.c_str(), -1, &r, DT_CALCRECT | DT_WORDBREAK | DT_NOPREFIX);
    return r.bottom;
}

void text(HDC dc, HFONT f, COLORREF c, const std::wstring& s, RECT r, UINT flags = DT_WORDBREAK) {
    SelectObject(dc, f);
    SetTextColor(dc, c);
    DrawTextW(dc, s.c_str(), -1, &r, flags | DT_NOPREFIX);
}

Gdiplus::Color gp(COLORREF c) { return Gdiplus::Color(255, GetRValue(c), GetGValue(c), GetBValue(c)); }

void round_rect(Gdiplus::Graphics& g, COLORREF c, int x, int y, int w, int h, int r) {
    Gdiplus::GraphicsPath path;
    int d = r * 2;
    path.AddArc(x, y, d, d, 180, 90);
    path.AddArc(x + w - d, y, d, d, 270, 90);
    path.AddArc(x + w - d, y + h - d, d, d, 0, 90);
    path.AddArc(x, y + h - d, d, d, 90, 90);
    path.CloseFigure();
    Gdiplus::SolidBrush b(gp(c));
    g.FillPath(&b, &path);
}

// Discord-style switch: pill track, white knob with a check (on) or cross (off).
RECT draw_switch(Gdiplus::Graphics& g, int x, int y, bool on) {
    int w = px(40), h = px(24), d = h - px(6), ky = y + px(3), kx = on ? x + w - px(3) - d : x + px(3);
    COLORREF track = on ? kAccent : kOff;
    round_rect(g, track, x, y, w, h, h / 2);
    Gdiplus::SolidBrush knob(gp(kKnob));
    g.FillEllipse(&knob, kx, ky, d, d);
    Gdiplus::Pen pen(gp(track), (Gdiplus::REAL)px(2));
    pen.SetStartCap(Gdiplus::LineCapRound);
    pen.SetEndCap(Gdiplus::LineCapRound);
    Gdiplus::REAL cx = kx + d / 2.0f, cy = ky + d / 2.0f, u = d / 6.0f;
    if (on) {
        Gdiplus::PointF pts[] = {{cx - 1.6f * u, cy}, {cx - 0.4f * u, cy + 1.2f * u}, {cx + 1.7f * u, cy - 1.2f * u}};
        g.DrawLines(&pen, pts, 3);
    } else {
        g.DrawLine(&pen, cx - 1.2f * u, cy - 1.2f * u, cx + 1.2f * u, cy + 1.2f * u);
        g.DrawLine(&pen, cx - 1.2f * u, cy + 1.2f * u, cx + 1.2f * u, cy - 1.2f * u);
    }
    return {x, y, x + w, y + h};
}

void draw_chevron(Gdiplus::Graphics& g, int cx, int cy, bool up) {
    Gdiplus::Pen pen(gp(kMuted), (Gdiplus::REAL)px(2));
    pen.SetStartCap(Gdiplus::LineCapRound);
    pen.SetEndCap(Gdiplus::LineCapRound);
    pen.SetLineJoin(Gdiplus::LineJoinRound);
    Gdiplus::REAL s = (Gdiplus::REAL)px(5), dy = up ? -s / 2 : s / 2;
    Gdiplus::PointF pts[] = {{cx - s, cy - dy}, {(Gdiplus::REAL)cx, cy + dy}, {cx + s, cy - dy}};
    g.DrawLines(&pen, pts, 3);
}

void add_hit(RECT r, HitKind kind, int plugin, int option = -1) { S.hits.push_back({r, kind, plugin, option}); }

int hit_at(POINT pt) {
    for (size_t i = 0; i < S.hits.size(); i++)
        if (PtInRect(&S.hits[i].r, pt)) return (int)i;
    return -1;
}

// ---- layout + paint (one pass: draws and records hit rects)
void draw(HDC dc, int W, int H) {
    S.gen = cinder_settings_generation();
    S.hits.clear();
    HBRUSH bg = CreateSolidBrush(kBg);
    RECT all{0, 0, W, H};
    FillRect(dc, &all, bg);
    DeleteObject(bg);
    SetBkMode(dc, TRANSPARENT);
    Gdiplus::Graphics g(dc);
    g.SetSmoothingMode(Gdiplus::SmoothingModeAntiAlias);
    g.SetPixelOffsetMode(Gdiplus::PixelOffsetModeHalf);

    const int pad = px(24), x0 = pad, x1 = W - pad, ip = px(16), sw = px(40), sh = px(24);
    int y = pad - S.scroll;
    text(dc, S.title, kHeader, L"Plugins", {x0, y, x1, y + px(40)}, DT_SINGLELINE);
    y += text_h(dc, S.title, L"Plugins", x1 - x0) + px(4);
    std::wstring sub = S.write_failed ? L"Could not write settings.json - the change applies until Phoenix restarts."
                                      : L"Changes are saved to settings.json right away. Ctrl+Shift+F10 opens this window.";
    text(dc, S.caption, S.write_failed ? kError : kMuted, sub, {x0, y, x1, y + px(200)});
    y += text_h(dc, S.caption, sub, x1 - x0) + px(20);

    const auto& plugins = cinder_plugins();
    S.expanded.resize(plugins.size(), 0);
    for (int i = 0; i < (int)plugins.size(); i++) {
        const PluginDef& p = plugins[i];
        const bool open = S.expanded[i], on = enabled_of(p);
        const int tx0 = x0 + ip, tx1 = x1 - ip - sw - px(44);   // text column; right side: chevron + switch
        std::wstring name = widen(p.name), desc = widen(p.description), meta = L"by ";
        for (size_t a = 0; a < p.authors.size(); a++) meta += (a ? L", " : L"") + widen(p.authors[a]);
        meta += L"  \x00b7  " + std::to_wstring(p.options.size()) + (p.options.size() == 1 ? L" setting" : L" settings");
        const int nh = text_h(dc, S.name, name, tx1 - tx0), dh = text_h(dc, S.body, desc, tx1 - tx0),
                  mh = text_h(dc, S.caption, meta, tx1 - tx0);
        const int head = ip + nh + px(4) + dh + px(6) + mh + ip;

        // option rows: label + description on the left, control on the right
        const int ox1 = x1 - ip - sw - px(16), gap = px(16);
        std::vector<int> rows;
        int body = 0;
        if (open) {
            body = ip;
            for (const PluginOption& o : p.options) {
                int lh = text_h(dc, S.label, title_of(o.key), ox1 - tx0), odh = text_h(dc, S.caption, widen(o.description), ox1 - tx0);
                int row = lh + px(2) + odh;
                rows.push_back(row < sh ? sh : row);
                body += rows.back() + gap;
            }
            body += ip - gap;
        }

        const RECT header{x0, y, x1, y + head};
        const bool hot = PtInRect(&header, S.mouse);
        round_rect(g, hot ? kCardHover : kCard, x0, y, x1 - x0, head + body, px(8));
        int ny = y + ip;
        text(dc, S.name, kHeader, name, {tx0, ny, tx1, ny + nh});
        text(dc, S.body, kSubtle, desc, {tx0, ny + nh + px(4), tx1, ny + nh + px(4) + dh});
        text(dc, S.caption, kMuted, meta, {tx0, ny + nh + px(4) + dh + px(6), tx1, y + head});
        RECT swr = draw_switch(g, x1 - ip - sw, ny + (nh - sh) / 2, on);
        draw_chevron(g, swr.left - px(22), ny + nh / 2, open);
        InflateRect(&swr, px(6), px(6));
        add_hit(swr, kEnable, i);   // before the header so the switch wins
        add_hit(header, kExpand, i);

        if (open) {
            HPEN pen = CreatePen(PS_SOLID, 1, kDivider);
            HGDIOBJ old = SelectObject(dc, pen);
            MoveToEx(dc, tx0, y + head, nullptr);
            LineTo(dc, x1 - ip, y + head);
            SelectObject(dc, old);
            DeleteObject(pen);
            int oy = y + head + ip;
            for (int j = 0; j < (int)p.options.size(); j++) {
                const PluginOption& o = p.options[j];
                std::wstring label = title_of(o.key), odesc = widen(o.description);
                int lh = text_h(dc, S.label, label, ox1 - tx0);
                text(dc, S.label, kText, label, {tx0, oy, ox1, oy + lh});
                text(dc, S.caption, kMuted, odesc, {tx0, oy + lh + px(2), ox1, oy + rows[j]});
                json v = value_of(p, o);
                switch (o.type) {
                case OptionType::Boolean:
                    draw_switch(g, x1 - ip - sw, oy + (rows[j] - sh) / 2, v.get<bool>());
                    break;
                default:   // String/Number/Select: shown read-only until they get their own editors
                    text(dc, S.body, kMuted, widen(v.is_string() ? v.get<std::string>() : v.dump()),
                         {ox1, oy, x1 - ip, oy + rows[j]}, DT_SINGLELINE | DT_RIGHT | DT_VCENTER | DT_END_ELLIPSIS);
                    break;
                }
                add_hit({x0, oy - gap / 2, x1, oy + rows[j] + gap / 2}, kOption, i, j);
                oy += rows[j] + gap;
            }
        }
        y += head + body + px(12);
    }
    S.content = y + S.scroll - px(12) + pad;
    S.view = H;

    if (S.content > H) {   // scrollbar thumb
        int th = H * H / S.content, tw = px(6);
        if (th < px(32)) th = px(32);
        int ty = (int)((long long)S.scroll * (H - th) / (S.content - H));
        round_rect(g, kScrollbar, W - tw - px(4), ty + px(2), tw, th - px(4), tw / 2);
    }
}

int max_scroll() { return S.content > S.view ? S.content - S.view : 0; }

void scroll_to(HWND w, int v) {
    int m = max_scroll();
    v = v < 0 ? 0 : v > m ? m : v;
    if (v != S.scroll) { S.scroll = v; InvalidateRect(w, nullptr, FALSE); }
}

void paint(HWND w) {
    PAINTSTRUCT ps;
    HDC wdc = BeginPaint(w, &ps);
    RECT cr;
    GetClientRect(w, &cr);
    if (cr.right > 0 && cr.bottom > 0) {
        HDC dc = CreateCompatibleDC(wdc);
        HBITMAP bmp = CreateCompatibleBitmap(wdc, cr.right, cr.bottom);
        HGDIOBJ old = SelectObject(dc, bmp);
        draw(dc, cr.right, cr.bottom);
        if (S.scroll > max_scroll()) { S.scroll = max_scroll(); draw(dc, cr.right, cr.bottom); }   // window grew / collapsed
        S.hover = hit_at(S.mouse);   // layout may have moved under the cursor
        BitBlt(wdc, 0, 0, cr.right, cr.bottom, dc, 0, 0, SRCCOPY);
        SelectObject(dc, old);
        DeleteObject(bmp);
        DeleteDC(dc);
    }
    EndPaint(w, &ps);
}

void activate(HWND w, const Hit& h) {
    const PluginDef& p = cinder_plugins()[h.plugin];
    bool ok = true;
    if (h.kind == kExpand) S.expanded[h.plugin] ^= 1;
    else if (h.kind == kEnable) ok = cinder_setting_set_bool(p.name, "enabled", !enabled_of(p));
    else if (p.options[h.option].type == OptionType::Boolean)
        ok = cinder_setting_set_bool(p.name, p.options[h.option].key, !value_of(p, p.options[h.option]).get<bool>());
    S.write_failed = !ok;
    InvalidateRect(w, nullptr, FALSE);
}

LRESULT wnd_proc(HWND w, UINT m, WPARAM wp, LPARAM lp) {
    switch (m) {
    case WM_PAINT: paint(w); return 0;
    case WM_ERASEBKGND: return 1;
    case WM_SIZE: InvalidateRect(w, nullptr, FALSE); return 0;
    case WM_GETMINMAXINFO: ((MINMAXINFO*)lp)->ptMinTrackSize = {px(420), px(320)}; return 0;
    case WM_DPICHANGED: {
        S.dpi = HIWORD(wp);
        make_fonts();
        RECT* r = (RECT*)lp;
        SetWindowPos(w, nullptr, r->left, r->top, r->right - r->left, r->bottom - r->top, SWP_NOZORDER | SWP_NOACTIVATE);
        return 0;
    }
    case WM_TIMER:   // settings.json edited elsewhere -> repaint
        if (cinder_settings_generation() != S.gen) InvalidateRect(w, nullptr, FALSE);
        return 0;
    case WM_MOUSEMOVE: {
        if (!S.tracking) {
            TRACKMOUSEEVENT t{sizeof t, TME_LEAVE, w, 0};
            S.tracking = TrackMouseEvent(&t);
        }
        S.mouse = {GET_X_LPARAM(lp), GET_Y_LPARAM(lp)};
        int h = hit_at(S.mouse);
        if (h != S.hover) { S.hover = h; InvalidateRect(w, nullptr, FALSE); }
        return 0;
    }
    case WM_MOUSELEAVE:
        S.tracking = false;
        S.mouse = {-1, -1};
        if (S.hover != -1) { S.hover = -1; InvalidateRect(w, nullptr, FALSE); }
        return 0;
    case WM_SETCURSOR:
        if (LOWORD(lp) == HTCLIENT) { SetCursor(LoadCursorA(nullptr, S.hover >= 0 ? IDC_HAND : IDC_ARROW)); return TRUE; }
        break;
    case WM_LBUTTONDOWN: S.pressed = hit_at({GET_X_LPARAM(lp), GET_Y_LPARAM(lp)}); return 0;
    case WM_LBUTTONUP: {
        int h = hit_at({GET_X_LPARAM(lp), GET_Y_LPARAM(lp)});
        if (h >= 0 && h == S.pressed) activate(w, S.hits[h]);
        S.pressed = -1;
        return 0;
    }
    case WM_MOUSEWHEEL: scroll_to(w, S.scroll - GET_WHEEL_DELTA_WPARAM(wp) * px(48) / WHEEL_DELTA); return 0;
    case WM_KEYDOWN:
        switch (wp) {
        case VK_ESCAPE: PostMessageW(w, WM_CLOSE, 0, 0); break;
        case VK_UP: scroll_to(w, S.scroll - px(40)); break;
        case VK_DOWN: scroll_to(w, S.scroll + px(40)); break;
        case VK_PRIOR: scroll_to(w, S.scroll - S.view * 9 / 10); break;
        case VK_NEXT: scroll_to(w, S.scroll + S.view * 9 / 10); break;
        case VK_HOME: scroll_to(w, 0); break;
        case VK_END: scroll_to(w, max_scroll()); break;
        }
        return 0;
    case WM_DESTROY:
        KillTimer(w, kTimerId);
        free_fonts();
        S.hits.clear();
        S.hover = S.pressed = -1;
        S.mouse = {-1, -1};
        S.tracking = false;
        g_wnd = nullptr;
        return 0;
    }
    return DefWindowProcW(w, m, wp, lp);
}

LRESULT CALLBACK wnd_proc_safe(HWND w, UINT m, WPARAM wp, LPARAM lp) {
    __try { return wnd_proc(w, m, wp, lp); }
    __except (EXCEPTION_EXECUTE_HANDLER) {
        if (m == WM_PAINT) ValidateRect(w, nullptr);
        return 0;
    }
}

void show_window() {
    if (!g_wnd) {
        g_wnd = CreateWindowExW(0, kWndClass, L"Cinder Settings", WS_OVERLAPPEDWINDOW, CW_USEDEFAULT, CW_USEDEFAULT,
                                100, 100, nullptr, nullptr, g_inst, nullptr);
        if (!g_wnd) { vp_log("settings ui: CreateWindow failed (%lu)", GetLastError()); return; }
        BOOL dark = TRUE;
        DwmSetWindowAttribute(g_wnd, 20 /* DWMWA_USE_IMMERSIVE_DARK_MODE */, &dark, sizeof dark);
        COLORREF caption = kTitlebar;
        DwmSetWindowAttribute(g_wnd, 35 /* DWMWA_CAPTION_COLOR, Windows 11 */, &caption, sizeof caption);
        // centre on the monitor Phoenix (the foreground window) is on, sized for that monitor's DPI
        MONITORINFO mi{sizeof mi};
        GetMonitorInfoW(MonitorFromWindow(GetForegroundWindow(), MONITOR_DEFAULTTOPRIMARY), &mi);
        SetWindowPos(g_wnd, nullptr, mi.rcWork.left, mi.rcWork.top, 100, 100, SWP_NOZORDER | SWP_NOACTIVATE);
        S.dpi = GetDpiForWindow(g_wnd);
        RECT r{0, 0, px(660), px(620)};
        AdjustWindowRectExForDpi(&r, WS_OVERLAPPEDWINDOW, FALSE, 0, S.dpi);
        int ww = r.right - r.left, wh = r.bottom - r.top, mw = mi.rcWork.right - mi.rcWork.left, mh = mi.rcWork.bottom - mi.rcWork.top;
        if (ww > mw) ww = mw;
        if (wh > mh) wh = mh;
        SetWindowPos(g_wnd, nullptr, mi.rcWork.left + (mw - ww) / 2, mi.rcWork.top + (mh - wh) / 2, ww, wh,
                     SWP_NOZORDER | SWP_NOACTIVATE);
        make_fonts();
        SetTimer(g_wnd, kTimerId, 1000, nullptr);
    }
    int expand = g_expand_pending.exchange(-1);
    if (expand >= 0 && expand < (int)cinder_plugins().size()) {
        S.expanded.resize(cinder_plugins().size(), 0);
        S.expanded[expand] = 1;
        InvalidateRect(g_wnd, nullptr, FALSE);
    }
    ShowWindow(g_wnd, IsIconic(g_wnd) ? SW_RESTORE : SW_SHOW);
    SetForegroundWindow(g_wnd);
}

LRESULT host_proc(HWND w, UINT m, WPARAM wp, LPARAM lp) {
    if (m == WM_HOTKEY && wp == kHotkeyId) {
        if (g_wnd && IsWindowVisible(g_wnd) && GetForegroundWindow() == g_wnd) PostMessageW(g_wnd, WM_CLOSE, 0, 0);
        else show_window();
        return 0;
    }
    if (m == kMsgShow) { show_window(); return 0; }
    return DefWindowProcW(w, m, wp, lp);
}

LRESULT CALLBACK host_proc_safe(HWND w, UINT m, WPARAM wp, LPARAM lp) {
    __try { return host_proc(w, m, wp, lp); } __except (EXCEPTION_EXECUTE_HANDLER) { return 0; }
}

DWORD ui_thread_body() {
    ULONG_PTR gdiplus = 0;
    Gdiplus::GdiplusStartupInput in;
    if (Gdiplus::GdiplusStartup(&gdiplus, &in, nullptr) != Gdiplus::Ok) { vp_log("settings ui: GDI+ unavailable"); return 1; }
    SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);   // crisp on any monitor, whatever Phoenix uses

    wchar_t exe[MAX_PATH];
    HICON big = nullptr, little = nullptr;
    if (GetModuleFileNameW(nullptr, exe, MAX_PATH)) ExtractIconExW(exe, 0, &big, &little, 1);   // Phoenix's icon
    WNDCLASSEXW wc{sizeof wc};
    wc.lpfnWndProc = wnd_proc_safe;
    wc.hInstance = g_inst;
    wc.hIcon = big;
    wc.hIconSm = little;
    wc.hCursor = LoadCursorA(nullptr, IDC_ARROW);
    wc.lpszClassName = kWndClass;
    RegisterClassExW(&wc);
    WNDCLASSEXW hc{sizeof hc};
    hc.lpfnWndProc = host_proc_safe;
    hc.hInstance = g_inst;
    hc.lpszClassName = kHostClass;
    RegisterClassExW(&hc);

    HWND host = CreateWindowExW(0, kHostClass, L"", 0, 0, 0, 0, 0, HWND_MESSAGE, nullptr, g_inst, nullptr);
    if (!host) { vp_log("settings ui: host window failed (%lu)", GetLastError()); return 1; }
    if (RegisterHotKey(host, kHotkeyId, MOD_CONTROL | MOD_SHIFT | MOD_NOREPEAT, VK_F10))
        vp_log("settings ui: ready, Ctrl+Shift+F10 opens it");
    else
        vp_log("settings ui: Ctrl+Shift+F10 is taken by another program (%lu)", GetLastError());
    g_host = host;
    if (g_show_pending.exchange(false)) show_window();

    MSG msg;
    while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
    return 0;
}

DWORD WINAPI ui_thread(LPVOID) {
    __try { return ui_thread_body(); }
    __except (EXCEPTION_EXECUTE_HANDLER) { vp_log("settings ui: crashed (%#lx), disabled", GetExceptionCode()); return 1; }
}

void start_unsafe() {
    if (InterlockedCompareExchange(&g_started, 1, 0) != 0) return;
    GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
                       (LPCWSTR)&start_unsafe, (HMODULE*)&g_inst);
    HANDLE t = CreateThread(nullptr, 0, ui_thread, nullptr, 0, nullptr);
    if (t) CloseHandle(t);
    else vp_log("settings ui: CreateThread failed (%lu)", GetLastError());
}

void show_unsafe(const char* expand_plugin) {
    if (expand_plugin) {
        const auto& plugins = cinder_plugins();
        for (int i = 0; i < (int)plugins.size(); i++)
            if (strcmp(plugins[i].name, expand_plugin) == 0) g_expand_pending = i;
    }
    g_show_pending = true;   // picked up by the UI thread once its host window exists...
    start_unsafe();
    if (HWND h = g_host.load())   // ...or posted to it if it already does
        if (g_show_pending.exchange(false)) PostMessageW(h, kMsgShow, 0, 0);
}

} // namespace

void settings_ui_start() {
    __try { start_unsafe(); } __except (EXCEPTION_EXECUTE_HANDLER) {}
}

void settings_ui_show(const char* expand_plugin) {
    __try { show_unsafe(expand_plugin); } __except (EXCEPTION_EXECUTE_HANDLER) {}
}
