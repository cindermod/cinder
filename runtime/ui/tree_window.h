// A plugin's window (@utils/modal's ModalRoot): how high it may be in the window of Discord that it is in. Pure logic, so
// test/tree_window_test.cpp can run it. The rest is in ui/native_page.cpp (tree_style).
#pragma once
#include <algorithm>

// The most a plugin's window may be high: what Discord's window leaves with room above and below, as Cinder's own windows
// have it. 0: Discord's height isn't known, so there is no limit.
inline float window_max_height(float discord) { return discord > 0 ? (std::max)(240.0f, discord - 96.0f) : 0; }

