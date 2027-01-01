// The Discord paths a plugin may open in the client (js.cpp's __native.navigate). Ids are digits only,
// so nothing free-form reaches Phoenix.
#pragma once
#include <cstdint>
#include <string>
#include <vector>

// A Discord id in a path; 0 when it isn't one (or doesn't fit 64 bits).
inline uint64_t navigate_id(const std::string& s) {
    if (s.empty() || s.size() > 20) return 0;
    uint64_t v = 0;
    for (char c : s) {
        if (c < '0' || c > '9') return 0;
        const uint64_t d = (uint64_t)(c - '0');
        if (v > (UINT64_MAX - d) / 10) return 0;
        v = v * 10 + d;
    }
    return v;
}

// /channels/@me, /channels/<guild or @me>/<channel>[/<message>]: goes to Phoenix's link handler.
inline bool navigate_path_ok(const std::string& path) {
    static const std::string kPrefix = "/channels/";
    if (path.compare(0, kPrefix.size(), kPrefix) != 0) return false;
    std::vector<std::string> parts;
    for (size_t i = kPrefix.size();;) {
        size_t j = path.find('/', i);
        parts.push_back(path.substr(i, j == std::string::npos ? std::string::npos : j - i));
        if (j == std::string::npos) break;
        i = j + 1;
    }
    auto id = [](const std::string& s) {
        return !s.empty() && s.size() <= 20 && s.find_first_not_of("0123456789") == std::string::npos;
    };
    if (parts.empty() || parts.size() > 3) return false;
    if (parts[0] != "@me" && !id(parts[0])) return false;
    if (parts.size() == 1) return parts[0] == "@me";   // a server without a channel: Phoenix's route needs one
    for (size_t k = 1; k < parts.size(); k++)
        if (!id(parts[k])) return false;
    return true;
}

// /users/<id>: that user; 0 for any other path.
inline uint64_t navigate_user(const std::string& path) {
    static const std::string kPrefix = "/users/";
    return path.compare(0, kPrefix.size(), kPrefix) == 0 ? navigate_id(path.substr(kPrefix.size())) : 0;
}
