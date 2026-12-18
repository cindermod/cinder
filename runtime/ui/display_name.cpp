// Icons in Discord's styled display names (a name with a gradient, glow or other style effect).
//
// Discord's DisplayName (discord-desktop-base features_ui/display_name.rs) shows a styled name as
// plain text while it is still, and paints it in a canvas, glyph by glyph, while its effect runs
// (a hovered DM row). That canvas never goes through text_paint, where core/inline_icons.cpp draws
// the markers of decorators (PlatformIndicators' icons), so a styled name's icons vanished on hover
// and left their room empty. Here the icons are drawn from the canvas's own glyph positions.
//
// Phoenix 2.0.101652 (2.0.101321 the same, at other addresses; patcher _display_name_paint):
//   display_name_paint (0xd5ea797; 0xd147d3b), the effect painter, called three times by the
//     canvas's paint closure (0xd5ed009): rcx = canvas state, rdx/r8 = the line's glyphs
//     {ptr, count}, xmm3, stack: entry_rsp+0x30 &bounds, +0x48 Window*, +0x50 App*.
//     State: [+0] == 2: the name is the SmolStr at +0x70; else an Arc at [+0x10] whose text layout
//     (at Arc+0x10) holds the name as a SmolStr at +0x50.
//   display_name_glyphs (0xd5e9144; 0xd146b64), the painter's glyph loop, once per effect layer:
//     (rcx = &run, rdx = Window*, xmm2 = y offset). Run: +0 glyphs ptr, +8 count, +0x10 font size,
//     +0x14/+0x18 origin x/y. Glyph (0x38 bytes): +0 u32 1 when it maps to the text, +8 the byte it
//     starts at (in the whole name), +0x20/+0x24 x/y from the origin (y: the baseline). Every call
//     of a painter call uses the same run, so the icons are drawn once, at its first.
#include <windows.h>
#include "core/seh.h"
#include <atomic>
#include <cstdint>
#include <cstring>
#include "MinHook.h"
#include "core/inline_icons.h"
#include "core/prehook.h"
#include "core/symbols.h"

extern void vp_log(const char* fmt, ...);
void* modal_app();   // ui/modal.cpp

namespace {

using GlyphsFn = void(__fastcall*)(uint8_t* run, void* window, float yoff);
GlyphsFn g_glyphs_orig = nullptr;
void* g_paint_tramp = nullptr;

// What the painter call running on this thread paints (the UI thread: one at a time).
struct Call {
    const uint8_t* text;
    size_t len;
    const uint8_t* glyphs;   // the painter's glyphs: its glyph loop's run points at them
    void* window;
    void* app;
    bool pending;   // has markers, not drawn yet in this painter call
};
thread_local Call tl{};

std::atomic<int> g_hit_logs{0}, g_draw_logs{0}, g_faults{0};
std::atomic<unsigned long long> g_last_hit_log{0}, g_last_draw_log{0};
std::atomic<uint32_t> g_last_hit_key{0}, g_last_draw_key{0};

// A log line at most every 5 s once the first few are out, and never twice for the same thing in a
// row (the canvas repaints every frame while its effect runs).
bool may_log(std::atomic<int>& count, std::atomic<unsigned long long>& last, std::atomic<uint32_t>& last_key,
             uint32_t key) {
    if (last_key.exchange(key) == key) return false;
    unsigned long long now = GetTickCount64();
    int c = count.fetch_add(1);
    if (c < 6) { last = now; return true; }
    if (now - last.load() < 5000) return false;
    last = now;
    return true;
}

uint32_t fnv(const uint8_t* p, size_t n, uint32_t h = 2166136261u) {
    for (size_t i = 0; i < n; i++) h = (h ^ p[i]) * 16777619u;
    return h;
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
bool has_marker(const uint8_t* t, size_t n) {
    for (size_t i = 0; i + 7 <= n; i++)
        if (t[i] == 0xE2 && t[i + 1] == 0x80 && (t[i + 2] == 0x83 || t[i + 2] == 0x87) && t[i + 3] == 0xF3 &&
            t[i + 4] == 0xA0)
            return true;
    return false;
}

void __cdecl on_paint(uintptr_t, uintptr_t state, uintptr_t glyphs, uintptr_t count, uintptr_t, uintptr_t rsp) {
    tl.pending = false;
    int variant = -1;
    bool marker = false;
    SEH_TRY {
        const uint8_t* st = (const uint8_t*)state;
        const uint8_t* s;
        if (*(const uint64_t*)st == 2) { variant = 2; s = st + 0x70; }
        else { variant = 1; s = *(const uint8_t* const*)(st + 0x10) + 0x10 + 0x50; }
        const uint8_t* t;
        size_t n;
        if (!smolstr(s, &t, &n)) {
            if (may_log(g_hit_logs, g_last_hit_log, g_last_hit_key, 0xffffffffu - (uint32_t)variant))
                vp_log("display name: painter hit, unexpected name string (variant %d, tag %u)", variant, (unsigned)s[0]);
            return;
        }
        marker = n >= 7 && has_marker(t, n);
        tl.text = t;
        tl.len = n;
        tl.window = *(void* const*)(rsp + 0x48);
        tl.app = *(void* const*)(rsp + 0x50);
        tl.glyphs = (const uint8_t*)glyphs;
        tl.pending = marker && tl.window;
        if (may_log(g_hit_logs, g_last_hit_log, g_last_hit_key, fnv(t, n, (uint32_t)count)))
            vp_log("display name: painter hit (text has marker: %s, %zu glyphs, %zu bytes, variant %d)",
                   marker ? "yes" : "no", (size_t)count, n, variant);
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        tl.pending = false;
        if (g_faults.fetch_add(1) < 3) vp_log("display name: fault reading the canvas state (ignored)");
    }
}

void draw(const uint8_t* run, void* window, float yoff) {
    InlineGlyph g[512];
    size_t ng = 0;
    float font = 0, ox = 0, oy = 0;
    SEH_TRY {
        const uint8_t* e = *(const uint8_t* const*)run;
        size_t count = *(const size_t*)(run + 8);
        font = *(const float*)(run + 0x10);
        ox = *(const float*)(run + 0x14);
        oy = *(const float*)(run + 0x18);
        if (!e || e != tl.glyphs || count > 4096) return;
        for (size_t k = 0; k < count && ng < 512; k++, e += 0x38) {
            if (*(const uint32_t*)e != 1) continue;
            size_t idx = *(const size_t*)(e + 8);
            if (idx >= tl.len) continue;
            g[ng++] = {idx, *(const float*)(e + 0x20) + ox, *(const float*)(e + 0x24) + oy + yoff};
        }
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        if (g_faults.fetch_add(1) < 3) vp_log("display name: fault reading the name's glyphs (ignored)");
        return;
    }
    void* app = tl.app ? tl.app : modal_app();
    float b[5] = {};
    int n = 0;
    SEH_TRY {
        n = inline_icons_paint_glyphs(tl.text, tl.len, g, ng, font, window, app, b);
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        if (g_faults.fetch_add(1) < 3) vp_log("display name: fault drawing a name's icons (ignored)");
        return;
    }
    if (n <= 0) return;
    uint32_t key = fnv((const uint8_t*)b, sizeof b, (uint32_t)n);
    if (may_log(g_draw_logs, g_last_draw_log, g_last_draw_key, key))
        vp_log("display name: icon drawn at %.1f,%.1f (bounds %.1f %.1f %.1f %.1f, baseline %.1f, font %.1f, "
               "origin %.1f,%.1f, %d icon(s), %zu glyphs)",
               b[0], b[1], b[0], b[1], b[2], b[3], b[4], font, ox, oy + yoff, n, ng);
}

void __fastcall glyphs_hook(uint8_t* run, void* window, float yoff) {
    g_glyphs_orig(run, window, yoff);
    // Only the painter's own call (the loop has other callers; a painter that never reached it
    // leaves pending set).
    if (tl.pending && window == tl.window && *(const uint8_t* const*)run == tl.glyphs) {
        tl.pending = false;   // the painter's other layers use the same run
        draw(run, window, yoff);
    }
}

}  // namespace

bool display_name_install() {
    uint8_t* exe = cinder_exe_base();
    uint8_t* paint = cinder_symbol_opt("display_name_paint");
    uint8_t* glyphs = cinder_symbol_opt("display_name_glyphs");
    if (!exe || !paint || !glyphs) {
        vp_log("display name: painter not in the symbol map (re-run the patcher), styled names show no icons on hover");
        return false;
    }
    if (!inline_icons_available()) { vp_log("display name: no icon painter, off"); return false; }
    void* stub = make_prehook_stub((void*)&on_paint, 0, &g_paint_tramp);
    if (!stub) { vp_log("display name: no pre-hook stub on this platform, off"); return false; }
    MH_STATUS a = MH_CreateHook(glyphs, (void*)&glyphs_hook, (void**)&g_glyphs_orig);
    if (a == MH_OK) a = MH_EnableHook(glyphs);
    MH_STATUS b = a == MH_OK ? MH_CreateHook(paint, stub, &g_paint_tramp) : MH_ERROR_NOT_EXECUTABLE;
    if (b == MH_OK) b = MH_EnableHook(paint);
    vp_log("display name: glyph loop @ +%#llx: %s, painter @ +%#llx: %s", (unsigned long long)(glyphs - exe),
           MH_StatusToString(a), (unsigned long long)(paint - exe), MH_StatusToString(b));
    return a == MH_OK && b == MH_OK;
}
