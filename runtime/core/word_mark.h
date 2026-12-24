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

// What names the word that ends at t + end: its last 8 bytes, or fewer up to a space. Phoenix takes markdown characters
// out of the text it paints, and may paint what is between them by itself, so a word has two names: one ends at such a
// character ("`run`:" can be painted as "run" and ":"), the other leaves them out ("**no**!" is painted as "no!").
// The last byte always counts: a line of code can end in one.
inline uint64_t word_key(const uint8_t* t, size_t end, Kind kind, bool whole) {
    uint64_t h = 0xcbf29ce484222325ull ^ (uint64_t)kind;
    for (size_t b = end, left = 8; b > 0 && left; b--) {
        uint8_t c = t[b - 1];
        if (c == ' ' || c == '\t' || c == '\n') break;
        if (b < end && c && strchr("*_~|`\\", c)) { if (whole) continue; break; }
        h = (h ^ c) * 0x100000001b3ull;
        left--;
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
// The Han characters marked words end in, by kind (at most one entry for each there is).
inline std::unordered_set<uint32_t>& han_ends(Kind kind) { static auto* ends = new std::unordered_set<uint32_t>[2]; return ends[kind]; }
inline Words& words() { static Words* w = new Words; return *w; }   // never destroyed: any thread, at exit too

// The character that ends at t + end; 0 at the start or when it isn't UTF-8.
inline uint32_t before(const uint8_t* t, size_t end) {
    size_t i = end;
    while (i > 0 && end - i < 3 && (t[i - 1] & 0xC0) == 0x80) i--;
    if (i == 0) return 0;
    const uint8_t lead = t[i - 1];
    const size_t more = lead < 0x80 ? 0 : lead < 0xC0 ? 4 : lead < 0xE0 ? 1 : lead < 0xF0 ? 2 : 3;
    if (more != end - i) return 0;
    uint32_t c = more ? lead & (0x3F >> more) : lead;
    for (; i < end; i++) c = c << 6 | (t[i] & 0x3F);
    return c;
}
// The only characters other people's text has one of these selectors after for a reason: it picks a form of the character.
inline bool han(uint32_t c) { return (c >= 0x3400 && c < 0xA000) || (c >= 0xF900 && c < 0xFB00) || (c >= 0x20000 && c < 0x40000); }

// The word with its mark.
inline std::string marked(const std::string& word, Kind kind) {
    Words& w = words();
    std::lock_guard<std::mutex> lk(w.mu);
    for (bool whole : {false, true}) w.add(word_key((const uint8_t*)word.data(), word.size(), kind, whole));
    if (uint32_t c = before((const uint8_t*)word.data(), word.size()); han(c)) han_ends(kind).insert(c);
    return word + mark(kind);
}

// Whether a mark of this kind, put there by marked(), is at t + pos.
inline bool at(const uint8_t* t, size_t n, size_t pos, Kind kind) {
    if (pos == 0 || pos > n || n - pos < size || memcmp(t + pos, mark(kind).data(), size)) return false;
    Words& w = words();
    std::lock_guard<std::mutex> lk(w.mu);
    return w.has(word_key(t, pos, kind, false)) || w.has(word_key(t, pos, kind, true));
}

// Takes the marks out of a text that is sent, wherever they are: a copied piece of a word has one too, and at() wouldn't
// know that piece. Other selectors stay: those that aren't one of the two marks, several in a row with such a one among
// them, and one after a Han character that no marked word ended in. True when there was a mark.
inline bool strip(std::string& text) {
    const auto* t = (const uint8_t*)text.data();
    const size_t n = text.size();
    auto selector = [&](size_t i) {
        return n - i >= size && t[i] == 0xF3 && t[i + 1] == 0xA0 &&
               ((t[i + 2] >= 0x84 && t[i + 2] < 0x87) || (t[i + 2] == 0x87 && t[i + 3] <= 0xAF));
    };
    std::string out;
    size_t kept = 0;   // up to here the text is in out
    Words& w = words();
    std::lock_guard<std::mutex> lk(w.mu);
    if (w.now.empty()) return false;   // no word was marked, so no mark is ours
    for (size_t i = 0; i < n;) {
        if (!selector(i)) { i++; continue; }
        const uint32_t c = before(t, i);
        size_t end = i;
        bool ours = true;
        for (; end < n && selector(end); end += size) {
            const bool del = !memcmp(t + end, mark(Deleted).data(), size), old = !memcmp(t + end, mark(Edited).data(), size);
            ours = ours && (del || old) && (!han(c) || han_ends(del ? Deleted : Edited).count(c));
        }
        if (ours) { out.append(text, kept, i - kept); kept = end; }
        i = end;
    }
    if (!kept) return false;
    out.append(text, kept, n - kept);
    text = std::move(out);
    return true;
}
}
