// A plugin's window (@utils/modal's ModalRoot) and the window of Discord it is in: how high it may be, and which colour
// it has. Pure logic, so test/tree_window_test.cpp can run it. The rest is in ui/native_page.cpp (tree_style).
#pragma once
#include <algorithm>
#include <cstdint>

// The most a plugin's window may be high: what Discord's window leaves with room above and below, as Cinder's own windows
// have it. 0: Discord's height isn't known, so there is no limit.
inline float window_max_height(float discord) { return discord > 0 ? (std::max)(240.0f, discord - 96.0f) : 0; }

// theme: what Discord's own windows have in the current theme, 0xRRGGBBAA. The text and the cards that plugins put into
// their windows have the colours of the dark theme, so a light background would hide them: then it stays own.
inline uint32_t window_background(uint32_t theme, uint32_t own) {
    const uint32_t r = theme >> 24, g = theme >> 16 & 0xff, b = theme >> 8 & 0xff;
    const bool dark = r * 299 + g * 587 + b * 114 < 96 * 1000;
    return dark && (theme & 0xff) == 0xff ? theme : own;
}
