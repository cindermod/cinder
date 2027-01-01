// Cinder Settings window. Runs on its own thread with its own message loop, so it never
// touches or blocks Phoenix's threads; every entry point (thread, window procs, start) is
// SEH-guarded so a bug here disables the window instead of crashing Phoenix.
// Everything is custom-drawn (GDI text + GDI+ shapes) in Discord's dark palette, and laid
// out from the plugin registry: one card per plugin with an enable switch, click to expand
// its options. Paint records clickable rects ("hits"); input just looks them up.
// String/Number options are edited in an EDIT child laid over their field, Select options
// through a popup menu; Boolean options toggle on click.
#include "ui/settings_ui.h"
#include "ui/option_number.h"
#include "ui/option_state.h"
#include "core/plugins.h"
#include "core/plugin_notes.h"
#include "core/settings.h"
#include <windows.h>
#include "core/seh.h"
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

#include "core/log.h"
// ui/native_page.cpp: runs the option's onChange (and hidden()) in JS, as Vencord does for every change.
void native_page_setting_changed(const std::string& plugin, const std::string& key);

using json = nlohmann::json;

namespace {

constexpr int kHotkeyId = 0xC1D0;
constexpr UINT kMsgShow = WM_APP + 1;
constexpr UINT kMsgEditEnd = WM_APP + 2;   // wParam: kEnd*, lParam: S.edit_seq of the edit it is for
enum { kEndCancel, kEndCommit, kEndBlur };
constexpr int kEditId = 100;
constexpr UINT_PTR kTimerId = 1;
const wchar_t kWndClass[] = L"CinderSettings";
const wchar_t kHostClass[] = L"CinderSettingsHost";

// Discord dark theme
constexpr COLORREF kBg = RGB(0x31, 0x33, 0x38), kCard = RGB(0x2b, 0x2d, 0x31), kCardHover = RGB(0x2e, 0x30, 0x35),
                   kTitlebar = RGB(0x1e, 0x1f, 0x22), kDivider = RGB(0x3f, 0x41, 0x47), kHeader = RGB(0xf2, 0xf3, 0xf5),
                   kText = RGB(0xdb, 0xde, 0xe1), kSubtle = RGB(0xb5, 0xba, 0xc1), kMuted = RGB(0x94, 0x9b, 0xa4),
                   kAccent = RGB(0x58, 0x65, 0xf2), kOff = RGB(0x80, 0x84, 0x8e), kKnob = RGB(0xff, 0xff, 0xff),
                   kScrollbar = RGB(0x1a, 0x1b, 0x1e), kError = RGB(0xf2, 0x3f, 0x43),
                   kInput = RGB(0x1e, 0x1f, 0x22), kInputHover = RGB(0x23, 0x24, 0x28);   // text inputs

HINSTANCE g_inst;
std::atomic<HWND> g_host{};
HWND g_wnd;
LONG g_started;
std::atomic<bool> g_show_pending{false};
std::atomic<int> g_expand_pending{-1};

enum HitKind { kEnable, kExpand, kOption, kField };   // kOption: Boolean row, kField: value field of the rest
struct Hit {
    RECT r;
    HitKind kind;
    int plugin, option;
    uint64_t revision;
    bool same_control(const Hit& other) const {
        return kind == other.kind && plugin == other.plugin && option == other.option && revision == other.revision;
    }
};

struct {
    UINT dpi = 96;
    HFONT title{}, name{}, body{}, label{}, caption{};
    int scroll = 0, content = 0, view = 0;
    std::vector<char> expanded;
    std::vector<Hit> hits;
    POINT mouse{-1, -1};   // client coords, (-1,-1) when outside
    int hover = -1;
    std::optional<Hit> pressed;
    unsigned gen = 0;
    uint64_t option_gen = 0, plugins_gen = 0;
    bool write_failed = false, tracking = false;
    // inline editor (String/Number): at most one, for plugins[edit_plugin].options[edit_option]
    HWND edit{};
    int edit_plugin = -1, edit_option = -1;
    std::string edit_key;
    uint64_t edit_revision = 0;
    int edit_top = 0, edit_offset = 0;
    unsigned edit_seq = 0;   // bumped per edit end, so a stale kMsgEditEnd is ignored
    bool edit_multiline = false, edit_number = false, edit_invalid = false;
    HBRUSH field_brush{};   // WM_CTLCOLOREDIT background, == kInput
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

std::string narrow(const std::wstring& w) {
    int n = WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), nullptr, 0, nullptr, nullptr);
    std::string s(n, '\0');
    WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), s.data(), n, nullptr, nullptr);
    return s;
}

// A multi-line EDIT wants CRLF; settings keep LF.
std::wstring to_crlf(const std::wstring& s) {
    std::wstring r;
    for (size_t i = 0; i < s.size(); i++) {
        if (s[i] == L'\n' && (i == 0 || s[i - 1] != L'\r')) r += L'\r';
        r += s[i];
    }
    return r;
}

std::wstring to_lf(const std::wstring& s) {
    std::wstring r;
    for (size_t i = 0; i < s.size(); i++)
        if (!(s[i] == L'\r' && i + 1 < s.size() && s[i + 1] == L'\n')) r += s[i];
    return r;
}

// ---- settings access
bool enabled_of(const PluginDef& p) {
    if (auto fixed = p.fixed_enabled()) return *fixed;
    return cinder_setting_bool(p.name, "enabled", p.enabledByDefault);
}

json value_of(const PluginDef& p, const PluginOption& o) {
    json v = cinder_setting(p.name, o.key);
    bool ok = o.type == OptionType::Boolean ? v.is_boolean()
            : o.type == OptionType::Number  ? v.is_number()
            : o.type == OptionType::String  ? v.is_string()
                                            : !v.is_null();
    return ok ? v : o.def;
}

bool bool_of(const PluginDef& p, const PluginOption& o) {   // JS options may have a null default
    json v = value_of(p, o);
    return v.is_boolean() && v.get<bool>();
}

// What a field shows: the choice label for Select, the text for String, the number for Number.
std::wstring shown(const PluginOption& o, const json& v) {
    if (o.type == OptionType::Select)
        for (const SelectChoice& c : o.choices)
            if (c.value == v) return widen(c.label);
    if (v.is_null()) return L"";
    return widen(v.is_string() ? v.get<std::string>() : v.dump());
}

bool editing(int plugin, int option) { return S.edit && S.edit_plugin == plugin && S.edit_option == option; }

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
RECT draw_switch(Gdiplus::Graphics& g, int x, int y, bool on, bool disabled = false) {
    int w = px(40), h = px(24), d = h - px(6), ky = y + px(3), kx = on ? x + w - px(3) - d : x + px(3);
    COLORREF track = disabled ? kDivider : on ? kAccent : kOff;
    round_rect(g, track, x, y, w, h, h / 2);
    Gdiplus::SolidBrush knob(gp(disabled ? kMuted : kKnob));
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

// Text input look: rounded box with a 1px border; lighter on hover, accent (or red for a bad
// number) while its EDIT is open. The EDIT draws the text then; begin_edit() lines it up with this.
void draw_field(Gdiplus::Graphics& g, HDC dc, RECT f, const PluginOption& o, const json& v, bool open, bool disabled) {
    const bool hot = !disabled && !open && PtInRect(&f, S.mouse);
    const COLORREF border = open ? (S.edit_invalid ? kError : kAccent) : hot ? kOff : kDivider;
    const int w = f.right - f.left, h = f.bottom - f.top, r = px(4), b = px(1) > 0 ? px(1) : 1;
    round_rect(g, border, f.left, f.top, w, h, r);
    round_rect(g, hot ? kInputHover : kInput, f.left + b, f.top + b, w - 2 * b, h - 2 * b, r - b > 1 ? r - b : 1);
    const bool select = o.type == OptionType::Select;
    if (select && !disabled) draw_chevron(g, f.right - px(16), (f.top + f.bottom) / 2, false);
    if (open) return;
    RECT t{f.left + px(10), f.top, f.right - (select ? px(30) : px(10)), f.bottom};
    if (o.type == OptionType::String && o.multiline) {
        InflateRect(&t, 0, -px(8));
        text(dc, S.body, disabled ? kMuted : kText, shown(o, v), t, DT_WORDBREAK | DT_EDITCONTROL);   // clipped to the field
    } else {
        text(dc, S.body, disabled ? kMuted : kText, shown(o, v), t, DT_SINGLELINE | DT_VCENTER | DT_END_ELLIPSIS);
    }
}

void add_hit(RECT r, HitKind kind, int plugin, uint64_t revision, int option = -1) {
    S.hits.push_back({r, kind, plugin, option, revision});
}

int hit_at(POINT pt) {
    for (size_t i = 0; i < S.hits.size(); i++)
        if (PtInRect(&S.hits[i].r, pt)) return (int)i;
    return -1;
}

// One option row, offsets relative to the row top. Measured once per paint and used to draw.
struct OptRow {
    int lx1, lh, dh;   // label/description column right edge and heights
    int h;             // row height
    RECT field;        // value field (not Boolean); x absolute, y relative to the row top
};

std::wstring option_title(const PluginOption& o, bool disabled) {
    auto title = o.title && *o.title ? widen(o.title) : title_of(o.key);
    if (disabled && !o.unavailable) title += L" (disabled)";
    return title;
}

// Boolean: switch on the right. String/Number/Select: a field on the right; a multiline String
// gets a full-width box under its description. cx1 = right edge of the controls.
OptRow measure_option(HDC dc, const PluginOption& o, int tx0, int cx1, bool disabled) {
    const int sw = px(40), sh = px(24), fh = px(32);
    int fw = (cx1 - tx0) * 2 / 5;
    fw = fw < px(140) ? px(140) : fw > px(260) ? px(260) : fw;
    const bool multi = o.type == OptionType::String && o.multiline;
    OptRow r{};
    r.lx1 = o.type == OptionType::Boolean ? cx1 - sw - px(16) : multi ? cx1 : cx1 - fw - px(16);
    r.lh = text_h(dc, S.label, option_title(o, disabled), r.lx1 - tx0);
    r.dh = text_h(dc, S.caption, widen(o.description), r.lx1 - tx0);
    const int texth = r.lh + px(2) + r.dh;
    if (multi) {
        int mh = text_h(dc, S.body, L"Ag", 1000) * 4 + px(16);   // four lines
        r.field = {tx0, texth + px(8), cx1, texth + px(8) + mh};
        r.h = r.field.bottom;
    } else {
        const int ch = o.type == OptionType::Boolean ? sh : fh;
        r.h = texth < ch ? ch : texth;
        r.field = {cx1 - fw, (r.h - fh) / 2, cx1, (r.h - fh) / 2 + fh};
    }
    return r;
}

// ---- layout + paint (one pass: draws and records hit rects)
bool end_edit(bool commit, bool keep_invalid);
bool edit_current(const PluginList& plugins) {
    const auto p = plugins.pin(S.edit_plugin);
    if (!p || p->gone || p->revision != S.edit_revision || (size_t)S.edit_option >= p->options.size()) return false;
    const auto& o = p->options[S.edit_option];
    return S.edit_key == o.key && o.type == (S.edit_number ? OptionType::Number : OptionType::String) &&
           !o.unavailable && option_states::editable(p->name, o.key);
}

void draw(HDC dc, int W, int H) {
    S.gen = cinder_settings_generation();
    S.option_gen = option_states::generation();
    S.plugins_gen = cinder_plugins_generation();   // (before the list is read)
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
                                      : L"Changes are saved to settings.json right away. Open this window from Cinder in User Settings, or Ctrl+Shift+F10.";
#if defined(_M_ARM64)
    // The same reason cindercore.log gives, so nobody reports each plugin on its own.
    sub += L"\n\nWindows ARM64 preview: Cinder's hooks into Discord are not ported to ARM64 yet, so plugins that change "
           L"Discord's windows, menus or messages do nothing for now. Plugins marked \"native part off\" also have code "
           L"written for x64 that stays off on ARM64. Each plugin's card says the same, so there is no need to report them one by one.";
#endif
    text(dc, S.caption, S.write_failed ? kError : kMuted, sub, {x0, y, x1, y + px(200)});
    y += text_h(dc, S.caption, sub, x1 - x0) + px(20);

    const auto& plugins = cinder_plugins();
    if (S.edit && !edit_current(plugins)) end_edit(false, false);
    S.expanded.resize(plugins.size(), 0);
    for (int i = 0; i < (int)plugins.size(); i++) {
        const PluginDef& p = plugins[i];
        if (p.gone) continue;
        const bool open = S.expanded[i], on = enabled_of(p);
        const auto fixed = p.fixed_enabled();
        const int control = fixed && *fixed ? px(80) : sw;
        const int tx0 = x0 + ip, tx1 = x1 - ip - control - px(44);   // chevron and switch or status
        std::string says = p.off ? std::string(p.off) + "\n" : "", by;
        if (p.unchecked) says += std::string(p.unchecked) + "\n";
        std::wstring name = widen(plugin_notes::short_name(p.name)), desc = widen(says + p.description), meta = L"by ";
        if (!p.off && p.note) desc += L"\n" + widen(p.note);
        if (p.swap) desc += L"\n" + widen(p.swap);
        for (const char* t : p.security) desc += L"\n" + widen(t);
        if (cinder_setting_bool("Cinder", "privacyNotes", true))
            for (const char* t : p.privacy) desc += L"\n" + widen(t);
        for (size_t a = 0; a < p.authors.size(); a++) by += (a ? ", " : "") + std::string(p.authors[a]);
        meta += widen(plugin_notes::short_text(by, 200, 1));
        if (p.more_authors) meta += L" and " + std::to_wstring(p.more_authors) + L" more";
        meta += L"  \x00b7  " + std::to_wstring(p.options.size()) + (p.options.size() == 1 ? L" setting" : L" settings");
#if defined(_M_ARM64)
        // On every card, so nobody reports each plugin on its own (cindercore.log says the same once).
        meta += cinder_plugin_has_native(p.name) ? L"\nWindows ARM64: Discord hooks not ported yet, native part off"
                                                 : L"\nWindows ARM64: Discord hooks not ported yet";
        if (p.arm64_off) meta += L"\nCan't be switched on here:\n" + widen(p.arm64_off);
#endif
        const int nh = text_h(dc, S.name, name, tx1 - tx0), dh = text_h(dc, S.body, desc, tx1 - tx0),
                  mh = text_h(dc, S.caption, meta, tx1 - tx0);
        const int head = ip + nh + px(4) + dh + px(6) + mh + ip;

        // option rows: label + description on the left, control on the right
        const int cx1 = x1 - ip, gap = px(16);
        std::vector<OptRow> rows;
        const auto state = open ? option_states::read(p.name) : option_states::Options{};
        int body = 0;
        if (open) {
            body = ip;
            for (const PluginOption& o : p.options) {
                if (state.hidden.count(o.key)) { rows.emplace_back(); continue; }
                rows.push_back(measure_option(dc, o, tx0, cx1, o.unavailable || state.disabled.count(o.key)));
                body += rows.back().h + gap;
            }
            body = body == ip ? 0 : body + ip - gap;
        }

        const RECT header{x0, y, x1, y + head};
        const bool hot = PtInRect(&header, S.mouse);
        round_rect(g, hot ? kCardHover : kCard, x0, y, x1 - x0, head + body, px(8));
        int ny = y + ip;
        text(dc, S.name, kHeader, name, {tx0, ny, tx1, ny + nh});
        text(dc, S.body, kSubtle, desc, {tx0, ny + nh + px(4), tx1, ny + nh + px(4) + dh});
        text(dc, S.caption, kMuted, meta, {tx0, ny + nh + px(4) + dh + px(6), tx1, y + head});
        const int left = x1 - ip - control;
        if (fixed) {
            text(dc, S.caption, kMuted, *fixed ? L"Required" : L"Off", {left, ny, x1 - ip, ny + nh}, DT_SINGLELINE | DT_RIGHT | DT_VCENTER);
        } else {
            RECT swr = draw_switch(g, left, ny + (nh - sh) / 2, on);
            InflateRect(&swr, px(6), px(6));
            add_hit(swr, kEnable, i, p.revision);   // before the header so the switch wins
        }
        draw_chevron(g, left - px(22), ny + nh / 2, open);
        add_hit(header, kExpand, i, p.revision);

        if (open && body) {
            HPEN pen = CreatePen(PS_SOLID, 1, kDivider);
            HGDIOBJ old = SelectObject(dc, pen);
            MoveToEx(dc, tx0, y + head, nullptr);
            LineTo(dc, x1 - ip, y + head);
            SelectObject(dc, old);
            DeleteObject(pen);
            int oy = y + head + ip;
            for (int j = 0; j < (int)p.options.size(); j++) {
                const PluginOption& o = p.options[j];
                if (state.hidden.count(o.key)) continue;
                const bool disabled = o.unavailable || state.disabled.count(o.key);
                const OptRow& r = rows[j];
                text(dc, S.label, disabled ? kMuted : kText, option_title(o, disabled), {tx0, oy, r.lx1, oy + r.lh});
                text(dc, S.caption, kMuted, widen(o.description), {tx0, oy + r.lh + px(2), r.lx1, oy + r.lh + px(2) + r.dh});
                if (o.unavailable) {   // its description says why: nothing to click
                } else if (o.type == OptionType::Boolean) {
                    draw_switch(g, cx1 - sw, oy + (r.h - sh) / 2, bool_of(p, o), disabled);
                    if (!disabled) add_hit({x0, oy - gap / 2, x1, oy + r.h + gap / 2}, kOption, i, p.revision, j);   // whole row toggles
                } else {
                    RECT f = r.field;
                    OffsetRect(&f, 0, oy);
                    // Hiding an earlier row moves the field. Keep the editor and its draft with it.
                    if (editing(i, j) && !disabled && f.top != S.edit_top) {
                        if (SetWindowPos(S.edit, nullptr, f.left + px(10), f.top + S.edit_offset, 0, 0,
                                         SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOSIZE)) S.edit_top = f.top;
                        else end_edit(false, false);
                    }
                    draw_field(g, dc, f, o, value_of(p, o), !disabled && editing(i, j), disabled);
                    if (!disabled) add_hit(f, kField, i, p.revision, j);   // only the field opens the editor
                }
                oy += r.h + gap;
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

// ---- inline editor: an EDIT child over a String/Number field while it is edited.
// Its subclass only posts kMsgEditEnd; ending (and destroying the EDIT) always happens in the
// main window proc, never inside the EDIT's own window procedure.
WNDPROC g_edit_proc;   // the EDIT class proc the subclass chains to

std::wstring edit_text() {
    std::wstring t(GetWindowTextLengthW(S.edit), L'\0');
    if (!t.empty()) GetWindowTextW(S.edit, t.data(), (int)t.size() + 1);
    return t;
}

// Closes the editor. commit: save its text first (only if it changed). An invalid number is not
// saved; with keep_invalid the editor then stays open (Enter) instead of closing (focus loss).
// Returns false only when it stayed open.
bool end_edit(bool commit, bool keep_invalid = false) {
    if (!S.edit) return true;
    if (commit) {
        const auto record = cinder_plugins().pin(S.edit_plugin);
        if (!record || record->gone || record->revision != S.edit_revision || (size_t)S.edit_option >= record->options.size()) return end_edit(false);
        const PluginDef& p = *record;
        const PluginOption& o = p.options[S.edit_option];
        // The plugin may have reloaded with a different option at this index.
        if (S.edit_key != o.key || o.type != (S.edit_number ? OptionType::Number : OptionType::String) ||
            o.unavailable || !option_states::editable(p.name, o.key)) return end_edit(false);
        const json cur = value_of(p, o);
        const std::wstring t = edit_text();
        bool ok = true;
        if (o.type == OptionType::Number) {
            double d;
            if (read_option_number(t, o.minimum, o.maximum, d)) {
                if ((!cur.is_number() || cur.get<double>() != d) && (ok = cinder_setting_set_number(p.name, o.key, d)))
                    native_page_setting_changed(p.name, o.key);
            } else if (keep_invalid) {
                MessageBeep(MB_ICONWARNING);
                SendMessageW(S.edit, EM_SETSEL, 0, -1);
                return false;
            }
        } else {
            std::string v = narrow(to_lf(t));
            if (v != (cur.is_string() ? cur.get<std::string>() : std::string()) && (ok = cinder_setting_set_string(p.name, o.key, v)))
                native_page_setting_changed(p.name, o.key);
        }
        S.write_failed = !ok;
    }
    HWND e = S.edit;
    S.edit = nullptr;   // first: the WM_KILLFOCUS sent below must not post another end
    S.edit_seq++;
    S.edit_invalid = false;
    if (GetFocus() == e) SetFocus(g_wnd);
    DestroyWindow(e);
    InvalidateRect(g_wnd, nullptr, FALSE);
    return true;
}

LRESULT edit_proc(HWND e, UINT m, WPARAM wp, LPARAM lp) {
    if (e == S.edit) {
        const bool multi = S.edit_multiline;
        switch (m) {
        case WM_KEYDOWN:
            if (wp == VK_ESCAPE) { PostMessageW(g_wnd, kMsgEditEnd, kEndCancel, S.edit_seq); return 0; }
            if ((wp == VK_RETURN && (!multi || GetKeyState(VK_CONTROL) < 0)) || (wp == VK_TAB && !multi)) {
                PostMessageW(g_wnd, kMsgEditEnd, kEndCommit, S.edit_seq);
                return 0;
            }
            break;
        case WM_CHAR:   // the WM_CHARs of the keys handled above: the EDIT would beep or insert them
            if (wp == 0x1B || wp == L'\n' || (!multi && (wp == L'\r' || wp == L'\t'))) return 0;
            if (wp == 0x01) { SendMessageW(e, EM_SETSEL, 0, -1); return 0; }   // Ctrl+A (older EDITs beep)
            if (S.edit_number && wp >= 0x20 && !wcschr(L"0123456789+-.,eE ", (wchar_t)wp)) { MessageBeep(MB_OK); return 0; }
            break;
        case WM_KILLFOCUS:   // another app, the menu bar...: save
            PostMessageW(g_wnd, kMsgEditEnd, kEndBlur, S.edit_seq);
            break;
        case WM_MOUSEWHEEL:   // scroll the page (which commits) rather than the EDIT
            PostMessageW(g_wnd, m, wp, lp);
            return 0;
        }
    }
    return CallWindowProcW(g_edit_proc, e, m, wp, lp);
}

LRESULT CALLBACK edit_proc_safe(HWND e, UINT m, WPARAM wp, LPARAM lp) {
    SEH_TRY { return edit_proc(e, m, wp, lp); }
    SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return 0; }
}

void begin_edit(HWND w, const Hit& h, const PluginDef& p) {
    if ((size_t)h.option >= p.options.size()) return;
    const PluginOption& o = p.options[h.option];
    const bool multi = o.type == OptionType::String && o.multiline;
    const json v = value_of(p, o);
    std::wstring t = v.is_string() ? widen(v.get<std::string>()) : v.is_number() ? widen(v.dump()) : L"";
    if (multi) t = to_crlf(t);
    // same text position as draw_field, so nothing jumps when the EDIT appears
    HDC dc = GetDC(w);
    HGDIOBJ oldf = SelectObject(dc, S.body);
    TEXTMETRICW tm{};
    GetTextMetricsW(dc, &tm);
    SelectObject(dc, oldf);
    ReleaseDC(w, dc);
    const RECT& r = h.r;
    int x = r.left + px(10), cw = r.right - r.left - px(20), y, ch;
    if (multi) { y = r.top + px(8); ch = r.bottom - r.top - px(16); }
    else { ch = tm.tmHeight; y = r.top + (r.bottom - r.top - ch) / 2; }
    DWORD style = WS_CHILD | WS_VISIBLE | ES_LEFT | (multi ? ES_MULTILINE | ES_AUTOVSCROLL | ES_WANTRETURN : ES_AUTOHSCROLL);
    HWND e = CreateWindowExW(0, L"EDIT", t.c_str(), style, x, y, cw, ch, w, (HMENU)(INT_PTR)kEditId, g_inst, nullptr);
    if (!e) { vp_log("settings ui: edit control failed (%lu)", GetLastError()); return; }
    SendMessageW(e, WM_SETFONT, (WPARAM)S.body, FALSE);
    SendMessageW(e, EM_SETMARGINS, EC_LEFTMARGIN | EC_RIGHTMARGIN, 0);
    WNDPROC prev = (WNDPROC)SetWindowLongPtrW(e, GWLP_WNDPROC, (LONG_PTR)edit_proc_safe);
    if (!prev) { DestroyWindow(e); return; }
    g_edit_proc = prev;
    S.edit = e;
    S.edit_plugin = h.plugin;
    S.edit_option = h.option;
    S.edit_key = o.key;
    S.edit_revision = p.revision;
    S.edit_top = r.top;
    S.edit_offset = y - r.top;
    S.edit_multiline = multi;
    S.edit_number = o.type == OptionType::Number;
    S.edit_invalid = false;
    if (multi) SendMessageW(e, EM_SETSEL, t.size(), t.size());   // caret at the end
    else SendMessageW(e, EM_SETSEL, 0, -1);
    SetFocus(e);
    InvalidateRect(w, nullptr, FALSE);
}

// Select: native popup menu under the field, current choice checked. Returns false on a failed write.
bool pick_choice(HWND w, const Hit& h, const PluginDef& p) {
    if ((size_t)h.option >= p.options.size()) return true;
    const PluginOption& o = p.options[h.option];
    if (o.choices.empty()) return true;
    const json cur = value_of(p, o);
    HMENU m = CreatePopupMenu();
    if (!m) return true;
    for (size_t k = 0; k < o.choices.size(); k++) {
        std::wstring label;
        for (wchar_t c : widen(o.choices[k].label)) { label += c; if (c == L'&') label += L'&'; }   // literal &, no mnemonics
        AppendMenuW(m, MF_STRING | (o.choices[k].value == cur ? MF_CHECKED : MF_UNCHECKED), k + 1, label.c_str());
    }
    RECT r = h.r;
    MapWindowPoints(w, nullptr, (POINT*)&r, 2);
    TPMPARAMS tp{sizeof tp, r};   // never cover the field: below it, or above when there is no room
    int cmd = (int)TrackPopupMenuEx(m, TPM_LEFTALIGN | TPM_TOPALIGN | TPM_VERTICAL | TPM_RETURNCMD | TPM_NONOTIFY | TPM_LEFTBUTTON,
                                    r.left, r.bottom, w, &tp);
    DestroyMenu(m);
    if (cmd <= 0 || cmd > (int)o.choices.size()) return true;   // 0: dismissed
    // The popup has its own message loop. The plugin or its rules could have changed.
    if (cinder_plugins().pin(h.plugin).get() != &p || o.unavailable || !option_states::editable(p.name, o.key)) return true;
    const json& nv = o.choices[cmd - 1].value;
    if (nv == cur) return true;
    if (!cinder_setting_set(p.name, o.key, nv)) return false;
    native_page_setting_changed(p.name, o.key);
    return true;
}

int max_scroll() { return S.content > S.view ? S.content - S.view : 0; }

void scroll_to(HWND w, int v) {
    int m = max_scroll();
    v = v < 0 ? 0 : v > m ? m : v;
    if (v != S.scroll) { end_edit(true); S.scroll = v; InvalidateRect(w, nullptr, FALSE); }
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

void activate(HWND w, Hit h) {   // a copy: the popup menu's loop can repaint, which rebuilds S.hits
    end_edit(true);
    const auto record = cinder_plugins().pin(h.plugin);
    if (!record || record->revision != h.revision) return;
    const PluginDef& p = *record;
    bool ok = true;
    if (p.gone || (h.kind != kExpand && h.kind != kEnable && (size_t)h.option >= p.options.size())) return;   // changed under the click
    if ((h.kind == kOption || h.kind == kField) &&
        (p.options[h.option].unavailable || !option_states::editable(p.name, p.options[h.option].key))) return;
    if (h.kind == kExpand) S.expanded[h.plugin] ^= 1;
    else if (h.kind == kEnable && p.fixed_enabled().has_value()) return;   // queued before the card changed
    else if (h.kind == kEnable) ok = cinder_setting_set_bool(p.name, "enabled", !enabled_of(p));
    else if (h.kind == kField) {
        if (p.options[h.option].type == OptionType::Select) ok = pick_choice(w, h, p);
        else if (p.options[h.option].type == OptionType::String || p.options[h.option].type == OptionType::Number) begin_edit(w, h, p);
    } else if (p.options[h.option].type == OptionType::Boolean) {
        if ((ok = cinder_setting_set_bool(p.name, p.options[h.option].key, !bool_of(p, p.options[h.option]))))
            native_page_setting_changed(p.name, p.options[h.option].key);
    }
    S.write_failed = !ok;
    InvalidateRect(w, nullptr, FALSE);
}

LRESULT wnd_proc(HWND w, UINT m, WPARAM wp, LPARAM lp) {
    switch (m) {
    case WM_PAINT: paint(w); return 0;
    case WM_ERASEBKGND: return 1;
    case WM_SIZE: end_edit(true); InvalidateRect(w, nullptr, FALSE); return 0;
    case WM_GETMINMAXINFO: ((MINMAXINFO*)lp)->ptMinTrackSize = {px(420), px(320)}; return 0;
    case WM_DPICHANGED: {
        end_edit(true);   // it uses S.body, which make_fonts() deletes
        S.dpi = HIWORD(wp);
        make_fonts();
        RECT* r = (RECT*)lp;
        SetWindowPos(w, nullptr, r->left, r->top, r->right - r->left, r->bottom - r->top, SWP_NOZORDER | SWP_NOACTIVATE);
        return 0;
    }
    case WM_TIMER:   // settings, option rules or plugins changed elsewhere -> repaint
        if (cinder_settings_generation() != S.gen || option_states::generation() != S.option_gen || cinder_plugins_generation() != S.plugins_gen) InvalidateRect(w, nullptr, FALSE);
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
    case WM_SETCURSOR:   // (HWND)wp == w: not over the EDIT, which asks us first and wants its I-beam
        if ((HWND)wp == w && LOWORD(lp) == HTCLIENT) { SetCursor(LoadCursorA(nullptr, S.hover >= 0 ? IDC_HAND : IDC_ARROW)); return TRUE; }
        break;
    case WM_LBUTTONDOWN: {
        int h = hit_at({GET_X_LPARAM(lp), GET_Y_LPARAM(lp)});
        if (h >= 0 && S.hits[h].kind == kField && editing(S.hits[h].plugin, S.hits[h].option) && edit_current(cinder_plugins())) {   // its own padding
            SetFocus(S.edit);
            S.pressed.reset();
            return 0;
        }
        // Ending an edit can rebuild the hit list before the mouse comes up.
        if (h >= 0) S.pressed = S.hits[h];
        else S.pressed.reset();
        end_edit(true);
        return 0;
    }
    case WM_LBUTTONUP: {
        int h = hit_at({GET_X_LPARAM(lp), GET_Y_LPARAM(lp)});
        const auto pressed = S.pressed;
        S.pressed.reset();
        if (h >= 0 && pressed && pressed->same_control(S.hits[h])) activate(w, *pressed);
        return 0;
    }
    case WM_MOUSEWHEEL: scroll_to(w, S.scroll - GET_WHEEL_DELTA_WPARAM(wp) * px(48) / WHEEL_DELTA); return 0;
    case kMsgEditEnd:   // from edit_proc: Esc / Enter / focus lost
        if (S.edit && (unsigned)lp == S.edit_seq) end_edit(wp != kEndCancel, wp == kEndCommit);
        return 0;
    case WM_COMMAND:   // live check of a number being typed: red border while it doesn't parse
        if (S.edit && (HWND)lp == S.edit && HIWORD(wp) == EN_CHANGE && S.edit_number) {
            double d;
            bool bad = true;
            const auto p = cinder_plugins().pin(S.edit_plugin);
            if (p && !p->gone && (size_t)S.edit_option < p->options.size()) {
                const PluginOption& o = p->options[S.edit_option];
                if (o.type == OptionType::Number && S.edit_key == o.key)
                    bad = !read_option_number(edit_text(), o.minimum, o.maximum, d);
            }
            if (bad != S.edit_invalid) { S.edit_invalid = bad; InvalidateRect(w, nullptr, FALSE); }
        }
        return 0;
    case WM_CTLCOLOREDIT:
        if (S.edit && (HWND)lp == S.edit) {
            if (!S.field_brush) S.field_brush = CreateSolidBrush(kInput);
            SetTextColor((HDC)wp, kText);
            SetBkColor((HDC)wp, kInput);
            return (LRESULT)S.field_brush;
        }
        break;
    case WM_CLOSE:   // keep what is being typed
        end_edit(true);
        break;
    case WM_KEYDOWN:
        switch (wp) {
        case VK_ESCAPE:   // not a repeat: a held Esc that just cancelled an edit must not close the window
            if (!(lp & (1 << 30))) PostMessageW(w, WM_CLOSE, 0, 0);
            break;
        case VK_UP: scroll_to(w, S.scroll - px(40)); break;
        case VK_DOWN: scroll_to(w, S.scroll + px(40)); break;
        case VK_PRIOR: scroll_to(w, S.scroll - S.view * 9 / 10); break;
        case VK_NEXT: scroll_to(w, S.scroll + S.view * 9 / 10); break;
        case VK_HOME: scroll_to(w, 0); break;
        case VK_END: scroll_to(w, max_scroll()); break;
        }
        return 0;
    case WM_DESTROY:   // the EDIT is destroyed with us, after this
        S.edit = nullptr;
        S.edit_seq++;
        S.edit_invalid = false;
        if (S.field_brush) { DeleteObject(S.field_brush); S.field_brush = nullptr; }
        KillTimer(w, kTimerId);
        free_fonts();
        S.hits.clear();
        S.hover = -1;
        S.pressed.reset();
        S.mouse = {-1, -1};
        S.tracking = false;
        g_wnd = nullptr;
        return 0;
    }
    return DefWindowProcW(w, m, wp, lp);
}

LRESULT CALLBACK wnd_proc_safe(HWND w, UINT m, WPARAM wp, LPARAM lp) {
    SEH_TRY { return wnd_proc(w, m, wp, lp); }
    SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        if (m == WM_PAINT) ValidateRect(w, nullptr);
        return 0;
    }
}

void show_window() {
    if (!g_wnd) {
        // WS_CLIPCHILDREN: paint() blits the whole client area and must not paint over the EDIT
        g_wnd = CreateWindowExW(0, kWndClass, L"Cinder Settings", WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN, CW_USEDEFAULT, CW_USEDEFAULT,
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
        end_edit(true);   // the layout moves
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
    SEH_TRY { return host_proc(w, m, wp, lp); } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return 0; }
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
    SEH_TRY { return ui_thread_body(); }
    SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { vp_log("settings ui: crashed (%#lx), disabled", GetExceptionCode()); return 1; }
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
    SEH_TRY { start_unsafe(); } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {}
}

void settings_ui_show(const char* expand_plugin) {
    SEH_TRY { show_unsafe(expand_plugin); } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {}
}
