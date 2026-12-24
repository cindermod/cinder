#pragma once
// What an IDENTIFY asks for (core/ready_watch.h SessionAsk): everything, or what Phoenix has not
// cached. Phoenix identifies with the versions of what it has cached (client_state:
// guild_versions, private_channels_version, read_state_version, highest_last_message_id), and
// Discord's READY then leaves those out. The core asks for everything instead, as a client without a
// cache does (identify_full). Read from the frame that leaves, after any rewrite; nothing of it is kept.
// Only the parts named here are read or changed: the rest of the frame, the token too, stays byte for byte.
#include <string>
#include <string_view>
#include <vector>
#include "core/ready_watch.h"
#include "core/token_guard.h"
#include "json.hpp"

inline nlohmann::json identify_part(std::string_view frame, const token_guard::Member& m) {
    return nlohmann::json::parse(frame.begin() + m.at, frame.begin() + m.end, nullptr, false);
}

// Whether one client_state (or none: null) names nothing that is cached.
inline SessionAsk client_state_asks(const nlohmann::json& cs) {
    using json = nlohmann::json;
    if (cs.is_null()) return SessionAsk::all;   // no cache to name
    if (!cs.is_object()) return SessionAsk::cached;
    // A version of "nothing cached": absent, null, 0 or "0" (what identify_full sends).
    auto none = [&](const char* k) {
        if (!cs.contains(k) || cs[k].is_null()) return true;
        const json& v = cs[k];
        if (v.is_number_integer()) return v.get<long long>() <= 0;
        if (v.is_string()) return v.get<std::string>() == "0";
        return false;
    };
    const bool guilds = !cs.contains("guild_versions") || cs["guild_versions"].is_null() ||
                        (cs["guild_versions"].is_object() && cs["guild_versions"].empty());
    return guilds && none("private_channels_version") && none("read_state_version") && none("highest_last_message_id")
               ? SessionAsk::all
               : SessionAsk::cached;
}

inline SessionAsk identify_asks(std::string_view frame) {
    std::vector<token_guard::Member> v;
    token_guard::Frame f;
    if (!token_guard::read_frame(frame, &f) || f.d.empty() || frame[f.d[0]] != '{' || !token_guard::in_d(frame, "client_state", &v))
        return SessionAsk::cached;   // can't tell: not all
    for (const token_guard::Member& m : v) if (client_state_asks(identify_part(frame, m)) != SessionAsk::all) return SessionAsk::cached;
    return SessionAsk::all;
}

// d.capabilities, 0 for none (macOS logs which of its bits a plugin changed).
inline unsigned long long identify_capabilities(std::string_view frame) {
    std::vector<token_guard::Member> v;
    if (!token_guard::in_d(frame, "capabilities", &v) || v.empty()) return 0;
    const nlohmann::json c = identify_part(frame, v.back());
    return c.is_number_integer() ? c.get<unsigned long long>() : 0;
}

// IDENTIFY changed to ask for everything, or the plugins' stores would lack what Discord has cached
// until the next login (js/cinder/stores.js). "" when it has no client_state: it goes as it came.
inline std::string identify_full(const std::string& frame) {
    using json = nlohmann::ordered_json;
    std::vector<token_guard::Member> v;
    if (!token_guard::in_d(frame, "client_state", &v)) return {};
    std::string to = frame;
    bool any = false;
    for (size_t i = v.size(); i-- > 0;) {   // from the back, so what is in front stays where it is
        json cs = json::parse(frame.begin() + v[i].at, frame.begin() + v[i].end, nullptr, false);
        if (!cs.is_object()) continue;
        cs.erase("private_channels_version");
        cs["guild_versions"] = json::object();
        cs["read_state_version"] = 0;
        cs["highest_last_message_id"] = "0";
        to.replace(v[i].at, v[i].end - v[i].at, cs.dump(-1, ' ', false, json::error_handler_t::replace));
        any = true;
    }
    return any ? to : std::string();
}
