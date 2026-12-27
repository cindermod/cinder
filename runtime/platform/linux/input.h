#pragma once
// Phoenix's key input on Linux (platform/linux/input.cpp).

// From vpcore, in the batch of Cinder's own hooks.
void linux_input_install();
// Whether plugin keybinds are taken: the hook is in and the key events read as expected so far.
bool linux_keybinds_on();
