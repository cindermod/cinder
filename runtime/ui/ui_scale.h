// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// Discord's zoom (Ctrl + and Ctrl -, and the setting): 1 at 100%. gpui's own pixels don't follow it, Discord multiplies
// every length by it itself. So whatever Cinder draws next to Discord's parts has to as well, or it keeps its size
// while everything around it shrinks. Discord's spacing function is a number times the zoom, which is where it comes from.
// ui/native_page.cpp sets the function. Tests: test/plugin_texts_test.cpp and test/inline_images_test.cpp.
#pragma once
#include <cstdint>

// Discord's spacing function (the symbol ui_spacing), once it is found
inline float (*g_ui_spacing)(uint8_t token) = nullptr;

// Discord goes from 50% to 200%. Anything else isn't the zoom: then lengths stay as they are.
inline float ui_scale_from(float hundred) {
    const float scale = hundred / 100;
    return scale >= 0.4f && scale <= 2.5f ? scale : 1.0f;
}

// Read at each use, on the thread that draws: the zoom is that thread's, and changes at any time.
inline float ui_scale() { return g_ui_spacing ? ui_scale_from(g_ui_spacing(100)) : 1.0f; }
