// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

#pragma once
// Which painted text is a user mention: its colour says so (RoleColorEverywhere gives it the user's role colour).
// The same for all systems: plugins/messageLogger/render.cpp and platform/mac/colors_mac.cpp ask is() for "@Name" texts.
//
// The theme on screen says what the colour is: ui/themes.cpp reads it from the table that Discord draws with, after a
// gradient was mixed in and after Cinder's themes, and tells it here with every change. Until a mention was seen in that
// colour, and where themes can't be read (macOS), the colours of Discord's own themes count too.
#include <atomic>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace mention_color {

// "mention-foreground" in Discord's dark, light, midnight and darker theme (2.0.101989).
constexpr uint32_t kDiscord[] = {0xcdd7ffff, 0x2e3c88ff, 0x8ca0fdff, 0xa9bbffff};

constexpr int kKept = 4;   // texts laid out before a change of theme are still painted in the colour from before
inline std::atomic<uint32_t> g_theme[kKept];   // 0xRRGGBBAA, the newest first; 0: none
inline std::atomic<bool> g_seen{false};        // a mention had the theme's colour, so the theme is right about it

// The mention colour's place in the theme's table, or -1. names: the theme's colours, in order.
inline int token(const std::vector<std::string>& names) {
    int found = -1;
    for (size_t i = 0; i < names.size(); i++) {
        const std::string& n = names[i];
        if (n == "mention-foreground") return (int)i;
        // Another build may name it a little differently. Two such names say nothing.
        if (n.find("mention") == std::string::npos || n.find("foreground") == std::string::npos) continue;
        found = found == -1 ? (int)i : -2;
    }
    return found < 0 ? -1 : found;
}

// The theme on screen has this mention colour now. UI thread, or with ui/themes.cpp's lock.
inline void theme(uint32_t rgba) {
    if (!(rgba >> 8) || g_theme[0].load(std::memory_order_relaxed) >> 8 == rgba >> 8) return;
    for (int i = kKept - 1; i > 0; i--) g_theme[i].store(g_theme[i - 1].load(std::memory_order_relaxed), std::memory_order_relaxed);
    g_theme[0].store(rgba, std::memory_order_relaxed);
}

inline void to_rgb(const float* c, float* rgb) {
    float q = c[2] < 0.5f ? c[2] * (1 + c[1]) : c[2] + c[1] - c[2] * c[1], p = 2 * c[2] - q;
    for (int i = 0; i < 3; i++) {
        float t = c[0] + (1 - i) / 3.0f;
        t -= std::floor(t);
        rgb[i] = t < 1 / 6.0f ? p + (q - p) * 6 * t : t < 0.5f ? q : t < 2 / 3.0f ? p + (q - p) * (2 / 3.0f - t) * 6 : p;
    }
}

inline bool same(const float* rgb, uint32_t rgba) {
    for (int i = 0; i < 3; i++)
        if (!(std::fabs(rgb[i] * 255 - (float)(rgba >> (24 - 8 * i) & 255)) < 1.5f)) return false;
    return true;
}

// c: the text's colour, h s l from 0 to 1.
inline bool is(const float* c) {
    float rgb[3];
    to_rgb(c, rgb);
    for (auto& t : g_theme) {
        uint32_t rgba = t.load(std::memory_order_relaxed);
        if (rgba && same(rgb, rgba)) { g_seen.store(true, std::memory_order_relaxed); return true; }
    }
    if (g_seen.load(std::memory_order_relaxed)) return false;
    for (uint32_t rgba : kDiscord) if (same(rgb, rgba)) return true;
    // A gradient changes them a little: #a7b2ff was seen on 2.0.101989.
    if (!(c[0] > 0.62f && c[0] < 0.65f && c[1] > 0.93f && c[2] > 0.75f && c[2] < 0.86f)) return false;
    // Two others lie between them: function names in code (plugins/shikiCodeblocks/native.cpp) and "text-brand".
    return !same(rgb, 0x9db1ffff) && !same(rgb, 0x94a8ffff);
}

}  // namespace mention_color
