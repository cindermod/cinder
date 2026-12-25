// A plugin's window (@utils/modal's ModalRoot) and the window of Discord it is in: how high it may be, and which colour
// it has. Pure logic, so test/tree_window_test.cpp can run it. The rest is in ui/native_page.cpp (tree_style).
#pragma once
#include <algorithm>
#include <cstdint>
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

// theme: what Discord's own windows have in the current theme, 0xRRGGBBAA. The text and the cards that plugins put into
// their windows have the colours of the dark theme, so a light background would hide them: then it stays own.
inline uint32_t window_background(uint32_t theme, uint32_t own) {
    const uint32_t r = theme >> 24, g = theme >> 16 & 0xff, b = theme >> 8 & 0xff;
    const bool dark = r * 299 + g * 587 + b * 114 < 96 * 1000;
    return dark && (theme & 0xff) == 0xff ? theme : own;
}
