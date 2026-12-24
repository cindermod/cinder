#pragma once
// Windows ARM64 (core/js.cpp): which of describe()'s plugins can't run here, and why, for their cards. describe() is
// the plugins' own list, which a user's plugin file can change before it is read, so an entry that isn't what is
// expected is left out and the others go on: this runs on Cinder's start thread, where an exception nobody catches
// ends Discord at every start. Plain C++, so test/arm64_reasons_test.cpp checks it on any machine.
#include "json.hpp"
#include <cstddef>
#include <string>

namespace arm64_reasons {

inline const char* const kNotYet = "Not available on Windows ARM64 yet";

// Whether plugin p of describe() can't run here (unusable: a part it needs isn't ported, or not on), and then why,
// from its notes. Throws nlohmann::json's exceptions for an entry of another shape.
inline bool off(const nlohmann::json& p, std::string& why) {
    why.clear();
    if (!p.value("unusable", false)) return false;
    if (p.contains("notes") && p["notes"].is_array())
        for (const nlohmann::json& n : p["notes"])
            if (n.is_string()) why += (why.empty() ? "" : "\n") + n.get<std::string>();
    if (why.empty()) why = kNotYet;
    return true;
}

// set(name, why or nullptr) for each plugin of list that has a name; how many were left out.
template <class Set>
size_t each(const nlohmann::json& list, Set set) {
    if (!list.is_array()) return 0;
    size_t left_out = 0;
    for (const nlohmann::json& p : list) try {
        const std::string name = p.value("name", std::string());
        std::string why;
        const bool is_off = off(p, why);
        if (name.empty()) { left_out++; continue; }
        set(name, is_off ? &why : nullptr);
    } catch (const nlohmann::json::exception&) {
        left_out++;
    }
    return left_out;
}

}  // namespace arm64_reasons
