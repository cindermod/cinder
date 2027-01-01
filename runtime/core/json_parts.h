#pragma once
// Puts new values into a JSON text and leaves the rest as it is, without building it anew. For the rewrite of READY (up to
// 15 MB on a big account), of which plugins change a little: cinder.js answers with those parts (onlyChanged in @api/Gateway).
// Tested by test/json_parts_test.cpp.
#include <map>
#include <string>
#include <string_view>
#include "core/token_guard.h"

namespace json_parts {
struct Node {
    std::string_view value;   // the new one, "" for a place on the way to others
    std::map<std::string, Node, std::less<>> kids;
    bool found = false;
};
namespace detail {
using token_guard::detail::key_name;
using token_guard::detail::space;
using token_guard::detail::string_end;
using token_guard::detail::value_end;
constexpr size_t npos = std::string_view::npos;

// Calls each(i) for every element of the array at i, which returns its end or npos. Returns the array's end, or npos.
template <class F>
size_t elements(std::string_view s, size_t i, F&& each) {
    if (i >= s.size() || s[i] != '[') return npos;
    i = space(s, i + 1);
    if (i < s.size() && s[i] == ']') return i + 1;
    while (i < s.size()) {
        const size_t end = each(i);
        if (end == npos) return npos;
        i = space(s, end);
        if (i < s.size() && s[i] == ']') return i + 1;
        if (i >= s.size() || s[i] != ',') return npos;
        i = space(s, i + 1);
    }
    return npos;
}
// The same for an object's members: each(name, i), i where the value starts.
template <class F>
size_t members(std::string_view s, size_t i, F&& each) {
    if (i >= s.size() || s[i] != '{') return npos;
    i = space(s, i + 1);
    if (i < s.size() && s[i] == '}') return i + 1;
    while (i < s.size() && s[i] == '"') {
        const size_t e = string_end(s, i);
        if (e == npos) return npos;
        const std::string name = key_name(s.substr(i, e - i));
        i = space(s, e);
        if (i >= s.size() || s[i] != ':') return npos;
        const size_t end = each(name, space(s, i + 1));
        if (end == npos) return npos;
        i = space(s, end);
        if (i < s.size() && s[i] == '}') return i + 1;
        if (i >= s.size() || s[i] != ',') return npos;
        i = space(s, i + 1);
    }
    return npos;
}
// [["guilds",3,"name"],"new",["user"],{...}]: a place and its value in turn.
inline bool read(std::string_view list, Node* root) {
    Node* at = nullptr;
    const size_t end = elements(list, space(list, 0), [&](size_t i) {
        if (at) {
            const size_t e = value_end(list, i);
            if (e == npos) return npos;
            at->value = list.substr(i, e - i);
            at = nullptr;
            return e;
        }
        at = root;
        return elements(list, i, [&](size_t k) {
            const size_t e = value_end(list, k);
            if (e != npos) at = &at->kids[list[k] == '"' ? key_name(list.substr(k, e - k)) : std::string(list.substr(k, e - k))];
            return e;
        });
    });
    return end != npos && !at && space(list, end) == list.size() && root->value.empty() && !root->kids.empty();
}
struct Writer {
    std::string_view s;
    std::string* out;
    size_t copied = 0;
    size_t value(size_t i, Node& node) {   // returns the value's end, or npos
        if (node.found) return npos;       // (a name twice in one object: not clear which one counts)
        node.found = true;
        if (!node.value.empty()) {
            const size_t end = value_end(s, i);
            if (end == npos) return npos;
            out->append(s.substr(copied, i - copied)).append(node.value);
            return copied = end;
        }
        auto each = [&](std::string_view name, size_t at) {
            const auto kid = node.kids.find(name);
            return kid == node.kids.end() ? value_end(s, at) : value(at, kid->second);
        };
        size_t n = 0;
        if (i < s.size() && s[i] == '[') return elements(s, i, [&](size_t at) { return each(std::to_string(n++), at); });
        return members(s, i, each);
    }
};
inline bool all_found(const Node& node) {
    if (!node.found) return false;
    if (node.value.empty()) for (const auto& [name, kid] : node.kids) if (!all_found(kid)) return false;
    return true;
}
}  // namespace detail

// `text` with the values of `parts` put in. False, and nothing in *out, when a part has no place in it or one of the two isn't clear.
inline bool put(std::string_view text, std::string_view parts, std::string* out) {
    using namespace detail;
    Node root;
    out->clear();
    if (!read(parts, &root)) return false;
    out->reserve(text.size() + parts.size() / 8);
    Writer w{text, out};
    const size_t end = w.value(space(text, 0), root);
    if (end == npos || space(text, end) != text.size() || !all_found(root)) { out->clear(); return false; }
    out->append(text.substr(w.copied));
    return true;
}
}  // namespace json_parts
