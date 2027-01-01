#pragma once
// A file in the plugins folder that Cinder doesn't run because it has its own plugin for that: what is said about Cinder's,
// and whether there is a button for it. That depends on this Discord: a plugin that can do nothing on Linux yet has no
// button. The button only turns Cinder's own plugin on, as its switch does. No Phoenix in here: test/user_plugins_test.cpp.
#include <algorithm>
#include <string>
#include <vector>

namespace own_instead {

// One of Cinder's own, as the Plugins page has it now (PluginDef).
struct Mine {
    std::string name;
    bool there = false;      // it is on the page
    bool users = false;      // ... but a file of the user's has its place
    bool required = false, on = false;
    std::string off{}, part{}, note{};
};
enum class How : int { Same, Alike, Partly };   // the same plugin, one for the same thing, one for a part of it
struct Offer {
    std::vector<std::string> lines;
    std::string button;   // "" for none
};

inline constexpr size_t kLacks = 4;   // lines of what one lacks on this system
inline constexpr size_t kMost = 5;    // plugins of Cinder's on one card

inline Offer offer(const Mine& m, How how) {
    Offer o;
    const std::string has = how == How::Same ? "Cinder has its own " + m.name : how == How::Alike ? "Cinder has a plugin for the same thing: " + m.name : "Cinder has a plugin for a part of it: " + m.name;
    auto say = [&](const std::string& more) { o.lines.push_back(has + "." + more); return o; };
    if (!m.there) return say("");
    if (m.users) return say(" Another file in your plugins folder takes its place.");
    if (!m.off.empty()) {   // (absentLine and offLine in js/cinder.js)
        const bool nothing = m.off.compare(0, 5, "Does ") == 0, off = m.off.compare(0, 4, "Off ") == 0;
        if (!nothing && !off) return say(" It can't be turned on here: " + m.off);
        o.lines.push_back(has + ", but it " + (nothing ? "d" : "is o") + m.off.substr(1) + (m.off.back() == '.' ? "" : "."));
        return o;
    }
    if (m.required) return say(" It is always on.");
    if (m.on) say(" It's already on.");
    else say(" You can turn it on here."), o.button = "Turn On Cinder's " + m.name;
    if (m.part.empty()) return o;
    std::string part = m.part.substr(0, m.part.find(": see its page"));   // (partLine)
    o.lines.push_back(part + ":");
    size_t left = 0, n = 0;
    for (size_t at = 0; at < m.note.size();) {
        const size_t end = std::min(m.note.find('\n', at), m.note.size());
        if (end > at) { if (n++ < kLacks) o.lines.push_back("\u2022 " + m.note.substr(at, end - at)); else left++; }
        at = end + 1;
    }
    if (!n) o.lines.back() = part + ".";
    if (left) o.lines.push_back("and " + std::to_string(left) + " more");
    return o;
}

}  // namespace own_instead
