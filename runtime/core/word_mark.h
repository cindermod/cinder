#pragma once
// The invisible mark MessageLogger puts after a word of a message's text, so that the paint hooks
// (plugins/messageLogger/render.cpp) know deleted and old text when Phoenix draws it.
//
// One character: Phoenix keeps only the first of several invisible characters in a row in a message's
// text (seen on 2.0.101989), so a longer tag such as core/session_marker.h's doesn't arrive whole.
// One of 240 is easy to guess, so it only counts after a word this process marked: text that others
// write can't ask for the colours.
#include <cstdint>
#include <cstring>
#include <mutex>
#include <random>
#include <string>
#include <unordered_set>

namespace word_mark {
enum Kind { Deleted, Edited };
inline constexpr size_t size = 4;   // U+E0100..U+E01EF, a variation selector: F3 A0 84..87 80..BF

inline const std::string& mark(Kind kind) {
    static const struct Marks {
        std::string m[2];
        Marks() {
            std::random_device random;
            unsigned a = std::uniform_int_distribution<unsigned>(0, 239)(random);
            unsigned b = (a + std::uniform_int_distribution<unsigned>(1, 239)(random)) % 240;   // never a
            for (int i = 0; i < 2; i++) {
                unsigned d = i ? b : a;
                m[i] = {char(0xF3), char(0xA0), char(0x84 + d / 64), char(0x80 + d % 64)};
            }
        }
    } marks;
    return marks.m[kind];
}

// What names the word that ends at t + end: its last 8 bytes, or fewer up to a space or a markdown
// character (Phoenix takes those out, so the painted text may not have them). The last byte always
// counts: a line of code can end in one.
inline uint64_t word_key(const uint8_t* t, size_t end, Kind kind) {
    uint64_t h = 0xcbf29ce484222325ull ^ (uint64_t)kind;
    for (size_t b = end; b > 0 && end - b < 8; b--) {
        uint8_t c = t[b - 1];
        if (c == ' ' || c == '\t' || c == '\n' || (b < end && c && strchr("*_~|`\\", c))) break;
        h = (h ^ c) * 0x100000001b3ull;
    }
    return h;
}

// The words marked so far, in two generations of up to 65536: the older one goes when the newer is
// full, and a word that is still drawn moves to the newer.
struct Words {
    static constexpr size_t kMax = 65536;
    std::mutex mu;
    std::unordered_set<uint64_t> now, before;
    void add(uint64_t k) {
        if (now.size() >= kMax) { before.swap(now); now.clear(); }
        now.insert(k);
    }
    bool has(uint64_t k) {
        if (now.count(k)) return true;
        if (!before.count(k)) return false;
        add(k);
        return true;
    }
};
inline Words& words() { static Words* w = new Words; return *w; }   // never destroyed: any thread, at exit too

// The word with its mark.
inline std::string marked(const std::string& word, Kind kind) {
    Words& w = words();
    std::lock_guard<std::mutex> lk(w.mu);
    w.add(word_key((const uint8_t*)word.data(), word.size(), kind));
    return word + mark(kind);
}

// Whether a mark of this kind, put there by marked(), is at t + pos.
inline bool at(const uint8_t* t, size_t n, size_t pos, Kind kind) {
    if (pos == 0 || pos > n || n - pos < size || memcmp(t + pos, mark(kind).data(), size)) return false;
    Words& w = words();
    std::lock_guard<std::mutex> lk(w.mu);
    return w.has(word_key(t, pos, kind));
}

// Takes the marks of a kind out of a text, wherever they are: true when there was one. A part of a
// marked word may have been copied, so the word needn't be known, except after a Chinese, Japanese or
// Korean character: only there such a character can mean something (another shape of the same sign).
inline bool strip(std::string& text, Kind kind) {
    const std::string& gone = mark(kind);
    bool any = false;
    for (size_t i = 0; (i = text.find(gone, i)) != std::string::npos;) {
        size_t c = i;   // the character before the mark
        while (c > 0 && ((uint8_t)text[c - 1] & 0xC0) == 0x80) c--;
        const bool sign = c > 0 && (uint8_t)text[c - 1] >= 0xE3 && i - c < 4;
        if (sign && !at((const uint8_t*)text.data(), text.size(), i, kind)) { i += gone.size(); continue; }
        text.erase(i, gone.size());
        any = true;
    }
    return any;
}
}  // namespace word_mark
