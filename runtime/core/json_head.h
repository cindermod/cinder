// The first `n` items of a JSON array, as JSON: "[a,b,c,d]" with n=2 gives "[a,b]". Returns false
// (and leaves *out alone) when the text is not an array, has no more than n items, or doesn't end
// where its outer array closes (only whitespace after): a body cut short or with something after
// it stays as it is rather than turning into a valid-looking shorter page. Strings (with their
// escapes) and nested values are skipped whole; nothing is parsed further, so the items are copied
// byte for byte.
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
    size_t items = 0, cut = std::string::npos;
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
            if (depth == 0) {   // the outer array closes
                if (c != ']' || cut == std::string::npos) return false;   // "}" there, or no more than n items
                i++;
                ws();
                if (i != len) return false;   // something after the array
                *out = s.substr(0, cut) + "]";
                return true;
            }
            depth--;
        } else if (c == ',' && depth == 0 && cut == std::string::npos && ++items == n) {
            cut = i;
            while (cut > 0 && (s[cut - 1] == ' ' || s[cut - 1] == '\t' || s[cut - 1] == '\n' || s[cut - 1] == '\r')) cut--;
        }
    }
    return false;   // unterminated
}
