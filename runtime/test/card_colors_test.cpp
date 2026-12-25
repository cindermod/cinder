// ui/card_colors.h: every text on Cinder's orange card is readable, whatever theme Discord has, and the names that are
// clicked can be told from the text around them. Run from runtime/: sh test/card_colors_test.sh
#include <cmath>
#include <cstdio>
#include "ui/card_colors.h"

// WCAG's relative luminance and contrast ratio.
static double luminance(uint32_t rgba) {
    double out = 0;
    const double part[3] = {0.2126, 0.7152, 0.0722};
    for (int i = 0; i < 3; i++) {
        const double c = ((rgba >> (24 - 8 * i)) & 0xff) / 255.0;
        out += part[i] * (c <= 0.04045 ? c / 12.92 : std::pow((c + 0.055) / 1.055, 2.4));
    }
    return out;
}
static double contrast(uint32_t a, uint32_t b) {
    const double x = luminance(a), y = luminance(b);
    return ((x > y ? x : y) + 0.05) / ((x > y ? y : x) + 0.05);
}

static int fails = 0;
static void check(const char* name, bool ok, double got) {
    fails += !ok;
    printf("%s %s (%.2f)\n", ok ? "PASS" : "FAIL", name, got);
}

int main() {
    const double same = contrast(0x000000ff, 0xffffffff);
    check("black on white is 21", std::fabs(same - 21) < 0.01, same);
    const struct { const char* name; uint32_t color; } texts[] = {
        {"the title", card::kTitle}, {"the text", card::kText}, {"a name", card::kLink}, {"a name under the mouse", card::kLinkHover}};
    for (const auto& t : texts) {
        const double c = contrast(t.color, card::kBack);
        check(t.name, c >= 4.5, c);
    }
    const double blue = (card::kLink >> 8 & 0xff) - (double)(card::kLink >> 24);   // more blue than red, unlike the text
    check("a name is blue", blue > 0x40, blue);
    printf("%d failed\n", fails);
    return fails != 0;
}
