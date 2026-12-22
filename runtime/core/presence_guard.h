#pragma once
// What the core sends itself when the plugins couldn't look at a command in time (core/js.cpp cinder_js_gateway_send).
#include <string>
#include "json.hpp"

namespace presence_guard {
using json = nlohmann::ordered_json;   // (the frame begins with its op, as Discord's own)
inline std::string text_of(const json& f) { return f.dump(-1, ' ', false, json::error_handler_t::replace); }

// A presence (IDENTIFY's, or a presence update) that a protecting plugin (IgnoreActivities, GameActivityToggle) should
// have checked: without any activities. What was allowed before says nothing about now: the rules, the account or what the
// activity shows may have changed. The status stays as it came, so that Invisible never waits.
// "" when there are no activities in it: it can go as it is.
inline std::string bare(int op, const std::string& frame) {
    json f = json::parse(frame, nullptr, false);
    if (!f.is_object() || !f.contains("d") || !f["d"].is_object()) return {};
    json* p = &f["d"];
    if (op == 2) {
        if (!p->contains("presence") || !(*p)["presence"].is_object()) return {};
        p = &(*p)["presence"];
    }
    if (!p->contains("activities") || !(*p)["activities"].is_array() || (*p)["activities"].empty()) return {};
    (*p)["activities"] = json::array();
    return text_of(f);
}

// IDENTIFY as js/cinder/stores.js changes it: asks for everything, or the stores would lack what Discord has cached until
// the next login. "" when it has no client_state.
inline std::string identify_full(const std::string& frame) {
    json f = json::parse(frame, nullptr, false);
    if (!f.is_object() || !f.contains("d") || !f["d"].is_object() || !f["d"].contains("client_state") || !f["d"]["client_state"].is_object()) return {};
    json& cs = f["d"]["client_state"];
    cs.erase("private_channels_version");
    cs["guild_versions"] = json::object();
    cs["read_state_version"] = 0;
    cs["highest_last_message_id"] = "0";
    return text_of(f);
}
}  // namespace presence_guard
