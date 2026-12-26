// core/mention_color.h: which painted "@Name" is a user mention, by its colour.
// Run from runtime/: test\mention_color_test.cmd, or sh test/mention_color_test.sh
#include "core/mention_color.h"
#include <cstdio>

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
static const struct { const char* name; uint32_t mention; } kThemes[] = {{"dark", 0xcdd7ff}, {"light", 0x2e3c88}, {"midnight", 0x8ca0fd}, {"darker", 0xa9bbff},
    {"a gradient", 0xa7b2ff}};
static bool is(uint32_t rgb) { return mention_color::is(hsl(rgb).c); }
static void reset() { for (auto& t : mention_color::g_theme) t = 0; mention_color::g_seen = false; }

// Discord's colours that are no mention's (docs/themes-research.md, plugins/shikiCodeblocks/native.cpp).
static const uint32_t kOthers[] = {0x76aff6 /* text-link */, 0x94a8ff /* text-brand */, 0x5865f2 /* background-brand */, 0xf3f3f4 /* text-default */,
    0xabacb2 /* text-muted */, 0xc5c6ca /* text-subtle */, 0xffffff, 0x000000, 0x3498db, 0x00a8fc, 0x0000ff, 0x5bc0ff, 0x9b59b6 /* usual blue and purple names */};
static const float kCode[][3] = {{0.667f, 0.038f, 0.898f}, {0.008f, 1.000f, 0.784f}, {0.634f, 1.000f, 0.808f}, {0.383f, 0.407f, 0.610f}, {0.061f, 0.792f, 0.698f},
    {0.109f, 1.000f, 0.478f}, {0.592f, 0.894f, 0.741f}, {0.646f, 0.041f, 0.616f}, {0.382f, 0.422f, 0.633f}};
static bool others() {
    for (uint32_t c : kOthers) if (is(c)) { printf("  #%06x\n", (unsigned)c); return true; }
    for (auto& c : kCode) if (mention_color::is(c)) { printf("  code %.3f %.3f %.3f\n", c[0], c[1], c[2]); return true; }
    return false;
}

int main() {
    using mention_color::theme;
    using mention_color::token;
    // The theme isn't known (macOS), or no mention was seen in its colour yet.
    check(is(0xa7b2ff), "as it was seen with a gradient, rgb(167,178,255)");
    for (auto& t : kThemes) check(is(t.mention), t.name);
    check(!is(0x2e3c80) && !is(0x34428e) && !is(0x263480), "nothing near light's dark blue");
    const float windows[] = {0.632f, 1.0f, 0.831f}, mac[] = {0.637f, 0.966f, 0.771f};
    check(mention_color::is(windows) && mention_color::is(mac), "as they were read from the runs");
    check(!others(), "no link, text, name or code colour");

    // Each of Discord's themes, once it is known.
    for (auto& t : kThemes) {
        reset();
        theme(t.mention << 8 | 0xff);
        check(!others(), "before a mention was seen: no link, text, name or code colour");
        check(is(t.mention), t.name);
        check(!others(), "nor after it");
        for (auto& o : kThemes) check(o.mention == t.mention || !is(o.mention), "and no other theme's");
    }

    // The theme says it: any colour, also one that nobody would take for a mention's.
    for (uint32_t own : {0xa7b2ffu, 0x4654c0u, 0xe08a3cu, 0x2fbf71u, 0x808080u, 0x101010u, 0xffffffu}) {
        reset();
        theme(own << 8 | 0xff);
        check(is(own), "the theme's own colour");
        check(own == 0xa7b2ff || !is(0xa7b2ff), "once a mention was seen in it, the others no longer count");
    }
    reset();
    theme(0xe08a3cff);
    check(!others(), "a theme with an orange one: the rest stays");
    check(is(0xa7b2ff), "a theme that was never seen to be right doesn't take the usual one away");
    check(is(0xe08a3c) && !is(0xe08a40) && !is(0xe58a3c), "only that colour");
    check(!others(), "still");
    theme(0x2fbf71ff);
    check(is(0x2fbf71) && is(0xe08a3c), "another theme, and the text from before it");
    theme(0x2fbf7180);
    for (uint32_t c : {0x111111ffu, 0x222222ffu, 0x333333ffu}) theme(c);
    check(is(0x2fbf71) && !is(0xe08a3c), "for a few changes; the same colour again is none");
    theme(0);
    check(is(0x333333) && !is(0x000000), "a table that can't be read changes nothing");

    check(token({"mention-background", "mention-foreground", "message-mentioned-background-default"}) == 1, "the name");
    check(token({"message-mention-foreground-default", "text-link"}) == 0, "or the one that is like it");
    check(token({"a-mention-foreground", "b-mention-foreground", "text"}) == -1 && token({"mention-background"}) == -1 && token({}) == -1, "but no guess");
    printf("mention_color_test: %d checks, %d failed\n", g_checks, g_failed);
    return g_failed != 0;
}
