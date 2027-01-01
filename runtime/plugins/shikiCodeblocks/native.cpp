// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// ShikiCodeblocks: a Shiki (VS Code) theme's colours for Phoenix's code blocks.
//
// Only for builds without Phoenix's text-code-* theme tokens, or until Cinder's themes are ready: index.ts sets those
// tokens, which works in every theme. This knows the plain dark theme's colours only.
//
// Phoenix highlights code blocks itself, with Discord's highlight.js classes, and draws each token
// as a text run in the class's fixed colour (dark theme, read live from the runs, Phoenix
// 2.0.101321). The paint-time recolour (plugins/messageLogger/render.cpp) asks shiki_code_color()
// for every run; a run in one of these colours gets the theme's colour for that class. index.ts
// fetches the theme and resolves its TextMate scopes to the classes (setPalette).
//
// Text layouts are cached and painted again, so a run may already carry an earlier theme's colour.
// A run recoloured here is tagged with its class in the low mantissa bits of its alpha (bits 1-7:
// 0b101 then the class + 1; bit 0 is MessageLogger's edit dimming), a change of less than 2^-16.
// A tagged run whose colour is one its class has had this session gets the class's current colour
// (Phoenix's own when the plugin is off, which also removes the tag). Colour alone would not do:
// a theme colour may also be a UI colour, and two classes may share one in a theme.
#include <windows.h>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <string>
#include <vector>
#include "core/plugins.h"

#include "core/log.h"

namespace {

struct Hsl { float h, s, l; };

// plain, keyword, title (functions, types), string, number, built_in/meta, macro, comment, inserted
constexpr int kClasses = 9;
const Hsl kPhoenix[kClasses] = {
    {0.667f, 0.038f, 0.898f}, {0.008f, 1.000f, 0.784f}, {0.634f, 1.000f, 0.808f},
    {0.383f, 0.407f, 0.610f}, {0.061f, 0.792f, 0.698f}, {0.109f, 1.000f, 0.478f},
    {0.592f, 0.894f, 0.741f}, {0.646f, 0.041f, 0.616f}, {0.382f, 0.422f, 0.633f},
};

SRWLOCK g_lock = SRWLOCK_INIT;
std::vector<Hsl> g_known[kClasses];   // every colour each class has had (Phoenix's first)
Hsl g_target[kClasses];
volatile LONG g_on = 0, g_used = 0;   // a theme is set; one was set this session

bool close(const Hsl& a, const float* c) {
    return fabsf(a.h - c[0]) < 0.002f && fabsf(a.s - c[1]) < 0.002f && fabsf(a.l - c[2]) < 0.002f;
}

bool hex_to_hsl(const std::string& hex, Hsl* out) {
    std::string h = hex.size() && hex[0] == '#' ? hex.substr(1) : hex;
    if (h.size() == 3 || h.size() == 4) h = {h[0], h[0], h[1], h[1], h[2], h[2]};
    if (h.size() != 6 && h.size() != 8) return false;
    unsigned v = 0;
    for (int i = 0; i < 6; i++) {
        char c = h[i];
        int d = c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1;
        if (d < 0) return false;
        v = v * 16 + d;
    }
    float r = ((v >> 16) & 255) / 255.0f, g = ((v >> 8) & 255) / 255.0f, b = (v & 255) / 255.0f;
    float mx = fmaxf(r, fmaxf(g, b)), mn = fminf(r, fminf(g, b)), d = mx - mn;
    out->l = (mx + mn) / 2; out->h = 0; out->s = 0;
    if (d <= 0) return true;
    out->s = out->l > 0.5f ? d / (2 - mx - mn) : d / (mx + mn);
    if (mx == r) out->h = (g - b) / d + (g < b ? 6 : 0);
    else if (mx == g) out->h = (b - r) / d + 2;
    else out->h = (r - g) / d + 4;
    out->h /= 6;
    return true;
}

// setPalette([colours]): nine "#rrggbb" (null keeps Phoenix's colour for that class), or null to
// go back to Phoenix's colours.
nlohmann::json set_palette(const nlohmann::json& args) {
    const nlohmann::json* p = args.is_array() && !args.empty() ? &args[0] : nullptr;
    AcquireSRWLockExclusive(&g_lock);
    if (g_known[0].empty()) for (int k = 0; k < kClasses; k++) g_known[k].push_back(kPhoenix[k]);
    int set = 0;
    for (int k = 0; k < kClasses; k++) {
        Hsl t = kPhoenix[k];
        if (p && p->is_array() && k < (int)p->size() && (*p)[k].is_string() && hex_to_hsl((*p)[k].get<std::string>(), &t)) set++;
        g_target[k] = t;
        float c[3] = {t.h, t.s, t.l};
        bool seen = false;
        for (const Hsl& h : g_known[k]) seen |= close(h, c);
        if (!seen) g_known[k].push_back(t);
    }
    InterlockedExchange(&g_on, set > 0);
    if (set) InterlockedExchange(&g_used, 1);
    ReleaseSRWLockExclusive(&g_lock);
    vp_log("shiki: palette %s (%d classes)", set ? "set" : "cleared", set);
    return set > 0;
}

// Portable: Cinder's own palette state, read by the paint-time recolour (installed part by part).
static NativeHelper h{"ShikiCodeblocks", "setPalette", set_palette, true};

}  // namespace

// Whether runs need asking at all: a theme is on, or was on (its colours may still be cached).
bool shiki_active() { return g_used != 0; }

static constexpr uint32_t kTagMask = 0xFE, kTagSig = 0xA0;   // bits 1-7; bits 5-7 = 0b101, bits 1-4 = class + 1

// The class a run's alpha is tagged with, or -1.
static int tag_of(float a) {
    uint32_t b; memcpy(&b, &a, 4);
    if ((b & 0xE0) != kTagSig) return -1;
    int k = (int)((b >> 1) & 0xF) - 1;
    return k >= 0 && k < kClasses ? k : -1;
}
static float with_tag(float a, int k) {
    uint32_t b; memcpy(&b, &a, 4);
    b &= ~kTagMask;
    if (k >= 0) b |= kTagSig | (uint32_t)(k + 1) << 1;
    memcpy(&a, &b, 4);
    return a;
}

// The colour a run in `c` (Hsla) should have, written to `out`; false when it keeps its own.
bool shiki_code_color(const float* c, float* out) {
    if (!g_used) return false;
    int cls = -1;
    bool tagged = false;
    AcquireSRWLockShared(&g_lock);
    int t = tag_of(c[3]);
    if (t >= 0) for (const Hsl& h : g_known[t]) if (close(h, c)) { cls = t; tagged = true; break; }
    if (cls < 0) for (int k = 0; k < kClasses; k++) if (close(kPhoenix[k], c)) { cls = k; break; }
    bool hit = false;
    if (cls >= 0) {
        const Hsl& to = g_on ? g_target[cls] : kPhoenix[cls];
        int want_tag = g_on ? cls : -1;
        if (!close(to, c) || (tagged ? want_tag != cls : want_tag >= 0)) {
            out[0] = to.h; out[1] = to.s; out[2] = to.l; out[3] = with_tag(c[3], want_tag);
            hit = true;
        }
    }
    ReleaseSRWLockShared(&g_lock);
    return hit;
}
