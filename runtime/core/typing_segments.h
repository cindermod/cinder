// The typing bar's text on Linux, as Phoenix makes it: a Vec of parts, each a String and whether it is bold
// (scanner/src/finders/typing.rs, typing_segments). These functions change parts in place. No Phoenix calls but its
// allocator, which the caller gives: test/typing_segments_test.cpp.
#pragma once
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <string_view>

#include "core/typing_runs.h"

namespace typing_segments {

struct Part { size_t cap; char* ptr; size_t len; uint8_t bold; uint8_t pad[7]; };
struct Vec { size_t cap; Part* ptr; size_t len; };
static_assert(sizeof(Part) == 0x20 && offsetof(Part, bold) == 0x18);

constexpr std::string_view kSeveral = "Several people", kTail = " are typing...";

// What Phoenix just made: one to six parts, each valid. Anything else is left alone.
inline bool usable(const Vec& v) {
    if (!v.ptr || v.len == 0 || v.len > 16 || v.cap < v.len || v.cap > 4096) return false;
    for (size_t i = 0; i < v.len; i++) {
        const Part& p = v.ptr[i];
        if (!p.ptr || p.cap < p.len || p.cap > 1 << 20 || p.bold > 1) return false;
    }
    return true;
}

inline std::string_view text(const Part& p) { return {p.ptr, p.len}; }

// alloc(size, align) and dealloc(ptr, size, align) are Phoenix's: it frees what is put in here.
template <class Alloc>
bool make(Part* p, std::string_view s, bool bold, Alloc alloc) {
    char* b = s.empty() ? nullptr : (char*)alloc(s.size(), (size_t)1);
    if (!b) return false;
    memcpy(b, s.data(), s.size());
    *p = {s.size(), b, s.size(), bold, {}};
    return true;
}
template <class Dealloc>
void drop(Part& p, Dealloc dealloc) { if (p.cap) dealloc(p.ptr, p.cap, (size_t)1); }

// Other words in a part. False, and the part as it was, without memory.
template <class Alloc, class Dealloc>
bool set_text(Part& p, std::string_view s, Alloc alloc, Dealloc dealloc) {
    Part made;
    if (!make(&made, s, p.bold, alloc)) return false;
    drop(p, dealloc);
    p = made;
    return true;
}

// Whether the parts are Phoenix's "**Several people** are typing...".
inline bool is_several(const Vec& v) { return v.len == 2 && v.ptr[0].bold && text(v.ptr[0]) == kSeveral && text(v.ptr[1]) == kTail; }

// "A, B, and N others are typing..." in place of it: A and B bold like Phoenix's own names, so that each takes its
// colour, the rest plain. Without `names` (it isn't clear where they are) all before the tail is one bold part, as
// "Several people" was. False, and the parts as they were, for a text of another shape or without memory.
template <class Alloc, class Dealloc>
bool put_several(Vec& v, std::string_view whole, const typing_runs::Names* names, Alloc alloc, Dealloc dealloc) {
    if (!is_several(v) || whole.size() <= kTail.size() || whole.substr(whole.size() - kTail.size()) != kTail) return false;
    const std::string_view head = whole.substr(0, whole.size() - kTail.size());
    uint32_t n[4];
    if (!names || !typing_runs::parts(head, *names, n)) return set_text(v.ptr[0], head, alloc, dealloc);
    const std::string_view cut[4] = {whole.substr(0, n[0]), whole.substr(n[0], n[1]), whole.substr(n[0] + n[1], n[2]), whole.substr(n[0] + n[1] + n[2])};
    auto* p = (Part*)alloc(4 * sizeof(Part), alignof(Part));
    if (!p) return false;
    for (size_t i = 0; i < 4; i++)
        if (!make(&p[i], cut[i], i == 0 || i == 2, alloc)) {
            while (i--) drop(p[i], dealloc);
            dealloc(p, 4 * sizeof(Part), alignof(Part));
            return false;
        }
    for (size_t i = 0; i < v.len; i++) drop(v.ptr[i], dealloc);
    dealloc(v.ptr, v.cap * sizeof(Part), alignof(Part));
    v = {4, p, 4};
    return true;
}

}  // namespace typing_segments
