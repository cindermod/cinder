#pragma once
// Which physical keys are Backspace in the user's keyboard layout: with Colemak or caps:backspace Caps Lock is one
// too. Phoenix sees the layout's key, wl_keyboard and X11's keymap say only the physical one
// (platform/linux/keys.cpp).
#include <cstddef>
#include <cstdint>
#include <mutex>
#include <string>
#include <vector>

// The evdev codes of the keys whose plain symbol is Backspace in an XKB keymap's text, for each layout in it.
// Read with libxkbcommon, which Phoenix needs too. False: it couldn't be.
bool xkb_backspace_keys(const std::string& keymap, std::vector<std::vector<uint32_t>>& layouts);

// The layout a Wayland compositor gave Phoenix's keyboards. Events come on Phoenix's Wayland thread, so the
// keymap is only copied there and read at the first question.
class LayoutKeys {
public:
    // wl_keyboard's keymap(format, fd, size). The fd stays Phoenix's: it is neither read nor closed here.
    void keymap(uint32_t format, int fd, uint32_t size);
    // wl_keyboard's modifiers: the layout in use, by its number.
    void layout(uint32_t n);
    // The keys that are Backspace now; false when it isn't known.
    bool backspace(std::vector<uint32_t>& keys);

private:
    std::mutex mu;
    std::string text;      // not read yet
    uint32_t group = 0;
    std::vector<std::vector<uint32_t>> layouts;
};
