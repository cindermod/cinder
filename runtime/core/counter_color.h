// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once
// CharacterCounter's colours. Phoenix has no place to say which colour its counter has, so the counter says here what it
// shows (plugins/characterCounter/native.cpp), and the paint hook (plugins/messageLogger/render.cpp) gives that text its
// colour. UI thread only.
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstring>

namespace counter_color {
// Discord's --yellow-330, --orange-330, --red-360 and --primary-330, which Vencord's plugin names. Phoenix's themes don't
// have them.
inline constexpr int32_t kYellow = 0xfcb323, kOrange = 0xe38a56, kRed = 0xe95c5b, kPlain = 0xbabbc0;
inline constexpr int32_t kMuted = -1;   // the theme's text-muted

struct Shown {
    char text[48] = {};
    size_t size = 0;
    int32_t rgb = kMuted;
};
inline Shown& shown() { static Shown s; return s; }

// As getCounterColor in Vencord's characterCounter.
inline int32_t colour(uint64_t count, uint64_t max, bool effects) {
    if (!effects) return kPlain;
    const double percent = max ? (double)count / (double)max * 100 : 0;
    return percent < 50 ? kMuted : percent < 75 ? kYellow : percent < 90 ? kOrange : kRed;
}
inline const char* show(uint64_t count, uint64_t max, bool effects) {
    Shown& s = shown();
    const int n = snprintf(s.text, sizeof s.text, "%llu/%llu", (unsigned long long)count, (unsigned long long)max);
    s.size = n > 0 && (size_t)n < sizeof s.text ? (size_t)n : 0;
    s.rgb = colour(count, max, effects);
    return s.text;
}
inline void hide() { shown().size = 0; }
inline bool is(const uint8_t* t, size_t n) {
    const Shown& s = shown();
    return n && n == s.size && !memcmp(t, s.text, n);
}
}  // namespace counter_color
