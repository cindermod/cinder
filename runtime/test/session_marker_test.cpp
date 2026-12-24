#include "core/session_marker.h"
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
        assert(6 * (3 + 4 + text.size() + digit_bytes + 3) < decoration_max);   // several plugins' icons on one row
    }
}
