// The Discord ids of a plugin's authors, as js/cinder.js (describe) hands them over: "authorIds", as many as "authors",
// each the id as text or "" for none. Anybody can write any id into a plugin, and those of a user plugin come back from a
// file, so they are read again here. Pure logic, so test/plugin_authors_test.cpp can run it.
#pragma once
#include <cstdint>
#include <string>
#include <string_view>
#include <vector>
#include "json.hpp"

// 0 for anything that isn't a Discord id: 17 to 20 digits that fit.
inline uint64_t parse_author_id(std::string_view s) {
    if (s.size() < 17 || s.size() > 20 || s[0] == '0') return 0;
    uint64_t v = 0;
    for (char c : s) {
        if (c < '0' || c > '9') return 0;
        uint64_t d = (uint64_t)(c - '0');
        if (v > (UINT64_MAX - d) / 10) return 0;
        v = v * 10 + d;
    }
    return v;
}

// One id for each of the count authors, 0 for none. A list of another length says nothing about who is who.
inline std::vector<uint64_t> read_author_ids(const nlohmann::json& plugin, size_t count) {
    std::vector<uint64_t> ids(count, 0);
    if (!plugin.is_object()) return ids;
    auto f = plugin.find("authorIds");
    if (f == plugin.end() || !f->is_array() || f->size() != count) return ids;
    for (size_t i = 0; i < count; i++)
        if ((*f)[i].is_string()) ids[i] = parse_author_id((*f)[i].get_ref<const std::string&>());
    return ids;
}
