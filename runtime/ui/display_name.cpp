// Icons in Discord's styled display names (a name with a gradient, glow or other style effect).
//
// Discord's DisplayName (discord-desktop-base features_ui/display_name.rs) paints a styled name in a
// canvas, glyph by glyph (always for some rows, and while its effect runs on a hovered DM row). That
// canvas never goes through text_paint, where core/inline_icons.cpp draws the markers of decorators
// (PlatformIndicators' icons), so a styled name's icons vanished on hover and left their room
// empty. Here the icons are drawn from the canvas's own glyph positions.
//
// Phoenix 2.0.101652 (2.0.101321 the same, at other addresses; patcher _display_name_paint):
//   display_name_paint (0xd5ea797; 0xd147d3b), the effect painter, called by the canvas's paint
//     closure (0xd5ed009) once per line: rcx = canvas state, rdx/r8 = the line's glyphs
//     {ptr, count}, xmm3, stack: entry_rsp+0x30 &bounds {x, y, w, h}, +0x48 Window*, +0x50 App*.
//     State: [+0] == 2: the name is the SmolStr at +0x70; else an Arc at [+0x10] whose text layout
//     (at Arc+0x10) holds the name as a SmolStr at +0x50. +0xa4: the font size.
//     Before it branches on the effect, the painter builds a run in its frame: +0 glyphs ptr, +8
//     count, +0x10 font size, +0x14 origin x (= bounds.x), +0x18 origin y. Glyph (0x38 bytes, seen
//     live): +0 a byte tag and +8 the group it is coloured with (Option; the builder of a name's lines,
//     0xd5e9800, adds the groups of the lines before: not a place in the text), +0x10
//     font id, +0x18 the byte it starts at in its line, +0x20/+0x24 x/y from the origin (y: the
//     baseline), +0x28 where its room ends (the next glyph's x), +0x2c glyph id, +0x34 which pass
//     paints it.
//   The effects then paint through different paths: display_name_glyphs (0xd5e9144; 0xd146b64), a
//     loop over the run (rcx = &run, rdx = Window*, xmm2 = y offset) calling paint_glyph_plain; a
//     single-glyph helper (0xd5e95ab) calling paint_glyph; and a per-glyph transformed paint
//     (0x9036065) calling paint_glyph inline (the hover animation). All end in gpui's two glyph
//     paints (paint_glyph 0xa926390 / 0x9bbb8c0: rcx = Window*, xmm1/xmm2 = origin; paint_glyph_plain
//     0xa925fe0 / 0x9bbb500), pre-hooked here: the first glyph a painter call paints draws its icons,
//     with the run found in the painter's frame (its glyphs, count, font size and bounds.x).
//   The painter pushes a content mask (its bounds padded for the effect) and the glyph paths push
//     per-glyph ones, which clip the icon away: it is drawn under the mask the painter was entered
//     with (gpui Window's mask stack, ptr +0x2cd0, len +0x2cd8: the length is lowered for the draw
//     and restored; checked on 2.0.101652 and 2.0.101321, left alone elsewhere). Checked live on
//     2.0.101652: a hovered DM row and styled friends list rows show the icon where text_paint does.
//
// Phoenix 2.0.101989 (painter 0xa4303f3, canvas 0xa432c5c, glyph loop 0xa42eb58): the same arguments,
// state and run. A glyph is 0x40 bytes: the shaper's {dx, dy} at +0x10 is new, what followed moved up
// by 8 (font id +0x18, byte +0x20, x/y +0x28/+0x2c, room end +0x30, glyph id +0x34). The map names that
// painter display_name_paint_40, and the mask stack's place is the field window_content_masks (0x2e68).
#include "core/session_marker.h"
#include <windows.h>
#include "core/seh.h"
#include <atomic>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include "MinHook.h"
#include "core/inline_icons.h"
#include "core/prehook.h"
#include "core/symbols.h"

#include "core/log.h"
#include "core/hook_batch.h"
void* modal_app();   // ui/modal.cpp
std::wstring native_page_cinder_dir();   // core/vpcore.cpp: Cinder's folder

namespace {

using GlyphsFn = void(__fastcall*)(uint8_t* run, void* window, float yoff);
GlyphsFn g_glyphs_orig = nullptr;
void* g_paint_tramp = nullptr;
void* g_glyph_tramps[2] = {};
uint8_t* g_exe = nullptr;

// What the painter call running on this thread paints (the UI thread: one at a time).
struct Call {
    const uint8_t* text;
    size_t len;
    const uint8_t* glyphs;   // the painter's glyphs: its run points at them
    size_t count;
    float font, bounds_x;
    uintptr_t rsp;           // the painter's entry rsp (its frame lies below)
    void* window;
    void* app;
    bool marker;             // the name has an icon marker
    bool pending;            // has markers, no glyph painted yet in this painter call
    size_t masks;            // the window's content mask depth when the painter was entered
    bool whole;              // the glyphs are the whole name's (else perhaps one line's, see draw)
    float bounds[4];         // the painter's bounds
};
thread_local Call tl{};

// Diagnostics (painter hits, paths, masks, glyph dumps, draw rates) only in a build with CINDER_PROBES and
// with probes.txt in Cinder's folder, as the research probes (core/probe.cpp). Always logged: the hooks, the first icon drawn,
// the first three misses with their reason, and faults.
#ifdef CINDER_PROBES
bool g_verbose = false;
#else
constexpr bool g_verbose = false;
#endif
std::atomic<bool> g_first_draw{false};
std::atomic<int> g_misses{0};

// Diagnostics: a line at most every 2 s once the first few are out, and the same thing again only
// after 3 s (the canvas repaints every frame while its effect runs; a new hover logs again).
struct Limiter {
    std::atomic<int> count{0};
    std::atomic<unsigned long long> last{0}, key_at{0};
    std::atomic<uint32_t> key{0};
    bool ok(uint32_t k) {
        if (!g_verbose) return false;
        unsigned long long now = GetTickCount64();
        if (key.load() == k && now - key_at.load() < 3000) { key_at = now; return false; }
        key = k;
        key_at = now;
        if (count.fetch_add(1) < 6) { last = now; return true; }
        if (now - last.load() < 2000) return false;
        last = now;
        return true;
    }
};
Limiter g_hit_log, g_draw_log, g_path_log, g_miss_log, g_dump_log, g_mask_log;

// gpui Window's content mask stack (Vec<Bounds<Pixels>>: ptr, then len), as the painter and
// Window::content_mask (0xa8bf880) use it: +0x2cd0 on 2.0.101652 and 2.0.101321, elsewhere the field
// window_content_masks. Without it the masks are left alone.
constexpr size_t kMaskPtrOld = 0x2cd0;
size_t g_mask_ptr = 0;
size_t mask_len() { return g_mask_ptr + 8; }

// A glyph's size, and how far its fields behind +8 moved: 0x38 and 0, or 0x40 and 8 (its dx, dy are
// at +0x10 then).
size_t g_glyph_size = 0x38, g_glyph_shift = 0;

// Draws and painter calls per 2 s while names with icons are painted (the first 15 such windows).
std::atomic<int> g_draws{0}, g_calls{0}, g_rate_logs{0};
std::atomic<unsigned long long> g_rate_start{0};
void count_draw() {
    g_draws++;
    unsigned long long now = GetTickCount64(), start = g_rate_start.load();
    if (!start) { g_rate_start = now; return; }
    if (now - start < 2000) return;
    int d = g_draws.exchange(0), c = g_calls.exchange(0);
    g_rate_start = now;
    if (now - start < 4000 && g_rate_logs.fetch_add(1) < 15)
        vp_log("display name: %d icon draws, %d painter calls with a marker in %.1f s", d, c, (now - start) / 1000.0);
}
std::atomic<int> g_faults{0};

uint32_t fnv(const void* data, size_t n, uint32_t h = 2166136261u) {
    const uint8_t* p = (const uint8_t*)data;
    for (size_t i = 0; i < n; i++) h = (h ^ p[i]) * 16777619u;
    return h;
}

unsigned long long rva(uintptr_t a) {
    uintptr_t base = (uintptr_t)g_exe;
    return a > base && a - base < 0x40000000 ? (unsigned long long)(a - base) : (unsigned long long)a;
}

bool smolstr(const uint8_t* s, const uint8_t** p, size_t* n) {
    uint8_t tag = s[0];
    if (tag <= 23) { *p = s + 1; *n = tag; return true; }
    if (tag != 24 && tag != 25) return false;
    const uint8_t* ptr = *(const uint8_t* const*)(s + 8);
    *n = *(const size_t*)(s + 16);
    if (!ptr || *n > 4096) return false;
    *p = tag == 25 ? ptr + 16 : ptr;   // 25: Arc<str>, the bytes follow the two counts
    return true;
}

// An icon or image marker (see inline_icons.cpp marker_at): EM or FIGURE SPACE, then U+E01xx.
bool marker_start(const uint8_t* t, size_t n, size_t i) {
    return i + 7 <= n && t[i] == 0xE2 && t[i + 1] == 0x80 && (t[i + 2] == 0x83 || t[i + 2] == 0x87) &&
           t[i + 3] == 0xF3 && t[i + 4] == 0xA0 &&
           session_marker::matches(t, n, i + 7, t[i + 2] == 0x87 ? session_marker::Image : session_marker::Icon);
}

void __cdecl on_paint(uintptr_t, uintptr_t state, uintptr_t glyphs, uintptr_t count, uintptr_t, uintptr_t rsp) {
    if (tl.marker && tl.pending && g_miss_log.ok(1))
        vp_log("display name: painter call with a marker painted no glyph through the hooked paints");
    tl.pending = tl.marker = false;
    int variant = -1;
    SEH_TRY {
        const uint8_t* st = (const uint8_t*)state;
        const uint8_t* s;
        if (*(const uint64_t*)st == 2) { variant = 2; s = st + 0x70; }
        else { variant = 1; s = *(const uint8_t* const*)(st + 0x10) + 0x10 + 0x50; }
        const uint8_t* t;
        size_t n;
        if (!smolstr(s, &t, &n)) {
            if (g_hit_log.ok(0xffffffffu - (uint32_t)variant))
                vp_log("display name: painter hit, unexpected name string (variant %d, tag %u)", variant, (unsigned)s[0]);
            return;
        }
        bool marker = false;
        for (size_t i = 0; i + 7 <= n && !marker; i++) marker = marker_start(t, n, i);
        tl.text = t;
        tl.len = n;
        tl.glyphs = (const uint8_t*)glyphs;
        tl.count = (size_t)count;
        tl.font = *(const float*)(st + 0xa4);
        tl.bounds_x = **(const float* const*)(rsp + 0x30);
        tl.rsp = rsp;
        tl.window = *(void* const*)(rsp + 0x48);
        memcpy(tl.bounds, *(const float* const*)(rsp + 0x30), sizeof tl.bounds);
        tl.masks = tl.window && g_mask_ptr ? *(const size_t*)((const uint8_t*)tl.window + mask_len()) : 0;
        tl.whole = variant == 2;
        tl.app = *(void* const*)(rsp + 0x50);
        tl.marker = marker;
        tl.pending = marker && tl.window;
        if (tl.pending) g_calls++;
        if (g_hit_log.ok(fnv(t, n, (uint32_t)count)))
            vp_log("display name: painter hit (text has marker: %s, %zu glyphs, %zu bytes, variant %d)",
                   marker ? "yes" : "no", (size_t)count, n, variant);
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        tl.pending = tl.marker = false;
        if (g_faults.fetch_add(1) < 3) vp_log("display name: fault reading the canvas state (ignored)");
    }
}

// One line with every glyph of the run: tag byte, +8, the byte it starts at, x, room end.
void log_glyphs(const uint8_t* run) {
    char line[1600];
    size_t o = 0;
    SEH_TRY {
        const uint8_t* e = *(const uint8_t* const*)run;
        size_t count = *(const size_t*)(run + 8);
        o += snprintf(line, sizeof line, "display name: %zu glyphs (painter %zu, text %zu bytes) [tag,+8,idx,x,end]:",
                      count, tl.count, tl.len);
        for (size_t k = 0; k < count && k < 32 && o < sizeof line - 64; k++, e += g_glyph_size) {
            const uint8_t* f = e + g_glyph_shift;
            o += snprintf(line + o, sizeof line - o, " %u,%llu,%llu,%.1f,%.1f", (unsigned)e[0],
                          (unsigned long long)(*(const size_t*)(e + 8) & 0xffff), (unsigned long long)*(const size_t*)(f + 0x18),
                          *(const float*)(f + 0x20), *(const float*)(f + 0x28));
        }
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        vp_log("display name: fault dumping the run");
        return;
    }
    vp_log("%s", line);
}

// The window's content masks at the painter, read (and lowered) by lower_masks.
struct Masks {
    size_t depth;              // the mask stack's depth at the painter
    bool lowered;              // depth was lowered to the glyph's (tl.masks): paint_icons restores it
    float top[4], outer[4];    // the painter's mask, and the one the glyph was entered with
};

// The painter clips its glyphs to a content mask it pushes (its bounds, padded for the effect);
// the icon is drawn under the mask the painter was entered with, as text_paint draws it, so the
// depth is lowered to that one here. All zero on a fault: nothing lowered. Each guard of draw is a
// function of its own, so that nothing draw reads after a fault is written inside one (core/seh.h).
Masks lower_masks(void* window) {
    SEH_TRY {
        Masks r{};
        size_t* depth = (size_t*)((uint8_t*)window + mask_len());
        r.depth = *depth;
        const float* m = *(const float* const*)((uint8_t*)window + g_mask_ptr);
        if (r.depth && r.depth < 256 && m) memcpy(r.top, m + (r.depth - 1) * 4, sizeof r.top);
        if (tl.masks && tl.masks < r.depth && m) memcpy(r.outer, m + (tl.masks - 1) * 4, sizeof r.outer);
        if (tl.masks < r.depth && r.depth < 256) { *depth = tl.masks; r.lowered = true; }
        return r;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return Masks{}; }
}

void restore_masks(void* window, const Masks& mk) {
    if (mk.lowered) *(size_t*)((uint8_t*)window + mask_len()) = mk.depth;
}

// Paints the icons on the glyphs and restores the mask depth; the icons drawn, -1 on a fault.
int paint_icons(const InlineGlyph* g, size_t ng, float font, void* window, void* app, float* b, const Masks& mk) {
    SEH_TRY {
        int n = inline_icons_paint_glyphs(tl.text, tl.len, g, ng, font, window, app, b);
        restore_masks(window, mk);
        return n;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        restore_masks(window, mk);
        if (g_faults.fetch_add(1) < 3) vp_log("display name: fault drawing a name's icons (ignored)");
        return -1;
    }
}

struct GlyphRun {
    size_t n;                  // glyphs of the name
    float font, ox, oy;        // the font size and the run's origin
    bool whole;                // a glyph stands for the name's last character
};

// Reads the name's glyphs out of the run; false when it isn't the name's run, or on a fault. last:
// where the name's last character begins.
bool read_glyphs(const uint8_t* run, float yoff, size_t last, InlineGlyph (&g)[512], GlyphRun* out) {
    SEH_TRY {
        const uint8_t* e = *(const uint8_t* const*)run;
        size_t count = *(const size_t*)(run + 8);
        GlyphRun r{0, *(const float*)(run + 0x10), *(const float*)(run + 0x14), *(const float*)(run + 0x18), false};
        if (!e || e != tl.glyphs || count > 4096) return false;
        for (size_t k = 0; k < count && r.n < 512; k++, e += g_glyph_size) {
            const uint8_t* f = e + g_glyph_shift;
            size_t idx = *(const size_t*)(f + 0x18);
            if (idx >= tl.len) continue;
            if (idx >= last) r.whole = true;
            float x = *(const float*)(f + 0x20) + r.ox, y = *(const float*)(f + 0x24), x_end = *(const float*)(f + 0x28);
            if (g_glyph_shift) { x += *(const float*)(e + 0x10); y += *(const float*)(e + 0x14); }
            g[r.n++] = {idx, x, y + r.oy + yoff, x_end > 0 ? x_end + r.ox : 0};
        }
        *out = r;
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        if (g_faults.fetch_add(1) < 3) vp_log("display name: fault reading the name's glyphs (ignored)");
        return false;
    }
}

// Draws the name's icons from the run's glyphs. `how` names the path for the log.
void draw(const uint8_t* run, void* window, float yoff, const char* how, unsigned long long from) {
    InlineGlyph g[512];
    // A name in several lines paints line by line, or all lines in one run, and each glyph only knows
    // its place in its own line. Its icons are drawn only when a glyph stands for the name's last
    // character, which proves that the run is one line with the whole name.
    size_t last = tl.len ? tl.len - 1 : 0;
    while (last && (tl.text[last] & 0xC0) == 0x80) last--;
    GlyphRun r{};
    if (!read_glyphs(run, yoff, last, g, &r)) return;
    if (!tl.whole && !r.whole) {
        if (g_misses.load() < 3 && g_misses.fetch_add(1) < 3)
            vp_log("display name: a name in several lines, its icons are left out");
        return;
    }
    void* app = tl.app ? tl.app : modal_app();
    float b[5] = {};
    Masks mk = g_mask_ptr ? lower_masks(window) : Masks{};
    int n = paint_icons(g, r.n, r.font, window, app, b, mk);
    if (n < 0) return;
    if (n > 0) {
        if (!g_first_draw.exchange(true) || g_draw_log.ok(fnv(b, sizeof b, (uint32_t)n)))
            vp_log("display name: icon drawn at %.1f,%.1f (bounds %.1f %.1f %.1f %.1f, baseline %.1f, font %.1f, "
                   "origin %.1f,%.1f, %d icon(s), %zu glyphs, via %s from +%#llx)",
                   b[0], b[1], b[0], b[1], b[2], b[3], b[4], r.font, r.ox, r.oy + yoff, n, r.n, how, from);
        if (g_draw_log.count.load() <= 3 && g_dump_log.ok(1)) log_glyphs(run);
        if (g_mask_log.ok(fnv(mk.top, sizeof mk.top, (uint32_t)(mk.depth << 8 | tl.masks))))
            vp_log("display name: content masks %zu at the painter, %zu at the glyph (%s); glyph's mask %.1f %.1f %.1f %.1f, "
                   "painter's %.1f %.1f %.1f %.1f, painter bounds %.1f %.1f %.1f %.1f",
                   tl.masks, mk.depth, mk.lowered ? "icon drawn under the painter's" : "unchanged", mk.top[0], mk.top[1],
                   mk.top[2], mk.top[3], mk.outer[0], mk.outer[1], mk.outer[2], mk.outer[3], tl.bounds[0], tl.bounds[1],
                   tl.bounds[2], tl.bounds[3]);
        if (g_verbose) count_draw();
        return;
    }
    // Why not: the markers, and how many start on one of the glyphs.
    int markers = 0, mapped = 0;
    for (size_t i = 0; i + 7 <= tl.len; i++) {
        if (!marker_start(tl.text, tl.len, i)) continue;
        markers++;
        for (size_t k = 0; k < r.n; k++)
            if (g[k].idx >= i && g[k].idx < i + 7) { mapped++; break; }
        i += 6;
    }
    bool first = g_misses.load() < 3 && g_misses.fetch_add(1) < 3;
    if (!first && !g_miss_log.ok(0x80000000u | (uint32_t)(markers << 8 | mapped))) return;
    vp_log("display name: no icon drawn (%d marker(s), %d on a glyph, %zu glyphs mapped, font %.1f, via %s from "
           "+%#llx; icon slots not ready if all are on a glyph)",
           markers, mapped, r.n, r.font, how, from);
    if (g_verbose) log_glyphs(run);
}

// The painter's glyph loop: draws before its first glyph when it is this painter call's run.
void __fastcall glyphs_hook(uint8_t* run, void* window, float yoff) {
    if (tl.pending) {
        bool list = *(const uint8_t* const*)run == tl.glyphs, same = window == tl.window;
        if (list && same) {
            tl.pending = false;   // the painter's other paths and layers use the same run
            draw(run, window, yoff, "glyph loop", 0);
        } else if (g_path_log.ok(0x100u | (list ? 1u : 0u) | (same ? 2u : 0u))) {
            vp_log("display name: glyph loop not used (glyph list %s, window %s)", list ? "matches" : "differs",
                   same ? "matches" : "differs");
        }
    }
    g_glyphs_orig(run, window, yoff);
}

// on_glyph's two guarded reads, each a function of its own so that nothing on_glyph reads after a
// fault is written inside a guard (core/seh.h).
// The return address at rsp, as an rva for the log; 0 on a fault.
unsigned long long caller_rva(uintptr_t rsp) {
    SEH_TRY { return rva(*(const uintptr_t*)rsp); } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return 0; }
}

// The run, in the painter's frame: above this call's frame (rsp), below the painter's entry;
// null if not found or on a fault.
const uint8_t* find_run(uintptr_t rsp) {
    SEH_TRY {
        if (tl.rsp > rsp)
            for (uintptr_t a = (tl.rsp - 0x1800) & ~(uintptr_t)7; a + 0x20 <= tl.rsp; a += 8) {
                if (a < rsp) continue;
                const uint8_t* p = (const uint8_t*)a;
                if (*(const uint8_t* const*)p == tl.glyphs && *(const size_t*)(p + 8) == tl.count &&
                    *(const float*)(p + 0x10) == tl.font && *(const float*)(p + 0x14) == tl.bounds_x)
                    return p;
            }
        return nullptr;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return nullptr; }
}

// gpui's glyph paints (ctx 0: paint_glyph, 1: paint_glyph_plain), for every glyph of every text:
// returns at once unless a painter call with a marker has not painted a glyph yet.
void __cdecl on_glyph(uintptr_t which, uintptr_t window, uintptr_t, uintptr_t, uintptr_t, uintptr_t rsp) {
    if (!tl.pending) return;
    const char* how = which ? "paint_glyph_plain" : "paint_glyph";
    unsigned long long from = caller_rva(rsp);
    if ((void*)window != tl.window) {
        if (g_path_log.ok(0x200u | (uint32_t)which)) vp_log("display name: %s on another window (ignored)", how);
        return;
    }
    tl.pending = false;
    const uint8_t* run = find_run(rsp);
    if (g_path_log.ok(0x300u | (uint32_t)which | (run ? 4u : 0u) | (uint32_t)(from & 0xfffff) << 8)) {
        if (run)
            vp_log("display name: first glyph via %s from +%#llx, run at painter rsp-%#llx", how, from,
                   (unsigned long long)(tl.rsp - (uintptr_t)run));
        else
            vp_log("display name: first glyph via %s from +%#llx, run not found in the painter's frame", how, from);
    }
    if (run) draw(run, (void*)window, 0, how, from);
}

}  // namespace

bool display_name_install() {
    uint8_t* exe = cinder_exe_base();
    g_exe = exe;
    bool old = !strcmp(cinder_build(), "phoenix-2.0.101652") || !strcmp(cinder_build(), "phoenix-2.0.101321");
    int64_t masks = cinder_field_opt("window_content_masks", old ? (int64_t)kMaskPtrOld : 0);
    g_mask_ptr = masks >= 0x1000 && masks < 0x8000 && masks % 8 == 0 ? (size_t)masks : 0;
#ifdef CINDER_PROBES
    std::wstring dir = native_page_cinder_dir();
    if (FILE* f = dir.empty() ? nullptr : _wfopen((dir + L"/probes.txt").c_str(), L"rb")) { g_verbose = true; fclose(f); }
#endif
    uint8_t* paint = cinder_symbol_opt("display_name_paint");
    uint8_t* paint_40 = cinder_symbol_opt("display_name_paint_40");
    if (paint && paint_40) { vp_log("display name: the map has both painters, so the glyphs' size is not known: off"); return false; }
    if (paint_40) { paint = paint_40; g_glyph_size = 0x40; g_glyph_shift = 8; }
    uint8_t* glyphs = cinder_symbol_opt("display_name_glyphs");
    if (!exe || !paint || !glyphs) {
        vp_log("display name: painter not in the symbol map (re-run the patcher), styled names show no icons on hover");
        return false;
    }
    if (!inline_icons_available()) { vp_log("display name: no icon painter, off"); return false; }
    void* stub = make_prehook_stub((void*)&on_paint, 0, &g_paint_tramp);
    if (!stub) { vp_log("display name: no pre-hook stub on this platform, off"); return false; }
    MH_STATUS a = MH_CreateHook(glyphs, (void*)&glyphs_hook, (void**)&g_glyphs_orig);
    if (a == MH_OK) a = cinder_enable_hook(glyphs);
    MH_STATUS b = a == MH_OK ? MH_CreateHook(paint, stub, &g_paint_tramp) : MH_ERROR_NOT_EXECUTABLE;
    if (b == MH_OK) b = cinder_enable_hook(paint);
    vp_log("display name: glyph loop @ +%#llx: %s, painter @ +%#llx: %s, glyphs of %#zx bytes, content masks %s%s",
           (unsigned long long)(glyphs - exe), MH_StatusToString(a), (unsigned long long)(paint - exe), MH_StatusToString(b),
           g_glyph_size, g_mask_ptr ? "known" : "not known (left alone)",
           g_verbose ? " (diagnostics on)" : "");
    if (a != MH_OK || b != MH_OK) return false;
    // The effects that do not use the glyph loop (the hover animation among them).
    const char* names[2] = {"paint_glyph", "paint_glyph_plain"};
    for (int k = 0; k < 2; k++) {
        uint8_t* at = cinder_symbol_opt(names[k]);
        if (!at) { vp_log("display name: %s not in the symbol map, effects painting through it show no icons", names[k]); continue; }
        void* s = make_prehook_stub((void*)&on_glyph, (uintptr_t)k, &g_glyph_tramps[k]);
        MH_STATUS st = s ? MH_CreateHook(at, s, &g_glyph_tramps[k]) : MH_ERROR_MEMORY_ALLOC;
        if (st == MH_OK) st = cinder_enable_hook(at);
        vp_log("display name: %s @ +%#llx: %s", names[k], (unsigned long long)(at - exe), MH_StatusToString(st));
    }
    return true;
}
