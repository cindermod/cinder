// TypingTweaks' "A, B, and N others are typing...": Phoenix draws the names and "and N others" as one
// bold run, because it stands where Phoenix has "Several people". This splits that run, so that each
// name is a run of its own as in Phoenix's own "A and B are typing...", and can take its role colour
// (plugins/messageLogger/render.cpp). No Phoenix or Windows calls: test/typing_runs_test.cpp.
#pragma once
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <string_view>

namespace typing_runs {

constexpr size_t kRun = 0x5c, kRunLen = 0x48;
constexpr size_t kParts = 5;   // A | ", " | B | ", and N others" | " are typing..."

// The four lengths of A, ", ", B and ", and N others" in the text of the bold run; false when it isn't
// that text. A name can have a comma in it: of several places to cut, the one where most halves are
// names (is_name) counts, else the first.
template <class IsName>
bool parts(std::string_view bold, IsName is_name, uint32_t out[4]) {
    constexpr std::string_view comma = ", ", and_ = ", and ", others = " others";
    if (bold.size() < others.size() || bold.substr(bold.size() - others.size()) != others) return false;
    size_t end = bold.rfind(and_);
    if (end == bold.npos) return false;
    size_t digits = end + and_.size(), stop = bold.size() - others.size();
    if (digits >= stop) return false;
    for (size_t i = digits; i < stop; i++) if (bold[i] < '0' || bold[i] > '9') return false;
    std::string_view names = bold.substr(0, end);
    size_t first = names.find(comma), best = names.npos;
    if (first != names.npos && names.find(comma, first + 1) == names.npos) best = first;   // the usual case: nothing to ask
    else {
        int most = -1, tries = 0;
        for (size_t at = first; at != names.npos && tries < 8; at = names.find(comma, at + 1), tries++) {
            if (at == 0 || at + comma.size() >= names.size()) continue;
            int n = (is_name(names.substr(0, at)) ? 1 : 0) + (is_name(names.substr(at + comma.size())) ? 1 : 0);
            if (n > most) { most = n; best = at; }
        }
    }
    if (best == names.npos || best == 0 || best + comma.size() >= names.size()) return false;
    out[0] = (uint32_t)best;
    out[1] = (uint32_t)comma.size();
    out[2] = (uint32_t)(names.size() - best - comma.size());
    out[3] = (uint32_t)(bold.size() - end);
    return true;
}

// A Rust Vec of runs, as it lies at the start of a painted line.
struct Vec { size_t cap; uint8_t* ptr; size_t len; };

// Splits the bold run of `text` in `runs`. A bigger array comes from `alloc(align, size)` and the old one
// goes back through `dealloc(ptr, size, align)`: both have to be Phoenix's, which frees the array later.
// True when it was split; anything unexpected leaves the runs alone. A split line is not split again.
template <class IsName, class Alloc, class Dealloc>
bool split(std::string_view text, Vec& runs, IsName is_name, Alloc alloc, Dealloc dealloc) {
    constexpr std::string_view tail = " are typing...";
    if (runs.len != 2 || runs.cap < 2 || runs.cap > 4096 || !runs.ptr) return false;
    if (text.size() <= tail.size() || text.substr(text.size() - tail.size()) != tail) return false;
    uint32_t bold = 0, rest = 0, len[4];
    memcpy(&bold, runs.ptr + kRunLen, 4);
    memcpy(&rest, runs.ptr + kRun + kRunLen, 4);
    if (bold != text.size() - tail.size() || rest != tail.size()) return false;
    if (!parts(text.substr(0, bold), is_name, len)) return false;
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
