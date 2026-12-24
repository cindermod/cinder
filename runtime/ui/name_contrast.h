#pragma once
// A plugin's name colour made readable: only its lightness moves, as little as needed for 3:1
// (WCAG's contrast ratio for large or bold text) against the background it is drawn on.
#include <algorithm>
#include <cmath>
#include <cstdint>
// (std::min)(..): in brackets, or windows.h's min and max macros take them.

struct NameHsl { float h, s, l; };   // each 0..1, as gpui's Hsla

inline double name_luminance(double r, double g, double b) {
    auto lin = [](double c) { return c <= 0.04045 ? c / 12.92 : std::pow((c + 0.055) / 1.055, 2.4); };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

inline double name_luminance(const NameHsl& c) {
    double a = c.s * (std::min<double>)(c.l, 1.0 - c.l);
    auto ch = [&](double n) {
        double k = std::fmod(n + c.h * 12.0, 12.0);
        return c.l - a * (std::max)(-1.0, (std::min)({k - 3.0, 9.0 - k, 1.0}));
    };
    return name_luminance(ch(0), ch(8), ch(4));
}

inline double name_contrast(double a, double b) { return ((std::max)(a, b) + 0.05) / ((std::min)(a, b) + 0.05); }

inline NameHsl name_hsl(uint32_t rgb) {
    double r = ((rgb >> 16) & 0xff) / 255.0, g = ((rgb >> 8) & 0xff) / 255.0, b = (rgb & 0xff) / 255.0;
    double hi = (std::max)({r, g, b}), lo = (std::min)({r, g, b}), d = hi - lo, l = (hi + lo) / 2;
    if (d <= 0) return {0, 0, (float)l};
    double h = hi == r ? (g - b) / d + (g < b ? 6 : 0) : hi == g ? (b - r) / d + 2 : (r - g) / d + 4;
    return {(float)(h / 6), (float)(d / (1 - std::fabs(2 * l - 1))), (float)l};
}

// rgb as it can be read on background (both 0xRRGGBB).
inline NameHsl name_readable(uint32_t rgb, uint32_t background) {
    constexpr double kRatio = 3.0;
    NameHsl c = name_hsl(rgb), bg = name_hsl(background);
    double back = name_luminance(bg);
    if (name_contrast(name_luminance(c), back) >= kRatio) return c;
    // The nearest lightness that is readable. One side always is: white on a dark background or
    // black on a light one is at least 4.5:1.
    for (int step = 1; step <= 100; step++)
        for (int side : {1, -1}) {
            NameHsl t = c;
            t.l = std::clamp(c.l + side * step / 100.0f, 0.0f, 1.0f);
            if (name_contrast(name_luminance(t), back) >= kRatio) return t;
        }
    return c;
}
