#pragma once
// The search on the Plugins page: which plugins it shows, and in what order.
// No Discord in here: test/plugin_search_test.cpp runs it.
#include <cctype>
#include <string>

namespace plugin_search {

inline std::string lower(std::string s) {
    for (char& c : s) c = (char)std::tolower((unsigned char)c);
    return s;
}

// 0: the plugin's name is what was typed, 1: the name has it, 2: only the description has it, -1: not found.
// With nothing typed every plugin is a 0, so they stay in the order of their names.
inline int place(const char* name, const char* description, const std::string& typed) {
    if (typed.empty()) return 0;
    const std::string q = lower(typed), n = lower(name ? name : "");
    if (n == q) return 0;
    if (n.find(q) != std::string::npos) return 1;
    return lower(description ? description : "").find(q) != std::string::npos ? 2 : -1;
}

}  // namespace plugin_search
