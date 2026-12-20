// The first or last `n` items of a JSON array, as JSON: "[a,b,c,d]" with n=2 gives "[a,b]"
// (json_array_head) or "[c,d]" (json_array_tail). Returns false (and leaves *out alone) when the
// text is not an array, has no more than n items, or doesn't end where its outer array closes (only
// whitespace after): a body cut short or with something after it stays as it is rather than turning
// into a valid-looking shorter page. Strings (with their escapes) and nested values are skipped
// whole; nothing is parsed further, so the items are copied byte for byte.
// Discord's message pages are newest first (its docs: "from newest to oldest"), so a raised `limit`
// is undone with the head for a page before a message (or the newest page), and with the tail for a
// page after one: the messages next to the anchor are at the end there.
#pragma once
#include <cstddef>
#include <string>
#include <vector>

inline bool json_array_cut(const std::string& s, size_t n, bool tail, std::string* out) {
    size_t i = 0, len = s.size();
    auto is_ws = [&](size_t k) { return s[k] == ' ' || s[k] == '\t' || s[k] == '\n' || s[k] == '\r'; };
    auto ws = [&] { while (i < len && is_ws(i)) i++; };
    ws();
    if (n == 0 || i >= len || s[i] != '[') return false;
    i++;
    ws();
    if (i < len && s[i] == ']') return false;   // empty
    // Top-level commas: past n of them there are more than n items. The head needs only the n-th;
    // the tail needs all (the item count is only known at the end).
    std::vector<size_t> commas;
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
            if (depth > 0) { depth--; continue; }
            // The outer array closes.
            if (c != ']' || commas.size() < n) return false;   // "}" there, or no more than n items
            size_t close = i;
            i++;
            ws();
            if (i != len) return false;   // something after the array
            if (!tail) {
                size_t end = commas[n - 1];
                while (end > 0 && is_ws(end - 1)) end--;
                *out = s.substr(0, end) + "]";
            } else {
                size_t start = commas[commas.size() - n] + 1, end = close;
                while (start < end && is_ws(start)) start++;
                while (end > start && is_ws(end - 1)) end--;
                *out = "[" + s.substr(start, end - start) + "]";
            }
            return true;
        } else if (c == ',' && depth == 0) {
            commas.push_back(i);
        }
    }
    return false;   // unterminated
}

inline bool json_array_head(const std::string& s, size_t n, std::string* out) { return json_array_cut(s, n, false, out); }
inline bool json_array_tail(const std::string& s, size_t n, std::string* out) { return json_array_cut(s, n, true, out); }
