#pragma once
// Which keys are held, from a Wayland client's wl_keyboard events (platform/linux/keys.cpp). Apart
// from libwayland, so test/held_keys_test.cpp runs it. Events come on Phoenix's Wayland thread and
// are read on any. Keys are evdev codes (linux/input-event-codes.h), which wl_keyboard sends as is.
#include <atomic>
#include <cstddef>
#include <cstdint>

// wayland-util.h's wl_array and wl_argument (stable ABI), so the build needs no Wayland headers.
struct WlArray { size_t size, alloc; void* data; };
union WlArgument { int32_t i; uint32_t u; const char* s; void* o; uint32_t n; WlArray* a; int32_t h; };

class HeldKeys {
public:
    // The wl_keyboards whose events come here, until gone() is told. False: no room for another.
    bool listen(const void* keyboard) {
        for (auto& k : keyboards_) if (k.load(std::memory_order_relaxed) == keyboard) return true;
        for (auto& k : keyboards_) {
            const void* free = nullptr;
            if (k.compare_exchange_strong(free, keyboard)) return true;
        }
        return false;
    }
    // Any Wayland object is destroyed. A keyboard that goes away (unplugged, or its seat lost it) says no
    // leave and no release: the keys held on it count as up.
    void gone(const void* object) {
        if (!object) return;
        for (auto& k : keyboards_) {
            const void* same = object;
            if (k.load(std::memory_order_relaxed) == object && k.compare_exchange_strong(same, nullptr)) clear();
        }
    }
    // wl_keyboard's events by number: 0 keymap, 1 enter(serial, surface, keys), 2 leave(serial,
    // surface), 3 key(serial, time, key, state), 4 modifiers, 5 repeat_info.
    void event(uint32_t opcode, const WlArgument* args) {
        if (opcode == 1) {
            clear();   // the keys held as the window gets the focus
            if (const WlArray* keys = args[2].a; keys && keys->data)
                for (size_t i = 0; i < keys->size / 4; i++) set(((const uint32_t*)keys->data)[i], true);
        } else if (opcode == 2) {
            clear();   // their releases go to another window
        } else if (opcode == 3) {
            set(args[2].u, args[3].u != 0);   // 0 released, 1 pressed, 2 repeated
        }
    }
    bool held(uint32_t key) const {
        return key < kKeys && (words_[key / 64].load(std::memory_order_relaxed) >> (key % 64) & 1);
    }

private:
    static constexpr uint32_t kKeys = 768;   // KEY_MAX is 0x2ff
    void set(uint32_t key, bool on) {
        if (key >= kKeys) return;
        uint64_t bit = 1ull << (key % 64);
        if (on) words_[key / 64].fetch_or(bit, std::memory_order_relaxed);
        else words_[key / 64].fetch_and(~bit, std::memory_order_relaxed);
    }
    void clear() { for (auto& w : words_) w.store(0, std::memory_order_relaxed); }
    std::atomic<uint64_t> words_[kKeys / 64] = {};
    std::atomic<const void*> keyboards_[4] = {};   // one for each seat
};

// The evdev codes of a Win32 virtual key (left and right for a modifier), 0: none known. Only keys
// that are in the same place on every layout: a letter's place depends on it, a digit is the key of
// the number row whatever it types (as on Windows).
struct EvdevKeys { uint32_t a = 0, b = 0; };
constexpr EvdevKeys evdev_of_vk(int vk) {
    if (vk >= '1' && vk <= '9') return {(uint32_t)(vk - '1') + 2, 0};        // KEY_1..KEY_9
    if (vk >= 0x70 && vk <= 0x79) return {(uint32_t)(vk - 0x70) + 59, 0};    // VK_F1..F10
    if (vk >= 0x7A && vk <= 0x7B) return {(uint32_t)(vk - 0x7A) + 87, 0};    // VK_F11, F12
    if (vk >= 0x7C && vk <= 0x87) return {(uint32_t)(vk - 0x7C) + 183, 0};   // VK_F13..F24
    switch (vk) {
        case 0x08: return {14, 0};     // VK_BACK: KEY_BACKSPACE, where the layout can't be asked (layout_keys.h)
        case 0x10: return {42, 54};    // VK_SHIFT: KEY_LEFTSHIFT, KEY_RIGHTSHIFT
        case 0x11: return {29, 97};    // VK_CONTROL: KEY_LEFTCTRL, KEY_RIGHTCTRL
        case 0x12: return {56, 100};   // VK_MENU: KEY_LEFTALT, KEY_RIGHTALT
        case '0': return {11, 0};      // KEY_0
        case 0x09: return {15, 0};     // VK_TAB
        case 0x0D: return {28, 96};    // VK_RETURN: KEY_ENTER, KEY_KPENTER
        case 0x1B: return {1, 0};      // VK_ESCAPE
        case 0x20: return {57, 0};     // VK_SPACE
        case 0x21: return {104, 0};    // VK_PRIOR (Page Up)
        case 0x22: return {109, 0};    // VK_NEXT (Page Down)
        case 0x23: return {107, 0};    // VK_END
        case 0x24: return {102, 0};    // VK_HOME
        case 0x25: return {105, 0};    // VK_LEFT
        case 0x26: return {103, 0};    // VK_UP
        case 0x27: return {106, 0};    // VK_RIGHT
        case 0x28: return {108, 0};    // VK_DOWN
        case 0x2D: return {110, 0};    // VK_INSERT
        case 0x2E: return {111, 0};    // VK_DELETE
        case 0x5B: return {125, 0};    // VK_LWIN: KEY_LEFTMETA
        case 0x5C: return {126, 0};    // VK_RWIN: KEY_RIGHTMETA
    }
    return {};
}
