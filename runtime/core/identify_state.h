#pragma once
// What an IDENTIFY asks for (core/ready_watch.h SessionAsk): everything, or what Phoenix has not
// cached. Phoenix identifies with the versions of what it has cached (client_state:
// guild_versions, private_channels_version, read_state_version, highest_last_message_id), and
// Discord's READY then leaves those out. The core asks for everything instead, as a client without a
// cache does (identify_full). Read from the frame that leaves, after any rewrite; nothing of it is kept.
#include <string>
#include "core/ready_watch.h"
#include "json.hpp"

inline SessionAsk identify_asks(const std::string& frame) {
    using json = nlohmann::json;
    const json f = json::parse(frame, nullptr, false);
    if (!f.is_object() || !f.contains("d") || !f["d"].is_object()) return SessionAsk::cached;   // can't tell: not all
    const json& d = f["d"];
    if (!d.contains("client_state") || d["client_state"].is_null()) return SessionAsk::all;   // no cache to name
    const json& cs = d["client_state"];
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

// IDENTIFY changed to ask for everything, or the plugins' stores would lack what Discord has cached
// until the next login (js/cinder/stores.js). "" when it has no client_state: it goes as it came.
inline std::string identify_full(const std::string& frame) {
    using json = nlohmann::ordered_json;   // (the frame begins with its op, as Discord's own)
    json f = json::parse(frame, nullptr, false);
    if (!f.is_object() || !f.contains("d") || !f["d"].is_object() || !f["d"].contains("client_state") ||
        !f["d"]["client_state"].is_object())
        return {};
    json& cs = f["d"]["client_state"];
    cs.erase("private_channels_version");
    cs["guild_versions"] = json::object();
    cs["read_state_version"] = 0;
    cs["highest_last_message_id"] = "0";
    return f.dump(-1, ' ', false, json::error_handler_t::replace);
}
