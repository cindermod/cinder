#pragma once
// Enter in the message box while JavaScript gives no answer (core/js.cpp): what must stay in the box, and
// how long Enter waits. Apart from both, so test/enter_guard_test.cpp runs them.
#include <algorithm>
#include <cstdint>
#include <string>
#include <vector>

// The length of the white space at s[i], 0 for none: what JavaScript's trim() and \s take as such
// (js/@api/Commands.js findCommand), in UTF-8.
inline size_t enter_space(const std::string& s, size_t i) {
    auto at = [&](size_t k) { return k < s.size() ? (unsigned char)s[k] : 0u; };
    unsigned a = at(i), b = at(i + 1), c = at(i + 2);
    if (a == ' ' || (a >= 9 && a <= 13)) return 1;
    if (a == 0xC2 && b == 0xA0) return 2;                                          // U+00A0
    if (a == 0xE1 && b == 0x9A && c == 0x80) return 3;                             // U+1680
    if (a == 0xE2 && b == 0x80 && ((c >= 0x80 && c <= 0x8A) || c == 0xA8 || c == 0xA9 || c == 0xAF)) return 3;   // U+2000-200A, 2028, 2029, 202F
    if (a == 0xE2 && b == 0x81 && c == 0x9F) return 3;                             // U+205F
    if (a == 0xE3 && b == 0x80 && c == 0x80) return 3;                             // U+3000
    if (a == 0xEF && b == 0xBB && c == 0xBF) return 3;                             // U+FEFF
    return 0;
}

// Where the text after leading white space starts.
inline size_t enter_start(const std::string& s) {
    size_t i = 0;
    while (size_t n = enter_space(s, i)) i += n;
    return i;
}

// How long a text is as Discord counts a message's length: in characters (code points), not bytes. The
// most it takes, with Nitro.
constexpr size_t kEnterMaxCharacters = 4000;
inline size_t enter_characters(const std::string& s) {
    return (size_t)std::count_if(s.begin(), s.end(), [](char c) { return ((unsigned char)c & 0xC0) != 0x80; });
}

// Whether text starts one of these commands: "/", a name, then white space or the end. The same rule as
// findCommand, which decides while JavaScript answers.
inline bool enter_names_command(const std::vector<std::string>& names, const std::string& text) {
    size_t i = enter_start(text);
    if (i >= text.size() || text[i] != '/') return false;
    for (const std::string& n : names) {
        if (n.empty() || text.compare(i + 1, n.size(), n) != 0) continue;
        size_t end = i + 1 + n.size();
        if (end == text.size() || enter_space(text, end)) return true;
    }
    return false;
}

// Phoenix asks up to three times at one Enter (the command picker, refuseSend, then the listeners or the
// command). They share one limit: what one of them waited, the next has less.
class EnterWait {
public:
    static constexpr uint32_t kLimitMs = 2000;
    static constexpr uint64_t kSameEnterMs = 600;   // (between two of them run at most a few calls of 100 to 250 ms)
    uint32_t left(uint64_t now) {
        if (now - last_ > kSameEnterMs) spent_ = 0;
        return spent_ >= kLimitMs ? 1 : (uint32_t)(kLimitMs - spent_);
    }
    void waited(uint64_t from, uint64_t to) {
        spent_ += to - from;
        last_ = to;
    }

private:
    uint64_t spent_ = 0, last_ = 0;
};
