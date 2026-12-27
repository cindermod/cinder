#pragma once
// Two things of the user's keyboard layout. Which physical keys are Backspace: with Colemak or caps:backspace Caps
// Lock is one too. Phoenix sees the layout's key, wl_keyboard and X11's keymap say only the physical one. And what the
// number row types: Phoenix says "@", not 2 with Shift (platform/linux/keys.cpp).
#include <cstddef>
#include <cstdint>
#include <mutex>
#include <string>
#include <vector>

struct KeyboardLayout {
    std::vector<uint32_t> backspace;   // the evdev codes of the keys whose plain symbol is Backspace
    uint32_t row[10][2] = {};          // the characters of the keys 1 to 9 and 0, without and with Shift; 0: none
};
// The layouts in an XKB keymap's text. Read with libxkbcommon, which Phoenix needs too. False: it couldn't be.
bool xkb_layouts(const std::string& keymap, std::vector<KeyboardLayout>& layouts);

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
    // The key of the number row ('0' to '9') that types this character now, and whether with Shift; 0: none, or not known.
    int number_row(uint32_t cp, bool* shift);

private:
    const KeyboardLayout* now();   // mu is held; null: not known
    std::mutex mu;
    std::string text;      // not read yet
    uint32_t group = 0;
    std::vector<KeyboardLayout> layouts;
};
