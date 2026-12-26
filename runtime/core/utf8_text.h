#pragma once
// Text on its way to Phoenix, whose Rust strings must be valid UTF-8: reading one that ends inside a
// character may run past its end. Three ways Cinder's text gets broken, and what puts it right.
#include <cstdint>
#include <cstring>
#include <string>
#include <utility>

// At most max bytes of s, cut between two characters and never inside one.
inline std::string utf8_cut(const std::string& s, size_t max) {
    if (s.size() <= max) return s;
    size_t n = max;
    while (n > 0 && ((unsigned char)s[n] & 0xc0) == 0x80) n--;
    return s.substr(0, n);
}

// Text from QuickJS: valid UTF-8 but for half a surrogate pair ("text.slice(0, 5)" through an emoji),
// which QuickJS writes as three bytes, ED A0..BF xx. Each becomes U+FFFD, as in a browser; that is
// three bytes too, so nothing moves.
inline std::string utf8_from_js(std::string s) {
    for (size_t i = 0; i + 2 < s.size(); i++) {
        const void* at = memchr(s.data() + i, 0xED, s.size() - i);
        if (!at) break;
        i = (size_t)((const char*)at - s.data());
        if (i + 2 < s.size() && (unsigned char)s[i + 1] >= 0xA0) {
            memcpy(&s[i], "\xEF\xBF\xBD", 3);
            i += 2;
        }
    }
    return s;
}

// JSON.stringify writes such a half as an escape on its own (\ud83d), and nlohmann's parser then
// refuses the whole text. Each becomes \ufffd, in place.
inline std::string json_from_js(std::string s) {
    auto code = [&](size_t i) -> int {   // of "\uXXXX" at i, or -1
        if (i + 6 > s.size() || s[i] != '\\' || s[i + 1] != 'u') return -1;
        int v = 0;
        for (size_t k = i + 2; k < i + 6; k++) {
            char c = s[k];
            int d = c >= '0' && c <= '9' ? c - '0' : (c | 0x20) >= 'a' && (c | 0x20) <= 'f' ? (c | 0x20) - 'a' + 10 : -1;
            if (d < 0) return -1;
            v = v * 16 + d;
        }
        return v;
    };
    for (size_t i = 0; i < s.size();) {
        const void* at = memchr(s.data() + i, '\\', s.size() - i);
        if (!at) break;
        i = (size_t)((const char*)at - s.data());
        int c = code(i);
        if (c < 0) { i += 2; continue; }   // another escape, "\\" among them
        if (c >= 0xD800 && c <= 0xDBFF) {
            int low = code(i + 6);
            if (low >= 0xDC00 && low <= 0xDFFF) { i += 12; continue; }
        }
        if (c >= 0xD800 && c <= 0xDFFF) memcpy(&s[i], "\\ufffd", 6);
        i += 6;
    }
    return s;
}

// JSON without the NULs in its texts (\u0000, the only way JSON writes one). For what plugins hand to Phoenix on Linux:
// it sends names on over D-Bus (notifications, screen readers), which closes the connection at one.
inline std::string json_without_nul(std::string s) {
    constexpr const char* kNul = "\\u0000";
    size_t at = s.find(kNul), to = 0, from = 0;   // [from, at) is kept and goes to `to`
    if (at == std::string::npos) return s;
    for (; at != std::string::npos; at = s.find(kNul, at)) {
        size_t slashes = 0;   // before it: an odd number, and this backslash is the second of a pair
        while (slashes < at - from && s[at - slashes - 1] == '\\') slashes++;
        if (slashes % 2) { at++; continue; }
        memmove(&s[to], &s[from], at - from);
        to += at - from;
        from = at += 6;
    }
    memmove(&s[to], s.data() + from, s.size() - from);
    s.resize(to + s.size() - from);
    return s;
}

// Any bytes (a line of the log): what is not UTF-8 becomes U+FFFD.
inline std::string utf8_repair(const std::string& s) {
    std::string out;
    out.reserve(s.size());
    for (size_t i = 0; i < s.size();) {
        unsigned char c = (unsigned char)s[i];
        size_t n = c < 0x80 ? 1 : c >= 0xc2 && c <= 0xdf ? 2 : (c & 0xf0) == 0xe0 ? 3 : c >= 0xf0 && c <= 0xf4 ? 4 : 0;
        bool ok = n && i + n <= s.size();
        for (size_t k = 1; ok && k < n; k++) ok = ((unsigned char)s[i + k] & 0xc0) == 0x80;
        if (ok && n > 2) {   // too long a form, half a surrogate pair, or past the last character
            unsigned char d = (unsigned char)s[i + 1];
            ok = !(c == 0xe0 && d < 0xa0) && !(c == 0xed && d >= 0xa0) && !(c == 0xf0 && d < 0x90) && !(c == 0xf4 && d >= 0x90);
        }
        if (ok) { out.append(s, i, n); i += n; }
        else { out += "\xEF\xBF\xBD"; i++; }
    }
    return out;
}
