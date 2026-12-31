// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// The numbers behind a SLIDER setting's track (ui/native_page.cpp): a row of thin segments that each take a click, as
// a click on Phoenix's boxes comes without its position. No Phoenix types in here (test/slider_track_test.cpp).
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <vector>

namespace slider_track {

constexpr int kMost = 60;   // segments: about 8 px each in the settings window

// markers: sorted. fine: values between the markers count too.
inline bool usable(const std::vector<double>& markers) {
    return markers.size() > 1 && std::isfinite(markers.front()) && std::isfinite(markers.back()) && markers.front() < markers.back();
}

// The step of a fine slider: 1, 2 or 5 times a power of ten, at most kMost of them over the range.
inline double step_of(double range) {
    double unit = std::pow(10.0, std::floor(std::log10(range / kMost)));
    for (double m : {1.0, 2.0, 5.0, 10.0})
        if (range / (unit * m) <= kMost + 1e-6) return unit * m;
    return unit * 10;
}

// The values a click can set, from left to right: one for each segment.
inline std::vector<double> stops(const std::vector<double>& markers, bool fine) {
    std::vector<double> out;
    if (!usable(markers)) return out;
    const double lo = markers.front(), hi = markers.back();
    if (fine) {
        const double step = step_of(hi - lo);
        const int n = (int)std::floor((hi - lo) / step + 1e-6);
        for (int i = 0; i <= n; i++) out.push_back(std::round((lo + i * step) * 1e6) / 1e6);
        if (out.back() < hi - 1e-9) out.push_back(hi);
        return out;
    }
    // Only the markers: each segment sets the one nearest to it, so the track keeps its proportions.
    const int n = (std::max)(kMost / 2, (std::min)((int)markers.size(), kMost));
    for (int i = 0; i < n; i++) {
        const double at = lo + (hi - lo) * i / (n - 1);
        double best = lo;
        for (double m : markers) if (std::fabs(m - at) < std::fabs(best - at)) best = m;
        out.push_back(best);
    }
    return out;
}

// The segment where the handle is for a value (one outside the range is at its end).
inline int handle_at(const std::vector<double>& markers, size_t count, double value) {
    if (!usable(markers) || count < 2 || !std::isfinite(value)) return 0;
    const double part = (value - markers.front()) / (markers.back() - markers.front());
    return (int)std::lround((std::min)(1.0, (std::max)(0.0, part)) * (double)(count - 1));
}

// A segment's press id: 47 bits below ui_inject's tag. Bit 46 tells it from the credits' and authors' links.
constexpr uint64_t kBit = 1ull << 46;
inline uint64_t id(size_t plugin, size_t opt, size_t segment) {
    return plugin < (1u << 20) && opt < (1u << 12) && segment < (1u << 8) ? kBit | (uint64_t)plugin << 20 | (uint64_t)opt << 8 | segment : 0;
}
inline bool is(uint64_t v) { return (v & kBit) != 0 && v < (kBit << 1); }
inline size_t plugin_of(uint64_t v) { return (size_t)(v >> 20 & 0xfffff); }
inline size_t opt_of(uint64_t v) { return (size_t)(v >> 8 & 0xfff); }
inline size_t segment_of(uint64_t v) { return (size_t)(v & 0xff); }

}  // namespace slider_track
