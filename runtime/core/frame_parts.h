#pragma once
// A big gateway event (READY: megabytes) handed to `gateway` handlers in parts (core/js.cpp
// cinder_js_gateway_rewrite, js/cinder.js intercept). FakeNitro changes one field of READY; parsing and
// writing all of it for that kept Discord's gateway thread for half a second. So the payload is cut into
// its members, without parsing them: JavaScript gets the event with a 0 for each big one, reads a big one
// only when a handler looks at it, and answers with the members that changed. Those are put into the
// event as Discord sent it; everything else stays byte for byte.
//
// The answer: "PARTS" + a JSON list of the members that are gone + "\n" + an object of those that changed.
//
// The rules of core/token_guard.h hold here too: in READY, JavaScript gets a placeholder for a new token
// (d.auth_token), and neither that nor d.resume_gateway_url can be changed.
//
// No system or Phoenix pieces, so test/frame_parts_test.cpp runs it as it is.
#include <string>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include <vector>
#include "core/token_guard.h"
#include "json.hpp"

namespace frame_parts {

inline constexpr size_t kBigFrame = 512 * 1024;   // smaller ones go as a whole (js/cinder.js BIG_FRAME)
inline constexpr size_t kBigMember = 16 * 1024;
inline constexpr std::string_view kAnswer = "PARTS";

// A member of the payload: from its key (quoted, as it is written) to the end of its value.
struct Member { std::string name; size_t key, at, end; bool big = false, fixed = false, hidden = false; };
struct Cut {
    std::string_view frame;
    bool ready = false;
    size_t d_at = 0, d_end = 0;
    std::vector<Member> members;
    const Member* find(std::string_view name) const {
        for (const Member& m : members) if (m.name == name) return &m;
        return nullptr;
    }
};

// Goes through the members of the object at `at`: member(key's start, its name, value's start) returns the
// value's end (npos: stop). The object's end, or npos.
template <class Fn>
size_t walk(std::string_view s, size_t at, Fn&& member) {
    using namespace token_guard::detail;
    constexpr size_t npos = std::string_view::npos;
    size_t i = space(s, at);
    if (i >= s.size() || s[i] != '{') return npos;
    i = space(s, i + 1);
    if (i < s.size() && s[i] == '}') return i + 1;
    while (i < s.size() && s[i] == '"') {
        const size_t key = i, e = string_end(s, i);
        if (e == npos) return npos;
        i = space(s, e);
        if (i >= s.size() || s[i] != ':') return npos;
        const size_t end = member(key, key_name(s.substr(key, e - key)), space(s, i + 1));
        if (end == npos) return npos;
        i = space(s, end);
        if (i < s.size() && s[i] == '}') return i + 1;
        if (i >= s.size() || s[i] != ',') return npos;
        i = space(s, i + 1);
    }
    return npos;
}

// False: this event goes as a whole. It isn't big, has no big member, or isn't as Discord writes one (not one
// payload, a member twice, a token in a second place).
inline bool cut(std::string_view frame, bool ready, Cut* out) {
    using token_guard::detail::value_end;
    constexpr size_t npos = std::string_view::npos;
    *out = {frame, ready, 0, 0, {}};
    if (frame.size() < kBigFrame) return false;
    std::unordered_set<std::string> top, names;
    bool ok = true, big = false;
    const size_t end = walk(frame, 0, [&](size_t, const std::string& name, size_t at) {
        ok = ok && top.insert(name).second;
        if (name != "d") return value_end(frame, at);
        out->d_at = at;
        out->d_end = walk(frame, at, [&](size_t key, const std::string& member, size_t v) {
            const size_t e = value_end(frame, v);
            if (e == npos) return e;
            ok = ok && names.insert(member).second;
            Member m{member, key, v, e};
            m.hidden = ready && member == "auth_token" && frame[v] == '"';
            m.fixed = ready && (member == "auth_token" || member == "resume_gateway_url");
            m.big = !m.fixed && e - v >= kBigMember;
            big = big || m.big;
            out->members.push_back(std::move(m));
            return e;
        });
        return out->d_end;
    });
    if (!ok || !big || end == npos || token_guard::detail::space(frame, end) != frame.size()) return false;
    for (const Member& m : out->members) {
        if (!m.hidden) continue;
        const std::string_view secret = frame.substr(m.at + 1, m.end - m.at - 2);
        if (secret.empty()) continue;
        if (frame.substr(0, m.at).find(secret) != npos || frame.substr(m.end).find(secret) != npos) return false;
    }
    return true;
}

// The event for JavaScript: 0 for each big member.
inline std::string small(const Cut& c) {
    std::string s(c.frame.substr(0, c.d_at));
    s += '{';
    for (const Member& m : c.members) {
        if (s.back() != '{') s += ',';
        s += c.frame.substr(m.key, m.at - m.key);
        s += m.big ? std::string_view("0") : m.hidden ? token_guard::kHidden : c.frame.substr(m.at, m.end - m.at);
    }
    s += '}';
    s += c.frame.substr(c.d_end);
    return s;
}
// The names of the big ones, as a JSON list. __native.framePart takes a place in it.
inline std::string big_names(const Cut& c) {
    std::string s = "[";
    for (const Member& m : c.members) {
        if (!m.big) continue;
        if (s.size() > 1) s += ',';
        s += c.frame.substr(m.key, token_guard::detail::string_end(c.frame, m.key) - m.key);
    }
    return s + "]";
}

// Puts the answer into the event. False: it isn't one; Phoenix gets the event as it came.
inline bool splice(const Cut& c, std::string answer, std::string* out) {
    const size_t nl = answer.find('\n');
    if (answer.compare(0, kAnswer.size(), kAnswer) != 0 || nl == std::string::npos) return false;
    token_guard::mend_halves(&answer);   // (never makes it longer or shorter, or a line break)
    const auto gone = nlohmann::json::parse(answer.begin() + (long)kAnswer.size(), answer.begin() + (long)nl, nullptr, false);
    if (!gone.is_array()) return false;
    std::unordered_set<std::string> left_out;
    for (const auto& g : gone) {
        if (!g.is_string()) return false;
        left_out.insert(g.get<std::string>());
    }
    const std::string_view text(answer);
    std::unordered_map<std::string, std::string_view> changed;
    std::vector<std::pair<std::string, std::string_view>> added;   // key and value, as they are written
    const size_t end = walk(text, nl + 1, [&](size_t key, const std::string& name, size_t at) {
        const size_t e = token_guard::detail::value_end(text, at);
        if (e == std::string_view::npos) return e;
        if (c.find(name)) changed[name] = text.substr(at, e - at);
        else added.push_back({name, text.substr(key, e - key)});
        return e;
    });
    if (end != text.size()) return false;
    out->clear();
    out->reserve(c.frame.size() + answer.size());
    *out += c.frame.substr(0, c.d_at);
    *out += '{';
    bool first = true;
    auto comma = [&] { if (!first) *out += ','; first = false; };
    for (const Member& m : c.members) {
        const auto to = m.fixed ? changed.end() : changed.find(m.name);
        if (!m.fixed && to == changed.end() && left_out.count(m.name)) continue;
        comma();
        if (to == changed.end()) *out += c.frame.substr(m.key, m.end - m.key);
        else (*out += c.frame.substr(m.key, m.at - m.key)) += to->second;
    }
    for (const auto& [name, member] : added) {
        // (an event that came without them gets none)
        if (c.ready && (name == "auth_token" || name == "resume_gateway_url")) continue;
        comma();
        *out += member;
    }
    *out += '}';
    *out += c.frame.substr(c.d_end);
    return true;
}

}  // namespace frame_parts
