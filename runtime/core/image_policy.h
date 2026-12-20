#pragma once
#include <cstdint>
#include <string>

namespace image_policy {
inline bool allowed(const std::string& url) {
    if (url.size() > 4096 || (url.rfind("https://cdn.discordapp.com/", 0) != 0 &&
                              url.rfind("https://media.discordapp.net/", 0) != 0)) return false;
    for (unsigned char c : url) {
        if (c <= 0x20 || c == 0x7f || c == '\\') return false;
    }
    return true;
}

// Four variation selectors distinguish a cached line from a replacement in the same slot.
// IDs start at one and never wrap. Zero also means an invalid or incomplete marker.
constexpr uint32_t limit = 240u * 240 * 240 * 240;
inline std::string encode(uint32_t id) {
    std::string bytes;
    for (int i = 0; i < 4; ++i) {
        uint32_t digit = id % 240;
        id /= 240;
        bytes += "\xf3\xa0";
        bytes += char(0x84 + digit / 64);
        bytes += char(0x80 + digit % 64);
    }
    return bytes;
}
inline uint32_t decode(const uint8_t* t, size_t n) {
    if (n < 16) return 0;
    uint32_t id = 0;
    for (int i = 12; i >= 0; i -= 4) {
        if (t[i] != 0xf3 || t[i+1] != 0xa0 || t[i+2] < 0x84 || t[i+2] > 0x87 ||
            (t[i+3] & 0xc0) != 0x80) return 0;
        unsigned digit = (t[i+2] - 0x84) * 64 + (t[i+3] - 0x80);
        if (digit >= 240) return 0;
        id = id * 240 + digit;
    }
    return id;
}

template<class Slot, size_t N, class Reusable>
int oldest(const Slot (&slots)[N], Reusable reusable) {
    int index = -1;
    for (size_t i = 0; i < N; ++i) {
        if ((index < 0 || slots[i].used < slots[index].used) && reusable(slots[i]))
            index = static_cast<int>(i);
    }
    return index;
}
}
