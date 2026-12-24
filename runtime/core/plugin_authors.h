// The Discord ids of a plugin's authors, as js/cinder.js (describe) hands them over: "authorIds", as many as "authors",
// each the id as text or "" for none. Anybody can write any id into a plugin, and those of a user plugin come back from a
// file, so they are read again here. Pure logic, so test/plugin_authors_test.cpp can run it.
#pragma once
#include <cstdint>
#include <string>
#include <string_view>
#include <vector>
#include "json.hpp"
#include "core/plugin_notes.h"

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

// The authors as Cinder's pages show them. A user plugin can have any number of them with any text in them, so of those the
// names are cleaned and only the first are kept. Throws nlohmann's exception for a name that isn't text.
struct ShownAuthors {
    std::vector<std::string> names;
    std::vector<uint64_t> ids;   // as many as names
    size_t more = 0;             // how many were left out
};
constexpr size_t kShownAuthors = 20;
inline ShownAuthors read_authors(const nlohmann::json& plugin, bool user) {
    ShownAuthors out;
    const nlohmann::json& list = plugin.at("authors");
    out.ids = read_author_ids(plugin, list.size());
    for (const nlohmann::json& a : list) {
        if (user && out.names.size() == kShownAuthors) { out.more++; continue; }
        const std::string name = a.get<std::string>();
        out.names.push_back(user ? plugin_notes::short_name(name) : name);
    }
    out.ids.resize(out.names.size());
    return out;
}

// Discord's page of a person, "" for no id. Only ever opened by a click (ui/native_page.cpp).
inline std::string author_profile_url(uint64_t id) { return id ? "https://discord.com/users/" + std::to_string(id) : std::string(); }

// A name on a settings page that can be clicked, as the 48 bits its press and hover listeners give back: the banner's credits
// count from 0, an author is bit 47 with the plugin and the author.
constexpr uint64_t kAuthorLink = 1ull << 47;
constexpr uint64_t author_link(size_t plugin, size_t author) {
    return plugin < 1u << 24 && author < 1u << 16 ? kAuthorLink | (uint64_t)plugin << 16 | (uint64_t)author : 0;
}
constexpr bool is_author_link(uint64_t link) { return (link & kAuthorLink) != 0; }
constexpr size_t author_link_plugin(uint64_t link) { return (size_t)(link >> 16 & 0xffffff); }
constexpr size_t author_link_author(uint64_t link) { return (size_t)(link & 0xffff); }

// How many of the names from at on go on one line (a row doesn't wrap): up to width bytes, at least one.
inline size_t authors_on_line(const std::vector<const char*>& names, size_t at, size_t width) {
    size_t n = 0;
    for (size_t used = 0; at + n < names.size(); n++) {
        used += std::string_view(names[at + n]).size() + 2;
        if (n && used > width) break;
    }
    return n;
}
