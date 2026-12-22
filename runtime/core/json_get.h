#pragma once
// Fields of JSON Cinder did not write itself: theme files, settings.json, what a plugin gave. Read by
// their type, never thrown at: nlohmann's value() throws when the key is there with another type, and
// an exception that leaves one of Cinder's threads or hooks ends Discord.
#include <string>
#include <utility>
#include "json.hpp"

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
