// The first `n` items of a JSON array, as JSON: "[a,b,c,d]" with n=2 gives "[a,b]". Returns false
// (and leaves *out alone) when the text is not an array or has no more than n items, so the text
// stays as it is. Strings (with their escapes) and nested values are skipped whole; nothing is
// parsed further, so the items are copied byte for byte.
#pragma once
#include <cstddef>
#include <string>

inline bool json_array_head(const std::string& s, size_t n, std::string* out) {
    size_t i = 0, len = s.size();
    auto ws = [&] { while (i < len && (s[i] == ' ' || s[i] == '\t' || s[i] == '\n' || s[i] == '\r')) i++; };
    ws();
    if (i >= len || s[i] != '[') return false;
    i++;
    ws();
    if (i < len && s[i] == ']') return false;   // empty
    size_t items = 0;
    int depth = 0;
    for (; i < len; i++) {
        char c = s[i];
        if (c == '"') {
            for (i++; i < len && s[i] != '"'; i++)
                if (s[i] == '\\') i++;
            if (i >= len) return false;
        } else if (c == '[' || c == '{') {
            depth++;
        } else if (c == ']' || c == '}') {
            if (depth == 0) return false;   // the outer array ended: no more than n items
            depth--;
        } else if (c == ',' && depth == 0) {
            if (++items == n) {
                size_t end = i;
                while (end > 0 && (s[end - 1] == ' ' || s[end - 1] == '\t' || s[end - 1] == '\n' || s[end - 1] == '\r')) end--;
                *out = s.substr(0, end) + "]";
                return true;
            }
        }
    }
    return false;   // unterminated
}
