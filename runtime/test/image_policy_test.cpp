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
    // A cached avatar can recover after a 503 without eviction or a new key.
    using namespace std::chrono_literals;
    const auto now = FetchState::Clock::time_point{};
    FetchState fetch;
    assert(fetch.begin(false, now));
    assert(!fetch.begin(false, now + 1s));  // still in flight
    fetch.finish(false, 503, now + 2s);
    assert(!fetch.loading);
    assert(!fetch.begin(false, now + 31s));
    assert(fetch.begin(false, now + 32s));  // hits did not extend the cooldown
    assert(!fetch.begin(false, now + 32s));
    fetch.finish(true, 200, now + 33s);
    assert(!fetch.begin(true, now + 1h));

    fetch = {};  // the slot was reused
    assert(fetch.begin(false, now));
    fetch.finish(false, 404, now);
    assert(!fetch.begin(false, now + 30s));
    assert(fetch.begin(false, now + 5min));
    fetch.finish(false, 0, now + 5min);
    assert(fetch.begin(false, now + 5min + 30s));

    struct Slot { int used; bool available; };
    Slot slots[] = {{1, false}, {4, true}, {2, true}};
    auto ready = [](const Slot& s) { return s.available; };
    assert(oldest(slots, ready) == 2);
    slots[2].used = 5;
    assert(oldest(slots, ready) == 1);
    slots[1].available = slots[2].available = false;
    assert(oldest(slots, ready) == -1);
}
