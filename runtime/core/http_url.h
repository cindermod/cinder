#pragma once
// URL checks for Cinder's REST paths and the URLs "url:" HTTP handlers give (core/rest.cpp,
// core/http.cpp), and fetch's header check (core/js.cpp). No Windows or Phoenix pieces, so
// test/http_url_test.cpp tests them as they are.
#include <cctype>
#include <cstdint>
#include <cstring>
#include <string>
#include <utility>
#include <vector>

// The path is appended to Phoenix's API base and the request carries the account's token, so only
// plain API paths are allowed: one leading '/', not "//" (a scheme-relative URL if the base were
// joined rather than appended), no "..", no backslash, whitespace or control characters, and
// only URL path/query characters. Before the query, also no "%2e", "%2f" or "%5c" (either case):
// URL parsers and servers may decode them to '.', '/' and '\', so "%2e%2e" or ".%2e" would be a
// ".." after all. The query may carry them (an encoded URL in a parameter).
inline bool api_path_ok(const std::string& p) {
    if (p.size() < 2 || p.size() > 2048 || p[0] != '/' || p[1] == '/') return false;
    if (p.find("..") != std::string::npos) return false;
    static const char* extra = "-._~/@%?=&+,:;!*'()[]";
    for (unsigned char c : p)
        if (!isalnum(c) && !(c && strchr(extra, c))) return false;   // (strchr finds the NUL too)
    size_t end = p.find('?');
    if (end == std::string::npos) end = p.size();
    for (size_t i = 0; i + 2 < end; i++) {
        if (p[i] != '%') continue;
        char a = p[i + 1], b = (char)(p[i + 2] | 0x20);
        if ((a == '2' && (b == 'e' || b == 'f')) || (a == '5' && b == 'c')) return false;
    }
    return true;
}

// A rewritten URL: an API path (as RestAPI's, api_path_ok) and an optional query of URL
// characters, at most 4 KiB.
inline bool url_ok(const std::string& url) {
    if (url.size() > 4096) return false;
    size_t q = url.find('?');
    std::string path = url.substr(0, q);
    if (!api_path_ok(path)) return false;
    if (q == std::string::npos) return true;
    static const char* extra = "-._~/@%?=&+,:;!*'()[]$";
    for (size_t i = q + 1; i < url.size(); i++) {
        unsigned char c = (unsigned char)url[i];
        if (!isalnum(c) && !(c && strchr(extra, c))) return false;
    }
    return true;
}

// A request header a plugin gives fetch (core/js.cpp n_fetch): the name an RFC 9110 token, the
// value without CR, LF or NUL, so neither can end the header and start another one (or the body).
inline bool header_ok(const std::string& name, const std::string& value) {
    if (name.empty()) return false;
    for (unsigned char c : name)
        if (!isalnum(c) && !strchr("!#$%&'*+-.^_`|~", c ? c : ' ')) return false;
    for (char c : value)
        if (c == '\r' || c == '\n' || c == '\0') return false;
    return true;
}

// One form-encoded query component ('+' is a space, %XX a byte): false on a bad escape.
inline bool form_decode(const std::string& s, std::string* out) {
    out->clear();
    for (size_t i = 0; i < s.size(); i++) {
        char c = s[i];
        if (c == '+') { *out += ' '; continue; }
        if (c != '%') { *out += c; continue; }
        if (i + 2 >= s.size() || !isxdigit((unsigned char)s[i + 1]) || !isxdigit((unsigned char)s[i + 2])) return false;
        *out += (char)std::stoi(s.substr(i + 1, 2), nullptr, 16);
        i += 2;
    }
    return true;
}

// Valid UTF-8 (a Rust String must be) with no control characters.
inline bool text_ok(const std::string& s) {
    for (size_t i = 0; i < s.size();) {
        unsigned char c = (unsigned char)s[i];
        if (c < 0x20 || c == 0x7f) return false;
        if (c < 0x80) { i++; continue; }
        size_t n = c >= 0xc2 && c <= 0xdf ? 1 : c >= 0xe0 && c <= 0xef ? 2 : c >= 0xf0 && c <= 0xf4 ? 3 : 0;
        if (!n || i + n >= s.size()) return false;
        uint32_t cp = c & (0x3f >> n);
        for (size_t k = 1; k <= n; k++) {
            unsigned char d = (unsigned char)s[i + k];
            if ((d & 0xc0) != 0x80) return false;
            cp = cp << 6 | (d & 0x3f);
        }
        if ((n == 2 && cp < 0x800) || (n == 3 && (cp < 0x10000 || cp > 0x10ffff)) || (cp >= 0xd800 && cp <= 0xdfff)) return false;
        i += n + 1;
    }
    return true;
}

// "?k=v&..." as pairs Phoenix's query Vec can hold: at most 32, keys as http.cpp's query_str reads them
// (lowercase parameter names), values text_ok and at most 2 KiB. False when any is not.
inline bool parse_query(const std::string& q, std::vector<std::pair<std::string, std::string>>* out) {
    out->clear();
    size_t i = q.empty() ? 0 : 1;   // after the '?'
    while (i < q.size()) {
        size_t amp = q.find('&', i);
        if (amp == std::string::npos) amp = q.size();
        std::string part = q.substr(i, amp - i), k, v;
        i = amp + 1;
        if (part.empty()) continue;
        size_t eq = part.find('=');
        if (!form_decode(part.substr(0, eq), &k) || !form_decode(eq == std::string::npos ? "" : part.substr(eq + 1), &v)) return false;
        if (k.empty() || k.size() > 64 || v.size() > 2048 || !text_ok(v) || out->size() >= 32) return false;
        for (unsigned char c : k)
            if (!((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_' || c == '-' || c == '.')) return false;
        out->emplace_back(std::move(k), std::move(v));
    }
    return true;
}

// The value of `key` in a "?k=v&..." query (as written, not decoded); false when it has none.
inline bool query_value(const std::string& q, const char* key, std::string* value) {
    size_t kl = strlen(key);
    for (size_t i = 0; i < q.size();) {
        size_t amp = q.find('&', i + 1);
        if (amp == std::string::npos) amp = q.size();
        size_t k = q[i] == '?' || q[i] == '&' ? i + 1 : i;
        if (q.compare(k, kl, key) == 0 && k + kl < q.size() && q[k + kl] == '=') {
            *value = q.substr(k + kl + 1, amp - k - kl - 1);
            return true;
        }
        i = amp;
    }
    return false;
}

// The `limit` of a "?k=v&..." query, a decimal up to 6 digits; 0 when it has none.
inline long query_limit(const std::string& q) {
    std::string v;
    if (!query_value(q, "limit", &v) || v.empty() || v.size() > 6 || v.find_first_not_of("0123456789") != std::string::npos) return 0;
    return std::stol(v);
}
