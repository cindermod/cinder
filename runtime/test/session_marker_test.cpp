#include "core/session_marker.h"
#include "core/row_decoration.h"
#include <cassert>
#include <string_view>

int main() {
    using namespace session_marker;
    for (auto kind : {Icon, Image}) {
        const auto& text = tag(kind);
        auto p = reinterpret_cast<const uint8_t*>(text.data());
        assert(matches(p, text.size(), 0, kind));
        for (size_t n = 0; n < text.size(); ++n) assert(!matches(p, n, 0, kind));
        for (auto other : {Icon, Image})
            if (other != kind) assert(!matches(p, text.size(), 0, other));

        // A preceding slot and following tooltip must never touch a tag selector.
        std::string_view bytes = text;
        assert(bytes.starts_with(separator));
        bytes.remove_prefix(sizeof(separator) - 1);
        for (int i = 0; i < 12; ++i) {
            assert(bytes.size() >= digit_bytes && bytes.starts_with("\xf3\xa0"));
            assert((unsigned char)bytes[2] >= 0x84 && (unsigned char)bytes[2] <= 0x87);
            assert(((unsigned char)bytes[3] & 0xc0) == 0x80);
            if ((unsigned char)bytes[2] == 0x87) assert((unsigned char)bytes[3] <= 0xaf);
            bytes.remove_prefix(4);
            assert(bytes.starts_with(separator));
            bytes.remove_prefix(sizeof(separator) - 1);
        }
        assert(bytes.empty());
    }

    const std::string space = "\xe2\x80\x83", gap = "\xe2\x80\x89";
    const std::string slot = "\xf3\xa0\x84\x80", tip = "\xf3\xa0\x87\xaf";
    const auto bare = space + slot + tag(Icon) + gap;
    const auto desktop = space + slot + tag(Icon) + tip + gap;
    const auto limit = [](std::string s) { limit_row_decoration(s); return s; };
    for (const auto& icon : {bare, desktop}) {
        // A missing trailing thin space shifts the tooltip area even with just two icons.
        const auto pair = icon + icon, three = pair + icon;
        assert(limit(pair) == pair);
        assert(limit(three) == three);
        assert(limit(three + "  \xc2\xb7  " + bare) == three + "  \xc2\xb7  " + bare);
        std::string many;
        for (int i = 0; i < 20; ++i) many += icon;
        const auto kept = limit(many);
        assert(kept.size() == (icon == desktop ? 7 : 8) * icon.size());
        assert(kept.size() % icon.size() == 0 && many.starts_with(kept));
        const auto full = std::string(200, 'x');
        assert(limit(full + icon) == full + icon);
        assert(limit(full + icon + "x") == full + icon);
        assert(limit(full + icon + icon + icon) == full + icon + icon + icon);
        const auto label = std::string(199, 'x');
        assert(limit(label + icon + "ab") == label + icon + "a");
        assert(limit(label + icon + "\xc2\xb7") == label + icon);
    }
    assert(limit(std::string(225, 'x')) == std::string(200, 'x'));
    const auto plain = space + slot + std::string(tag(Icon).size(), 'x') + gap;
    assert(limit(plain + std::string(200, 'x')).size() == 200);
}
