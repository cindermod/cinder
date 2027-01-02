// The text of one line of a mana rich_text span, as its painter is given it (rich_text_glyph_runs).
// A span: its kind (u32) at +8, Arc<LineLayout> at +0x20, its whole text (SmolStr) at +0x28.
// Since Canary 2.0.102350 there is a kind 3, a span laid out in parts. Its list is behind the pointer at +0x10:
// a smallvec of four 0x28-byte parts from +8, its length at +0xa8 (5 and more: pointer at +8, length at +0x10).
// A part has its own Arc<LineLayout> at +0 and where it starts in the span's text at +8.
#pragma once
#include <cstddef>
#include <cstdint>

inline bool smolstr(const uint8_t* s, const uint8_t** p, size_t* n) {
    uint8_t tag = s[0];
    if (tag <= 23) { *p = s + 1; *n = tag; return true; }
    const uint8_t* ptr = *(const uint8_t* const*)(s + 8);
    *n = *(const size_t*)(s + 16);
    if (tag == 24) { *p = ptr; return true; }
    if (tag == 25) { *p = ptr + 16; return true; }
    return false;
}

constexpr size_t kSpanPartsMax = 4096;   // more parts than a message can have lines: not such a list

// The text that `layout` (a LineLayout, 0x10 into its Arc) lays out; false if it isn't this span's.
// Reads Discord's memory: call it inside a fault guard.
inline bool rich_span_text(const uint8_t* span, const uint8_t* layout, const uint8_t** t, size_t* n) {
    if (!span || !layout) return false;
    if (*(const uint32_t*)(span + 8) != 3) {
        const uint8_t* arc = *(const uint8_t* const*)(span + 0x20);
        return arc && arc + 0x10 == layout && smolstr(span + 0x28, t, n);
    }
    auto aligned = [](const uint8_t* p) { return p && ((uintptr_t)p & 7) == 0; };
    const uint8_t* list = *(const uint8_t* const*)(span + 0x10);
    if (!aligned(list)) return false;
    size_t count = *(const size_t*)(list + 0xa8);
    const uint8_t* part = list + 8;
    if (count > 4) {   // the list has its own memory: this is its capacity
        size_t cap = count;
        part = *(const uint8_t* const*)(list + 8);
        count = *(const size_t*)(list + 0x10);
        if (count > cap) return false;
    }
    if (!aligned(part) || count > kSpanPartsMax) return false;
    const uint8_t* text;
    size_t len;
    if (!smolstr(span + 0x28, &text, &len) || !text) return false;
    auto cuts = [&](size_t at) { return at < len && (text[at] & 0xC0) == 0x80; };   // inside a character
    for (; count; count--, part += 0x28) {
        const uint8_t* arc = *(const uint8_t* const*)part;
        if (!aligned(arc) || arc + 0x10 != layout) continue;
        // Nothing is guessed for a part that doesn't fit the text: its line is drawn as Discord draws it.
        size_t start = *(const size_t*)(part + 8), size = *(const uint32_t*)(layout + 0x18);   // the layout's text length
        if (!size || start >= len || size > len - start || cuts(start) || cuts(start + size)) continue;
        *t = text + start;
        *n = size;
        return true;
    }
    return false;
}
