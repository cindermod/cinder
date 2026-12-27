#pragma once
// Phoenix's key events as Win32 virtual keys, and which of them plugins take
// (platform/linux/input.cpp). Apart from the hook, so test/linux_input_test.cpp can run it.
//
// gpui names keys: "up", "f1", "enter", and the character for the others ("k", "1", "/").
// Modifiers are {control, alt, shift, platform, function}, one byte each. For a single character
// without upper and lower case (a digit, a sign) gpui leaves Shift out, and Shift + 1 is "!".
#include <atomic>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <mutex>

constexpr size_t kInputEventSize = 0x48;   // sizeof(gpui::PlatformInput), checked by cinder-scan

// Where a key press keeps what (the symbol map's input_key_* fields).
struct KeyLayout { uint32_t tag = 0; size_t key = 0, mods = 0, held = 0; };

struct KeyEvent {
    const char* key;   // UTF-8, not terminated, borrowed from the event
    size_t len;
    int mods;          // as in __native.keyWant: 1 ctrl, 2 shift, 4 alt, 8 meta (the Super key)
    bool held;         // a repeat
};

// Reads a key press; false if it isn't laid out as expected. The key's text may be read only then.
inline bool read_key_event(const uint8_t* ev, const KeyLayout& at, KeyEvent* out) {
    struct RustString { uint64_t cap; const char* ptr; uint64_t len; } s[2];
    memcpy(s, ev + at.key, sizeof s);   // the key, then the text it types (cap -1: none)
    const auto fits = [](const RustString& x) { return x.ptr && x.len <= x.cap && x.cap < 4096; };
    if (!(fits(s[0]) || (s[0].cap == 0 && s[0].len == 0)) || s[0].len > 64) return false;
    if (s[1].cap != ~0ull && !fits(s[1]) && !(s[1].cap == 0 && s[1].len == 0)) return false;
    const uint8_t* m = ev + at.mods;
    for (int i = 0; i < 5; i++) if (m[i] > 1) return false;
    if (ev[at.held] > 1) return false;
    *out = {s[0].ptr, (size_t)s[0].len, m[0] | m[2] << 1 | m[1] << 2 | m[3] << 3, ev[at.held] == 1};
    return true;
}

// The virtual key of one of gpui's names, 0 for a key plugins can't name (js/cinder.js keyVk).
inline int vk_of_key(const char* key, size_t len) {
    if (len == 1) {
        const char c = *key;
        if (c >= 'a' && c <= 'z') return c - 'a' + 'A';
        if ((c >= '0' && c <= '9') || (c >= 'A' && c <= 'Z')) return c;
        return c == ' ' ? 0x20 : 0;
    }
    if (len >= 2 && len <= 3 && key[0] == 'f' && key[1] >= '1' && key[1] <= '9' && (len == 2 || (key[2] >= '0' && key[2] <= '9'))) {
        const int n = len == 2 ? key[1] - '0' : (key[1] - '0') * 10 + key[2] - '0';
        return n <= 24 ? 0x6F + n : 0;
    }
    static constexpr struct { const char* name; uint8_t vk; } kNamed[] = {
        {"backspace", 0x08}, {"tab", 0x09}, {"enter", 0x0D}, {"escape", 0x1B}, {"space", 0x20}, {"pageup", 0x21}, {"pagedown", 0x22},
        {"end", 0x23}, {"home", 0x24}, {"left", 0x25}, {"up", 0x26}, {"right", 0x27}, {"down", 0x28}, {"insert", 0x2D}, {"delete", 0x2E},
    };
    for (const auto& k : kNamed) if (strlen(k.name) == len && memcmp(k.name, key, len) == 0) return k.vk;
    return 0;
}

// One character that is not a letter a-z: a digit or a sign, for which the event says neither the
// key of the number row nor Shift.
inline bool is_sign(const char* key, size_t len) {
    if (len == 1) return !((*key >= 'a' && *key <= 'z') || (*key >= 'A' && *key <= 'Z') || *key == ' ');
    return len >= 2 && len <= 4 && (uint8_t)key[0] >= 0xC0;   // one UTF-8 character
}

// The key of the number row that types the character `cp`, and whether that takes Shift; 0: none does. symbols: X11's
// table of the keyboard, `per_key` keysyms for each keycode from 8 on; group: the layout in use, of which the table
// has the first two. unicode(keysym): the character it types.
template <class Unicode>
int number_row_key(const uint32_t* symbols, uint32_t per_key, uint32_t group, uint32_t cp, Unicode unicode, bool* shift) {
    if (!cp || group > 1) return 0;
    for (int i = 0; i < 10; i++) {
        const uint32_t* s = symbols + (2 + i) * per_key;   // KEY_1, .., KEY_9, KEY_0
        if (group && per_key > 3 && (s[2] || s[3])) s += 2;   // (a key without a second layout is the same in both)
        for (uint32_t level = 0; level < 2 && level < per_key; level++)
            if (s[level] && unicode(s[level]) == cp) { *shift = level == 1; return i == 9 ? '0' : '1' + i; }
    }
    return 0;
}

// The one character of an is_sign() name, 0 if it isn't UTF-8.
inline uint32_t sign_codepoint(const char* key, size_t len) {
    if (len == 1) return (uint8_t)*key < 0x80 ? *key : 0;
    uint32_t cp = (uint8_t)key[0] & (0x7F >> len);
    for (size_t i = 1; i < len; i++) {
        if (((uint8_t)key[i] & 0xC0) != 0x80) return 0;
        cp = cp << 6 | ((uint8_t)key[i] & 0x3F);
    }
    return cp;
}

// The keys text is made of. When they went down would say in what order they were typed.
inline bool is_text_key(int vk) { return (vk >= 'A' && vk <= 'Z') || (vk >= '0' && vk <= '9') || vk == 0x20; }

class InputKeys {
public:
    // Counts a combo (vk, mods) in or out: how many plugins want it. Any thread.
    void want(int vk, int mods, bool on) {
        if (vk < 0 || vk > 255 || mods < 0 || mods > 15) return;
        std::lock_guard<std::mutex> lk(mu_);
        int n = wants_[vk | mods << 8].load(std::memory_order_relaxed);
        if (!on && !n) return;
        const int by = on ? 1 : -1;
        wants_[vk | mods << 8].store(n + by, std::memory_order_relaxed);
        if (mods & 8) meta_.fetch_add(by, std::memory_order_relaxed);
        if (vk >= '0' && vk <= '9') digits_[mods & ~2].fetch_add(by, std::memory_order_relaxed);
    }

    // A key press (UI thread): notes when it was, and whether a plugin wants the combo, with its vk
    // and mods. Two questions, asked only for a sign or a digit while a plugin wants a digit with these modifiers.
    // `typed(cp, &shift)`: the key of the number row that types this sign, 0 if none does or that isn't known.
    // `down(vk)`: whether that key is held, for a digit (the number pad types those too) and a sign not known. It is
    // the second choice: after a quick tap or a slow frame the key is up again, or another one down, when its event
    // comes here. On X11 the server is asked, and on Wayland Phoenix reads all waiting events before it handles one.
    template <class Down, class Typed>
    bool press(const KeyEvent& k, uint64_t now, Down down, Typed typed, int* vk, int* mods) {
        // While no combo with the Super key is wanted it is left out of the match, as on Windows: a
        // desktop shortcut can leave it read as held.
        int m = meta_.load(std::memory_order_relaxed) ? k.mods : k.mods & 7;
        int v = vk_of_key(k.key, k.len);
        if (is_sign(k.key, k.len) && digits_[m & ~2].load(std::memory_order_relaxed)) {
            bool shift = false;
            int digit = v ? 0 : typed(sign_codepoint(k.key, k.len), &shift);
            for (int d = '0'; d <= '9' && !digit; d++)
                if ((wanted(d, m & ~2) || wanted(d, m | 2)) && down(d)) { digit = d; shift = down(0x10); }
            if (digit) {
                v = digit;
                m = shift ? m | 2 : m & ~2;
            }
        }
        if (!v) return false;
        if (!is_text_key(v) || asked_[v].load(std::memory_order_relaxed)) at_[v].store(now, std::memory_order_relaxed);
        *vk = v;
        *mods = m;
        return wanted(v, m);
    }

    // Whether the key was pressed within the last `ms`. A text key counts from the first time it is
    // asked about: until then nothing is kept of it.
    bool within(int vk, unsigned ms, uint64_t now) {
        if (vk < 0 || vk > 255) return false;
        if (is_text_key(vk)) asked_[vk].store(true, std::memory_order_relaxed);
        const uint64_t at = at_[vk].load(std::memory_order_relaxed);
        return at && now - at <= ms;
    }

private:
    bool wanted(int vk, int mods) const { return wants_[vk | mods << 8].load(std::memory_order_relaxed) > 0; }
    std::mutex mu_;
    std::atomic<int> wants_[256 * 16] = {};
    std::atomic<int> meta_{0};             // combos wanted with the Super key
    std::atomic<int> digits_[16] = {};     // digit combos wanted, by their modifiers without Shift
    std::atomic<uint64_t> at_[256] = {};   // when a key last went down; nothing else is kept
    std::atomic<bool> asked_[256] = {};    // text keys a plugin asked about
};

// The key plugins took last, to tell its repeats from new presses. X11 sends a held key as releases
// and presses, and the event's own held byte is only sometimes set then. UI thread.
class TakenKey {
public:
    // A press that is taken; `held`: what the event says. Whether it is a repeat.
    bool press(int vk, bool held, uint64_t now) {
        const bool repeat = held || (vk == vk_ && now - at_ < kWithin && (!up_ || now - up_ < kPair));
        vk_ = vk;
        at_ = now;
        up_ = 0;
        return repeat;
    }
    // Any key's release. A repeat's comes while the key is still down, right before its press.
    // `down(vk)` can't say it of a letter (held_keys.h).
    template <class Down>
    void release(uint64_t now, Down down) { if (vk_ && !up_ && !down(vk_)) up_ = now; }

private:
    // More than a desktop waits before a key repeats. For a release that never came: the window lost
    // the keyboard first.
    static constexpr uint64_t kWithin = 1500;   // ms
    static constexpr uint64_t kPair = 20;       // ms; no finger is that quick
    int vk_ = 0;
    uint64_t at_ = 0, up_ = 0;
};
