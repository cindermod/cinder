#pragma once
// What goes out in place of a presence that a protecting plugin (IgnoreActivities, GameActivityToggle) should have checked
// and couldn't: it hadn't started, failed, or the time was over (core/js.cpp cinder_js_gateway_send). Never the activities
// as they came: only those that were let through last time, and none at a login (another account, or nothing sent yet).
// The status stays as it came, so that Invisible never waits.
#include <algorithm>
#include <string>
#include <vector>
#include "json.hpp"

class PresenceGuard {
    using json = nlohmann::ordered_json;   // (the frame begins with its op, as Discord's own)

public:
    // A command that went through the plugins, as it is sent.
    void allowed(int op, const std::string& frame) {
        json f = json::parse(frame, nullptr, false);
        json* p = presence(op, f);
        if (op == 2) known_.clear();
        if (!p) return;
        known_.clear();
        for (const json& a : (*p)["activities"]) known_.push_back(key(a));
    }
    // One that didn't: the frame to send instead, or "" when it has no activities (it can go as it is).
    std::string held(int op, const std::string& frame) {
        if (op == 2) known_.clear();
        json f = json::parse(frame, nullptr, false);
        json* p = presence(op, f);
        if (!p) return {};
        json kept = json::array();
        for (const json& a : (*p)["activities"])
            if (std::find(known_.begin(), known_.end(), key(a)) != known_.end()) kept.push_back(a);
        (*p)["activities"] = kept;
        return f.dump(-1, ' ', false, json::error_handler_t::replace);
    }

private:
    static json* presence(int op, json& f) {
        if (!f.is_object() || !f.contains("d") || !f["d"].is_object()) return nullptr;
        json* p = &f["d"];
        if (op == 2) {
            if (!p->contains("presence") || !(*p)["presence"].is_object()) return nullptr;
            p = &(*p)["presence"];
        }
        return p->contains("activities") && (*p)["activities"].is_array() ? p : nullptr;
    }
    // The same activity as before, whatever its details say by now.
    static std::string key(const json& a) {
        std::string k;
        for (const char* f : {"type", "application_id", "name"})
            k += (a.is_object() && a.contains(f) ? a[f].dump(-1, ' ', false, json::error_handler_t::replace) : "") + "\n";
        return k;
    }
    std::vector<std::string> known_;
};
