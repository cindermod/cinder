// ui/user_look_layout.h: what Cinder writes into Discord's Avatar and DisplayName, on bytes made up here. Nothing but
// the known fields may change, on every known size, and an unknown size has no layout. Run by test/user_look_layout_test.sh.
#include <cstdio>
#include <string>
#include "ui/user_look_layout.h"

using namespace look;
static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

// The bytes that write() writes, as "at+length" parts. It runs over two different fills: what it writes has addresses in it,
// and a byte of those can be the same as one fill, but not as both.
template <class Write>
static std::string changed(Write&& write) {
    uint8_t p[kMost], q[kMost];
    memset(p, 0xcc, sizeof p);
    memset(q, 0x33, sizeof q);
    write(p);
    write(q);
    const auto same = [&](size_t i) { return p[i] == 0xcc && q[i] == 0x33; };
    std::string out;
    for (size_t i = 0; i < kMost; i++) {
        if (same(i)) continue;
        size_t from = i;
        while (i < kMost && !same(i)) i++;
        char part[32];
        snprintf(part, sizeof part, "%s%zx+%zx", out.empty() ? "" : " ", from, i - from);
        out += part;
    }
    return out;
}
static bool cdn(const std::string& s) { return cdn_picture(s.data(), s.size()); }

int main() {
    CHECK(layout(kAvatars, 0x180) && layout(kAvatars, 0x1c0) && layout(kNames, 0x110) && layout(kNames, 0x118) && layout(kAvatars, 0x1c8) && layout(kNames, 0x10118));
    CHECK(layout(kNames, 0x118)->font == 0x111 && layout(kNames, 0x10118)->font == 0x113);   // two layouts of one size
    for (int64_t size : {(int64_t)0, (int64_t)-1, (int64_t)0x178, (int64_t)0x188, (int64_t)0x120, INT64_MIN}) CHECK(!layout(kAvatars, size) && !layout(kNames, size));

    CHECK(avatar_scale(16) == 0 && avatar_scale(40) == 4 && avatar_scale(56) == 7 && avatar_scale(152) == 12);
    CHECK(avatar_scale(0) == -1 && avatar_scale(41) == -1 && avatar_scale(40.5) == -1 && avatar_scale(-16) == -1 && avatar_scale(1e300) == -1);

    CHECK(cdn("https://cdn.discordapp.com/avatars/1/a_2.webp?size=80&animated=true"));
    for (const char* s : {"", "https://cdn.discordapp.com/", "http://cdn.discordapp.com/a", "https://cdn.discordapp.com.example/a", "https://example.com/a",
                          "https://cdn.discordapp.com@example.com/a", "https://cdn.discordapp.com/a b", "https://cdn.discordapp.com/a\nb", "https://cdn.discordapp.com/\xc3\xa4"}) CHECK(!cdn(s));
    CHECK(!cdn("https://cdn.discordapp.com/" + std::string(600, 'a')));

    CHECK(element_id("clabc-0", true) == "clabc-0m" && element_id("clabc-0", false) == "clabc-0s");   // still and moving never share one
    CHECK(element_id("", true).empty() && element_id(std::string(22, 'a'), true).size() == 23 && element_id(std::string(23, 'a'), true).empty());

    CHECK(name_effect(0, 1) == 0 && name_effect(1, 5) == 0 && name_effect(2, 2) == 1 && name_effect(8, 1) == 7);
    CHECK(name_effect(9, 1) == 0 && name_effect(9, 2) == 1 && name_effect(-1, 2) == 1 && name_effect(INT64_MAX, 0) == 0);
    CHECK(name_font(3) == 1 && name_font(4) == 2 && name_font(5) == 0 && name_font(17) == 12);
    unsigned fonts = 0;   // every font that Discord has can be reached
    for (int id = -5; id < 60; id++) fonts |= 1u << name_font(id);
    CHECK(fonts == 0x1fff);
    CHECK(name_font(18) == 0 && name_font(2) == 0 && name_font(-1) == 0 && name_font(INT64_MAX) == 0 && name_font(INT64_MIN) == 0);

    const Id id = make_id("clabc-0m");
    CHECK(id.kind == 2 && id.name[0] == 8 && !memcmp(id.name + 1, "clabc-0m", 9) && !id.rest);
    CHECK(make_id(std::string(23, 'a')).name[0] == 23 && make_id(std::string(40, 'a')).name[0] == 23 && !make_id(std::string(40, 'a')).rest);   // never past the inline string

    int64_t arc[3] = {1, 1, 1};
    int vtable = 0;
    Source face{4, &arc[0], &vtable, 0}, deco{4, &arc[1], &vtable, 0}, moving{4, &arc[2], &vtable, 0};
    for (const AvatarLayout& l : kAvatars) {
        uint8_t a[kMost];
        memset(a, 0xcc, sizeof a);
        fill_avatar(a, l, id, 7, face, &deco, &moving);
        CHECK(!memcmp(a, &face, 0x20) && !memcmp(a + 0x20, &deco, 0x20) && !memcmp(a + 0x40, &moving, 0x20) && a[0x60] == 1 && a[l.scale] == 7 && !memcmp(a + l.id, &id, sizeof id));
        CHECK(changed([&](uint8_t* to) { fill_avatar(to, l, id, 7, face, &deco, &moving); }) == (l.size == 0x180 ? "0+61 70+28 17b+1" : l.size == 0x1c0 ? "0+61 98+28 1bb+1" : "0+61 a0+28 1c3+1") && l.scale < l.size && l.size <= kMost);
        // A moving decoration without a still one is none
        CHECK(changed([&](uint8_t* to) { fill_avatar(to, l, id, 0, face, nullptr, &moving); }) == (l.size == 0x180 ? "0+20 70+28 17b+1" : l.size == 0x1c0 ? "0+20 98+28 1bb+1" : "0+20 a0+28 1c3+1"));
    }
    CHECK(arc[0] == 1 && arc[1] == 1 && arc[2] == 1);   // the references are the caller's work

    for (const NameLayout& l : kNames) {
        uint32_t colors[2] = {0xff0000, 0x00ff00};
        uint8_t d[kMost];
        memset(d, 0xcc, sizeof d);
        fill_name(d, l, colors, 2, 1, 6, true, 18, 23, 700);
        uint64_t vec[3];
        memcpy(vec, d + 0x10, sizeof vec);
        CHECK(vec[0] == 2 && vec[1] == (uint64_t)(uintptr_t)colors && vec[2] == 2);
        float size, line;
        memcpy(&line, d + 0x74, 4); memcpy(&size, d + 0x7c, 4);
        CHECK(size == 18 && line == 23 && d[0x70] == 1 && d[0x78] == 1);
        CHECK(d[l.weight] == 1 && d[l.weight + 2] == (700 & 255) && d[l.weight + 3] == 700 >> 8);
        CHECK(d[l.loops] == 1 && d[l.animate] == 2 && d[l.effect] == 1 && d[l.font] == 6);
        CHECK(changed([&](uint8_t* to) { fill_name(to, l, colors, 2, 1, 6, true, 18, 23, 700); }) == (l.size == 0x110 ? "10+18 70+10 f4+4 100+1 107+3" : l.size == 0x118 ? "10+18 70+10 fc+4 108+1 10f+3" : "10+18 70+10 fc+4 108+1 110+1 112+2")
              && l.font < (l.size & 0xffff) && (l.size & 0xffff) <= kMost);
        memset(d, 0xcc, sizeof d);
        fill_name(d, l, nullptr, 0, 0, 0, false, 16, 20, 0);   // no colours, no weight: the constructor's own stay
        CHECK(changed([&](uint8_t* to) { fill_name(to, l, nullptr, 0, 0, 0, false, 16, 20, 0); }) == (l.size == 0x110 ? "70+10 100+1 107+3" : l.size == 0x118 ? "70+10 108+1 10f+3" : "70+10 108+1 110+1 112+2") && d[l.animate] == 1);
    }
    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed != 0;
}
