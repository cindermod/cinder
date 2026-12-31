// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// ui/slider_track.h: which value a click on a SLIDER's track sets, and where its handle is.
#include <cstdio>
#include "ui/slider_track.h"
#include "core/plugin_authors.h"
using namespace slider_track;
static int bad = 0;
static void check(const char* what, bool ok) { printf("%s %s\n", ok ? "ok  " : "FAIL", what); bad += !ok; }

int main() {
    const std::vector<double> idle{0, 1, 2, 3, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60};
    auto s = stops(idle, true);
    check("0 to 60, any value: every minute once", s.size() == 61 && s[0] == 0 && s[7] == 7 && s[60] == 60);
    bool same = true;
    for (int i = 0; i <= 60; i++) same = same && handle_at(idle, s.size(), i) == i;
    check("the handle is where the click was", same);
    s = stops(idle, false);
    bool only = true, sorted = true;
    for (size_t i = 0; i < s.size(); i++) {
        only = only && std::find(idle.begin(), idle.end(), s[i]) != idle.end();
        sorted = sorted && (!i || s[i] >= s[i - 1]);
    }
    check("markers only: nothing between them, ends included", only && sorted && s.front() == 0 && s.back() == 60);
    s = stops({0, 10}, false);
    check("two markers: left half one, right half the other", s.front() == 0 && s.back() == 10 && s[s.size() / 2 - 2] == 0 && s[s.size() / 2 + 1] == 10);
    s = stops({0, 0.25, 0.5, 1}, true);
    check("0 to 1: steps of 0.02, no rounding dust", s.size() == 51 && s[15] == 0.3 && s.back() == 1);
    s = stops({1, 100}, true);
    check("the last value is there when the steps miss it", s.back() == 100 && s.size() <= 61);
    s = stops({-20, 20}, true);
    check("below zero", s.front() == -20 && s.back() == 20 && handle_at({-20, 20}, s.size(), 0) == (int)s.size() / 2);
    bool fits = true;
    for (double hi : {0.001, 0.7, 3.0, 59.0, 61.0, 99.0, 1234.0, 1e6}) {
        const size_t n = stops({0, hi}, true).size();
        fits = fits && n >= 2 && n <= 62;
    }
    check("never more than 62 segments", fits);
    check("no track: one marker, none, all the same", stops({5}, true).empty() && stops({}, true).empty() && stops({5, 5}, false).empty());
    check("a saved value outside is at the end", handle_at(idle, 61, 500) == 60 && handle_at(idle, 61, -3) == 0 && handle_at(idle, 61, NAN) == 0);
    const uint64_t v = id(1234, 56, 60);
    check("press id: back as it went in", is(v) && plugin_of(v) == 1234 && opt_of(v) == 56 && segment_of(v) == 60 && !(v >> 48));
    check("press id: not a credit, not an author", !is(3) && !is(author_link(70, 1)) && !is_author_link(v) && !is(author_link(0xffffff, 0xffff)));
    check("press id: none when it doesn't fit", !id(1u << 20, 0, 0) && !id(0, 1u << 12, 0) && !id(0, 0, 256));
    printf(bad ? "%d FAILED\n" : "all ok\n", bad);
    return bad != 0;
}
