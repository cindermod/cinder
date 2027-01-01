#pragma once
#include "core/session_marker.h"
#include <string_view>

// An icon made by inline_icon_marker takes 97 bytes, or 101 with a tooltip.
// Count complete icons separately from the 200 bytes of labels on a member or DM
// row. Keep the entire string bounded too, since each visible row is cached.
inline void limit_row_decoration(std::string& text) {
    constexpr size_t labels = 200, total = 800;
    if (text.size() <= labels) return;

    const auto selector = [](std::string_view s) {
        if (s.size() < 4 || !s.starts_with("\xf3\xa0")) return false;
        const auto hi = uint8_t(s[2]), lo = uint8_t(s[3]);
        return hi >= 0x84 && hi <= 0x87 && lo >= 0x80 && lo <= (hi == 0x87 ? 0xaf : 0xbf);
    };
    const auto icon_bytes = [&](std::string_view s) -> size_t {
        if (!s.starts_with("\xe2\x80\x83") || !selector(s.substr(3))) return 0;
        const auto& tag = session_marker::tag(session_marker::Icon);
        if (!s.substr(7).starts_with(tag)) return 0;
        size_t end = 7 + tag.size();
        if (selector(s.substr(end))) end += 4;   // tooltip
        return s.substr(end).starts_with("\xe2\x80\x89") ? end + 3 : 0;
    };

    size_t i = 0, plain = 0;
    while (i < text.size() && i < total) {
        if (size_t icon = icon_bytes(std::string_view(text).substr(i))) {
            if (icon > total - i) break;
            i += icon;
        } else {
            if (plain == labels) break;
            ++i;
            ++plain;
        }
    }
    if (i == text.size()) return;
    while (i && (uint8_t(text[i]) & 0xc0) == 0x80) --i;
    text.resize(i);
}
