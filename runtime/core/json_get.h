#pragma once
// Fields of JSON Cinder did not write itself: theme files, settings.json, what a plugin gave. Read by
// their type, never thrown at: nlohmann's value() throws when the key is there with another type, and
// an exception that leaves one of Cinder's threads or hooks ends Discord.
#include <string>
#include <string_view>
#include <utility>
#include "json.hpp"

// How deep the lists and objects of a text of JSON lie in each other, at most. nlohmann copies, compares and writes a value
// by calling itself for each level, so one with a hundred thousand of them uses up the thread's stack and ends Discord.
constexpr int kJsonFileDepth = 500;    // a file
constexpr int kJsonValueDepth = 400;   // one value that is put into such a file: what was saved can be read again
inline bool json_too_deep(std::string_view text, int most) {
    int depth = 0;
    for (size_t i = 0; i < text.size(); i++) {
        const char c = text[i];
        if (c == '"') { for (i++; i < text.size() && text[i] != '"'; i++) if (text[i] == '\\') i++; }
        else if (c == '[' || c == '{') { if (++depth > most) return true; }
        else if (c == ']' || c == '}') depth--;
    }
    return false;
}

// A file of JSON that somebody may have edited. Discarded (is_discarded, and no kind of value) when it isn't JSON or too deep.
inline nlohmann::json json_file(const std::string& text, bool comments = false) {
    if (json_too_deep(text, kJsonFileDepth)) return nlohmann::json(nlohmann::json::value_t::discarded);
    return nlohmann::json::parse(text, nullptr, false, comments);
}

// The string at key, else def (also when j is not an object, or the value not a string).
inline std::string json_str(const nlohmann::json& j, const char* key, std::string def = {}) {
    if (!j.is_object()) return def;
    auto it = j.find(key);
    return it != j.end() && it->is_string() ? it->get<std::string>() : std::move(def);
}

// The bool at key, else def.
inline bool json_bool(const nlohmann::json& j, const char* key, bool def = false) {
    if (!j.is_object()) return def;
    auto it = j.find(key);
    return it != j.end() && it->is_boolean() ? it->get<bool>() : def;
}
