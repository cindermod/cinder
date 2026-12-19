// MessageLogger look, Vencord-style: recolor deleted message lines red and fade old
// edit versions, at paint time.
//
// The gateway rewrite (logger.cpp) ends each such line with an invisible marker:
//   deleted line:  ... U+200B U+200C
//   old edit line: ... U+200C U+200B
// Phoenix lays message text out with gpui's TextLayout; its paint function
// (symbol "text_paint") walks the hard lines of a text block. Each line carries
// its own text and its own decoration runs (the colors actually drawn), so on
// entry we look at every line's text and rewrite the run colors of marked lines.
//
// Layout (Phoenix 2.0.101321, read from the paint loop and live dumps):
//   state+0x30  usize  line count when inline (<2), else SmallVec capacity
//   state+0x38  inline line (count < 2) | heap ptr to lines
//   state+0x40  heap line count
//   line (0x38 bytes): +0x08 runs ptr, +0x10 runs len, +0x18 text (SmolStr, 24 B), +0x30 Arc layout
//   run  (0x5c bytes): +0x48 u32 len, +0x4c Hsla {h, s, l, a} as f32
// The patcher only resolves text_paint when the 0x38/0x5c strides are present.
#include <windows.h>
#include "core/seh.h"
#include <cstdint>
#include <cstring>
#include <cmath>
#include <cstdio>
#include "plugins/messageLogger/render.h"
#include "core/prehook.h"
#include "core/inline_icons.h"
#include "core/settings.h"
#include "MinHook.h"

#include "core/log.h"
int32_t role_colors_name(const char* kind, const char* name, size_t n);   // ui/role_colors.cpp
bool shiki_active();                                   // plugins/shikiCodeblocks/native.cpp
bool shiki_code_color(const float* c, float* out);

namespace {

constexpr size_t kLineSize = 0x38, kRunSize = 0x5c;
constexpr size_t kLineRuns = 0x08, kLineRunsLen = 0x10, kLineText = 0x18;
constexpr size_t kRunColor = 0x4c, kRunLen = 0x48;

// logger.cpp marks old edit versions with "word" ZWNJ and deleted text with "word" VS15.
const uint8_t kZwnj[3] = {0xE2, 0x80, 0x8C};   // U+200C
const uint8_t kVs15[3] = {0xEF, 0xB8, 0x8E};   // U+FE0E

volatile LONG g_recolored = 0, g_faults = 0, g_odd_tags = 0, g_calls = 0, g_lines = 0;
bool g_ok = false;

// Vencord's deleted-text color: var(--status-danger), which is #da3e44 in the current Discord theme
// (sampled from Vencord on the desktop client; #f04747 is only the CSS fallback), as gpui Hsla.
constexpr float kRedH = 0.9936f, kRedS = 0.6783f, kRedL = 0.5490f;

// SmolStr: tag byte 0..23 = inline length (bytes follow), 24 = &'static str, 25 = Arc<str>.
bool line_text(const uint8_t* s, const uint8_t** p, size_t* n) {
    uint8_t tag = s[0];
    if (tag <= 23) { *p = s + 1; *n = tag; return true; }
    const uint8_t* ptr = *(const uint8_t* const*)(s + 8);
    size_t len = *(const size_t*)(s + 16);
    if (tag == 24) { *p = ptr; *n = len; return true; }
    if (tag == 25) { *p = ptr + 16; *n = len; return true; }   // skip ArcInner {strong, weak}
    if (InterlockedIncrement(&g_odd_tags) <= 3) vp_log("render: unknown text repr tag %u", tag);
    return false;
}

// Text of the rich_text span being painted (ctx 4) and its LineLayout, for the runs paint (ctx 3).
thread_local const uint8_t* g_span_text = nullptr;
thread_local const uint8_t* g_span_layout = nullptr;

// RoleColorEverywhere's chat mentions: Phoenix paints a user mention's "@Name" as its own text in
// the mention colour (hsl 0.632, 1.0, 0.831 in the dark theme, read live from the runs). Text that
// starts with "@" and still has that colour gets the colour plugins give the name.
bool is_mention_color(const float* c) {
    return c[0] > 0.62f && c[0] < 0.645f && c[1] > 0.95f && c[2] > 0.80f && c[2] < 0.86f;
}
void rgb_to_hsl(int32_t rgb, float* h, float* s, float* l) {
    float r = ((rgb >> 16) & 255) / 255.0f, g = ((rgb >> 8) & 255) / 255.0f, b = (rgb & 255) / 255.0f;
    float mx = r > g ? (r > b ? r : b) : (g > b ? g : b), mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
    *l = (mx + mn) / 2; *h = 0; *s = 0;
    float d = mx - mn;
    if (d <= 0) return;
    *s = *l > 0.5f ? d / (2 - mx - mn) : d / (mx + mn);
    if (mx == r) *h = (g - b) / d + (g < b ? 6 : 0);
    else if (mx == g) *h = (b - r) / d + 2;
    else *h = (r - g) / d + 4;
    *h /= 6;
}
volatile LONG g_mentions = 0;
void recolor_mention(const uint8_t* t, size_t n, uint8_t* runs, size_t nruns) {
    if (!runs || nruns == 0 || nruns > 4) return;
    float* first = (float*)(runs + kRunColor);
    if (!is_mention_color(first)) return;
    int32_t rgb = role_colors_name("mention", (const char*)t + 1, n - 1);
    if (rgb <= 0) return;
    float h, sat, l;
    rgb_to_hsl(rgb, &h, &sat, &l);
    for (size_t i = 0; i < nruns; i++) {
        uint8_t* run = runs + i * kRunSize;
        float orig[4];
        memcpy(orig, run + kRunColor, sizeof orig);
        if (!is_mention_color(orig)) continue;
        for (size_t o = 0; o + 16 <= kRunSize; o += 4) {   // every copy of the colour (underline etc.)
            float* c = (float*)(run + o);
            if (o != kRunColor && memcmp(c, orig, sizeof orig)) continue;
            c[0] = h; c[1] = sat; c[2] = l;
        }
    }
    if (InterlockedIncrement(&g_mentions) <= 2) vp_log("render: mention coloured (%06x)", rgb);
}

// RoleColorEverywhere's member list role headers: Phoenix paints a group header's name in a grey.
// Grey text that names a hoisted role gets the colour plugins give it.
// TypingTweaks' role colours: Phoenix paints "Name is typing..." as one text whose name is its own
// run, brighter than the rest (read live: name l 0.94, text l 0.68). Each such run gets the colour
// plugins give the name. Only the one-user case was seen live; several names are assumed to be
// runs of their own too.
volatile LONG g_typing = 0;
void recolor_typing(const uint8_t* t, size_t n, uint8_t* runs, size_t nruns) {
    if (!runs || nruns < 2 || nruns > 16) return;
    const float* last = (const float*)(runs + (nruns - 1) * kRunSize + kRunColor);
    size_t off = 0;
    for (size_t i = 0; i + 1 < nruns; i++) {
        uint8_t* run = runs + i * kRunSize;
        uint32_t len = *(const uint32_t*)(run + kRunLen);
        if (len == 0 || off + len > n) return;
        float* c = (float*)(run + kRunColor);
        if (c[1] < 0.2f && c[2] > last[2] + 0.1f) {   // a bright, grey name run
            int32_t rgb = role_colors_name("typing", (const char*)t + off, len);
            if (rgb > 0) {
                float h, sat, l;
                rgb_to_hsl(rgb, &h, &sat, &l);
                float orig[4];
                memcpy(orig, c, sizeof orig);
                for (size_t o = 0; o + 16 <= kRunSize; o += 4) {
                    float* cc = (float*)(run + o);
                    if (o != kRunColor && memcmp(cc, orig, sizeof orig)) continue;
                    cc[0] = h; cc[1] = sat; cc[2] = l;
                }
                if (InterlockedIncrement(&g_typing) <= 2) vp_log("render: typing name coloured (%06x)", rgb);
            }
        }
        off += len;
    }
}

volatile LONG g_headers = 0;
void recolor_header(const uint8_t* t, size_t n, uint8_t* runs, size_t nruns) {
    if (!runs || nruns == 0 || nruns > 4) return;
    // Phoenix paints the name and the " — N" count as separate texts; "Name — N" in one text is
    // matched too. JS only answers for names of the open server's hoisted roles.
    size_t dash = n;
    for (size_t i = 1; i + 5 <= n; i++)
        if (t[i] == ' ' && t[i + 1] == 0xE2 && t[i + 2] == 0x80 && t[i + 3] == 0x94 && t[i + 4] == ' ') { dash = i; break; }
    if (dash < n) for (size_t i = dash + 5; i < n; i++) if (t[i] < '0' || t[i] > '9') return;   // "Name — 12"
    if (t[0] == ' ' || memchr(t, '\n', dash)) return;
    float* first = (float*)(runs + kRunColor);
    if (first[1] > 0.15f) return;   // Phoenix's header grey only
    int32_t rgb = role_colors_name("roleHeader", (const char*)t, dash);
    if (rgb <= 0) return;
    float h, sat, l;
    rgb_to_hsl(rgb, &h, &sat, &l);
    for (size_t i = 0; i < nruns; i++) {
        uint8_t* run = runs + i * kRunSize;
        float orig[4];
        memcpy(orig, run + kRunColor, sizeof orig);
        for (size_t o = 0; o + 16 <= kRunSize; o += 4) {
            float* c = (float*)(run + o);
            if (o != kRunColor && memcmp(c, orig, sizeof orig)) continue;
            c[0] = h; c[1] = sat; c[2] = l;
        }
    }
    if (InterlockedIncrement(&g_headers) <= 2) vp_log("render: role header coloured (%06x)", rgb);
}

void recolor(const uint8_t* text, uint8_t* runs, size_t nruns) {
    const uint8_t* t; size_t n;
    if (!line_text(text, &t, &n) || n > (1u << 20)) return;
    if (n >= 12 && n <= 400 && !memcmp(t + n - 9, "typing...", 9)) recolor_typing(t, n, runs, nruns);
    else if (n >= 2 && n <= 100 && t[0] == '@') recolor_mention(t, n, runs, nruns);
    else if (n >= 1 && n <= 100) recolor_header(t, n, runs, nruns);
    // ShikiCodeblocks: code block tokens in the theme's colours (plugins/shikiCodeblocks/native.cpp).
    if (runs && nruns <= 4096 && shiki_active()) {
        for (size_t i = 0; i < nruns; i++) {
            uint8_t* run = runs + i * kRunSize;
            float orig[4], to[4];
            memcpy(orig, run + kRunColor, sizeof orig);
            if (!shiki_code_color(orig, to)) continue;
            for (size_t o = 0; o + 16 <= kRunSize; o += 4) {   // the colour and its underline/strikethrough copies
                float* c = (float*)(run + o);
                if (o == kRunColor || !memcmp(c, orig, sizeof orig)) memcpy(c, to, sizeof to);
            }
        }
    }
    if (n < 4) return;
    // Word markers (logger.cpp): a ZWNJ right after a word marks edit-history text, a VS15 right
    // after a word marks deleted text. "Right after a word": preceded by a non-space and followed by
    // a space, punctuation or the end of the text. ZWNJs that Persian and other scripts put inside
    // words are followed by a letter; a user's own VS15 follows a symbol or emoji, not a letter.
    bool del = false, old = false;
    for (size_t i = 1; i + 3 <= n && !del; i++) {
        bool z = !memcmp(t + i, kZwnj, 3), v = !z && !memcmp(t + i, kVs15, 3);
        if (!z && !v) continue;
        uint8_t prev = t[i - 1], next = i + 3 < n ? t[i + 3] : ' ';
        if (prev == ' ' || prev == '\n') continue;
        if (!(next == ' ' || next == '\n' || (next < 0x80 && ispunct(next)) || next >= 0xE2)) continue;
        if (v && prev >= 0x80 && prev < 0xC0 && ((i >= 3 && t[i - 3] == 0xE2) || (i >= 4 && t[i - 4] >= 0xF0))) continue;   // after U+2000-2FFF or an emoji
        if (v) del = true; else old = true;
    }
    if (del) old = false;
    if (!del && !old) return;
    if (!runs || nruns > 4096) return;
    for (size_t i = 0; i < nruns; i++) {
        uint8_t* run = runs + i * kRunSize;
        float orig[4];
        memcpy(orig, run + kRunColor, sizeof orig);
        // The underline and strikethrough styles carry their own copy of the text color: recolor
        // every copy of it in the run so the lines match the text.
        for (size_t o = 0; o + 16 <= kRunSize; o += 4) {
            float* c = (float*)(run + o);
            if (o != kRunColor && memcmp(c, orig, sizeof orig)) continue;
            // deleteStyleText.css: --text-default/--text-muted -> --status-danger (muted text too, so full alpha).
            if (del) { c[0] = kRedH; c[1] = kRedS; c[2] = kRedL; c[3] = 1.0f; }
            // messageLogger.css, dark theme: .messagelogger-edited { filter: brightness(80%) }. Runs can be
            // painted again from a cached layout, so the alpha's last bit marks a run already dimmed.
            else if (!(*(uint32_t*)&c[3] & 1)) { c[2] *= 0.8f; *(uint32_t*)&c[3] |= 1; }
        }
    }
    if (InterlockedIncrement(&g_recolored) <= 4)
        vp_log("render: recolor %s line n=%zu runs=%zu first color=(%.3f %.3f %.3f %.3f)", del ? "deleted" : "old", n, nruns,
               ((float*)(runs + kRunColor))[0], ((float*)(runs + kRunColor))[1], ((float*)(runs + kRunColor))[2], ((float*)(runs + kRunColor))[3]);
}

// Vencord draws an old version's "(edited)" as a small label. The word is its own text here,
// shaped once and cached in an Arc<LineLayout> (ArcInner, Phoenix 2.0.101321):
//   +0x10 runs Vec<ShapedRun> {cap, ptr, len}, +0x28 len, +0x30 font_size f32, +0x34 width f32,
//   +0x38 ascent f32, +0x3c descent f32
//   ShapedRun (0x20): {glyphs Vec {cap, ptr, len}, font_id}
//   ShapedGlyph (0x18): {x f32, y f32, index usize, id}
// Scaling font_size and the glyph x positions draws it smaller on the same baseline (ascent and
// descent are left alone). The cache keeps the Arc between frames, so scale only once: a layout
// is scaled when its font_size is still above kBadgeMin.
constexpr float kBadgeScale = 0.65f, kBadgeMin = 12.5f;
volatile LONG g_badges = 0;

void shrink_badge(uint8_t* ll) {
    float* size = (float*)(ll + 0x30);
    if (!(*size > kBadgeMin && *size < 64.0f)) return;
    uint8_t* runs = *(uint8_t**)(ll + 0x18);
    size_t nr = *(size_t*)(ll + 0x20);
    if (!runs || nr > 8) return;
    for (size_t k = 0; k < nr; k++) {
        uint8_t* g = *(uint8_t**)(runs + 0x20 * k + 0x08);
        size_t ng = *(size_t*)(runs + 0x20 * k + 0x10);
        if (!g || ng > 64) return;
        for (size_t i = 0; i < ng; i++) *(float*)(g + 0x18 * i) *= kBadgeScale;
    }
    *(float*)(ll + 0x34) *= kBadgeScale;
    *size *= kBadgeScale;
    if (InterlockedIncrement(&g_badges) <= 2) vp_log("render: small (edited) badge, size now %.1f", *size);
}

// Line entry / WrappedLine: {runs cap, runs ptr, runs len, text, layout}.
void recolor_line(uint8_t* line) {
    recolor(line + kLineText, *(uint8_t**)(line + kLineRuns), *(size_t*)(line + kLineRunsLen));
    const uint8_t* t = nullptr; size_t n = 0;
    if (line_text(line + kLineText, &t, &n)) {
        while (n > 0 && *t == ' ') { t++; n--; }
    }
    if (n >= 11 && !memcmp(t, "(edited)", 8) && !memcmp(t + 8, kZwnj, 3))
        shrink_badge(*(uint8_t**)(*(uint8_t**)(line + 0x30) + 0x18));
}

// ShapedLine: {text (SmolStr), layout Arc, runs SmallVec<[DecorationRun; 32]> (data at +0x20, capacity at +0xba0)}.
void recolor_shaped(uint8_t* sl) {
    size_t cap = *(size_t*)(sl + 0xba0);
    if (cap <= 32) recolor(sl, sl + 0x20, cap);
    else recolor(sl, *(uint8_t**)(sl + 0x20), *(size_t*)(sl + 0x28));
}

volatile LONG g_kind_calls[5] = {};

void on_text_paint_inner(uintptr_t ctx, uintptr_t state, uintptr_t entry_rsp);

// TextLayout::paint(state, pass, window, app) is ctx 0: also draws the icons in its text
// (core/inline_icons.cpp), outside the SEH_TRY so a Rust panic in gpui isn't swallowed halfway.
void __cdecl on_text_paint(uintptr_t ctx, uintptr_t state, uintptr_t a1, uintptr_t a2, uintptr_t a3, uintptr_t entry_rsp) {
    on_text_paint_inner(ctx, state, entry_rsp);
    if (ctx == 0) inline_icons_paint((uint8_t*)state, (uint8_t)a1, (void*)a2, (void*)a3);
}

void on_text_paint_inner(uintptr_t ctx, uintptr_t state, uintptr_t entry_rsp) {
    SEH_TRY {
        if (ctx < 5) InterlockedIncrement(&g_kind_calls[ctx]);
        if (ctx == 1) { recolor_line((uint8_t*)state); return; }
        if (ctx == 2) { recolor_shaped((uint8_t*)state); return; }
        if (ctx == 4) {   // rich_text span painter: remember the span text for the runs paint below
            g_span_text = (uint8_t*)state + 0x28;
            uint8_t* arc = *(uint8_t**)((uint8_t*)state + 0x20);
            g_span_layout = arc ? arc + 0x10 : nullptr;
            return;
        }
        if (ctx == 3) {   // ShapedLine paint with caller runs: slice {ptr, len} at entry rsp+0x40
            uint8_t* runs = *(uint8_t**)(entry_rsp + 0x40);
            size_t nr = *(size_t*)(entry_rsp + 0x48);
            if (runs && nr && nr < 4096 && g_span_text && g_span_layout == (uint8_t*)state)
                recolor(g_span_text, runs, nr);
            return;
        }
        uint8_t* st = (uint8_t*)state;
        size_t count = *(size_t*)(st + 0x30);
        uint8_t* lines; size_t n;
        if (count < 2) { lines = st + 0x38; n = count; }
        else { lines = *(uint8_t**)(st + 0x38); n = *(size_t*)(st + 0x40); }
        if (n > 100000) return;
        InterlockedIncrement(&g_calls);
        InterlockedExchangeAdd(&g_lines, (LONG)n);
        for (size_t i = 0; i < n; i++) recolor_line(lines + i * kLineSize);
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        if (InterlockedIncrement(&g_faults) <= 3) vp_log("render: fault reading a text layout (ignored)");
    }
}

} // namespace

static void* g_tramps[5];


bool render_install(int kind, const char* name, uint8_t* target) {
    void* stub = make_prehook_stub((void*)&on_text_paint, (uintptr_t)kind, &g_tramps[kind]);
    if (!stub) {   // Linux: no pre-hook stubs (platform/linux/os.cpp)
        vp_log("hook %s: no pre-hook stub (none on Linux)", name);
        return false;
    }
    MH_STATUS st = MH_CreateHook(target, stub, &g_tramps[kind]);
    if (st == MH_OK) st = MH_EnableHook(target);
    vp_log("hook %s: %s", name, MH_StatusToString(st));
    if (st != MH_OK) return false;
    bool first = !g_ok;
    g_ok = true;
    if (first) CreateThread(nullptr, 0, [](LPVOID) -> DWORD { for (;;) { Sleep(15000); render_report(); } }, nullptr, 0, nullptr);
    return g_ok;
}

bool render_active() { return g_ok; }

void render_report() {
    static LONG last = -1;
    LONG now = g_kind_calls[0] + g_kind_calls[1] + g_kind_calls[2] + g_kind_calls[3];
    if (now == last) return;
    last = now;
    vp_log("render: text=%ld wrapped=%ld shaped=%ld runs=%ld lines=%ld recolored=%ld faults=%ld odd_tags=%ld", (long)g_kind_calls[0],
           (long)g_kind_calls[1], (long)g_kind_calls[2], (long)g_kind_calls[3], (long)g_lines, (long)g_recolored,
           (long)g_faults, (long)g_odd_tags);
}
