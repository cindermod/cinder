// Icons inside text: Vencord's <svg> elements in decorator output (PlatformIndicators, ...) and
// Phoenix's own icons ("icons/<Name>.svg"), drawn inline where Phoenix draws a line of text.
//
// Text can't carry an icon, so a decorator's icon becomes a marker in its text:
//     U+2003 EM SPACE, U+E0100+n (icon slot), the session tag, U+2009 THIN SPACE
// An icon with a tooltip has a second selector after the tag, U+E0100+k: its text's slot in a pool
// of its own (g_tips), so tooltip texts never take icon slots.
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
#include "core/features.h"
#include "core/session_marker.h"
#include "core/image_policy.h"
#include "core/inline_icons.h"
#include "core/symbols.h"
#include "core/fetch.h"
#include "ui/native_page.h"
#include "ui/themes.h"
#include <windows.h>
#include "core/seh.h"
#ifdef __linux__
#include "MinHook.h"
#include "platform/linux/os.h"
#endif
#ifdef _WIN32
#include <wincodec.h>
#endif
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdlib>
#include <cmath>
#include <cstring>
#include <deque>
#include <mutex>
#include <string>
#include <system_error>
#include <thread>
#include <utility>
#include <vector>

#include "core/log.h"
#include "plugins/messageLogger/render.h"
#include "ui/tooltip.h"
#include "ui/ui_scale.h"
#include "core/hook_batch.h"
void* modal_app();   // ui/modal.cpp
#pragma comment(lib, "windowscodecs.lib")
#pragma comment(lib, "ole32.lib")

namespace {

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
    std::string theme;  // the theme's colour it has ("text-muted"), or empty
};
Slot* g_slots[kSlots];
std::atomic<int> g_count{0};
std::mutex g_mu;
// Tooltip texts (the Tooltip around an icon, shown on hover, ui/tooltip.cpp): a pool of their own,
// published as icon slots are. Never freed (a marker in a cached line may still name one).
std::string* g_tips[kSlots];
std::atomic<int> g_tip_count{0};
volatile LONG g_errors = 0, g_faults = 0, g_painted = 0, g_img_painted = 0;

void rgb_to_hsla(uint32_t rgba, float out[4]) {
    float r = ((rgba >> 24) & 0xff) / 255.f, g = ((rgba >> 16) & 0xff) / 255.f, b = ((rgba >> 8) & 0xff) / 255.f;
    float a = (rgba & 0xff) / 255.f;
    float mx = (std::max)(r, (std::max)(g, b)), mn = (std::min)(r, (std::min)(g, b)), l = (mx + mn) / 2, h = 0, s = 0;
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
void slot_colour(Slot& s, uint32_t rgba) {
    if (rgba & 0xff) rgb_to_hsla(rgba, s.hsla);
    else memset(s.hsla, 0, sizeof s.hsla);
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

// A variation selector U+E0100..U+E01EF at v (4 bytes, n left): its index, or -1.
int selector_at(const uint8_t* v, size_t n) {
    if (n < 4 || v[0] != 0xF3 || v[1] != 0xA0 || v[2] < 0x84 || v[2] > 0x87) return -1;
    uint32_t cp = ((v[0] & 0x07u) << 18) | ((v[1] & 0x3Fu) << 12) | ((v[2] & 0x3Fu) << 6) | (v[3] & 0x3Fu);
    return cp >= 0xE0100 && cp < 0xE0100 + (uint32_t)kSlots ? (int)(cp - 0xE0100) : -1;
}

// Marker at t[i]: EM SPACE (an icon) or FIGURE SPACE (an image) + U+E0100..U+E01EF + session tag (+ an icon's
// tooltip text, a second selector) (+ optional THIN SPACE). Returns the slot or -1; *img says which
// kind, *tip the tooltip text's slot (-1: none). An image marker followed by an EM SPACE is an
// image inside Phoenix's own text (*fit): it is fitted into the room the spaces take, as icons are,
// instead of drawing at its own size. *room: the trailing space is there (the marker is wider).
// An icon in the small text of a message's time has an EN SPACE after that one (js/cinder.js messageDecoration): wide_marker.
constexpr char kEnSpace[] = "\xE2\x80\x82";
bool wide_marker(const uint8_t* t, size_t i, size_t len) { return memcmp(t + i + len - 3, kEnSpace, 3) == 0; }
int marker_at(const uint8_t* t, size_t n, size_t i, size_t* len, bool* img, bool* fit, int* tip, bool* room, uint32_t* generation) {
    if (i + 7 > n || t[i] != 0xE2 || t[i + 1] != 0x80 || (t[i + 2] != 0x83 && t[i + 2] != 0x87)) return -1;
    *img = t[i + 2] == 0x87;
    int slot = selector_at(t + i + 3, n - i - 3);
    if (slot < 0) return -1;
    auto kind = *img ? session_marker::Image : session_marker::Icon;
    if (!session_marker::matches(t, n, i + 7, kind)) return -1;
    size_t e = i + 7 + session_marker::tag(kind).size();
    if (*img) {
        *generation = image_policy::decode(t + e, n - e);
        if (!*generation) return -1;
        e += image_policy::encoded_bytes;
    }
    *tip = *img ? -1 : selector_at(t + e, n - e);
    if (*tip >= 0) e += 4;
    *fit = *room = false;
    if (e + 3 <= n && t[e] == 0xE2 && t[e + 1] == 0x80 && t[e + 2] == 0x89) {
        e += 3;
        *room = true;
        if (!*img && e + 3 <= n && memcmp(t + e, kEnSpace, 3) == 0) e += 3;
    }
    else if (*img && e + 3 <= n && t[e] == 0xE2 && t[e + 1] == 0x80 && t[e + 2] == 0x83) { e += 3; *room = *fit = true; }
    *len = e - i;
    return slot;
}

struct Draw { float b[4]; int slot; float hsla[4]; bool img; int tip; uint32_t generation; };
constexpr float kIconOverAdv = 1.12f, kIconOverLine = 1.08f;   // icon size against the marker's room
constexpr float kWideOverLine = 1.4f;   // ... of a wide one: higher than the small text, as Vencord's 20 px beside a 12 px time

// Images (Vencord's <img>): fetched from their URL, decoded (WIC; Linux: platform/linux/image.cpp) and handed to
// gpui's Window::paint_image as an Arc<RenderImage> that Cinder owns (its strong count never reaches 0).
//
// Phoenix 2.0.101321:
//   paint_image (0x9bbbfd0): anyhow::Error* (Window*, const Bounds<f32>*, const Bounds<f32>* (the
//     same bounds again), const Corners<f32>* radii, ArcInner<RenderImage>* (moved), usize frame,
//     bool grayscale). Checked from Phoenix's own avatar paints.
//   ArcInner: +0 strong, +8 weak, +0x10 RenderImage (0x138 bytes): +0x00 0 and +0x08 0 on the
//     normal path, +0xf0 ImageId (the sprite atlas key), +0xf8 frame count (SmallVec, inline when 1),
//     +0x100 Frame (0x38): Vec<u8> {cap, ptr, len} of BGRA pixels (straight alpha), u32 width,
//     u32 height, then 0x10d01 and Ratio {0, 1} as Phoenix's decoder leaves them.
//   RenderImage::new (inlined, 2.0.101652 0xa5e7f00) also sets +0x50 (byte) 2, +0xe4 (u32) -1 and
//     +0x138 (f32) 1.0; Cinder sets them too when the patcher has read that constructor.
//   2.0.101989, and Linux since 2.0.101686: every field sits 8 bytes later (field render_image_shift
//     = 8): RenderImage starts with a new field, an Arc of nothing (counts 1 and 1, 0x10 bytes) that
//     the constructor always sets. It says whether the image is still alive: paint_image notes a Weak
//     of it with the image's id, and a window whose list has a Weak without an Arc takes that image's
//     tiles out of the sprite atlas (Linux 2.0.101989: 0x166b6710 notes, 0x16692dd0 looks and calls
//     0x164b9860). So each of Cinder's images has one of its own, and it ends with the image.
//     The memory stays Cinder's: its Weak is the last one, so Phoenix never frees it.
using PaintImage = void* (*)(void* window, const float* bounds, const float* bounds2, const float* radii, void* arc,
                             size_t frame, uint8_t grayscale);
PaintImage g_paint_image = nullptr;
// render_image_shift: 0 or 8, or -1 when the patcher did not read RenderImage's constructor. That is
// Cinder's first layout (shift 0, without the constructor's other fields), and only right on the two
// Windows builds it was compared on: on any other one a missing field turns images off.
int64_t g_ri_shift = -1;

// An image as Phoenix gets it, and what it is made of. All of it is Cinder's.
struct Picture {
    uint8_t* arc = nullptr;       // ArcInner<RenderImage>
    uint8_t* pixels = nullptr;
    uint64_t* alive = nullptr;    // the Arc of nothing it starts with (shift 8)
    size_t bytes = 0;
    bool solid = false;           // nothing shows through its disc
};

// All slot state is protected by g_mu. Draw records only retain a generation,
// never a pointer to a recyclable slot.
struct ImgSlot : Picture {
    std::string key;
    float w, h, radius;
    uint64_t used = 0;
    image_policy::FetchState::Clock::time_point keep_until = (image_policy::FetchState::Clock::time_point::min)();
    uint32_t generation = 0;
    image_policy::FetchState fetch;
    std::string url;             // to load it again
    bool given_back = false;     // it was there, and its memory was given back (image_policy::give_back)
    bool wanted = false;         // painted since
};
ImgSlot g_imgs[kSlots];
std::atomic<bool> g_have_images{false};
uint64_t g_access = 0;
uint32_t g_generation = 0;

// Downloads that wait for their turn (image_policy::Downloads), first come first served. At most one
// for each slot: a slot that waits counts as loading. Under g_mu.
struct Waiting { int slot; std::string url; int max_w, max_h; };
std::deque<Waiting> g_waiting;
image_policy::Downloads g_downloads;
bool g_wake_set = false;   // a thread waits until the minute allows more
bool g_keeper = false;     // a thread gives memory back while there are pictures
image_policy::Redraws g_redraws;
std::vector<uint64_t*> g_ended;           // the first fields of images that are gone, while a window still has a Weak of them
std::atomic<bool> g_any_wanted{false};    // a slot is `wanted`

// Nothing of Phoenix's holds the slot's image (image_policy::slot_for checks the rest).
bool reusable(const Picture& m) {
    if (!m.arc) return true;
    // A paint borrows a strong reference under the same lock. Skip images
    // with any outstanding references, including weak references.
    auto* counts = reinterpret_cast<volatile LONG64*>(m.arc);
    return InterlockedCompareExchange64(counts, 0, 0) == (1LL << 40) &&
           InterlockedCompareExchange64(counts + 1, 0, 0) == 1;
}

// Takes the image out of its slot, which stays the picture's. Under g_mu, and only when it is `reusable`; free_pictures
// has the rest, without the lock.
Picture take_picture(ImgSlot& m) {
    Picture p = m;
    static_cast<Picture&>(m) = {};
    return p;
}

// Any thread. Phoenix's windows see that the images are gone, and give their places in the atlas back.
void free_pictures(const std::vector<Picture>& gone) {
    for (const Picture& p : gone) {
        HeapFree(GetProcessHeap(), 0, p.pixels);
        HeapFree(GetProcessHeap(), 0, p.arc);
        if (p.alive) InterlockedDecrement64((volatile LONG64*)p.alive);
    }
    std::lock_guard<std::mutex> lk(g_mu);
    for (const Picture& p : gone) if (p.alive) g_ended.push_back(p.alive);
    std::erase_if(g_ended, [](uint64_t* a) {
        if (InterlockedCompareExchange64((volatile LONG64*)a + 1, 0, 0) != 1) return false;   // a window's Weak
        HeapFree(GetProcessHeap(), 0, a);
        return true;
    });
}

struct Dimensions { float w, h; };
bool dimensions(int slot, uint32_t generation, Dimensions& size) {
    std::lock_guard<std::mutex> lock(g_mu);
    auto& m = g_imgs[slot];
    if (m.generation != generation) return false;
    if (!m.arc) {
        if (m.given_back && !m.wanted && m.fetch.may_begin()) { m.wanted = true; g_any_wanted.store(true, std::memory_order_relaxed); }
        return false;
    }
    size = {m.w * ui_scale(), m.h * ui_scale()};
    image_policy::touch(m, g_access);
    return true;
}

uint8_t* borrow_image(const Draw& draw, float& radius) {
    std::lock_guard<std::mutex> lock(g_mu);
    auto& m = g_imgs[draw.slot];
    if (!m.arc || m.generation != draw.generation) return nullptr;
    radius = m.radius * draw.b[2] / m.w;
    InterlockedIncrement64((volatile LONG64*)m.arc);
    return m.arc;
}
// sizeof(ShapedRun) in a LineLayout (field text_run_size; Windows: 0x20 on 2.0.101321 and
// 2.0.101652, 0x40 on 2.0.101989; Linux: 0x28 up to 2.0.101686, 0x30 on 2.0.101989): only its
// glyphs {ptr +8, len +0x10} are read. Linux sets it in paint_line_install.
size_t g_run_size = 0x20;
// TextLayout::paint(state, pass, window, app) passes the App on Windows until 2.0.101652;
// 2.0.101989 dropped it (field text_paint_app 0), so the App Cinder captured is used there.
bool g_text_paint_app = true;

// One line of laid-out text, as the paint hooks find it.
struct LineView {
    const uint8_t* t; size_t n;   // the text
    uint8_t* ll;                  // LineLayout (in the Arc, past its counts)
    size_t run_size;              // its shaped runs: g_run_size (field text_run_size)
    const uint64_t* wraps;        // wrap boundaries {run, glyph}
    size_t nwraps;
    uint8_t* druns;               // decoration runs (0x5c each: +0x48 byte length, +0x4c Hsla)
    size_t ndruns;
    // Where a row starts on screen: origin x, or the aligned x (Linux, see aligned_x).
    float (*row_x)(const LineView& v, size_t row, float row_start, void* ctx);
    void* ctx;
};

// Colour of the decoration run covering byte `at` of a line.
bool run_color(const LineView& v, size_t at, float out[4]) {
    size_t pos = 0;
    if (!v.druns || v.ndruns > 4096) return false;
    for (size_t k = 0; k < v.ndruns; k++) {
        uint8_t* r = v.druns + k * 0x5c;
        pos += *(uint32_t*)(r + 0x48);
        if (at < pos) { memcpy(out, r + 0x4c, 16); return true; }
    }
    return false;
}

// Finds the markers of one line and where they are drawn. y = top of the line's first row.
int collect_line(const LineView& v, float y, float lh, Draw* out, int cap) {
    const uint8_t* t = v.t;
    size_t n = v.n;
    if (!t || n < 7 || n > 100000) return 0;
    if (!memchr(t, 0xE2, n)) return 0;
    uint8_t* ll = v.ll;
    if (!ll) return 0;
    uint8_t* runs = *(uint8_t**)(ll + 0x08);
    size_t nruns = *(size_t*)(ll + 0x10);
    float width = *(float*)(ll + 0x24);
    if (!runs || nruns > 4096) return 0;
    const uint64_t* wraps = v.wraps;
    size_t nwraps = v.nwraps;
    if (nwraps > 4096 || (nwraps && !wraps)) return 0;

    int got = 0;
    for (size_t i = 0; i + 7 <= n && got < cap; i++) {
        size_t mlen;
        bool img = false, fit = false, room = false;
        int tip = -1;
        uint32_t generation = 0;
        Dimensions image_size{};
        int slot = marker_at(t, n, i, &mlen, &img, &fit, &tip, &room, &generation);
        if (slot < 0) continue;
        if (img ? !dimensions(slot, generation, image_size)
                : slot >= g_count.load(std::memory_order_acquire)) { i += mlen - 1; continue; }
        // The marker's first glyph, the glyph after it, and the row it is on.
        float x0 = -1, x1 = -1, row_x = 0;
        size_t row = 0;
        for (size_t r = 0; r < nruns && x1 < 0; r++) {
            uint8_t* g = *(uint8_t**)(runs + r * v.run_size + 0x08);
            size_t ng = *(size_t*)(runs + r * v.run_size + 0x10);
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
        float x = v.row_x(v, row, row_x, v.ctx);
        if (img) {
            // Images draw from the marker's top-left at their own size; the element around the
            // marker reserves the room (see the <img> conversion in js/cinder/ui.js). In text
            // (fit), they are scaled into the marker's room and centred on the line.
            Draw& d = out[got];
            d.b[0] = x + (x0 - row_x);
            d.b[1] = y + row * lh;
            d.b[2] = image_size.w;
            d.b[3] = image_size.h;
            if (fit) {
                float s = (std::min)((std::min)(adv * 0.85f, lh * 0.95f), (std::min)(image_size.w, image_size.h));
                if (s < 4) { i += mlen - 1; continue; }
                d.b[0] += (adv - s) / 2;
                d.b[1] += (lh - s) / 2;
                d.b[2] = d.b[3] = s;
            }
            d.slot = slot;
            d.img = true;
            d.generation = generation;
            d.tip = -1;
            got++;
            i += mlen - 1;
            continue;
        }
        Slot* s = g_slots[slot];
        // Slightly wider than the marker's room and up to the line's height, as Vencord's icons
        // are bigger than the text around them (message headers: the time's small font).
        float size = (std::min)(adv * kIconOverAdv, lh * (wide_marker(t, i, mlen) ? kWideOverLine : kIconOverLine));
        if (s->size > 0) size = (std::min)(size, s->size * ui_scale());
        if (size < 4) { i += mlen - 1; continue; }
        Draw& d = out[got];
        d.b[0] = x + (x0 - row_x) + (adv - size) / 2;
        d.b[1] = y + row * lh + (lh - size) / 2;
        d.b[2] = d.b[3] = size;
        d.slot = slot;
        d.img = false;
        d.tip = tip;
        memcpy(d.hsla, s->hsla, 16);
        if (d.hsla[3] == 0 && !run_color(v, i, d.hsla)) { d.hsla[0] = 0; d.hsla[1] = 0; d.hsla[2] = 0.8f; d.hsla[3] = 1; }
        got++;
        i += mlen - 1;
    }
    return got;
}

float left_x(const LineView&, size_t, float, void* ctx) { return *(const float*)ctx; }

int collect(uint8_t* st, Draw* out, int cap) {
    SEH_TRY {
        int got = 0;   // inside the guard (core/seh.h): not valid after a fault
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
            uint8_t* wl = *(uint8_t**)(line + 0x30);
            if (wl && *(uint8_t**)(wl + 0x18)) {
                LineView v{};
                if (smolstr(line + 0x18, &v.t, &v.n)) {
                    v.ll = *(uint8_t**)(wl + 0x18) + 0x10;
                    v.run_size = g_run_size;
                    size_t wcap = *(size_t*)(wl + 0x30);
                    v.wraps = wcap < 2 ? (const uint64_t*)(wl + 0x20) : *(const uint64_t**)(wl + 0x20);
                    v.nwraps = wcap < 2 ? wcap : *(size_t*)(wl + 0x28);
                    v.druns = *(uint8_t**)(line + 0x08);
                    v.ndruns = *(size_t*)(line + 0x10);
                    v.row_x = left_x;
                    v.ctx = &x;
                    got += collect_line(v, y, lh, out + got, cap - got);
                }
            }
            size_t wraps = 0;
            if (wl) { size_t c = *(size_t*)(wl + 0x30); wraps = c < 2 ? c : *(size_t*)(wl + 0x28); }
            y += (float)(wraps + 1) * lh;
        }
        return got;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        if (InterlockedIncrement(&g_faults) <= 3) vp_log("inline icons: fault reading a text layout (ignored)");
        return 0;
    }
}

#ifdef __linux__
void paint_line_install();
bool g_line_colours = false;   // every painted line, rich text spans too, passes line_runs
#endif

}  // namespace

#ifdef __linux__
bool inline_line_colours() { return g_line_colours; }
#endif
bool inline_pictures_on() {
    if (g_paint_image) return true;
    cinder_symbol_opt("paint_image");   // (names what is missing for core/features.h)
#ifdef __linux__
    cinder_symbol_opt("paint_line");
#endif
    return false;
}

namespace {
// The theme's colours are others now (UI thread, as painting). An icon keeps its slot, and so its marker in the texts that
// have it: only the slot's colour changes. A slot made meanwhile (g_mu) has the new colour already.
void follow_theme() {
    std::lock_guard<std::mutex> lk(g_mu);
    for (int i = 0, n = g_count.load(); i < n; i++) {
        uint32_t rgba;
        if (!g_slots[i]->theme.empty() && themes_colour(g_slots[i]->theme, &rgba)) slot_colour(*g_slots[i], rgba);
    }
}
}  // namespace

bool inline_icons_init(uint8_t* exe) {
    uint8_t* p = cinder_symbol_opt("paint_svg");
#ifdef _WIN32
    int64_t rs = cinder_field("text_run_size", 0x20);
    if (rs < 0x20 || rs > 0x80 || rs % 8) {
        vp_log("inline icons: the text runs' size is unknown on this build, icons and images in text off");
        return false;
    }
    g_run_size = (size_t)rs;
    g_text_paint_app = cinder_field("text_paint_app", 1) == 1;
    if (!g_text_paint_app) vp_log("inline icons: text paint has no App argument on this build, using the captured App");
#endif
    g_paint = (PaintSvg)p;
    themes_on_colours(&follow_theme);
    vp_log("inline icons: paint_svg %s", p ? "found" : "not found on this build, icons in text are left blank");
    uint8_t* pi = cinder_symbol_opt("paint_image");
    g_ri_shift = cinder_field_opt("render_image_shift", -1);
    if (g_ri_shift != -1 && g_ri_shift != 0 && g_ri_shift != 8) {
        vp_log("inline icons: RenderImage shift %lld is not one Cinder knows, images are left blank", (long long)g_ri_shift);
        pi = nullptr;
    }
#ifdef _WIN32
    const bool first_layout = cinder_is_baseline() || strcmp(cinder_build(), "phoenix-2.0.101652") == 0;
#else
    const bool first_layout = false;
#endif
    if (pi && g_ri_shift == -1 && !first_layout) {
        vp_log("inline icons: RenderImage's layout is unknown on this build, images are left blank");
        pi = nullptr;
    }
    g_paint_image = (PaintImage)pi;
    vp_log("inline icons: paint_image %s", pi ? "found" : "not found or not usable on this build, images are left blank");
#ifdef __linux__
    paint_line_install();
#endif
    return p != nullptr;
}

bool inline_icons_available() { return g_paint != nullptr; }

std::string inline_icon_marker(const std::string& path, const std::string& svg, uint32_t rgba, float size) {
    return inline_icon_marker_tip(path, svg, rgba, size, std::string());
}

std::string inline_icon_marker_tip(const std::string& path, const std::string& svg, uint32_t rgba, float size,
                                   const std::string& tip, const std::string& theme) {
    if (!g_paint || (path.empty() && svg.empty())) return "";
    std::string key = path + '\n' + svg + '\n' + std::to_string(rgba) + '\n' + std::to_string((int)(size * 4)) + '\n' + theme;
    int slot = -1, tip_slot = -1;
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
            s->theme = theme;
            uint32_t now = rgba;
            if (!theme.empty()) themes_colour(theme, &now);
            slot_colour(*s, now);
            s->size = size;
            g_slots[n] = s;
            g_count.store(n + 1, std::memory_order_release);
            slot = n;
        }
        // The tooltip text: its own slot, shared by every icon with the same text. When the pool is
        // full the icon is drawn without it.
        if (!tip.empty()) {
            int nt = g_tip_count.load();
            for (int i = 0; i < nt; i++) if (*g_tips[i] == tip) { tip_slot = i; break; }
            if (tip_slot < 0 && nt < kSlots) {
                g_tips[nt] = new std::string(tip);
                g_tip_count.store(nt + 1, std::memory_order_release);
                tip_slot = nt;
            }
            if (tip_slot < 0) {
                static bool warned = false;
                if (!warned) { warned = true; vp_log("inline icons: all %d tooltip texts used, further icons are drawn without theirs", kSlots); }
            }
        }
    }
    auto selector = [](std::string& out, int k) {
        uint32_t cp = 0xE0100 + k;
        out += (char)0xF3;
        out += (char)(0x80 | ((cp >> 12) & 0x3F));
        out += (char)(0x80 | ((cp >> 6) & 0x3F));
        out += (char)(0x80 | (cp & 0x3F));
    };
    std::string m = "\xE2\x80\x83";   // EM SPACE
    selector(m, slot);
    m += session_marker::tag(session_marker::Icon);
    if (tip_slot >= 0) selector(m, tip_slot);
    m += "\xE2\x80\x89";             // THIN SPACE
    return m;
}

bool inline_icons_spoken(std::string& text) {
    std::string out;
    size_t kept = 0;   // up to here the text is in out
    const auto* t = (const uint8_t*)text.data();
    const size_t n = text.size();
    for (size_t i = 0; i + 7 <= n; i++) {
        size_t len;
        bool img, fit, room;
        int tip;
        uint32_t generation;
        if (marker_at(t, n, i, &len, &img, &fit, &tip, &room, &generation) < 0) continue;
        out.append(text, kept, i - kept);
        if (tip >= 0 && tip < g_tip_count.load(std::memory_order_acquire)) {
            const std::string& name = *g_tips[tip];
            size_t fits = (std::min)(name.size(), len - 2);   // two spaces and the name in the marker's place
            while (fits < name.size() && fits && ((uint8_t)name[fits] & 0xC0) == 0x80) fits--;   // a whole character
            if (!out.empty() && out.back() != ' ') out += ' ';
            out.append(name, 0, fits);
            if (fits && i + len < n && t[i + len] != ' ') out += ' ';
        }
        kept = i + len;
        i = kept - 1;
    }
    if (!kept) return false;
    out.append(text, kept, n - kept);
    text = std::move(out);
    return true;
}

namespace {

void load_wanted();       // below
bool g_painting = false;  // UI thread: paint_image was called from here

void paint_draws(const Draw* draws, int n, void* window, void* app) {
    static const float kIdentity[6] = {1, 0, 0, 1, 0, 0};
    for (int i = 0; i < n; i++) {
        if (draws[i].img) {
            if (!g_paint_image) continue;
            float r = 0;
            uint8_t* arc = borrow_image(draws[i], r);   // paint_image consumes the reference
            if (!arc) continue;
            float radii[4] = {r, r, r, r};
            g_painting = true;
            void* err = g_paint_image(window, draws[i].b, draws[i].b, radii, arc, 0, 0);
            g_painting = false;
            if (err) {
                if (InterlockedIncrement(&g_errors) <= 3) vp_log("inline icons: could not draw image");
                (*(void (**)(void*))*(void**)err)(err);
            } else if (InterlockedIncrement(&g_img_painted) == 1) {
                vp_log("inline icons: first image drawn (%.0fx%.0f)", draws[i].b[2], draws[i].b[3]);
            }
            continue;
        }
        if (!g_paint || !app) continue;
        Slot* s = g_slots[draws[i].slot];
        uint8_t path[24] = {};
        path[0] = 0x18;   // &'static str: Phoenix keeps the pointer, so the slot's string is never freed
        *(const char**)(path + 8) = s->path.data();
        *(size_t*)(path + 16) = s->path.size();
        void* err = g_paint(window, draws[i].b, path, s->svg.empty() ? nullptr : (const uint8_t*)s->svg.data(),
                            s->svg.size(), kIdentity, draws[i].hsla, app);
        if (err) {
            if (InterlockedIncrement(&g_errors) <= 3) vp_log("inline icons: could not draw an icon (%s)", s->svg.empty() ? "Discord's" : "a plugin's");
            (*(void (**)(void*))*(void**)err)(err);   // anyhow::Error: drop through its vtable
        } else if (InterlockedIncrement(&g_painted) == 1) {
            vp_log("inline icons: first icon drawn (%.0fpx)", draws[i].b[2]);
        }
        int tip = draws[i].tip;   // hover shows it
        if (!err && tip >= 0 && tip < g_tip_count.load(std::memory_order_acquire)) cinder_tooltip_region(draws[i].b, *g_tips[tip], window, app);
    }
}

#ifdef __linux__
// Linux: gpui inlines WrappedLine::paint and TextLayout's paint into their callers, so the icons are
// drawn where every line of text reaches the screen, gpui's paint_line (Phoenix 2.0.101686):
//   paint_line(rdi Window*, rsi &Args) -> anyhow::Error* (rax). Args:
//     +0x00 &f32 line height        +0x08 &LineLayout (in the Arc)
//     +0x10 decoration runs ptr     +0x18 their count (0x5c each, as on Windows)
//     +0x20 wrap boundaries ptr     +0x28 their count ({run, glyph} usize pairs)
//     +0x30 &{x, y} origin (top-left of the first row)
//     +0x38 &Option<f32> align width ({u8 tag, f32}; None: the layout's width)
//     +0x40 &u8 TextAlign           +0x48 text ptr, +0x50 its length (a plain &str)
//   LineLayout: runs {cap, glyphs ptr, len, ...} of field text_run_size bytes on Linux (0x28 up to
//   2.0.101686, 0x30 from 2.0.101989), glyphs 0x18.
// Rows of centred or right-aligned text start where gpui's aligned_origin_x puts them (symbol
// text_align_x); without it, only left-aligned lines get their icons.
struct LineArgs { float origin_x, align_width; uint8_t align; };
// wrap: Option<&WrapBoundary>, passed by reference (null: the last row).
using AlignX = float (*)(uint32_t align, uint8_t* ll, const uint8_t* text, size_t len, const uint64_t* const* wrap,
                         float origin_x, float align_width, float row_start);
AlignX g_align_x = nullptr;
std::atomic<void*> g_app_hint{nullptr};

float aligned_x(const LineView& v, size_t row, float row_start, void* ctx) {
    const LineArgs* a = (const LineArgs*)ctx;
    if (a->align == 0 || !g_align_x) return a->origin_x;   // TextAlign::Left: the origin, as gpui returns it
    const uint64_t* wrap = row < v.nwraps ? v.wraps + row * 2 : nullptr;
    return g_align_x(a->align, v.ll, v.t, v.n, wrap ? &wrap : nullptr, a->origin_x, a->align_width, row_start);
}

struct Ret2 { void* a; void* b; };
using PaintLine = Ret2 (*)(void* window, const uint8_t* args);

// mana rich_text's span painter (rich_text_glyph_runs: rdi = the span, Arc<LineLayout> at +0x20 and
// its text, a SmolStr, at +0x28) paints through a runs paint that hands paint_line an empty text.
// The span is kept while its painter runs (UI thread only), so paint_line can match its layout. The
// detour passes every argument register on (xmm0-7 as doubles) and six stack slots, more than the
// painter's four.
using SpanPaint = Ret2 (*)(uint64_t, uint64_t, uint64_t, uint64_t, uint64_t, uint64_t, uint64_t, uint64_t, uint64_t,
                           uint64_t, uint64_t, uint64_t, double, double, double, double, double, double, double, double);
SpanPaint g_span_orig = nullptr;
const uint8_t* g_span = nullptr;

Ret2 span_hook(uint64_t a1, uint64_t a2, uint64_t a3, uint64_t a4, uint64_t a5, uint64_t a6, uint64_t s1, uint64_t s2,
               uint64_t s3, uint64_t s4, uint64_t s5, uint64_t s6, double x0, double x1, double x2, double x3, double x4,
               double x5, double x6, double x7) {
    const uint8_t* prev = g_span;
    g_span = (const uint8_t*)a1;
    Ret2 r = g_span_orig(a1, a2, a3, a4, a5, a6, s1, s2, s3, s4, s5, s6, x0, x1, x2, x3, x4, x5, x6, x7);
    g_span = prev;
    return r;
}
PaintLine g_line_orig = nullptr;
volatile LONG g_line_logged = 0;

// The icons of the line paint_line was given (a: its arguments; t0/n0: its text), into draws;
// 0 on a fault. A function of its own so that no local of paint_line_icons lives across the
// guard (core/seh.h).
int line_draws(const uint8_t* a, const uint8_t* t0, size_t n0, Draw* draws) {
    SEH_TRY {
        LineView v{};
        v.t = t0;
        v.n = n0;
        v.ll = *(uint8_t* const*)(a + 0x08);
        if (v.n == 0 && g_span && v.ll) {   // a rich_text span: its own text, if this is its layout
            const uint8_t* arc = *(const uint8_t* const*)(g_span + 0x20);
            if (!arc || arc + 0x10 != v.ll || !smolstr(g_span + 0x28, &v.t, &v.n)) return 0;
        }
        if (!v.t || v.n < 7 || v.n > 100000 || !memchr(v.t, 0xE2, v.n)) return 0;
        const float* lhp = *(const float* const*)(a + 0x00);
        const float* org = *(const float* const*)(a + 0x30);
        const uint8_t* aw = *(const uint8_t* const*)(a + 0x38);
        const uint8_t* al = *(const uint8_t* const*)(a + 0x40);
        if (!lhp || !org || !aw || !al || !v.ll) return 0;
        float lh = *lhp;
        if (!(lh > 1 && lh < 500)) return 0;
        v.run_size = g_run_size;
        v.druns = *(uint8_t* const*)(a + 0x10);
        v.ndruns = *(const size_t*)(a + 0x18);
        v.wraps = *(const uint64_t* const*)(a + 0x20);
        v.nwraps = *(const size_t*)(a + 0x28);
        LineArgs la{org[0], aw[0] ? *(const float*)(aw + 4) : *(const float*)(v.ll + 0x24), *al};
        if (la.align != 0 && !g_align_x) return 0;   // not left-aligned, and no way to place it
        v.row_x = aligned_x;
        v.ctx = &la;
        int n = collect_line(v, org[1], lh, draws, 16);
        if (n && InterlockedIncrement(&g_line_logged) == 1)
            vp_log("inline icons: line with icons: n=%zu lh=%.1f origin=(%.1f, %.1f) align=%u width=%.1f wraps=%zu, first at (%.1f, %.1f) %.1fpx",
                   v.n, lh, org[0], org[1], la.align, la.align_width, v.nwraps, draws[0].b[0], draws[0].b[1], draws[0].b[2]);
        return n;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        if (InterlockedIncrement(&g_faults) <= 3) vp_log("inline icons: fault reading a line (ignored)");
        return 0;
    }
}

void paint_line_icons(void* window, const uint8_t* a) {
    void* app = g_app_hint.load(std::memory_order_relaxed);
    if (!app && (app = modal_app())) g_app_hint.store(app, std::memory_order_relaxed);   // (icons need it, images don't)
    // Cheap reject first, outside the fault guard: paint_line reads these fields itself.
    const uint8_t* t0 = *(const uint8_t* const*)(a + 0x48);
    size_t n0 = *(const size_t*)(a + 0x50);
    if (n0 == 0 ? !g_span : n0 < 7 || n0 > 100000 || !memchr(t0, 0xE2, n0)) return;
    Draw draws[16];
    if (int n = line_draws(a, t0, n0, draws)) paint_draws(draws, n, window, app);
    if (g_any_wanted.load(std::memory_order_relaxed)) load_wanted();
}

// CINDER_DIAG: time the hook adds per paint_line call (UI thread), logged every 10 s.
bool g_line_diag = false;
uint64_t g_diag_calls = 0, g_diag_ns = 0, g_diag_next = 0;

// The text of a rich_text span being painted, if the line paint_line was given is its layout.
bool span_text(const uint8_t* layout, const uint8_t** t, size_t* n) {
    SEH_TRY {
        const uint8_t* arc = *(const uint8_t* const*)(g_span + 0x20);
        return arc && arc + 0x10 == layout && smolstr(g_span + 0x28, t, n);
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        if (InterlockedIncrement(&g_faults) <= 3) vp_log("inline icons: fault reading a span's text (ignored)");
        return false;
    }
}

// The colour runs to draw the line with (plugins/messageLogger/render.cpp), or null to keep its own.
// Not guarded: paint_line reads the same fields next, and this may ask JS for a name's colour.
const uint8_t* line_runs(const uint8_t* a) {
    const uint8_t* t = *(const uint8_t* const*)(a + 0x48);
    size_t n = *(const size_t*)(a + 0x50);
    const float* line = *(const float* const*)(a + 0x00);
    const float* origin = n && line && !g_span ? *(const float* const*)(a + 0x30) : nullptr;
    if (n == 0 && (!g_span || !span_text(*(const uint8_t* const*)(a + 0x08), &t, &n))) return nullptr;
    return render_line_runs(t, n, *(const uint8_t* const*)(a + 0x10), *(const size_t*)(a + 0x18), origin, line ? *line : 0);
}

bool g_line_icons = false;   // what drawing icons in a line needs was found

// What the hook does before the line is drawn: its icons, then its colours.
const uint8_t* before_line(void* window, const uint8_t* args) {
    if (g_line_icons && (g_count.load(std::memory_order_relaxed) || g_have_images.load(std::memory_order_relaxed)))
        paint_line_icons(window, args);
    return line_runs(args);
}

const uint8_t* before_line_timed(void* window, const uint8_t* args) {
    auto ns = [] { return (uint64_t)std::chrono::duration_cast<std::chrono::nanoseconds>(
                       std::chrono::steady_clock::now().time_since_epoch()).count(); };
    uint64_t t0 = ns();
    const uint8_t* runs = before_line(window, args);
    uint64_t now = ns();
    g_diag_ns += now - t0;
    g_diag_calls++;
    if (now >= g_diag_next) {
        if (g_diag_next)
            vp_log("diag: paint_line hook: %llu calls, %.1f us total, %.0f ns per call",
                   (unsigned long long)g_diag_calls, g_diag_ns / 1000.0, (double)g_diag_ns / g_diag_calls);
        g_diag_calls = g_diag_ns = 0;
        g_diag_next = now + 10000000000ull;
    }
    return runs;
}

Ret2 paint_line_hook(void* window, uint8_t* args) {
    const uint8_t* runs = g_line_diag ? before_line_timed(window, args) : before_line(window, args);
    if (!runs) return g_line_orig(window, args);
    // The arguments are the caller's locals: the runs are lent for this call.
    const uint8_t** slot = (const uint8_t**)(args + 0x10);
    const uint8_t* own = *slot;
    *slot = runs;
    Ret2 r = g_line_orig(window, args);
    *slot = own;
    return r;
}

void paint_line_install() {
    uint8_t* at = cinder_symbol_opt("paint_line");
    int64_t rs = cinder_field("text_run_size", kNoField);
    if (!at) {
        g_paint_image = nullptr;   // or they would be downloaded and never drawn
        vp_log("inline icons: paint_line not found on this build, icons in text are left blank and text keeps its colours, images are left blank");
        return;
    }
    const bool runs = rs >= 0x18 && rs <= 0x60 && rs % 8 == 0;
    g_line_icons = runs && (g_paint || g_paint_image);
    if (runs) g_run_size = (size_t)rs;
    else g_paint_image = nullptr;
    if (!runs) vp_log("inline icons: text_run_size not found, icons in text are left blank, images are left blank");
    else if (!g_paint) vp_log("inline icons: no paint_svg, icons in text are left blank");
    g_align_x = (AlignX)cinder_symbol_opt("text_align_x");
    const char* diag = getenv("CINDER_DIAG");
    g_line_diag = diag && *diag == '1';   // as core/vpcore.cpp reads it
    MH_STATUS st = MH_CreateHook(at, (void*)&paint_line_hook, (void**)&g_line_orig);
    if (st == MH_OK) st = cinder_enable_hook(at);
    vp_log("inline icons: paint_line hook %s%s", MH_StatusToString(st),
           g_align_x ? "" : " (text_align_x missing: icons in left-aligned text only)");
    if (st != MH_OK) {
        if (g_paint_image) vp_log("inline icons: images are left blank");
        g_paint_image = nullptr;
        return;
    }
    uint8_t* span = cinder_symbol_opt("rich_text_glyph_runs");
    MH_STATUS ss = span ? MH_CreateHook(span, (void*)&span_hook, (void**)&g_span_orig) : MH_ERROR_FUNCTION_NOT_FOUND;
    if (ss == MH_OK) ss = cinder_enable_hook(span);
    vp_log("inline icons: rich text span hook %s%s", MH_StatusToString(ss),
           ss == MH_OK ? "" : " (icons in rich text spans are left blank, their text keeps its colours)");
    g_line_colours = ss == MH_OK;
}
#endif

}  // namespace

void inline_icons_paint(uint8_t* state, uint8_t pass, void* window, void* app) {
    if (!g_text_paint_app) app = modal_app();   // its 4th register is not an App there
    if (pass == 1 || !window || !app) return;
    if (g_count.load(std::memory_order_relaxed) == 0 && !g_have_images.load(std::memory_order_relaxed)) return;
    Draw draws[32];
    int n = collect(state, draws, 32);
    paint_draws(draws, n, window, app);
    if (g_any_wanted.load(std::memory_order_relaxed)) load_wanted();
}

int inline_icons_paint_glyphs(const uint8_t* t, size_t n, const InlineGlyph* g, size_t ng, float font_size,
                              void* window, void* app, float first[5]) {
    if (!t || n < 7 || !g || !ng || !window || !app || !(font_size > 0) || font_size > 500) return 0;
    if (g_count.load(std::memory_order_relaxed) == 0 && !g_have_images.load(std::memory_order_relaxed)) return 0;
    // The marker's room on a line of this font (no line layout here): gpui's default line height.
    const float lh = font_size * 1.25f;
    size_t wide_end = 0;
    float wide_base = 0, wide_right = 0, wide_next = 0;
    Draw draws[32];
    int got = 0;
    for (size_t i = 0; i + 7 <= n && got < 32; i++) {
        size_t mlen;
        bool img = false, fit = false, room = false;
        int tip = -1;
        uint32_t generation = 0;
        Dimensions image_size{};
        int slot = marker_at(t, n, i, &mlen, &img, &fit, &tip, &room, &generation);
        if (slot < 0) continue;
        if (img ? !fit || !dimensions(slot, generation, image_size)
                : slot >= g_count.load(std::memory_order_acquire)) { i += mlen - 1; continue; }
        // The marker's first glyph (the EM SPACE; the variation selector may share its cluster). Its
        // room ends where the marker's last glyph ends, else at the next glyph on the same line.
        size_t k0 = ng;
        for (size_t k = 0; k < ng; k++)
            if (g[k].idx >= i && g[k].idx < i + mlen) { k0 = k; break; }
        if (k0 == ng) { i += mlen - 1; continue; }
        float x0 = g[k0].x, base = g[k0].y, x1 = -1;
        for (size_t k = k0; k < ng; k++)
            if (g[k].idx >= i && g[k].idx < i + mlen && g[k].y == base && g[k].x_end > x1) x1 = g[k].x_end;
        if (!(x1 > x0))
            for (size_t k = k0 + 1; k < ng; k++)
                if (g[k].idx >= i + mlen && g[k].x > x0 && g[k].y == base) { x1 = g[k].x; break; }
        float adv = x1 > x0 ? x1 - x0 : font_size * (room ? 1.2f : 1.0f);   // EM SPACE (+ THIN SPACE)
        // Centred where text_paint centres it: on the line box, whose middle sits about 0.35em above
        // the baseline for Discord's fonts (gg sans: ascent ~0.93em, descent ~0.24em).
        float mid = base - font_size * 0.35f;
        Draw& d = draws[got];
        if (img) {
            float s = (std::min)((std::min)(adv * 0.85f, lh * 0.95f), (std::min)(image_size.w, image_size.h));
            if (s < 4) { i += mlen - 1; continue; }
            d.b[0] = x0 + (adv - s) / 2;
            d.b[1] = mid - s / 2;
            d.b[2] = d.b[3] = s;
            d.img = true;
            d.generation = generation;
        } else {
            Slot* sl = g_slots[slot];
            float size = (std::min)(adv * kIconOverAdv, lh * kIconOverLine);
            if (sl->size > 0) size = (std::min)(size, sl->size * ui_scale());
            if (size < 4) { i += mlen - 1; continue; }
            d.b[0] = x0 + (adv - size) / 2;
            // Some name fonts give THIN SPACE another full em. Start at the
            // marker's measured position and keep adjacent icons two pixels
            // apart, as in the member list. Only a matching neighbour can
            // use the space saved when the last glyph has no measured end.
            const bool adjacent = wide_end && i == wide_end && wide_base == base && std::abs(wide_right - x0) < .01f;
            if (room && tip >= 0 && (adv >= 1.75f * font_size || (adjacent && !(x1 > x0)))) {
                const float left = adjacent ? wide_next : x0;
                const float step = (std::min)(x0 + adv - left, size + 2.f);
                d.b[0] = left + (step - size) / 2;
                wide_end = i + mlen;
                wide_base = base;
                wide_right = x0 + adv;
                wide_next = left + step;
            }
            d.b[1] = mid - size / 2;
            d.b[2] = d.b[3] = size;
            d.img = false;
            memcpy(d.hsla, sl->hsla, 16);
            // The name's own colour is not known here (its effect paints it): light grey, as text_paint
            // uses when a run has no colour.
            if (d.hsla[3] == 0) { d.hsla[0] = 0; d.hsla[1] = 0; d.hsla[2] = 0.8f; d.hsla[3] = 1; }
        }
        d.slot = slot;
        d.tip = img ? -1 : tip;
        if (got == 0 && first) { memcpy(first, d.b, 16); first[4] = base; }
        got++;
        i += mlen - 1;
    }
    paint_draws(draws, got, window, app);
    if (g_any_wanted.load(std::memory_order_relaxed)) load_wanted();
    return got;
}

namespace {

// Decodes PNG/JPEG/GIF (first frame)/BMP into BGRA pixels (straight alpha) at most `max_w` x `max_h` (aspect kept), on
// the process heap: WIC, or platform/linux/image.cpp. Null: not a picture. The thread of its download.
uint8_t* decode_image(const std::string& bytes, int max_w, int max_h, uint32_t& w_out, uint32_t& h_out) {
#ifdef __linux__
    int w = 0, h = 0;
    uint8_t* px = os_decode_bgra(bytes, max_w, max_h, w, h);
    w_out = (uint32_t)w;
    h_out = (uint32_t)h;
    return px;
#else
    HRESULT co = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    uint8_t* pixels = nullptr;
    IWICImagingFactory* f = nullptr;
    IWICStream* st = nullptr;
    IWICBitmapDecoder* dec = nullptr;
    IWICBitmapFrameDecode* fr = nullptr;
    IWICBitmapScaler* sc = nullptr;
    IWICFormatConverter* cv = nullptr;
    do {
        if (FAILED(CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&f)))) break;
        if (FAILED(f->CreateStream(&st)) ||
            FAILED(st->InitializeFromMemory((BYTE*)bytes.data(), (DWORD)bytes.size()))) break;
        if (FAILED(f->CreateDecoderFromStream(st, nullptr, WICDecodeMetadataCacheOnDemand, &dec))) break;
        if (FAILED(dec->GetFrame(0, &fr))) break;
        UINT w = 0, h = 0;
        fr->GetSize(&w, &h);
        if (!w || !h || w > 8192 || h > 8192) break;
        IWICBitmapSource* src = fr;
        double k = (std::min)(1.0, (std::min)((double)max_w / w, (double)max_h / h));
        UINT tw = (std::max)(1u, (UINT)(w * k + 0.5)), th = (std::max)(1u, (UINT)(h * k + 0.5));
        if (tw != w || th != h) {
            if (FAILED(f->CreateBitmapScaler(&sc)) || FAILED(sc->Initialize(fr, tw, th, WICBitmapInterpolationModeFant))) break;
            src = sc;
        }
        if (FAILED(f->CreateFormatConverter(&cv)) ||
            FAILED(cv->Initialize(src, GUID_WICPixelFormat32bppBGRA, WICBitmapDitherTypeNone, nullptr, 0,
                                  WICBitmapPaletteTypeCustom))) break;
        size_t len = (size_t)tw * th * 4;
        uint8_t* px = (uint8_t*)HeapAlloc(GetProcessHeap(), 0, len);
        if (!px) break;
        if (FAILED(cv->CopyPixels(nullptr, tw * 4, (UINT)len, px))) { HeapFree(GetProcessHeap(), 0, px); break; }
        pixels = px;
        w_out = tw;
        h_out = th;
    } while (false);
    if (cv) cv->Release();
    if (sc) sc->Release();
    if (fr) fr->Release();
    if (dec) dec->Release();
    if (st) st->Release();
    if (f) f->Release();
    if (SUCCEEDED(co)) CoUninitialize();
    return pixels;
#endif
}

// Builds the RenderImage of w x h BGRA pixels, which are its from here on. arc null: no memory, and px is freed.
// disc: whether to look if anything shows through its disc.
Picture make_picture(uint8_t* px, uint32_t w, uint32_t h, bool disc = true) {
    // The atlas keeps an image by its id, so one that is loaded again needs a new one. Phoenix counts from 1.
    static std::atomic<uint64_t> ids{1ull << 40};
    const size_t len = (size_t)w * h * 4, sh = g_ri_shift > 0 ? (size_t)g_ri_shift : 0;
    uint8_t* a = (uint8_t*)HeapAlloc(GetProcessHeap(), HEAP_ZERO_MEMORY, 0x150 + sh);
    uint64_t* alive = sh ? (uint64_t*)HeapAlloc(GetProcessHeap(), 0, 16) : nullptr;
    if (!a || (sh && !alive)) {
        if (a) HeapFree(GetProcessHeap(), 0, a);
        HeapFree(GetProcessHeap(), 0, px);
        return {};
    }
    *(uint64_t*)(a + 0x00) = 1ull << 40;   // strong: never reaches 0, so Phoenix never frees it
    *(uint64_t*)(a + 0x08) = 1;            // weak
    uint8_t* d = a + 0x10;
    if (sh) {   // the first field: an Arc of nothing, as long as the image is there
        alive[0] = alive[1] = 1;
        *(uint64_t**)d = alive;
    }
    if (g_ri_shift >= 0) {   // as RenderImage::new leaves them
        *(uint8_t*)(d + 0x50 + sh) = 2;
        *(uint32_t*)(d + 0xe4 + sh) = 0xffffffffu;
        *(float*)(d + 0x138 + sh) = 1.0f;
    }
    *(uint64_t*)(d + 0xf0 + sh) = ++ids;
    *(uint64_t*)(d + 0xf8 + sh) = 1;
    uint8_t* fm = d + 0x100 + sh;
    *(uint64_t*)(fm + 0x00) = len;
    *(uint8_t**)(fm + 0x08) = px;
    *(uint64_t*)(fm + 0x10) = len;
    *(uint32_t*)(fm + 0x18) = w;
    *(uint32_t*)(fm + 0x1c) = h;
    *(uint64_t*)(fm + 0x20) = 0x10d01;
    *(uint64_t*)(fm + 0x28) = 1ull << 32;
    return {a, px, alive, len, disc && image_policy::solid_disc(px, w, h)};
}

// Discord's CDN serves .webp by default, which WIC may lack: ask for PNG instead.
std::string fetchable(std::string url) {
    if (url.find("cdn.discordapp.com/") == std::string::npos && url.find("media.discordapp.net/") == std::string::npos) return url;
    size_t q = url.find('?');
    std::string path = url.substr(0, q), query = q == std::string::npos ? "" : url.substr(q);
    if (path.size() > 5 && path.compare(path.size() - 5, 5, ".webp") == 0) path.replace(path.size() - 5, 5, ".png");
    // The media proxy answers with WebP whatever the extension, and Windows without the WebP
    // extension (Windows Sandbox, LTSC, N editions) has no WIC decoder for it: ask for PNG.
    if (url.find("media.discordapp.net/") != std::string::npos && query.find("format=") == std::string::npos)
        query += query.empty() ? "?format=png" : "&format=png";
    return path + query;
}

void redraw() {
#ifdef _WIN32
    if (modal_refresh_soon()) return;   // an open modal needs more than a frame, and gets it at most twice a second
#endif
    native_page_request_redraw();       // (Linux: an open modal's view with it, ui/redraw_plan.h)
}

// An image arrived (its download's thread): the window draws it, with others that arrive soon after.
void redraw_for_image() {
    using Do = image_policy::Redraws::Do;
    Do what;
    { std::lock_guard<std::mutex> lk(g_mu); what = g_redraws.arrived(); }
    if (what == Do::nothing) return;
    if (what == Do::later) {
        try {
            std::thread([] {
                image_policy::wait(image_policy::Redraws::gap);
                { std::lock_guard<std::mutex> lk(g_mu); g_redraws.waited(); }
                redraw();
            }).detach();
            return;
        } catch (const std::system_error&) {
            std::lock_guard<std::mutex> lk(g_mu);
            g_redraws.waited();
        }
    }
    redraw();
}

#ifdef __linux__   // elsewhere an image stays until its slot is needed
// Gives the memory of images nobody shows any more back (image_policy::give_back). Not on the UI thread.
// False: none are left.
bool give_back_unused() {
    std::vector<Picture> gone;
    size_t left = 0, bytes = 0;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        image_policy::give_back(g_imgs, reusable, [&](ImgSlot& m) {
            gone.push_back(take_picture(m));
            m.given_back = true;
        });
        for (const ImgSlot& m : g_imgs) if (m.arc) { left++; bytes += m.bytes; }
    }
    free_pictures(gone);
    static const bool diag = [] { const char* d = getenv("CINDER_DIAG"); return d && *d == '1'; }();
    if (diag && !gone.empty())
        vp_log("diag: inline images: %zu not shown any more gave their memory back, %zu left (%.1f MB)", gone.size(), left, bytes / 1048576.0);
    return left != 0;
}

// While there are images, looks for unused ones now and then.
void keep_house() {
    { std::lock_guard<std::mutex> lk(g_mu); if (std::exchange(g_keeper, true)) return; }
    const auto stop = [] { std::lock_guard<std::mutex> lk(g_mu); g_keeper = false; };
    try {
        std::thread([stop] {
            do image_policy::wait(std::chrono::seconds(30)); while (give_back_unused());
            stop();
            // One that arrived after that look found this thread still there.
            if (give_back_unused()) keep_house();
        }).detach();
    } catch (const std::system_error&) { stop(); }   // the next image tries again
}
#endif

// Queues the download of the image in this slot, when it is needed. True: start_downloads has something to do. Under g_mu.
bool queue_download(int slot) {
    ImgSlot& m = g_imgs[slot];
    m.wanted = false;
    // A retry is still the same image. Keep previously issued markers valid.
    if (!m.fetch.begin(m.arc != nullptr)) return false;
    g_waiting.push_back({slot, m.url, (int)(m.w * 2), (int)(m.h * 2)});
    return true;
}

// Starts the waiting downloads that may start now. The rest go on when one ends, or when the minute
// allows more.
void start_downloads() {
    for (;;) {
        Waiting next;
        {
            std::lock_guard<std::mutex> lk(g_mu);
            if (g_waiting.empty()) return;
            if (!g_downloads.start()) {
                if (g_downloads.active() > 0 || g_wake_set) return;
                g_wake_set = true;
                const auto wait = g_downloads.minute_full_for() + std::chrono::milliseconds(50);
                try {
                    std::thread([wait] {
                        image_policy::wait(wait);
                        { std::lock_guard<std::mutex> again(g_mu); g_wake_set = false; }
                        start_downloads();
                    }).detach();
                } catch (const std::system_error&) { g_wake_set = false; }   // (this may be Phoenix's UI thread) the next image tries again
                return;
            }
            next = std::move(g_waiting.front());
            g_waiting.pop_front();
        }
        const int slot = next.slot, mw = next.max_w, mh = next.max_h;
        cinder_fetch_no_redirect("GET", next.url, {}, "", [slot, mw, mh](FetchResult r) {
            Picture pic;
            if (r.status >= 200 && r.status < 300 && !r.body.empty()) {
                uint32_t w = 0, h = 0;
                if (uint8_t* px = decode_image(r.body, mw, mh, w, h)) pic = make_picture(px, w, h);
            }
            const bool there = pic.arc != nullptr;
            {
                std::lock_guard<std::mutex> lk(g_mu);
                auto& m = g_imgs[slot];   // loading slots cannot be evicted
                static_cast<Picture&>(m) = pic;
                if (there) m.given_back = false;
                m.keep_until = image_policy::FetchState::Clock::now() + image_policy::kept;   // time to be drawn
                m.fetch.finish(there, r.status);
                g_downloads.done();
            }
            if (there) {
                redraw_for_image();
#ifdef __linux__
                keep_house();
                give_back_unused();   // (over the budget now)
#endif
            } else vp_log("inline icons: image failed (HTTP %d)", r.status);
            start_downloads();
        });
    }
}

// Images that were painted again after their memory was given back are downloaded again. A download starts a thread, and
// a failed one is not asked for again too soon (image_policy::FetchState). UI thread.
void load_wanted() {
    bool any = false;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_any_wanted.store(false, std::memory_order_relaxed);
        for (int i = 0; i < kSlots; i++) if (g_imgs[i].wanted) any |= queue_download(i);
    }
    if (any) start_downloads();
}

}  // namespace

struct OwnPicture : Picture {};

OwnPicture* own_picture(const uint32_t* pixels, uint32_t w, uint32_t h) {
    if (!inline_pictures_on() || !w || !h || w > 1024 || h > 1024) return nullptr;
    uint8_t* px = (uint8_t*)HeapAlloc(GetProcessHeap(), 0, (size_t)w * h * 4);
    if (!px) return nullptr;
    memcpy(px, pixels, (size_t)w * h * 4);   // little-endian: B, G, R, A
    const Picture p = make_picture(px, w, h);
    return p.arc ? new OwnPicture{p} : nullptr;
}

bool own_picture_paint(const OwnPicture* picture, void* window, const float bounds[4]) {
    if (!g_paint_image) return false;
    static const float square[4] = {};
    InterlockedIncrement64((volatile LONG64*)picture->arc);   // paint_image consumes the reference
    g_painting = true;
    void* err = g_paint_image(window, bounds, bounds, square, picture->arc, 0, 0);
    g_painting = false;
    if (!err) return true;
    if (InterlockedIncrement(&g_errors) <= 3) vp_log("inline icons: could not draw image");
    (*(void (**)(void*))*(void**)err)(err);
    return false;
}

void own_picture_free(OwnPicture* picture) {
    if (!picture) return;
    if (reusable(*picture)) free_pictures({*picture});   // (else Phoenix still has it: it stays)
    delete picture;
}

bool inline_image_painting() { return g_painting; }

// Whether there can be such an image, before its numbers become ints: NaN and 1e30 don't fit in one. A radius that is
// too large only means round (border-radius: 9999px).
static bool image_ok(const std::string& url, float w, float h, float& radius) {
    if (url.empty() || url.size() > 4096 || radius != radius) return false;
    radius = radius < 0 ? 0 : radius > 4096 ? 4096 : radius;
    return w >= 1 && h >= 1 && w <= 4096 && h <= 4096;   // false for NaN
}

static std::string image_key(const std::string& url, float w, float h, float radius) {
    return url + '\n' + std::to_string((int)w) + 'x' + std::to_string((int)h) + 'r' + std::to_string((int)radius);
}

bool inline_images_available() { return g_paint_image != nullptr; }

void* inline_image_make(const uint8_t* bgra, int w, int h) {
    if (!g_paint_image || !bgra || w < 1 || h < 1 || w > 1920 || h > 1080) return nullptr;
    const size_t len = (size_t)w * h * 4;
    uint8_t* px = (uint8_t*)HeapAlloc(GetProcessHeap(), 0, len);
    if (!px) return nullptr;
    memcpy(px, bgra, len);
    return make_picture(px, (uint32_t)w, (uint32_t)h, false).arc;
}

void inline_image_free(void* image) {
    static std::vector<Picture> waiting;   // g_mu: let go, while a paint still had them
    const size_t sh = g_ri_shift > 0 ? (size_t)g_ri_shift : 0;
    std::vector<Picture> gone;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (image) {   // (what make_picture put into it)
            uint8_t* d = (uint8_t*)image + 0x10;
            waiting.push_back({(uint8_t*)image, *(uint8_t**)(d + 0x108 + sh), sh ? *(uint64_t**)d : nullptr, *(size_t*)(d + 0x100 + sh), false});
        }
        std::erase_if(waiting, [&](const Picture& p) {
            if (!reusable(p)) return false;
            gone.push_back(p);
            return true;
        });
    }
    free_pictures(gone);
}

bool inline_images_here() {
#ifdef _WIN32
    return true;
#else
    const int64_t shift = cinder_field_opt("render_image_shift", -1);
    return shift == 0 || shift == 8;
#endif
}

bool inline_image_paint(void* window, const float* bounds, float radius, void* image) {
    const float radii[4] = {radius, radius, radius, radius};
    return inline_image_paint_in(window, bounds, bounds, radii, image, 0);
}

bool inline_image_paint_in(void* window, const float* area, const float* bounds, const float* radii, void* image, uint32_t frame) {
    if (!g_paint_image || !image) return false;
    InterlockedIncrement64((volatile LONG64*)image);   // paint_image takes one
    g_painting = true;
    void* err = g_paint_image(window, area, bounds, radii, image, frame, 0);
    g_painting = false;
    if (!err) return true;
    (*(void (**)(void*))*(void**)err)(err);
    return false;
}

bool inline_image_ready(const std::string& url, float w, float h, float radius) {
    if (!image_ok(url, w, h, radius)) return false;
    const std::string key = image_key(url, w, h, radius);
    std::lock_guard<std::mutex> lk(g_mu);
    for (const auto& m : g_imgs) if (m.key == key) return m.arc != nullptr;
    return false;
}

bool inline_image_solid(const std::string& url, float w, float h, float radius) {
    if (!image_ok(url, w, h, radius)) return false;
    const std::string key = image_key(url, w, h, radius);
    std::lock_guard<std::mutex> lk(g_mu);
    for (const auto& m : g_imgs) if (m.key == key) return m.arc && m.solid;
    return false;
}

std::string inline_image_marker(const std::string& url, float w, float h, float radius, bool in_text) {
    if (!g_paint_image || !image_ok(url, w, h, radius) || !image_policy::allowed(url)) return "";
    std::string key = image_key(url, w, h, radius);
    int slot;
    uint32_t generation;
    bool should_fetch;
    std::vector<Picture> gone;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        bool found;
        slot = image_policy::slot_for(g_imgs, key, found, reusable);
        // None free: blank for now. Asked again at the next render (cinder/ui.js: within a second).
        if (slot < 0) return "";
        if (!found) {
            if (g_generation >= image_policy::limit - 1) return "";
            auto& m = g_imgs[slot];
            if (m.arc) gone.push_back(take_picture(m));
            m = {};
            m.key = std::move(key);
            m.w = w;
            m.h = h;
            m.radius = radius;
            m.generation = ++g_generation;
            m.url = fetchable(url);
            g_have_images.store(true, std::memory_order_relaxed);
        }
        auto& m = g_imgs[slot];
        image_policy::touch(m, g_access);
        generation = m.generation;
        should_fetch = queue_download(slot);
    }
    if (!gone.empty()) free_pictures(gone);
    if (should_fetch) start_downloads();
    uint32_t cp = 0xE0100 + slot;
    char m[7] = {'\xE2', '\x80', '\x87',
                 (char)0xF3, (char)(0x80 | ((cp >> 12) & 0x3F)), (char)(0x80 | ((cp >> 6) & 0x3F)), (char)(0x80 | (cp & 0x3F))};
    std::string out(m, sizeof m);
    out += session_marker::tag(session_marker::Image);
    out += image_policy::encode(generation);
    if (in_text) out += "\xE2\x80\x83";   // EM SPACE: room in Phoenix's text, see marker_at
    return out;
}
