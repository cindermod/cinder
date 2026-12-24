#pragma once
#include <cstdint>
#include <cstring>
#include <random>
#include <string>

// Decoration hints travel through plain UTF-8. Require a tag minted by this process, so
// ordinary Unicode in messages, display names and statuses cannot request a decoration.
// A run of adjacent variation selectors can turn into missing-glyph boxes in Phoenix.
// Separate them with ZWNJ (also used for message history). This gives each selector
// a base, including an optional tooltip selector immediately after the tag.
namespace session_marker {
enum Kind { Icon, Image };   // a message's own text: core/word_mark.h
inline constexpr char separator[] = "\xe2\x80\x8c";  // U+200C
inline constexpr size_t digit_bytes = 4 + sizeof(separator) - 1;
// The most bytes a row's decorators may add to a name. One icon takes about 100 (slot, tag, tooltip, spaces).
inline constexpr size_t decoration_max = 800;
inline void append_digit(std::string& out, unsigned digit) {
    out += "\xf3\xa0";
    out += char(0x84 + digit / 64);
    out += char(0x80 + digit % 64);
    out += separator;
}
inline std::string make() {
    std::random_device random;
    std::uniform_int_distribution<unsigned> digit(0, 239);
    std::string tag = separator;
    for (int i = 0; i < 12; ++i) append_digit(tag, digit(random));
    return tag;
}
inline const std::string& tag(Kind kind) {
    static const std::string tags[] = {make(), make()};
    return tags[kind];
}
inline bool matches(const uint8_t* t, size_t n, size_t pos, Kind kind) {
    const auto& expected = tag(kind);
    return pos <= n && n - pos >= expected.size() && !memcmp(t + pos, expected.data(), expected.size());
}
}
