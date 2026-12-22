// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

#pragma once
// Which painted text can be a role's header in the member list: its colour says so (RoleColorEverywhere gives it the role's
// colour). Only texts that are the name of a role shown there are asked about; the colour tells the header from a message or
// a channel with the same words. The same for all systems: plugins/messageLogger/render.cpp and platform/mac/colors_mac.cpp.
//
// Discord paints a header as two texts of one colour, "Admins" and " — 3", side by side. Such a pair says what colour
// headers have on screen, whatever the theme (class Row). The words alone don't: anybody can write them in a message.
// ui/themes.cpp then looks up which of the theme's colours that is and tells the new value with every change of theme.
// Until a header was seen in such a colour, any text in a quiet grey that has a place counts. A change of theme forgets all of it: the old theme's
// headers can have the colour of the new one's messages.
#include <cmath>
#include <cstring>
#include "core/mention_color.h"

namespace header_color {

inline std::atomic<uint32_t> g_known{0};   // the headers' colour, 0xRRGGBBAA; 0: not known
inline std::atomic<bool> g_seen{false};    // a role's name had it, so it is right

// " — 3", " — 1,234": the form of the number of members after a header's name.
inline bool count(const char* t, size_t n) {
    size_t i = n && t[0] == ' ' ? 1 : 0;
    if (n < i + 5 || n > 16 || memcmp(t + i, "\xE2\x80\x94 ", 4)) return false;
    bool digit = false;
    for (i += 4; i < n; i++) {
        if (t[i] >= '0' && t[i] <= '9') digit = true;
        else if (t[i] != ',' && t[i] != '.') return false;
    }
    return digit;
}

// Headers have this colour. True if that is news.
inline bool learn(uint32_t rgba) {
    if (!(rgba >> 8)) return false;
    if (g_known.load(std::memory_order_relaxed) >> 8 == rgba >> 8) return false;
    g_known.store(rgba, std::memory_order_relaxed);
    g_seen.store(false, std::memory_order_relaxed);
    return true;
}

// The colour (h s l from 0 to 1) as 0xRRGGBBff.
inline uint32_t rgba_of(const float* c) {
    float rgb[3];
    mention_color::to_rgb(c, rgb);
    uint32_t v = 0;
    for (float x : rgb) v = v << 8 | (uint32_t)(x > 0 ? x < 1 ? x * 255 + 0.5f : 255 : 0);
    return v << 8 | 0xff;
}

// Another theme: what its headers look like isn't known yet.
inline void theme_changed() {
    g_known.store(0, std::memory_order_relaxed);
    g_seen.store(false, std::memory_order_relaxed);
}

inline bool known(const float* c) {
    const uint32_t rgba = g_known.load(std::memory_order_relaxed);
    if (!rgba) return false;
    float rgb[3];
    mention_color::to_rgb(c, rgb);
    return mention_color::same(rgb, rgba);
}

// Whether a role's name in this colour is a header. After a yes, and once the text is known to be such a name: confirm().
// placed: the text has a place (below). Every header has one, so a text without one (a message) is none, whatever its
// colour and whatever is known yet.
inline bool is(const float* c, bool placed) {
    if (!placed) return false;
    if (known(c)) return true;
    if (g_seen.load(std::memory_order_relaxed)) return false;
    // Greys, but not the nearly white or black of plain text. A theme can tint them: #8989aa was seen, saturation 0.163.
    // Saturation says little for very light and dark colours, so more of it counts only in the middle.
    if (!(c[2] > 0.2f && c[2] < 0.88f)) return false;
    return c[1] <= 0.15f || (c[1] <= 0.25f && c[2] > 0.35f && c[2] < 0.75f);
}
inline void confirm(const float* c) { if (known(c)) g_seen.store(true, std::memory_order_relaxed); }

// Where a text is: its top left corner and the height of its lines.
struct Place { float x, y, line; };

// Finds the headers among the texts, in the order they are painted in: the name of a role, and as the very next text a
// count in the same colour, to its right in the same row. Two messages are never in one row. The parts of one message
// can be ("**Admins** — 3"), so for them, and where a text's place isn't known, there is no place to give.
class Row {
public:
    // A text that can be neither.
    void other() { n_ = 0; }
    // One text of 1 to 100 bytes, with the colour Discord gave it. True if it completes a header in a colour that is news.
    // is_role(name, length) is only asked about a text that has a count next to it.
    template <class IsRole>
    bool painted(const char* t, size_t n, const float* c, const Place* at, IsRole&& is_role) {
        const size_t named = n_;
        n_ = 0;
        if (!at || !n || n > sizeof name_) return false;
        if (!count(t, n)) {
            memcpy(name_, t, n);
            n_ = n;
            color_ = rgba_of(c);
            at_ = *at;
            return false;
        }
        if (!named || rgba_of(c) != color_ || !(at->x > at_.x) || !(std::fabs(at->y - at_.y) < at_.line / 2)) return false;
        if (!is_role(name_, named)) return false;
        const bool news = learn(color_);
        confirm(c);
        return news;
    }

private:
    char name_[100];
    size_t n_ = 0;
    uint32_t color_ = 0;
    Place at_{};
};

}  // namespace header_color
