#pragma once
// Which keys are held, from a Wayland client's wl_keyboard events, and what a key press means for the
// plugins' keybinds (platform/linux/keys.cpp). Apart from libwayland and libxcb, so
// test/held_keys_test.cpp runs it. Events come on Phoenix's window thread and are read on any. Keys are
// evdev codes (linux/input-event-codes.h), which wl_keyboard sends as is and X11 sends plus 8.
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
    // leave and no release: the keys held on it count as up, and the focus as gone. True: it was one.
    bool gone(const void* object) {
        if (!object) return false;
        for (auto& k : keyboards_) {
            const void* same = object;
            if (k.load(std::memory_order_relaxed) != object || !k.compare_exchange_strong(same, nullptr)) continue;
            focused_.store(false, std::memory_order_relaxed);
            clear();
            return true;
        }
        return false;
    }
    // wl_keyboard's events by number: 0 keymap, 1 enter(serial, surface, keys), 2 leave(serial,
    // surface), 3 key(serial, time, key, state), 4 modifiers, 5 repeat_info.
    void event(uint32_t opcode, const WlArgument* args) {
        if (opcode == 1) {
            focused_.store(true, std::memory_order_relaxed);
            clear();   // the keys held as the window gets the focus
            if (const WlArray* keys = args[2].a; keys && keys->data)
                for (size_t i = 0; i < keys->size / 4; i++) set(((const uint32_t*)keys->data)[i], true);
        } else if (opcode == 2) {
            focused_.store(false, std::memory_order_relaxed);
            clear();   // their releases go to another window
        } else if (opcode == 3) {
            set(args[2].u, args[3].u != 0);   // 0 released, 1 pressed, 2 repeated
        } else if (opcode == 4) {   // modifiers(serial, depressed, latched, locked, group)
            mods_.store(mods_of_x(args[1].u | args[2].u), std::memory_order_relaxed);
            group_.store(args[4].u, std::memory_order_relaxed);
        }
    }
    // The modifiers held, as core/key_wants.h counts them, from the compositor's own state: a Caps Lock
    // made into a Ctrl counts, and which key it was does not. x: X11's modifier bits (Shift, Lock,
    // Control, Mod1 = Alt, ... Mod4 = Super), which XKB keymaps on Wayland keep too.
    static int mods_of_x(uint32_t x) { return (x & 4 ? 1 : 0) | (x & 1 ? 2 : 0) | (x & 8 ? 4 : 0) | (x & 64 ? 8 : 0); }
    int mods() const { return mods_.load(std::memory_order_relaxed); }
    uint32_t group() const { return group_.load(std::memory_order_relaxed); }   // the active layout
    bool focused() const { return focused_.load(std::memory_order_relaxed); }   // a window of Phoenix's has the keyboard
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
    void clear() {
        for (auto& w : words_) w.store(0, std::memory_order_relaxed);
        mods_.store(0, std::memory_order_relaxed);   // enter is followed by a modifiers event
    }
    std::atomic<uint64_t> words_[kKeys / 64] = {};
    std::atomic<int> mods_{0};
    std::atomic<uint32_t> group_{0};
    std::atomic<bool> focused_{false};
    std::atomic<const void*> keyboards_[4] = {};   // one for each seat
};

// Which key events Phoenix doesn't get: a press that a plugin wants, and then that key's repeats and its
// release, or Phoenix would see a key come up that never went down. The other way round, the release of a
// key that Phoenix saw go down is always Phoenix's. On the thread that hands Phoenix its
// events only.
class KeyGrab {
public:
    enum Do { kPass, kDrop, kFire, kFireAgain };   // Phoenix's; nobody's; the plugin's; the same, held down
    // state: 0 released, 1 pressed, 2 repeated (a newer compositor); a press of a key already taken is
    // X11's own repeat. wanted: a plugin wants this key with the modifiers held now.
    Do key(uint32_t code, uint32_t state, bool wanted) {
        const bool known = code < kKeys, was = known && taken_[code];
        if (state == 0) {
            if (known) taken_[code] = passed_[code] = false;
            return was ? kDrop : kPass;
        }
        if (wanted && known) {
            if (passed_[code]) return kFireAgain;   // held since before the modifier: a repeat, Phoenix has its press
            taken_[code] = true;
            return was ? kFireAgain : kFire;
        }
        if (was && state == 2) return kDrop;   // its press never reached Phoenix
        if (was) taken_[code] = false;         // the modifier came up first: from here on it is Phoenix's
        if (known) passed_[code] = true;
        return kPass;
    }
    bool took(uint32_t code) const { return code < kKeys && taken_[code]; }
    void clear() { for (uint32_t i = 0; i < kKeys; i++) taken_[i] = passed_[i] = false; }

private:
    static constexpr uint32_t kKeys = 768;
    bool taken_[kKeys] = {}, passed_[kKeys] = {};   // down now, its press not given to Phoenix, or given
};

// The evdev codes of a Win32 virtual key by its place on the keyboard (left and right for a modifier; a
// US keyboard's letters), 0: none known.
struct EvdevKeys { uint32_t a = 0, b = 0; };
constexpr EvdevKeys evdev_of_vk(int vk) {
    switch (vk) {
        case 0x08: return {14, 0};     // VK_BACK: KEY_BACKSPACE
        case 0x09: return {15, 0};     // VK_TAB
        case 0x0D: return {28, 96};    // VK_RETURN: KEY_ENTER, KEY_KPENTER
        case 0x10: return {42, 54};    // VK_SHIFT: KEY_LEFTSHIFT, KEY_RIGHTSHIFT
        case 0x11: return {29, 97};    // VK_CONTROL: KEY_LEFTCTRL, KEY_RIGHTCTRL
        case 0x12: return {56, 100};   // VK_MENU: KEY_LEFTALT, KEY_RIGHTALT
        case 0x1B: return {1, 0};      // VK_ESCAPE
        case 0x20: return {57, 0};     // VK_SPACE
        case 0x21: return {104, 0};    // VK_PRIOR: KEY_PAGEUP
        case 0x22: return {109, 0};    // VK_NEXT: KEY_PAGEDOWN
        case 0x23: return {107, 0};    // VK_END
        case 0x24: return {102, 0};    // VK_HOME
        case 0x25: return {105, 0};    // VK_LEFT
        case 0x26: return {103, 0};    // VK_UP
        case 0x27: return {106, 0};    // VK_RIGHT
        case 0x28: return {108, 0};    // VK_DOWN
        case 0x2D: return {110, 0};    // VK_INSERT
        case 0x2E: return {111, 0};    // VK_DELETE
        case 0x30: return {11, 0};     // '0'
        case 0x5B: return {125, 0};    // VK_LWIN: KEY_LEFTMETA
        case 0x5C: return {126, 0};    // VK_RWIN: KEY_RIGHTMETA
    }
    if (vk >= 0x31 && vk <= 0x39) return {(uint32_t)(vk - 0x31 + 2), 0};     // '1'..'9'
    if (vk >= 0x70 && vk <= 0x79) return {(uint32_t)(vk - 0x70 + 59), 0};    // F1..F10
    if (vk == 0x7A || vk == 0x7B) return {(uint32_t)(vk - 0x7A + 87), 0};    // F11, F12
    if (vk >= 0x7C && vk <= 0x87) return {(uint32_t)(vk - 0x7C + 183), 0};   // F13..F24
    if (vk >= 'A' && vk <= 'Z') {
        constexpr uint8_t kLetters[26] = {30, 48, 46, 32, 18, 33, 34, 35, 23, 36, 37, 38, 50,
                                          49, 24, 25, 16, 19, 31, 20, 22, 47, 17, 45, 21, 44};
        return {kLetters[vk - 'A'], 0};
    }
    return {};
}
// The other way round: 0 for no such key, and for a modifier.
constexpr int vk_of_place(uint32_t code) {
    for (int vk = 1; vk < 256 && code; vk++) {
        if ((vk >= 0x10 && vk <= 0x12) || vk == 0x5B || vk == 0x5C) continue;
        const EvdevKeys k = evdev_of_vk(vk);
        if (k.a == code || k.b == code) return vk;
    }
    return 0;
}

// The virtual key at that place on the user's own layout, as Win32 names it: a letter is where the
// layout has it (an X keysym without Shift says which), a digit is the number row's key whatever it
// types, the rest is what the layout calls it. sym 0 (not known): the place's own.
constexpr int vk_named(int place, uint32_t sym) {
    if (!sym || (place >= '0' && place <= '9')) return place;
    if ((sym >= 'a' && sym <= 'z') || (sym >= 'A' && sym <= 'Z')) return (int)(sym & ~0x20u);
    if (sym >= 0xFFBE && sym <= 0xFFD5) return (int)(sym - 0xFFBE + 0x70);   // XK_F1..XK_F24
    switch (sym) {
        case 0x0020: return 0x20;                // XK_space
        case 0xFF08: return 0x08;                // XK_BackSpace
        case 0xFF09: return 0x09;                // XK_Tab
        case 0xFF0D: case 0xFF8D: return 0x0D;   // XK_Return, XK_KP_Enter
        case 0xFF1B: return 0x1B;                // XK_Escape
        case 0xFF50: return 0x24;                // XK_Home
        case 0xFF51: return 0x25;                // XK_Left
        case 0xFF52: return 0x26;                // XK_Up
        case 0xFF53: return 0x27;                // XK_Right
        case 0xFF54: return 0x28;                // XK_Down
        case 0xFF55: return 0x21;                // XK_Prior
        case 0xFF56: return 0x22;                // XK_Next
        case 0xFF57: return 0x23;                // XK_End
        case 0xFF63: return 0x2D;                // XK_Insert
        case 0xFFFF: return 0x2E;                // XK_Delete
    }
    // A letter key with a letter of another script (Cyrillic, Greek): Win32's layouts keep the Latin one.
    return sym > 0x7F && place >= 'A' && place <= 'Z' ? place : 0;
}

// The virtual key of each evdev code X11 can name (up to 247), per layout of the user's keyboard.
struct KeyTable {
    static constexpr uint32_t kCodes = 248, kGroups = 4;
    uint8_t vk[kGroups][kCodes] = {};
    // sym(code, group): the key's X keysym without Shift, 0 when not known.
    template <class Sym> void fill(uint32_t groups, Sym&& sym) {
        for (uint32_t c = 0; c < kCodes; c++) {
            const int place = vk_of_place(c);
            for (uint32_t g = 0; g < kGroups; g++) vk[g][c] = (uint8_t)vk_named(place, sym(c, groups ? g % groups : 0));
        }
    }
    int of(uint32_t code, uint32_t group) const { return code < kCodes ? vk[group % kGroups][code] : 0; }
};
