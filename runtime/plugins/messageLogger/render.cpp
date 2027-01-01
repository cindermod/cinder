// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// MessageLogger look, Vencord-style: recolor deleted message lines red and fade old
// edit versions, at paint time.
//
// The gateway rewrite puts an invisible mark after each marked word (core/word_mark.h).
// Phoenix lays message text out with gpui's TextLayout; its paint function
// (symbol "text_paint") walks the hard lines of a text block. Each line carries
// its own text and its own decoration runs (the colors actually drawn), so on
// entry we look at every line's text and rewrite the run colors of marked lines.
//
// Layout (Phoenix 2.0.101321, read from the paint loop and live dumps):
//   state+0x30  usize  line count when inline (<2), else SmallVec capacity
//   state+0x38  inline line (count < 2) | heap ptr to lines
//   state+0x40  heap line count
//   state+0x7c  bit 0: the bounds are valid; +0x80 x, +0x84 y, +0x90 line height, f32
//   line (0x38 bytes): +0x00 runs capacity, +0x08 runs ptr, +0x10 runs len, +0x18 text (SmolStr, 24 B), +0x30 Arc layout
//   run  (0x5c bytes): +0x48 u32 len, +0x4c Hsla {h, s, l, a} as f32
// The patcher only resolves text_paint when the 0x38/0x5c strides are present.
//
// Linux has no such hook (gpui inlines the paints into their callers). There core/inline_icons.cpp's
// paint_line hook sees every line with its text and the same runs, and asks render_line_runs for the
// runs to draw it with: a recoloured copy, so the cached ones stay as Phoenix made them. It also tells
// which lines belong to a deleted message, so what has no mark turns red there too (redden_row).
#include "core/counter_color.h"
#include "core/header_color.h"
#include "core/mention_color.h"
#include "core/word_mark.h"
#include <windows.h>
#include "core/seh.h"
#include <cstdint>
#include <cstring>
#include <cmath>
#include <cstdio>
#include <vector>
#include "plugins/messageLogger/render.h"
#include "plugins/messageLogger/logger.h"
#include "core/prehook.h"
#include "core/js.h"
#include "core/inline_icons.h"
#include "core/settings.h"
#include "ui/themes.h"
#include "core/symbols.h"
#include "core/typing_runs.h"
#include "MinHook.h"
#if defined(__linux__) || defined(CINDER_PAINT_LINES)
#include <iterator>
#endif

#include "core/log.h"
#include "core/hook_batch.h"
int32_t role_colors_name(const char* kind, const char* name, size_t n);   // ui/role_colors.cpp
bool role_colors_names();                              // the same: whether any plugin colours names
void native_page_request_redraw();                     // ui/native_page.cpp
void* native_alloc(size_t align, size_t size);         // ui/native_page.cpp: Phoenix's allocator
bool typing_several_names(std::string_view text, typing_runs::Names* out);   // plugins/typingTweaks/native.cpp
bool shiki_active();                                   // plugins/shikiCodeblocks/native.cpp
bool shiki_code_color(const float* c, float* out);

namespace {

constexpr size_t kLineSize = 0x38, kRunSize = 0x5c;
constexpr size_t kLineRuns = 0x08, kLineRunsLen = 0x10, kLineText = 0x18;
constexpr size_t kRunColor = 0x4c, kRunLen = 0x48;
constexpr size_t kTypingMax = 1000;   // bytes of a typing text: three names, and 125 for the mark of each avatar

volatile LONG g_recolored = 0, g_faults = 0, g_odd_tags = 0, g_calls = 0, g_lines = 0;
bool g_ok = false;

// Vencord's deleted-text color: var(--status-danger), which is #da3e44 in the current Discord theme
// (sampled from Vencord on the desktop client; #f04747 is only the CSS fallback), as gpui Hsla. UI thread only.
constexpr float kRedH = 0.9936f, kRedS = 0.6783f, kRedL = 0.5490f;
struct Red { float h = kRedH, s = kRedS, l = kRedL; } g_red;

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

// RoleColorEverywhere's chat mentions: Phoenix paints a user mention's "@Name" as its own text in the theme's
// mention colour. Text that starts with "@" and has that colour (core/mention_color.h) gets the colour plugins give the name.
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
// The deleted text's red, from the theme on screen when it can be read; read again when that changes.
void read_red() {
    uint32_t c;
    if (themes_colour("status-danger", &c) && c & 255) rgb_to_hsl((int32_t)(c >> 8), &g_red.h, &g_red.s, &g_red.l);
}
const Red& deleted_red() {
    static bool asked = false;
    if (!asked) { asked = true; themes_on_colours(&read_red); read_red(); }
    return g_red;
}
volatile LONG g_mentions = 0, g_other_at = 0;
bool recolor_mention(const uint8_t* t, size_t n, uint8_t* runs, size_t nruns) {
    if (!runs || nruns == 0 || nruns > 4) return false;
    float* first = (float*)(runs + kRunColor);
    if (!mention_color::is(first)) {
        if (InterlockedIncrement(&g_other_at) <= 3) vp_log("render: \"@\" text in another colour (%.3f %.3f %.3f)", first[0], first[1], first[2]);
        return false;
    }
    int32_t rgb = role_colors_name("mention", (const char*)t + 1, n - 1);
    if (rgb <= 0) return false;
    float h, sat, l;
    rgb_to_hsl(rgb, &h, &sat, &l);
    for (size_t i = 0; i < nruns; i++) {
        uint8_t* run = runs + i * kRunSize;
        float orig[4];
        memcpy(orig, run + kRunColor, sizeof orig);
        if (!mention_color::is(orig)) continue;
        for (size_t o = 0; o + 16 <= kRunSize; o += 4) {   // every copy of the colour (underline etc.)
            float* c = (float*)(run + o);
            if (o != kRunColor && memcmp(c, orig, sizeof orig)) continue;
            c[0] = h; c[1] = sat; c[2] = l;
        }
    }
    if (InterlockedIncrement(&g_mentions) <= 2) vp_log("render: mention coloured (%06x)", rgb);
    return true;
}

// TypingTweaks' role colours: Phoenix paints "Name is typing..." as one text whose name is its own
// run, brighter than the rest (read live: name l 0.94, text l 0.68). Each such run gets the colour
// plugins give the name. Only the one-user case was seen live; two or three names are assumed to be
// runs of their own too; for more, see split_typing.
volatile LONG g_typing = 0;
void color_run(uint8_t* run, int32_t rgb) {   // every copy of its colour (underline etc.)
    float h, sat, l, orig[4];
    rgb_to_hsl(rgb, &h, &sat, &l);
    memcpy(orig, run + kRunColor, sizeof orig);
    for (size_t o = 0; o + 16 <= kRunSize; o += 4) {
        float* c = (float*)(run + o);
        if (o != kRunColor && memcmp(c, orig, sizeof orig)) continue;
        c[0] = h; c[1] = sat; c[2] = l;
    }
}
bool several_typing(const uint8_t* t, size_t n) { return n > 21 && !memcmp(t + n - 21, " others are typing...", 21); }
bool recolor_typing(const uint8_t* t, size_t n, uint8_t* runs, size_t nruns) {
    if (!runs || nruns < 2 || nruns > 16) return false;
    // Cut by split_typing, which knows who is who: a name without a colour there isn't looked up here.
    if (nruns == typing_runs::kParts && several_typing(t, n)) return false;
    const float* last = (const float*)(runs + (nruns - 1) * kRunSize + kRunColor);
    size_t off = 0;
    bool changed = false;
    for (size_t i = 0; i + 1 < nruns; i++) {
        uint8_t* run = runs + i * kRunSize;
        uint32_t len = *(const uint32_t*)(run + kRunLen);
        if (len == 0 || off + len > n) return changed;
        float* c = (float*)(run + kRunColor);
        if (c[1] < 0.2f && c[2] > last[2] + 0.1f) {   // a bright, grey name run
            int32_t rgb = role_colors_name("typing", (const char*)t + off, len);
            if (rgb > 0) {
                changed = true;
                color_run(run, rgb);
                if (InterlockedIncrement(&g_typing) <= 2) vp_log("render: typing name coloured (%06x)", rgb);
            }
        }
        off += len;
    }
    return changed;
}

// RoleColorEverywhere's member list role headers: a text that names a hoisted role and has the headers' colour
// (core/header_color.h) gets the colour plugins give it.
volatile LONG g_headers = 0, g_header_colors = 0;
thread_local header_color::Row g_row;
thread_local int32_t g_header_rgb = -1;   // the role's colour, if the last text was a header's name that has it: for its count
void tint_runs(uint8_t* runs, size_t nruns, int32_t rgb) {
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
}
// Whether the colour (h s l) is rgb: a text that was coloured in an earlier frame and laid out only once.
bool has_color(const float* c, int32_t rgb) {
    float own[3];
    mention_color::to_rgb(c, own);
    return mention_color::same(own, (uint32_t)rgb << 8 | 0xff);
}
bool recolor_header(const uint8_t* t, size_t n, uint8_t* runs, size_t nruns, const header_color::Place* at) {
    const int32_t named = g_header_rgb;
    g_header_rgb = -1;
    if (!runs || nruns == 0 || nruns > 4) { g_row.other(); return false; }
    float* first = (float*)(runs + kRunColor);
    const bool after_name = g_row.beside(at);
    if (g_row.painted((const char*)t, n, first, at, [&](const char* name, size_t len) {
            const int32_t rgb = role_colors_name("roleHeader", name, len);
            return rgb > 0 && !has_color(first, rgb);   // the role's colour, put there before, is not the headers'
        })) {
        uint32_t rgba = header_color::rgba_of(first);
        std::string tokens = themes_header_color(rgba);
        if (InterlockedIncrement(&g_header_colors) <= 6) vp_log("render: role headers have the colour #%06x (%s)", rgba >> 8, tokens.c_str());
    }
    if (header_color::count((const char*)t, n)) {
        // Linux: a header's name is only coloured where one was seen. This one was painted before that was known.
        const header_color::Place* seen = g_row.header();
        if (seen && seen->any_line && header_color::add_column(seen->x)) native_page_request_redraw();
        if (named <= 0 || !after_name || !header_color::known(first)) return false;
        tint_runs(runs, nruns, named);   // as Vencord, which colours the whole header
        return true;
    }
    // Phoenix paints the name and the " — N" count as separate texts; "Name — N" in one text is
    // matched too. JS only answers for names of the open server's hoisted roles.
    size_t dash = n;
    for (size_t i = 1; i + 5 <= n; i++)
        if (t[i] == ' ' && t[i + 1] == 0xE2 && t[i + 2] == 0x80 && t[i + 3] == 0x94 && t[i + 4] == ' ') { dash = i; break; }
    if (dash < n) for (size_t i = dash + 5; i < n; i++) if (t[i] < '0' || t[i] > '9') return false;   // "Name — 12"
    if (t[0] == ' ' || memchr(t, '\n', dash)) return false;
    const bool grey = header_color::is(first, at);
    if (!grey && !at) return false;
    int32_t rgb = role_colors_name("roleHeader", (const char*)t, dash);
    if (rgb <= 0) return false;
    if (!grey) {
        if (has_color(first, rgb)) g_header_rgb = rgb;   // coloured before; its count may be laid out anew
        return false;
    }
    g_header_rgb = rgb;
    header_color::confirm(first);
    tint_runs(runs, nruns, rgb);
    if (InterlockedIncrement(&g_headers) <= 2) vp_log("render: role header coloured (%06x, %s)", rgb, at ? "place known" : "no place");
    return true;
}

// CharacterCounter's number. The texts of messages have no place here, so one that reads the same keeps its colour.
bool recolor_counter(uint8_t* runs, size_t nruns) {
    int32_t rgb = counter_color::shown().rgb;
    uint32_t muted;
    if (rgb == counter_color::kMuted) {
        if (!themes_colour("text-muted", &muted) || !(muted & 255)) return false;
        rgb = (int32_t)(muted >> 8);
    }
    for (size_t i = 0; i < nruns; i++) color_run(runs + i * kRunSize, rgb);
    return true;
}

// Rewrites the colours of the runs of one painted text; true if any run changed. at: where it is, null for a text that is
// part of a message or whose place isn't known.
bool recolor_text(const uint8_t* t, size_t n, uint8_t* runs, size_t nruns, const header_color::Place* at) {
    if (!runs || !nruns || nruns > 4096 || n > (1u << 20)) return false;
    if (at && counter_color::is(t, n)) { g_row.other(); return recolor_counter(runs, nruns); }
    bool changed = false;
    if (n > 100 || (n && t[0] == '@')) { g_row.other(); g_header_rgb = -1; }
    if (n >= 12 && n <= kTypingMax && !memcmp(t + n - 9, "typing...", 9)) changed = role_colors_names() && recolor_typing(t, n, runs, nruns);
    else if (n >= 2 && n <= 100 && t[0] == '@') changed = role_colors_names() && recolor_mention(t, n, runs, nruns);
    else if (n >= 1 && n <= 100) changed = role_colors_names() && recolor_header(t, n, runs, nruns, at);
    // ShikiCodeblocks: code block tokens in the theme's colours (plugins/shikiCodeblocks/native.cpp).
    if (shiki_active()) {
        for (size_t i = 0; i < nruns; i++) {
            uint8_t* run = runs + i * kRunSize;
            float orig[4], to[4];
            memcpy(orig, run + kRunColor, sizeof orig);
            if (!shiki_code_color(orig, to)) continue;
            changed = true;
            for (size_t o = 0; o + 16 <= kRunSize; o += 4) {   // the colour and its underline/strikethrough copies
                float* c = (float*)(run + o);
                if (o == kRunColor || !memcmp(c, orig, sizeof orig)) memcpy(c, to, sizeof to);
            }
        }
    }
    if (n <= word_mark::size) return changed;
    bool del = false, old = false;
    for (size_t i = 1; i < n && !del; ++i) {
        const void* at = memchr(t + i, static_cast<uint8_t>(word_mark::mark(word_mark::Deleted)[0]), n - i);
        if (!at) break;
        i = (size_t)((const uint8_t*)at - t);
        del = word_mark::at(t, n, i, word_mark::Deleted);
        old |= word_mark::at(t, n, i, word_mark::Edited);
    }
    if (del) old = false;
    // deleteStyle "overlay": the row is red (logger.cpp's msglog_row_tint), the text keeps its colours.
    if (del && msglog_overlay()) return changed;
    if ((!del && !old) || !cinder_plugin_enabled("MessageLogger", false)) return changed;
    const Red red = del ? deleted_red() : Red{};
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
            if (del) { c[0] = red.h; c[1] = red.s; c[2] = red.l; c[3] = 1.0f; }
            // messageLogger.css, dark theme: .messagelogger-edited { filter: brightness(80%) }. Runs can be
            // painted again from a cached layout, so the alpha's last bit marks a run already dimmed.
            else if (!(*(uint32_t*)&c[3] & 1)) { c[2] *= 0.8f; *(uint32_t*)&c[3] |= 1; }
        }
    }
    if (InterlockedIncrement(&g_recolored) <= 4)
        vp_log("render: recolor %s line n=%zu runs=%zu first color=(%.3f %.3f %.3f %.3f)", del ? "deleted" : "old", n, nruns,
               ((float*)(runs + kRunColor))[0], ((float*)(runs + kRunColor))[1], ((float*)(runs + kRunColor))[2], ((float*)(runs + kRunColor))[3]);
    return true;
}

void recolor(const uint8_t* text, uint8_t* runs, size_t nruns, const header_color::Place* at = nullptr) {
    const uint8_t* t; size_t n;
    if (line_text(text, &t, &n)) recolor_text(t, n, runs, nruns, at);
    else g_row.other();
}

// TypingTweaks' "A, B, and N others are typing...": each name becomes a run of its own in its role colour
// (core/typing_runs.h). The runs are the line's own Vec at its start.
volatile LONG g_typing_split = 0;
void split_typing(uint8_t* line) {
    const uint8_t* t; size_t n;
    if (*(const size_t*)(line + kLineRunsLen) != 2 || !line_text(line + kLineText, &t, &n)) return;
    if (n > kTypingMax || !several_typing(t, n)) return;
    using Dealloc = void (*)(void* ptr, size_t size, size_t align);
    static const Dealloc dealloc = (Dealloc)cinder_symbol_opt("rust_dealloc");
    if (!dealloc || !cinder_plugin_enabled("TypingTweaks", false) || !cinder_setting_bool("TypingTweaks", "showRoleColors", true)) return;
    typing_runs::Names names;
    if (!typing_several_names({(const char*)t, n}, &names) || (names.first_rgb <= 0 && names.second_rgb <= 0)) return;
    auto& runs = *(typing_runs::Vec*)line;
    if (!typing_runs::split({(const char*)t, n}, runs, names, native_alloc, dealloc)) return;
    if (names.first_rgb > 0) color_run(runs.ptr, names.first_rgb);
    if (names.second_rgb > 0) color_run(runs.ptr + 2 * kRunSize, names.second_rgb);
    if (InterlockedIncrement(&g_typing_split) <= 2) vp_log("render: the names of several people typing are runs of their own");
}

// Keep the cached line layout immutable. Repainting an edit label must not rescale it.
void recolor_line(uint8_t* line, const header_color::Place* at = nullptr) {
    split_typing(line);
    recolor(line + kLineText, *(uint8_t**)(line + kLineRuns), *(size_t*)(line + kLineRunsLen), at);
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
        // Bounds, as core/inline_icons.cpp reads them. Messages don't come here but as ctx 1 and 3.
        header_color::Place at{*(float*)(st + 0x80), *(float*)(st + 0x84), *(float*)(st + 0x90)};
        const bool placed = n == 1 && (st[0x7c] & 1);
        for (size_t i = 0; i < n; i++) recolor_line(lines + i * kLineSize, placed ? &at : nullptr);
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        if (InterlockedIncrement(&g_faults) <= 3) vp_log("render: fault reading a text layout (ignored)");
        cinder_js_after_fault();   // (a plugin may have been asked for a colour: else its lock stays taken)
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
    if (st == MH_OK) st = cinder_enable_hook(target, name);
    vp_log("hook %s: %s", name, MH_StatusToString(st));
    if (st != MH_OK) return false;
    bool first = !g_ok;
    g_ok = true;
    if (first) CreateThread(nullptr, 0, [](LPVOID) -> DWORD { for (;;) { Sleep(15000); render_report(); } }, nullptr, 0, nullptr);
    return g_ok;
}

#if defined(__linux__) || defined(CINDER_PAINT_LINES)   // (test/header_paint_test.cpp has it on every system)
namespace {
// The rest of a deleted message's row (ui/grey_images.h): its links, time and whatever else is no marked word. Phoenix
// colours text with the theme's own colours, so those are told by them. The author's name keeps its colour.
//   deleteStyleText.css: --text-default, --text-muted, --interactive-icon-default -> --status-danger;
//                        --text-link, --embed-title -> --red-460 (#be3535)
bool redden_row(void* app, uint8_t* runs, size_t nruns) {
    struct Token { const char* name; bool link; };
    static constexpr Token kTokens[] = {{"text-default", false}, {"text-muted", false}, {"chat-text-muted", false},
                                        {"interactive-icon-default", false}, {"text-link", true}, {"embed-title", true}};
    float from[std::size(kTokens)][3];
    size_t n = 0;
    bool link[std::size(kTokens)];
    for (const Token& t : kTokens) {
        const uint32_t c = themes_token(app, t.name, 0);
        if (!(c & 255)) continue;
        rgb_to_hsl((int32_t)(c >> 8), &from[n][0], &from[n][1], &from[n][2]);
        link[n++] = t.link;
    }
    auto close = [](float a, float b) { return fabsf(a - b) < 0.004f; };   // the theme's colours have 8 bits
    bool changed = false;
    const Red red = deleted_red();
    for (size_t i = 0; i < nruns; i++) {
        uint8_t* run = runs + i * kRunSize;
        float orig[4];
        memcpy(orig, run + kRunColor, sizeof orig);
        size_t k = 0;
        while (k < n && !(close(orig[0], from[k][0]) && close(orig[1], from[k][1]) && close(orig[2], from[k][2]))) k++;
        if (k == n) continue;
        changed = true;
        for (size_t o = 0; o + 16 <= kRunSize; o += 4) {   // the underline's copy too
            float* c = (float*)(run + o);
            if (o != kRunColor && memcmp(c, orig, sizeof orig)) continue;
            c[0] = link[k] ? 0 : red.h; c[1] = link[k] ? 0.5637f : red.s; c[2] = link[k] ? 0.4765f : red.l;
        }
    }
    return changed;
}
}  // namespace

const uint8_t* render_line_runs(const uint8_t* t, size_t n, const uint8_t* runs, size_t nruns, const float* origin, float line) {
    if (!t || !n || !runs || !nruns || nruns > 4096) return nullptr;
    // Every line on screen comes here in every frame, and most have nothing to colour: no copy for those.
    const bool marked = n > word_mark::size && memchr(t + 1, static_cast<uint8_t>(word_mark::mark(word_mark::Deleted)[0]), n - 1);
    const bool can_name = n <= 100 || (n <= kTypingMax && !memcmp(t + n - 9, "typing...", 9));   // (as recolor_text asks)
    if (!marked && !shiki_active() && !grey_images_painting_all() && (!can_name || !role_colors_names())) {
        g_row.other();
        return nullptr;
    }
    static std::vector<uint8_t> copy;   // UI thread only; paint_line reads it before the next line
    copy.assign(runs, runs + nruns * kRunSize);
    header_color::Place at{};
    if (origin) at = {origin[0], origin[1], line, true};   // WrappedLine's paint is inlined: also a message's
    bool changed = recolor_text(t, n, copy.data(), nruns, origin ? &at : nullptr);
    if (void* app = grey_images_painting_all(); app && !msglog_overlay()) changed |= redden_row(app, copy.data(), nruns);
    return changed ? copy.data() : nullptr;
}
#endif

void render_report() {
    static LONG last = -1;
    LONG now = g_kind_calls[0] + g_kind_calls[1] + g_kind_calls[2] + g_kind_calls[3];
    if (now == last) return;
    last = now;
    vp_log("render: text=%ld wrapped=%ld shaped=%ld runs=%ld lines=%ld recolored=%ld faults=%ld odd_tags=%ld", (long)g_kind_calls[0],
           (long)g_kind_calls[1], (long)g_kind_calls[2], (long)g_kind_calls[3], (long)g_lines, (long)g_recolored,
           (long)g_faults, (long)g_odd_tags);
}
