#pragma once
#include <cstdint>
#include <cstring>
#include <random>
#include <string>

// Decoration hints travel through plain UTF-8. Require a tag minted by this process, so
// ordinary Unicode in messages, display names and statuses cannot request a decoration.
// Variation selectors have no advance. Keep the four independent tags local to the client.
namespace session_marker {
enum Kind { Icon, Image, Deleted, Edited };
inline std::string make() {
    std::random_device random;
    std::uniform_int_distribution<unsigned> digit(0, 239);
    std::string tag;
    for (int i = 0; i < 12; ++i) {
        unsigned n = digit(random);
        tag += "\xf3\xa0";
        tag += char(0x84 + n / 64);
        tag += char(0x80 + n % 64);
    }
    return tag;
}
inline const std::string& tag(Kind kind) {
    static const std::string tags[] = {make(), make(), make(), make()};
    return tags[kind];
}
inline bool matches(const uint8_t* t, size_t n, size_t pos, Kind kind) {
    const auto& expected = tag(kind);
    return pos <= n && n - pos >= expected.size() && !memcmp(t + pos, expected.data(), expected.size());
}
}
