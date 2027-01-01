// PinDMs' native side (plugins/pinDms/native.cpp) on Linux, without Phoenix: the keys it changes, and
// when it makes Phoenix put the DM list in order again. The state below has its order and versions where
// the made-up fields say, as Phoenix's has them where the scanner found them.
//   sh test/pindms_native_test.sh   (from runtime/; Linux)
#include "test/plugin_native.h"

using u64 = uint64_t;
struct Key { u64 activity, second; uint8_t flag; uint8_t pad[7]; u64 channel; };
static void* sort_key(uint8_t* out, void*, void* channel) { *(Key*)out = {1000, 5, 0, {}, *(u64*)channel}; return out; }

struct State { u64 before[4]; u64 order[6]; u64 seen; uint8_t made; uint8_t pad[7]; u64 between[3]; u64 version; };
static int g_rebuilt = 0;
static u64 g_a5 = 0, g_seen_then = 0;
static void* on_event(void* out, uint8_t* state, void*, u64, u64 a5) {
    State* s = (State*)state;
    g_a5 = a5, g_seen_then = s->seen;
    if (s->made && s->seen != s->version) g_rebuilt++, s->seen = s->version;
    return out;
}

int main() {
    g_plugin = "PinDMs";
    const std::map<std::string, void*> all = {{"dm_sort_key", (void*)&sort_key}, {"dm_event_handler", (void*)&on_event}};
    g_fields = {{"dm_key_flag", 0x10}, {"dm_key_channel", 0x18}, {"dm_order_at", offsetof(State, order)},
                {"dm_order_seen", offsetof(State, seen) - offsetof(State, order)}, {"dm_state_version", offsetof(State, version)}};
    start(all);
    auto* k = hooked(&sort_key);
    auto* e = hooked(&on_event);
    CHECK(k && e);
    if (!k || !e) return finish();   // off on this platform
    auto pins = [](const char* json) { return cinder_native_helper("PinDMs", "setPins")->fn(nlohmann::json::parse(json)); };
    State s{};
    s.seen = s.version = 41, s.made = 1;
    auto event = [&] { return e(&s, (uint8_t*)&s, nullptr, 1, 9); };
    event();
    g_rebuilt = 0;
    CHECK(event() == &s && g_rebuilt == 0 && g_a5 == 9);           // nothing changed: nothing done

    pins(R"([{"ids":["100000000000000002","100000000000000001"],"custom":true}])");
    CHECK(event() == &s && g_rebuilt == 1 && g_seen_then == ~0ull && s.seen == 41);   // one rebuild at the next event
    event();
    CHECK(g_rebuilt == 1);
    pins(R"([{"ids":["100000000000000002","100000000000000001"],"custom":true}])");
    event();
    CHECK(g_rebuilt == 1);                                         // the same pins: none
    s.between[0] = 7;
    CHECK(s.before[3] == 0 && s.order[5] == 0 && s.between[0] == 7 && s.version == 41);   // only that word is written

    // The keys: the pins first, in their order; a channel that isn't pinned keeps its own.
    u64 first = 100000000000000002, second = 100000000000000001, other = 100000000000000003;
    Key a, b, c;
    k((uint8_t*)&a, &s, &first), k((uint8_t*)&b, &s, &second), k((uint8_t*)&c, &s, &other);
    CHECK(a.activity == ~0ull && b.activity == ~0ull - 1 && c.activity == 1000 && a.flag == 0 && a.channel == first);

    // No order yet: the first one is Phoenix's to make. A version ahead of the state's: not the word this knows.
    pins(R"([{"ids":["100000000000000001"],"custom":false}])");
    s.made = 0, s.seen = 3;
    event();
    CHECK(s.seen == 3 && g_seen_then == 3);
    pins(R"([{"ids":["100000000000000002"],"custom":false}])");
    s.made = 1, s.seen = 500;
    event();
    CHECK(g_seen_then == 500);
    k((uint8_t*)&a, &s, &first);
    CHECK(a.activity == ((1ull << 63) | 1000));                    // by the last message, above every other

    // Turned off: the next event puts the list back in order, with Phoenix's keys, whether or not a key
    // was made before it. On again the same way, however soon after the last key made without the pins.
    for (bool on : {false, true, false, true}) {
        s.seen = s.version, g_rebuilt = 0;
        event();
        CHECK(g_rebuilt == 0);
        k((uint8_t*)&a, &s, &first);
        g_enabled = on, g_gen++;
        event();
        CHECK(g_rebuilt == 1);
        k((uint8_t*)&a, &s, &first);
        CHECK(a.activity == (on ? (1ull << 63) | 1000 : 1000));
    }
    g_gen++;                                                       // another setting: nothing to do
    event();
    CHECK(g_rebuilt == 1);

    // One of the five fields or a function missing: off, and it says so.
    for (const char* gone : {"dm_key_flag", "dm_key_channel", "dm_order_at", "dm_order_seen", "dm_state_version"}) {
        auto fields = g_fields;
        g_fields.erase(gone);
        start(all);
        CHECK(g_hooks.empty() && logged("fields not found"));
        g_fields = fields;
    }
    start({{"dm_sort_key", (void*)&sort_key}});
    CHECK(g_hooks.empty() && logged("order not found"));
    return finish();
}
