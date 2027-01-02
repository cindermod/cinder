// core/volume_limit.h: no volume over 200 leaves in a settings request, without any JavaScript. Made-up settings only.
//   sh test/volume_limit_test.sh   (from runtime/)
#include "core/volume_limit.h"
#include <cstdio>
#include <initializer_list>

static int g_bad = 0;
static void check(const char* name, bool ok) { if (!ok) { g_bad++; std::printf("FAIL %s\n", name); } }

static std::string varint(uint64_t n) { std::string s; do { uint8_t x = n & 0x7f; n >>= 7; s += (char)(n ? x | 0x80 : x); } while (n); return s; }
static std::string key(uint64_t f, int type) { return varint(f << 3 | type); }
static std::string len(uint64_t f, const std::string& b) { return key(f, 2) + varint(b.size()) + b; }
template <class T> static std::string raw(uint64_t f, int type, T v) { return key(f, type) + std::string((const char*)&v, sizeof v); }
static std::string volume(float v) { return raw(2, 5, v); }
static std::string setting(float v) { return key(1, 0) + varint(0) + volume(v) + raw<uint64_t>(3, 1, 1734700099999ull); }
static std::string entry(int map, uint64_t id, const std::string& s) { return len(map, raw(1, 1, id) + len(2, s)); }
// Other settings around it, as Discord sends them, and a field nobody knows.
static std::string around(const std::string& audio) { return len(1, key(1, 0) + varint(5)) + len(3, varint(300) + varint(70000)) + audio + key(999, 0) + varint(12345); }
static std::string body(const std::string& proto) { return "{\"settings\":\"" + volume_limit::encode(proto) + "\",\"required_data_version\":7}"; }

int main() {
    using namespace volume_limit;
    const uint64_t A = 111111111111111111ull, B = 222222222222222222ull;
    const std::string before = around(len(16, entry(1, A, setting(645.654f)) + entry(1, B, setting(57)) + entry(2, A, setting(200.5f))));
    const std::string after = around(len(16, entry(1, A, setting(200)) + entry(1, B, setting(57)) + entry(2, A, setting(200))));
    Answer a = outgoing(body(before));
    check("voice and stream over 200 go out as 200, every other byte stays", a.body == body(after) && a.changed == 2 && !a.unread);

    a = outgoing(body(after));
    check("exactly 200 and below: as it came", a.body.empty() && !a.changed && !a.unread);
    check("other settings only", outgoing(body(around(""))).body.empty() && !outgoing(body(around(""))).unread);
    check("no settings in it", !outgoing("{\"x\":1}").unread);

    const std::string twice = around(len(16, entry(1, A, volume(300) + volume(100))) + len(16, entry(1, A, setting(400))));
    a = outgoing(body(twice));
    check("every volume in it, also one that doesn't count", a.changed == 2 && outgoing(a.body).changed == 0);

    for (size_t n = 0; n < 5; n++) check("base64 and back", [&] { std::string s(n, '\xfe'), d; return decode(encode(s), &d) && d == s; }());

    // What can't be read goes out as it came, and is told.
    const std::string good = around(len(16, entry(1, A, setting(300))));
    auto unread = [&](const char* name, const std::string& b) { Answer r = outgoing(b); check(name, r.unread && r.body.empty() && !r.changed); };
    unread("not JSON", "{");
    unread("not text", "{\"settings\":5}");
    unread("not base64", "{\"settings\":\"a-_b\"}");
    unread("base64 with leftover bits", "{\"settings\":\"AAF=\"}");
    unread("cut off", body(good.substr(0, good.size() - 1)));
    unread("a length past the end", body(len(16, entry(1, A, setting(300))) + key(5, 2) + varint(99)));
    unread("a length of nearly 2^64", body(len(16, entry(1, A, setting(300))) + key(5, 2) + varint(~0ull)));
    unread("a group", body(len(16, entry(1, A, setting(300))) + key(5, 3)));
    unread("field number 0", body(good + std::string(2, '\0')));
    unread("a volume that is no float", body(len(16, entry(1, A, key(2, 0) + varint(300)))));
    unread("a volume that is no number", body(len(16, entry(1, A, volume(NAN)))));
    unread("an error behind a volume over 200: none of it is used", body(len(16, entry(1, A, setting(300)) + entry(1, B, key(2, 2)))));
    for (size_t n = 0; n < good.size(); n++) { Answer r = outgoing(body(good.substr(0, n))); if (r.changed && outgoing(r.body).changed) check("any cut", false); }

    check("only the settings request", is_settings("PATCH", "/users/@me/settings-proto/1") && is_settings("PATCH", "/api/v9/users/@me/settings-proto/1?x=1") &&
          !is_settings("GET", "/users/@me/settings-proto/1") && !is_settings("PATCH", "/users/@me/settings-proto/2") &&
          !is_settings("PATCH", "/users/@me/settings-proto/11") && !is_settings("PATCH", "/users/@me"));
    const char *method = "PATCH", *path = "/users/@me/settings-proto/1";
    check("JavaScript cut off, or the plugin off: Discord's own body is limited", last(method, path, body(before), "").body == body(after));
    check("a plugin's body is limited too", last(method, path, body(after), body(before)).body == body(after));
    check("already limited by the plugin: nothing more to do", !last(method, path, body(before), body(after)).changed);
    check("other settings aren't touched", last(method, "/users/@me/settings-proto/2", body(before), "").body.empty());
    std::printf(g_bad ? "%d failed\n" : "volume_limit: all passed\n", g_bad);
    return g_bad != 0;
}
