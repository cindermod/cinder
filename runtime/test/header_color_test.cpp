// core/header_color.h: which painted name of a role is a header in the member list, by its colour.
// Run from runtime/: test\mention_color_test.cmd, or sh test/mention_color_test.sh
#include "core/header_color.h"
#include <cstdio>
#include <string>

static int g_checks = 0, g_failed = 0;
static void check(bool ok, const char* what) {
    g_checks++;
    if (!ok) { g_failed++; printf("FAIL %s\n", what); }
}

// As Phoenix turns a colour of its table into the one it paints with.
struct Hsl { float c[3]; };
static Hsl hsl(uint32_t rgb) {
    float r = (rgb >> 16 & 255) / 255.0f, g = (rgb >> 8 & 255) / 255.0f, b = (rgb & 255) / 255.0f;
    float mx = std::fmax(r, std::fmax(g, b)), mn = std::fmin(r, std::fmin(g, b)), d = mx - mn, l = (mx + mn) / 2, h = 0, s = 0;
    if (d > 0) {
        s = l > 0.5f ? d / (2 - mx - mn) : d / (mx + mn);
        h = mx == r ? (g - b) / d + (g < b ? 6 : 0) : mx == g ? (b - r) / d + 2 : (r - g) / d + 4;
    }
    return {{h / 6, s, l}};
}
static bool is(uint32_t rgb) { return header_color::is(hsl(rgb).c); }
static bool count(const std::string& s) { return header_color::count(s.data(), s.size()); }
static void reset() { for (auto& k : header_color::g_known) k = 0; header_color::g_seen = false; }
static header_color::Row g_row;
static bool paint(const std::string& s, uint32_t rgb, float x, float y) {
    header_color::Place at{x, y, 16};
    return g_row.painted(s.data(), s.size(), hsl(rgb).c, &at, [](const char* t, size_t n) { return std::string(t, n) == "Admins"; });
}
// A header is painted: its name, then its count.
static bool header(uint32_t rgb) {
    Hsl c = hsl(rgb);
    bool yes = header_color::is(c.c);
    if (yes) header_color::confirm(c.c);
    paint("Admins", rgb, 900, 100);
    paint(" \xE2\x80\x94 3", rgb, 948, 100);
    return yes;
}

int main() {
    using header_color::learn;
    using header_color::rgba_of;
    using header_color::theme_changed;
    check(count(" \xE2\x80\x94 3") && count("\xE2\x80\x94 12") && count(" \xE2\x80\x94 1,234"), "the count after a name");
    check(!count("") && !count(" ") && !count("3") && !count(" - 3") && !count("\xE2\x80\x94") && !count(" \xE2\x80\x94 ") && !count(" \xE2\x80\x94 ,") &&
          !count(" \xE2\x80\x94 3 of us") && !count("Admins \xE2\x80\x94 3") && !count("12:30") && !count(" \xE2\x80\x94 1234567890123"), "no other text");

    for (uint32_t c : {0x8989aau, 0xabacb2u, 0x999aa1u, 0x5c5d67u, 0x123456u, 0xffffffu, 0xe08a3cu}) check(rgba_of(hsl(c).c) == (c << 8 | 0xff), "a colour comes back as it was");

    // No header was seen: greys, also tinted ones.
    check(is(0x8989aa), "as it was seen with a theme, rgb(137,137,170)");
    check(is(0xabacb2) && is(0x999aa1) && is(0xc5c6ca) && is(0x5c5d67), "Discord's own greys");
    check(!is(0xffffff) && !is(0xf3f3f4) && !is(0x000000) && !is(0x1a1a1e), "not plain text, light or dark");
    check(!is(0x76aff6) && !is(0xcdd7ff) && !is(0x94a8ff) && !is(0x3498db) && !is(0x9b59b6) && !is(0x7a7ab8), "no link, mention or coloured name");
    check(!is(0xdadaff) && !is(0x20203a), "nor very light or dark ones with more colour");

    // Seen in one: only that one counts, for each kind of theme.
    for (uint32_t own : {0x8989aau, 0xabacb2u, 0x999aa1u, 0x5c5d67u, 0xb08cd8u, 0xf0f0ffu, 0x2e3c88u}) {
        reset();
        header(own);
        check(header(own), "a header's name, once its count was painted");
        for (uint32_t other : {0x8989aau, 0xabacb2u, 0xc5c6cau, 0x999aa1u, 0x5c5d67u, 0xf3f3f4u, 0xffffffu, 0x76aff6u})
            check(other == own || !is(other), "then no muted text, time, channel or message with the same words");
        theme_changed();
        check(is(0x767780), "after a change of theme the greys count again");
        header(0x767780);
        check(header(0x767780) && is(own) && (own == 0xabacb2 || !is(0xabacb2)), "until its colour is known; a header from before it stays one");
    }
    // Somebody writes the count's text in a message.
    reset();
    header(0x8989aa);
    paint("Admins", 0xf3f3f4, 300, 100);
    check(!paint(" \xE2\x80\x94 3", 0xf3f3f4, 300, 122) && !paint(" \xE2\x80\x94 3", 0xf3f3f4, 300, 144), "a message with a count's form teaches nothing");
    check(is(0x8989aa) && header(0x8989aa) && !is(0xabacb2) && !is(0xf3f3f4), "and takes nothing away");
    reset();
    learn(0xf3f3f4ff);
    header_color::confirm(hsl(0x8989aa).c);
    check(is(0x8989aa), "nor does a count in another colour than the names");
    reset();
    learn(0x8989aaff);
    check(!learn(0x8989aaff) && !learn(0x000000ff), "a colour is news once");

    printf("header_color_test: %d checks, %d failed\n", g_checks, g_failed);
    return g_failed != 0;
}
