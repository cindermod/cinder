#pragma once
// Phoenix's key and mouse input on Linux (platform/linux/input.cpp).

// From vpcore, in the batch of Cinder's own hooks.
void linux_input_install();
// Whether plugin keybinds are taken: the hook is in and the key events read as expected so far.
bool linux_keybinds_on();
// A right click where inside(x, y) (window pixels, UI thread) says so reaches Phoenix as a left
// click. False: not on this build.
bool linux_right_click_as_left(bool (*inside)(float x, float y));
