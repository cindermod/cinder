// TypingTweaks' "A, B, and N others are typing...": Phoenix draws the names and "and N others" as one
// bold run, because it stands where Phoenix has "Several people". This splits that run, so that each
// name is a run of its own as in Phoenix's own "A and B are typing...", and takes its role colour
// (plugins/messageLogger/render.cpp). No Phoenix or Windows calls: test/typing_runs_test.cpp.
#pragma once
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <string_view>

namespace typing_runs {

constexpr size_t kRun = 0x5c, kRunLen = 0x48;
constexpr size_t kParts = 5;   // A | ", " | B | ", and N others" | " are typing..."

// The two names in the text and their colours (0xRRGGBB, 0 or less: none), as the plugin that wrote the
// text knows them (typingSeveralNames in plugins/typingTweaks): a name can hold ", ", "and" or another
// name, so they are never looked for in the text.
struct Names { uint32_t first = 0; int32_t first_rgb = -1; uint32_t second = 0; int32_t second_rgb = -1; };

// "length,colour,length,colour", lengths in bytes; false for anything else.
inline bool read_names(std::string_view s, Names* out) {
    int64_t v[4];
    for (int i = 0; i < 4; i++) {
        size_t end = i < 3 ? s.find(',') : s.size();
        if (end == s.npos || end == 0 || end > 8) return false;
        const bool minus = s[0] == '-';
        if (minus && end == 1) return false;
        v[i] = 0;
        for (size_t k = minus; k < end; k++) {
            if (s[k] < '0' || s[k] > '9') return false;
            v[i] = v[i] * 10 + (s[k] - '0');
        }
        if (minus) v[i] = -v[i];
        s.remove_prefix(i < 3 ? end + 1 : end);
    }
    if (v[0] <= 0 || v[2] <= 0 || v[1] > 0xffffff || v[3] > 0xffffff) return false;
    *out = {(uint32_t)v[0], (int32_t)v[1], (uint32_t)v[2], (int32_t)v[3]};
    return true;
}

// The lengths of A, ", ", B and ", and N others" in the bold run's text; false when the names don't fit it.
inline bool parts(std::string_view bold, const Names& n, uint32_t out[4]) {
    constexpr std::string_view comma = ", ", and_ = ", and ", others = " others";
    const size_t end = (size_t)n.first + comma.size() + n.second;   // of B
    if (!n.first || !n.second || end >= bold.size() || bold.substr(n.first, comma.size()) != comma) return false;
    std::string_view rest = bold.substr(end);
    if (rest.size() <= and_.size() + others.size() || rest.substr(0, and_.size()) != and_ || rest.substr(rest.size() - others.size()) != others) return false;
    for (char c : rest.substr(and_.size(), rest.size() - and_.size() - others.size())) if (c < '0' || c > '9') return false;
    out[0] = n.first;
    out[1] = (uint32_t)comma.size();
    out[2] = n.second;
    out[3] = (uint32_t)rest.size();
    return true;
}

// A Rust Vec of runs, as it lies at the start of a painted line.
struct Vec { size_t cap; uint8_t* ptr; size_t len; };

// Splits the bold run of `text` in `runs`. A bigger array comes from `alloc(align, size)` and the old one
// goes back through `dealloc(ptr, size, align)`: both have to be Phoenix's, which frees the array later.
// True when it was split; anything unexpected leaves the runs alone. A split line is not split again.
template <class Alloc, class Dealloc>
bool split(std::string_view text, Vec& runs, const Names& names, Alloc alloc, Dealloc dealloc) {
    constexpr std::string_view tail = " are typing...";
    if (runs.len != 2 || runs.cap < 2 || runs.cap > 4096 || !runs.ptr) return false;
    if (text.size() <= tail.size() || text.substr(text.size() - tail.size()) != tail) return false;
    uint32_t bold = 0, rest = 0, len[4];
    memcpy(&bold, runs.ptr + kRunLen, 4);
    memcpy(&rest, runs.ptr + kRun + kRunLen, 4);
    if (bold != text.size() - tail.size() || rest != tail.size()) return false;
    if (!parts(text.substr(0, bold), names, len)) return false;
    uint8_t made[kParts * kRun];
    for (size_t i = 0; i < 4; i++) {
        memcpy(made + i * kRun, runs.ptr, kRun);
        memcpy(made + i * kRun + kRunLen, &len[i], 4);
    }
    memcpy(made + 4 * kRun, runs.ptr + kRun, kRun);
    if (runs.cap < kParts) {
        auto* p = (uint8_t*)alloc((size_t)4, sizeof made);
        if (!p) return false;
        uint8_t* old = runs.ptr;
        size_t cap = runs.cap;
        memcpy(p, made, sizeof made);
        runs.ptr = p;
        runs.cap = kParts;
        runs.len = kParts;
        dealloc(old, cap * kRun, (size_t)4);
        return true;
    }
    memcpy(runs.ptr, made, sizeof made);
    runs.len = kParts;
    return true;
}

}  // namespace typing_runs
