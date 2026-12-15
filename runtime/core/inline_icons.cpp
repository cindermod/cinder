// Icons inside text: Vencord's <svg> elements in decorator output (PlatformIndicators, ...) and
// Phoenix's own icons ("icons/<Name>.svg"), drawn inline where Phoenix draws a line of text.
//
// Text can't carry an icon, so a decorator's icon becomes a marker in its text:
//     U+2003 EM SPACE, U+E0100+n (variation selector 17+n: the icon's slot), U+2009 THIN SPACE
// The spaces reserve room (about 1.2em) and draw nothing; the selector is invisible. When gpui's
// TextLayout paints a line (text_paint, see plugins/messageLogger/render.cpp, ctx 0) we find the
// marker's glyph and paint the slot's SVG there with gpui's Window::paint_svg, tinted like
// Phoenix's own icons.
//
// Phoenix 2.0.101321:
//   paint_svg (0x9bd7970): anyhow::Error* (Window*, const Bounds<f32>* logical px, SharedString* path
//     (moved; a static str is fine), const u8* svg or NULL, usize len, const f32 transform[6],
//     const Hsla*, App*). With svg NULL it loads `path` from Phoenix's assets; with svg data, `path`
//     is only the sprite cache key, so every distinct SVG needs its own path.
//     A non-null result is a boxed error, dropped through its vtable's first entry.
//   text_paint: rcx TextLayout state, dl pass (1 = background only), r8 Window*, r9 App*.
//   state: +0x7c bit 0 bounds valid, +0x80 bounds {x, y, w, h} f32, +0x90 line height f32,
//     lines as in render.cpp (0x38 each: +0x08 runs, +0x10 runs len, +0x18 text, +0x30 Arc layout).
//   Arc<WrappedLineLayout> (line+0x30): +0x18 Arc<LineLayout>, +0x20 wrap boundaries SmallVec<[{run, glyph}; 1]>
//     (capacity at +0x30: < 2 = inline, length = capacity; else +0x20 ptr, +0x28 len).
//   LineLayout (Arc + 0x10): +0x08 runs ptr, +0x10 runs len (0x20 each: +0x08 glyphs ptr, +0x10 len),
//     +0x20 font size, +0x24 width. Glyph (0x18): +0 x f32, +8 byte index usize.
#include "core/inline_icons.h"
#include "core/symbols.h"
#include <windows.h>
#include <atomic>
#include <cmath>
#include <cstring>
#include <mutex>
#include <string>

extern void vp_log(const char* fmt, ...);

namespace {

constexpr uint32_t kPaintSvgRva = 0x9bd7970;
const uint8_t kPaintSvgHead[16] = {0x55,0x41,0x57,0x41,0x56,0x41,0x54,0x56,0x57,0x53,0x48,0x81,0xec,0xd0,0x01,0x00};
using PaintSvg = void* (*)(void* window, const float* bounds, void* path, const uint8_t* svg, size_t len,
                           const float* transform, const float* hsla, void* app);
PaintSvg g_paint = nullptr;

constexpr int kSlots = 240;
struct Slot {
    std::string key;    // dedupe: path or svg + colour + size
    std::string path;   // sprite key / asset path (never freed: Phoenix's atlas keeps pointers to it)
    std::string svg;    // markup, empty for one of Phoenix's assets
    float hsla[4];      // a == 0: the text's own colour
    float size;         // wanted size in px (0: fit the line)
};
Slot* g_slots[kSlots];
std::atomic<int> g_count{0};
std::mutex g_mu;
volatile LONG g_errors = 0, g_faults = 0, g_painted = 0;

void rgb_to_hsla(uint32_t rgba, float out[4]) {
    float r = ((rgba >> 24) & 0xff) / 255.f, g = ((rgba >> 16) & 0xff) / 255.f, b = ((rgba >> 8) & 0xff) / 255.f;
    float a = (rgba & 0xff) / 255.f;
    float mx = max(r, max(g, b)), mn = min(r, min(g, b)), l = (mx + mn) / 2, h = 0, s = 0;
    if (mx != mn) {
        float d = mx - mn;
        s = l > 0.5f ? d / (2 - mx - mn) : d / (mx + mn);
        if (mx == r) h = (g - b) / d + (g < b ? 6 : 0);
        else if (mx == g) h = (b - r) / d + 2;
        else h = (r - g) / d + 4;
        h /= 6;
    }
    out[0] = h; out[1] = s; out[2] = l; out[3] = a;
}

bool smolstr(const uint8_t* s, const uint8_t** p, size_t* n) {
    uint8_t tag = s[0];
    if (tag <= 23) { *p = s + 1; *n = tag; return true; }
    const uint8_t* ptr = *(const uint8_t* const*)(s + 8);
    *n = *(const size_t*)(s + 16);
    if (tag == 24) { *p = ptr; return true; }
    if (tag == 25) { *p = ptr + 16; return true; }
    return false;
}

// Marker at t[i]: EM SPACE + U+E0100..U+E01EF (+ optional THIN SPACE). Returns the slot or -1.
int marker_at(const uint8_t* t, size_t n, size_t i, size_t* len) {
    if (i + 7 > n || t[i] != 0xE2 || t[i + 1] != 0x80 || t[i + 2] != 0x83) return -1;
    const uint8_t* v = t + i + 3;
    if (v[0] != 0xF3 || v[1] != 0xA0 || v[2] < 0x84 || v[2] > 0x87) return -1;
    uint32_t cp = ((v[0] & 0x07u) << 18) | ((v[1] & 0x3Fu) << 12) | ((v[2] & 0x3Fu) << 6) | (v[3] & 0x3Fu);
    if (cp < 0xE0100 || cp >= 0xE0100 + kSlots) return -1;
    *len = 7;
    if (i + 10 <= n && t[i + 7] == 0xE2 && t[i + 8] == 0x80 && t[i + 9] == 0x89) *len = 10;
    return (int)(cp - 0xE0100);
}

struct Draw { float b[4]; int slot; float hsla[4]; };

// Colour of the decoration run covering byte `at` of a line.
bool run_color(uint8_t* line, size_t at, float out[4]) {
    uint8_t* runs = *(uint8_t**)(line + 0x08);
    size_t nr = *(size_t*)(line + 0x10), pos = 0;
    if (!runs || nr > 4096) return false;
    for (size_t k = 0; k < nr; k++) {
        uint8_t* r = runs + k * 0x5c;
        pos += *(uint32_t*)(r + 0x48);
        if (at < pos) { memcpy(out, r + 0x4c, 16); return true; }
    }
    return false;
}

// Finds the markers of one line and where they are drawn. y = top of the line's first row.
int collect_line(uint8_t* line, float x, float y, float lh, Draw* out, int cap) {
    const uint8_t* t; size_t n;
    if (!smolstr(line + 0x18, &t, &n) || n < 7 || n > 100000) return 0;
    if (!memchr(t, 0xE2, n)) return 0;
    uint8_t* wl = *(uint8_t**)(line + 0x30);
    if (!wl) return 0;
    uint8_t* ll = *(uint8_t**)(wl + 0x18);
    if (!ll) return 0;
    ll += 0x10;
    uint8_t* runs = *(uint8_t**)(ll + 0x08);
    size_t nruns = *(size_t*)(ll + 0x10);
    float width = *(float*)(ll + 0x24);
    if (!runs || nruns > 4096) return 0;
    size_t wcap = *(size_t*)(wl + 0x30);
    const uint64_t* wraps = wcap < 2 ? (const uint64_t*)(wl + 0x20) : *(const uint64_t**)(wl + 0x20);
    size_t nwraps = wcap < 2 ? wcap : *(size_t*)(wl + 0x28);
    if (nwraps > 4096) return 0;

    int got = 0;
    for (size_t i = 0; i + 7 <= n && got < cap; i++) {
        size_t mlen;
        int slot = marker_at(t, n, i, &mlen);
        if (slot < 0 || slot >= g_count.load(std::memory_order_acquire)) continue;
        // The marker's first glyph, the glyph after it, and the row it is on.
        float x0 = -1, x1 = -1, row_x = 0;
        size_t row = 0;
        for (size_t r = 0; r < nruns && x1 < 0; r++) {
            uint8_t* g = *(uint8_t**)(runs + r * 0x20 + 0x08);
            size_t ng = *(size_t*)(runs + r * 0x20 + 0x10);
            if (!g || ng > 100000) return got;
            for (size_t k = 0; k < ng; k++) {
                const uint8_t* gl = g + k * 0x18;
                float gx = *(const float*)gl;
                size_t idx = *(const size_t*)(gl + 8);
                if (x0 < 0) {
                    // wrap boundaries passed so far = this glyph's row
                    while (row < nwraps && (wraps[row * 2] < r || (wraps[row * 2] == r && wraps[row * 2 + 1] <= k))) {
                        row_x = gx;
                        row++;
                    }
                    if (idx == i) x0 = gx;
                } else if (idx >= i + mlen) { x1 = gx; break; }
            }
        }
        if (x0 < 0) { i += mlen - 1; continue; }
        if (x1 < 0 || x1 < x0) x1 = width;
        float adv = x1 - x0;
        Slot* s = g_slots[slot];
        float size = min(adv * 0.9f, lh * 0.95f);
        if (s->size > 0) size = min(size, s->size);
        if (size < 4) { i += mlen - 1; continue; }
        Draw& d = out[got];
        d.b[0] = x + (x0 - row_x) + (adv - size) / 2;
        d.b[1] = y + row * lh + (lh - size) / 2;
        d.b[2] = d.b[3] = size;
        d.slot = slot;
        memcpy(d.hsla, s->hsla, 16);
        if (d.hsla[3] == 0 && !run_color(line, i, d.hsla)) { d.hsla[0] = 0; d.hsla[1] = 0; d.hsla[2] = 0.8f; d.hsla[3] = 1; }
        got++;
        i += mlen - 1;
    }
    return got;
}

int collect(uint8_t* st, Draw* out, int cap) {
    int got = 0;
    __try {
        if (!(*(uint8_t*)(st + 0x7c) & 1)) return 0;
        float x = *(float*)(st + 0x80), y = *(float*)(st + 0x84), lh = *(float*)(st + 0x90);
        if (!(lh > 1 && lh < 500)) return 0;
        size_t count = *(size_t*)(st + 0x30);
        uint8_t* lines; size_t n;
        if (count < 2) { lines = st + 0x38; n = count; }
        else { lines = *(uint8_t**)(st + 0x38); n = *(size_t*)(st + 0x40); }
        if (n > 100000) return 0;
        for (size_t i = 0; i < n && got < cap; i++) {
            uint8_t* line = lines + i * 0x38;
            got += collect_line(line, x, y, lh, out + got, cap - got);
            uint8_t* wl = *(uint8_t**)(line + 0x30);
            size_t wraps = 0;
            if (wl) { size_t c = *(size_t*)(wl + 0x30); wraps = c < 2 ? c : *(size_t*)(wl + 0x28); }
            y += (float)(wraps + 1) * lh;
        }
    } __except (EXCEPTION_EXECUTE_HANDLER) {
        if (InterlockedIncrement(&g_faults) <= 3) vp_log("inline icons: fault reading a text layout (ignored)");
        return 0;
    }
    return got;
}

}  // namespace

bool inline_icons_init(uint8_t* exe) {
    uint8_t* p = cinder_symbol_opt("paint_svg");
    if (!p && memcmp(exe + kPaintSvgRva, kPaintSvgHead, sizeof kPaintSvgHead) == 0) p = exe + kPaintSvgRva;
    g_paint = (PaintSvg)p;
    vp_log("inline icons: paint_svg %s", p ? "found" : "not found on this build, icons in text are left blank");
    return p != nullptr;
}

bool inline_icons_available() { return g_paint != nullptr; }

std::string inline_icon_marker(const std::string& path, const std::string& svg, uint32_t rgba, float size) {
    if (!g_paint || (path.empty() && svg.empty())) return "";
    std::string key = path + '\n' + svg + '\n' + std::to_string(rgba) + '\n' + std::to_string((int)(size * 4));
    int slot = -1;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        int n = g_count.load();
        for (int i = 0; i < n; i++) if (g_slots[i]->key == key) { slot = i; break; }
        if (slot < 0) {
            if (n >= kSlots) {
                static bool warned = false;
                if (!warned) { warned = true; vp_log("inline icons: all %d icon slots used, further icons are not drawn", kSlots); }
                return "";
            }
            Slot* s = new Slot();
            s->key = key;
            s->svg = svg;
            if (!path.empty()) s->path = path;
            else s->path = "cinder/svg/" + std::to_string(std::hash<std::string>{}(svg)) + ".svg";
            if (rgba & 0xff) rgb_to_hsla(rgba, s->hsla);
            else memset(s->hsla, 0, sizeof s->hsla);
            s->size = size;
            g_slots[n] = s;
            g_count.store(n + 1, std::memory_order_release);
            slot = n;
        }
    }
    uint32_t cp = 0xE0100 + slot;
    char m[10] = {'\xE2', '\x80', '\x83',
                  (char)0xF3, (char)(0x80 | ((cp >> 12) & 0x3F)), (char)(0x80 | ((cp >> 6) & 0x3F)), (char)(0x80 | (cp & 0x3F)),
                  '\xE2', '\x80', '\x89'};
    return std::string(m, sizeof m);
}

void inline_icons_paint(uint8_t* state, uint8_t pass, void* window, void* app) {
    if (!g_paint || pass == 1 || !window || !app || g_count.load(std::memory_order_relaxed) == 0) return;
    Draw draws[32];
    int n = collect(state, draws, 32);
    static const float kIdentity[6] = {1, 0, 0, 1, 0, 0};
    for (int i = 0; i < n; i++) {
        Slot* s = g_slots[draws[i].slot];
        uint8_t path[24] = {};
        path[0] = 0x18;   // &'static str: Phoenix keeps the pointer, so the slot's string is never freed
        *(const char**)(path + 8) = s->path.data();
        *(size_t*)(path + 16) = s->path.size();
        void* err = g_paint(window, draws[i].b, path, s->svg.empty() ? nullptr : (const uint8_t*)s->svg.data(),
                            s->svg.size(), kIdentity, draws[i].hsla, app);
        if (err) {
            if (InterlockedIncrement(&g_errors) <= 3) vp_log("inline icons: could not draw %s", s->path.c_str());
            (*(void (**)(void*))*(void**)err)(err);   // anyhow::Error: drop through its vtable
        } else if (InterlockedIncrement(&g_painted) == 1) {
            vp_log("inline icons: first icon drawn (%s, %.0fpx)", s->path.c_str(), draws[i].b[2]);
        }
    }
}
