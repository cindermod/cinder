// A plugin's window (@utils/modal's ModalRoot) and the window of Discord it is in: how high it may be, and which colour
// it has. Pure logic, so test/tree_window_test.cpp can run it. The rest is in ui/native_page.cpp (tree_style).
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <string>
#include <string_view>

// The most a plugin's window may be high: what Discord's window leaves with room above and below, as Cinder's own windows
// have it. 0: Discord's height isn't known, so there is no limit.
inline float window_max_height(float discord) { return discord > 0 ? (std::max)(240.0f, discord - 96.0f) : 0; }

// A scrolling box with a scrollbar is two boxes: the outer one stays still and holds the thumb, the inner one scrolls.
// Whether a style of the box (js/cinder/ui.js, styleOf) belongs to the outer one: its place, its size and its background.
// The rest (padding, gap, how its children stand, the scrolling itself) belongs to the inner one.
inline bool scroll_outer_style(std::string_view k) {
    for (std::string_view o : {"w", "fullWidth", "h", "minh", "maxh", "fit", "fixed", "m", "pos", "inset", "bg", "themeBg", "radius"})
        if (k == o) return true;
    return false;
}

// The thumb of a scrollbar in a box of that height: how far down it begins, and how long it is. offset: how far the box is
// scrolled, most: how far it can be. length 0: no thumb (everything fits, or the box is too low for one).
struct ScrollThumb { float top = 0, length = 0; };
inline ScrollThumb scroll_thumb(float offset, float height, float most) {
    const float inset = 4, track = height - 2 * inset;
    if (!(most >= 1) || !(height >= 40)) return {};
    const float length = (std::max)(32.0f, track * height / (height + most));
    if (length >= track) return {};
    return {inset + (track - length) * std::clamp(offset / most, 0.0f, 1.0f), length};
}

// The id of a scrolling box: gpui scrolls a box only with an id, and Cinder gives one only when it fits in place (less than
// 0x18 bytes, ui/native_page.cpp st_scroll). A longer one would leave the box without the wheel ("cinder-modal-" and the
// key of Cinder Logs are 24), so it becomes the prefix and a hash of the rest.
inline std::string scroll_id(std::string_view prefix, std::string_view key) {
    std::string id = std::string(prefix) + std::string(key);
    if (id.size() < 0x18) return id;
    uint32_t h = 2166136261u;   // FNV-1a
    for (unsigned char c : key) h = (h ^ c) * 16777619u;
    char hex[9];
    for (int i = 0; i < 8; i++) hex[i] = "0123456789abcdef"[h >> (28 - 4 * i) & 0xf];
    hex[8] = 0;
    return std::string(prefix.substr(0, 0x18 - 1 - 8)) + hex;
}

// Cinder Logs opens at its end, and Refresh goes there again (ui/native_page.cpp, logs_modal). Each build of it asks
// end_step with where the box is and how far it can go, as the last layout left them. It is put at the end until the list
// has been laid out and is there, and never once somebody has moved it. How many builds there are doesn't count: Windows
// builds a window only when it has to be drawn again (a scroll, a refresh), Linux at every redraw asked for.
struct ScrollToEnd {
    bool on = false;      // from opening or Refresh until it is there, or was moved
    bool put = false;     // it was put somewhere: where, and how far it could go then
    float from = -1, at = 0, most = 0;
};
inline void end_arm(ScrollToEnd& t) { t = {}; t.on = true; }
// offset: where the box is, most: how far it can be (0: not laid out yet, or everything fits). The offset to set, or -1.
inline float end_step(ScrollToEnd& t, float offset, float most) {
    if (!t.on) return -1;
    const bool there = most > 0 && offset >= most - 0.5f;
    if (!t.put) {
        if (t.from < 0) t.from = offset;
        else if (std::fabs(offset - t.from) > 0.5f) { t.on = false; return -1; }   // moved before it was put there
    } else {
        if (!there && std::fabs(offset - t.at) > 0.5f) { t.on = false; return -1; }   // moved since
        if (there && std::fabs(most - t.most) <= 0.5f) { t.on = false; return -1; }   // laid out, and at its end
    }
    if (!(most > 0)) return -1;   // wait for the layout
    t.put = true;
    t.at = t.most = most;
    return most;
}

// theme: what Discord's own windows have in the current theme, 0xRRGGBBAA. The text and the cards that plugins put into
// their windows have the colours of the dark theme, so a light background would hide them: then it stays own.
inline uint32_t window_background(uint32_t theme, uint32_t own) {
    const uint32_t r = theme >> 24, g = theme >> 16 & 0xff, b = theme >> 8 & 0xff;
    const bool dark = r * 299 + g * 587 + b * 114 < 96 * 1000;
    return dark && (theme & 0xff) == 0xff ? theme : own;
}
