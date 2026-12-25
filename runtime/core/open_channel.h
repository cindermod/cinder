// The channel Phoenix's "selected_channel" value names (platform/linux/open_channel.cpp). Its database keeps where you
// are: a channel's id in digits, or, for a page without one (a shop, a server's channel browser), more than digits;
// nothing for none.
#pragma once
#include <cstdint>
#include <cstring>
#include <string_view>

inline bool open_channel_key(const char* key, size_t n) { return n == 16 && memcmp(key, "selected_channel", 16) == 0; }

// 0: no channel is open.
inline uint64_t open_channel_id(std::string_view value) {
    if (value.empty() || value.size() > 20) return 0;
    uint64_t id = 0;
    for (char c : value) {
        if (c < '0' || c > '9') return 0;
        const uint64_t d = (uint64_t)(c - '0');
        if (id > (UINT64_MAX - d) / 10) return 0;
        id = id * 10 + d;
    }
    return id;
}
