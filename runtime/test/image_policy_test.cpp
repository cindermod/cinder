#include "core/image_policy.h"
#include <cassert>

int main() {
    using namespace image_policy;
    assert(allowed("https://cdn.discordapp.com/avatars/1.png?size=64"));
    assert(allowed("https://media.discordapp.net/a.webp"));
    for (auto s : {"http://cdn.discordapp.com/a", "https://cdn.discordapp.com.example.org/a",
                   "https://cdn.discordapp.com@other.invalid/a", "https://media.discordapp.net:80/a",
                   "https://cdn.discordapp.com/a\\b", "https://cdn.discordapp.com/a\n"}) assert(!allowed(s));
    for (uint32_t id : {1u, 239u, 240u, limit-1}) {
        auto s = encode(id);
        auto p = reinterpret_cast<const uint8_t*>(s.data());
        assert(decode(p, s.size()) == id);
        assert(decode(p, s.size()-1) == 0);
        assert(s.size() == encoded_bytes);
        for (size_t i = 4; i < s.size(); i += session_marker::digit_bytes) {
            assert(s.compare(i, 3, session_marker::separator) == 0);
            char saved = s[i];
            s[i] = 0;
            assert(decode(p, s.size()) == 0);
            s[i] = saved;
        }
        s[2] = 0;
        assert(decode(p, s.size()) == 0);
    }
    struct Slot { int used; bool available; };
    Slot slots[] = {{1, false}, {4, true}, {2, true}};
    auto ready = [](const Slot& s) { return s.available; };
    assert(oldest(slots, ready) == 2);
    slots[2].used = 5;
    assert(oldest(slots, ready) == 1);
    slots[1].available = slots[2].available = false;
    assert(oldest(slots, ready) == -1);
}
