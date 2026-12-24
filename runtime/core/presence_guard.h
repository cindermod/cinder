#pragma once
// What the core sends itself when the plugins couldn't look at a command in time (core/js.cpp cinder_js_gateway_send).
#include <string>
#include <string_view>
#include <vector>
#include "core/token_guard.h"
#include "json.hpp"

namespace presence_guard {
using json = nlohmann::json;

// A presence (IDENTIFY's, or a presence update) that a protecting plugin (IgnoreActivities, GameActivityToggle) should
// have checked: without any activities. What was allowed before says nothing about now: the rules, the account or what the
// activity shows may have changed. The status stays as it came, so that Invisible never waits.
// What it says about a frame: nothing to leave out (it can go as it is), left out (in to), or not readable: a plugin can
// make one (half an emoji, which JSON.stringify writes and this doesn't take), Discord doesn't.
// Only the presence is read, and only its activities change: the rest of the frame stays byte for byte.
enum class Bare { nothing, made, unreadable };
inline Bare bare(int op, const std::string& frame, std::string& to) {
    std::vector<token_guard::Member> in, all;
    if (!token_guard::in_d(frame, op == 2 ? "presence" : "activities", &in)) return Bare::unreadable;
    if (op == 2) {
        for (const token_guard::Member& p : in) {
            std::vector<token_guard::Member> v;
            if (frame[p.at] != '{') continue;
            if (!json::accept(frame.begin() + p.at, frame.begin() + p.end) || !token_guard::members(frame, p.at, {"activities"}, &v)) return Bare::unreadable;
            all.insert(all.end(), v.begin(), v.end());
        }
    } else all = std::move(in);
    to.clear();
    std::string made = frame;
    bool any = false;
    for (size_t i = all.size(); i-- > 0;) {   // from the back, so what is in front stays where it is
        const json a = json::parse(frame.begin() + all[i].at, frame.begin() + all[i].end, nullptr, false);
        if (a.is_discarded()) return Bare::unreadable;
        if (a.empty()) continue;   // (null too)
        made.replace(all[i].at, all[i].end - all[i].at, "[]");
        any = true;
    }
    if (!any) return Bare::nothing;
    to = std::move(made);
    return Bare::made;
}
}  // namespace presence_guard
