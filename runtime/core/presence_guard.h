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
// What it says about a frame: nothing to leave out (it can go as it is), left out (in to), or not readable: a plugin can
// make one (half an emoji, which JSON.stringify writes and this doesn't take), Discord doesn't.
enum class Bare { nothing, made, unreadable };
inline Bare bare(int op, const std::string& frame, std::string& to) {
    json f = json::parse(frame, nullptr, false);
    if (f.is_discarded()) return Bare::unreadable;
    if (!f.is_object() || !f.contains("d") || !f["d"].is_object()) return Bare::nothing;
    json* p = &f["d"];
    if (op == 2) {
        if (!p->contains("presence") || !(*p)["presence"].is_object()) return Bare::nothing;
        p = &(*p)["presence"];
    }
    if (!p->contains("activities") || (*p)["activities"].is_null() || (*p)["activities"].empty()) return Bare::nothing;
    (*p)["activities"] = json::array();
    to = text_of(f);
    return Bare::made;
}
}  // namespace presence_guard
