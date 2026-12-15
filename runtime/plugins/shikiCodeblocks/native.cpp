// ShikiCodeblocks: a Shiki (VS Code) theme's colours for Phoenix's code blocks.
//
// Phoenix highlights code blocks itself, with Discord's highlight.js classes, and draws each token
// as a text run in the class's fixed colour (dark theme, read live from the runs, Phoenix
// 2.0.101321). The paint-time recolour (plugins/messageLogger/render.cpp) asks shiki_code_color()
// for every run; a run in one of these colours gets the theme's colour for that class. index.ts
// fetches the theme and resolves its TextMate scopes to the classes (setPalette).
//
// Text layouts are cached and painted again, so a run may already carry an earlier theme's colour:
// every colour a class has had this session is remembered and mapped to the class's current one
// (back to Phoenix's own when the plugin is off).
#include <windows.h>
#include <cmath>
#include <cstdint>
#include <string>
#include <vector>
#include "core/plugins.h"

extern void vp_log(const char* fmt, ...);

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

static NativeHelper h{"ShikiCodeblocks", "setPalette", set_palette};

}  // namespace

// Whether runs need asking at all: a theme is on, or was on (its colours may still be cached).
bool shiki_active() { return g_used != 0; }

// The colour a run in `c` (Hsla) should have, written to `out`; false when it keeps its own.
bool shiki_code_color(const float* c, float* out) {
    if (!g_used) return false;
    bool hit = false;
    AcquireSRWLockShared(&g_lock);
    for (int k = 0; k < kClasses && !hit; k++) {
        for (const Hsl& h : g_known[k]) {
            if (!close(h, c)) continue;
            const Hsl& t = g_on ? g_target[k] : kPhoenix[k];
            if (!close(t, c)) { out[0] = t.h; out[1] = t.s; out[2] = t.l; out[3] = c[3]; hit = true; }
            else k = kClasses;   // already right
            break;
        }
    }
    ReleaseSRWLockShared(&g_lock);
    return hit;
}
