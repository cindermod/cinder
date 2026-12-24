#pragma once
// Keeps the account's login token out of JavaScript, and Phoenix's connection with Discord.
//
// Plugins and Cinder's own JavaScript share one engine, so whatever reaches it can be read by any
// plugin, whatever js/cinder.js does with it. So the token is taken out of a text here, before the
// text goes to JavaScript, and put back after:
// - outgoing gateway commands (IDENTIFY and RESUME have it as d.token): hide_command, restore_command;
// - READY may bring a new one (d.auth_token): hide_ready, restore_event;
// - requests and answers of the routes that sign in or hand out logins: route_is_private, which
//   JavaScript is never asked about and can't send itself (key_is_private, route_is_private).
// The token goes where Discord says the gateway is: READY's address for the next connection
// (d.resume_gateway_url) stays the one Discord sent, and an event a plugin makes up can't be a READY
// (dispatch_ok).
//
// No system or Phoenix pieces, so test/token_guard_test.cpp runs it as it is. Everything here says
// no when a text isn't what it expects: then JavaScript doesn't get it, or its changes don't count.
#include <bit>
#include <cstdint>
#include <cstring>
#include <initializer_list>
#include <string>
#include <string_view>
#include <vector>
#include "json.hpp"
#if defined(__SSE2__) || (defined(_M_X64) && !defined(_M_ARM64EC))
#include <emmintrin.h>
#endif

namespace token_guard {

inline constexpr std::string_view kHidden = "\"[token hidden by Cinder]\"";   // with its quotes

// A member of an object in a JSON text: where its value starts and ends.
struct Member { std::string_view key; size_t at, end; };

namespace detail {
inline size_t space(std::string_view s, size_t i) {
    while (i < s.size() && (s[i] == ' ' || s[i] == '\t' || s[i] == '\n' || s[i] == '\r')) i++;
    return i;
}
// The end of the string that starts at i (its quote), or npos.
inline size_t string_end(std::string_view s, size_t i) {
    for (size_t from = i + 1;;) {
        size_t q = s.find('"', from), b = q;
        if (q == std::string_view::npos) return q;
        while (b > from && s[b - 1] == '\\') b--;
        if ((q - b) % 2 == 0) return q + 1;
        from = q + 1;
    }
}
#if defined(__SSE2__) || (defined(_M_X64) && !defined(_M_ARM64EC))
#define CINDER_JSON_BLOCKS 1
// Goes over blocks of 64 bytes in which the value that is open at *i can't end, and leaves *i and *depth behind the last.
// *i isn't in a string; true: afterwards it is. Every READY is read several times (12 MB with many servers) while
// Discord's gateway waits. A block with a backslash is left to the caller.
inline bool skip_blocks(std::string_view s, size_t* i, int* depth) {
    size_t at = *i;
    uint64_t in = 0;   // all ones in a string that goes on from the block before
    for (; at + 64 <= s.size(); at += 64) {
        uint64_t quotes = 0, slashes = 0, opens = 0, closes = 0;
        for (int k = 0; k < 4; k++) {
            const __m128i c = _mm_loadu_si128((const __m128i*)(s.data() + at + 16 * k)), low = _mm_or_si128(c, _mm_set1_epi8(0x20));
            auto where = [k](__m128i v, char x) { return (uint64_t)(uint32_t)_mm_movemask_epi8(_mm_cmpeq_epi8(v, _mm_set1_epi8(x))) << (16 * k); };
            quotes |= where(c, '"');
            slashes |= where(c, '\\');
            opens |= where(low, '{');     // ('[' and ']' differ from '{' and '}' by 0x20 alone)
            closes |= where(low, '}');
        }
        if (slashes) break;
        uint64_t text = quotes;     // each bit: whether the quotes up to there are odd, so it is in a string
        for (int n = 1; n < 64; n *= 2) text ^= text << n;
        text ^= in;
        closes &= ~text;
        if (*depth <= std::popcount(closes)) break;
        *depth += std::popcount(opens & ~text) - std::popcount(closes);
        in = (text >> 63) ? ~0ull : 0;
    }
    *i = at;
    return in != 0;
}
#endif
// The end of the value that starts at i, or npos. It follows brackets and strings only: what is in
// between is for a real parser.
inline size_t value_end(std::string_view s, size_t i) {
    if (i >= s.size()) return std::string_view::npos;
    if (s[i] == '"') return string_end(s, i);
    if (s[i] == '{' || s[i] == '[') {
        int depth = 0;
#ifdef CINDER_JSON_BLOCKS
        size_t next = i;    // where to try the blocks again
#endif
        while (i < s.size()) {
#ifdef CINDER_JSON_BLOCKS
            if (i >= next && depth) {
                if (skip_blocks(s, &i, &depth)) {
                    i = string_end(s, i - 1);
                    if (i == std::string_view::npos) return i;
                }
                next = i + 64;
                continue;
            }
#endif
            char c = s[i];
            if (c == '"') {
                i = string_end(s, i);
                if (i == std::string_view::npos) return i;
                continue;
            }
            if (c == '{' || c == '[') depth++;
            else if ((c == '}' || c == ']') && --depth == 0) return i + 1;
            i++;
        }
        return std::string_view::npos;
    }
    size_t b = i;
    while (i < s.size() && !strchr(",}] \t\n\r", s[i])) i++;
    return i > b ? i : std::string_view::npos;
}
// A key as it reads: "\u0064" is "d" to whoever parses the text.
inline std::string key_name(std::string_view quoted) {
    if (quoted.find('\\') == std::string_view::npos) return std::string(quoted.substr(1, quoted.size() - 2));
    auto j = nlohmann::json::parse(quoted, nullptr, false);
    return j.is_string() ? j.get<std::string>() : std::string("\\");
}
}  // namespace detail

// The members of the object at `at` that `keys` names, every one of them (a key can be there twice).
// False when it is no whole object.
inline bool members(std::string_view s, size_t at, std::initializer_list<std::string_view> keys, std::vector<Member>* out) {
    using namespace detail;
    constexpr size_t npos = std::string_view::npos;
    out->clear();
    size_t i = space(s, at);
    if (i >= s.size() || s[i] != '{') return false;
    i = space(s, i + 1);
    if (i < s.size() && s[i] == '}') return true;
    while (i < s.size() && s[i] == '"') {
        size_t e = string_end(s, i);
        if (e == npos) return false;
        std::string name = key_name(s.substr(i, e - i));
        i = space(s, e);
        if (i >= s.size() || s[i] != ':') return false;
        i = space(s, i + 1);
        size_t end = value_end(s, i);
        if (end == npos) return false;
        for (std::string_view k : keys) if (name == k) out->push_back({k, i, end});
        i = space(s, end);
        if (i < s.size() && s[i] == '}') return true;
        if (i >= s.size() || s[i] != ',') return false;
        i = space(s, i + 1);
    }
    return false;
}

// A frame's parts: {"t":...,"s":...,"op":...,"d":{...}}. Values as they are written, "" for none.
struct Frame { std::string_view op, t; std::vector<size_t> d; };
// False when it is no whole object, or says op or t twice.
inline bool read_frame(std::string_view s, Frame* f) {
    std::vector<Member> v;
    *f = {};
    if (!members(s, 0, {"op", "t", "d"}, &v)) return false;
    for (const Member& m : v) {
        std::string_view value = s.substr(m.at, m.end - m.at);
        if (m.key == "d") { f->d.push_back(m.at); continue; }
        std::string_view& to = m.key == "op" ? f->op : f->t;
        if (!to.empty()) return false;
        to = value;
    }
    return true;
}
// d.<key> of each of `keys`, wherever and however often it is in the frame, in order: to read or change one part of a frame
// and leave the rest, the token too, as it is. *read: the frame's own parts, if asked for. False when the frame isn't clear.
inline bool keys_in_d(std::string_view frame, std::initializer_list<std::string_view> keys, std::vector<Member>* out, Frame* read = nullptr) {
    Frame own, &f = read ? *read : own;
    out->clear();
    if (!read_frame(frame, &f)) return false;
    for (size_t at : f.d) {
        std::vector<Member> v;
        if (at >= frame.size() || frame[at] != '{') continue;   // (null, a number)
        if (!members(frame, at, keys, &v)) return false;
        out->insert(out->end(), v.begin(), v.end());
    }
    return true;
}
inline bool in_d(std::string_view frame, std::string_view key, std::vector<Member>* out) { return keys_in_d(frame, {key}, out); }
inline std::string type_name(const Frame& f) {
    std::string type = f.t.size() >= 2 && f.t[0] == '"' ? detail::key_name(f.t) : std::string("(no t)");
    if (type.size() > 64) type.resize(64);
    return type;
}
// Which event a frame is (its own "t", not one further in), in *type: "(no t)" for a command without
// one. False when it isn't clear; JavaScript doesn't get such a frame.
inline bool event_type(std::string_view frame, std::string* type) {
    Frame f;
    const bool clear = read_frame(frame, &f);
    *type = clear ? type_name(f) : std::string("(no t)");
    return clear;
}
// Half of a pair that a plugin cut in two ("\ud83d" alone, as JSON.stringify writes it) isn't text to
// every reader: U+FFFD in its place, so that the rest of the answer counts.
inline void mend_halves(std::string* s) {
    auto unit = [&](size_t i) -> int {   // of a \uXXXX at i, or -1
        if (i + 6 > s->size() || (*s)[i] != '\\' || (*s)[i + 1] != 'u') return -1;
        int v = 0;
        for (size_t k = i + 2; k < i + 6; k++) {
            char c = (*s)[k];
            int d = c >= '0' && c <= '9' ? c - '0' : (c | 32) >= 'a' && (c | 32) <= 'f' ? (c | 32) - 'a' + 10 : -1;
            if (d < 0) return -1;
            v = v * 16 + d;
        }
        return v;
    };
    for (size_t i = s->find('\\'); i != std::string::npos; i = s->find('\\', i)) {
        int a = unit(i);
        if (a < 0xd800 || a > 0xdfff) { i += 2; continue; }
        int b = a < 0xdc00 ? unit(i + 6) : -1;
        if (b >= 0xdc00 && b <= 0xdfff) { i += 12; continue; }
        s->replace(i, 6, "\\ufffd");
        i += 6;
    }
}

namespace detail {
struct Fixed { std::string_view key; std::string value; };   // d.<key> has to be `value`; "": not there
// Puts them into every d of the text, wherever and however often they are in it; first in a d that
// lacks one. False when a d is no object, or has a key that must not be there.
inline bool fix(std::string* text, const Frame& f, const std::vector<Fixed>& what) {
    if (f.d.empty()) return false;
    for (size_t n = f.d.size(); n-- > 0;) {   // from the back, so what is in front stays where it is
        const size_t at = f.d[n];
        std::vector<Member> v;
        for (const Fixed& w : what) {
            if (!members(*text, at, {w.key}, &v) || (w.value.empty() && !v.empty())) return false;
            for (size_t k = v.size(); k-- > 0;) text->replace(v[k].at, v[k].end - v[k].at, w.value);
            if (!v.empty() || w.value.empty()) continue;
            bool alone = (*text)[space(*text, at + 1)] == '}';
            text->insert(at + 1, "\"" + std::string(w.key) + "\":" + w.value + (alone ? "" : ","));
        }
    }
    return true;
}
// Takes the string d.<key> out of *text into *secret (with its quotes). 1 done, 0 not there, -1 the
// text isn't as expected, or has it in a second place.
inline int hide(std::string* text, std::string_view key, std::string* secret) {
    Frame f;
    std::vector<Member> v;
    if (!read_frame(*text, &f) || f.d.size() != 1 || !members(*text, f.d[0], {key}, &v) || v.size() > 1) return -1;
    if (v.empty() || (*text)[v[0].at] != '"') return 0;   // (null)
    if (std::string_view(*text).substr(v[0].at, v[0].end - v[0].at) == kHidden) return 0;   // (hidden already)
    *secret = text->substr(v[0].at, v[0].end - v[0].at);
    text->replace(v[0].at, v[0].end - v[0].at, kHidden);
    if (secret->size() > 2 && text->find(secret->substr(1, secret->size() - 2)) != std::string::npos) return -1;
    return 1;
}
}  // namespace detail

inline bool command_has_token(int op) { return op == 2 || op == 6; }   // IDENTIFY, RESUME

// An outgoing command on its way to JavaScript. False: JavaScript must not get it.
inline bool hide_command(int op, std::string* text, std::string* secret) {
    secret->clear();
    return !command_has_token(op) || detail::hide(text, "token", secret) == 1;
}
// What JavaScript answered, on its way out. False: send Phoenix's own text.
inline bool restore_command(int op, std::string* answer, const std::string& secret) {
    Frame f;
    mend_halves(answer);
    if (!nlohmann::json::accept(*answer)) return false;
    if (!read_frame(*answer, &f) || f.op != std::to_string(op)) return false;
    return !command_has_token(op) || (!secret.empty() && detail::fix(answer, f, {{"token", secret}}));
}

// A READY on its way to JavaScript: a new token taken out. False: JavaScript must not get it.
inline bool hide_ready(std::string* text, std::string* secret) {
    secret->clear();
    return detail::hide(text, "auth_token", secret) >= 0;
}
// A frame's text without a new token in it: the pieces before and after each. *type (if given): as event_type says it.
// False when the frame isn't clear.
inline bool without_token(std::string_view frame, std::vector<std::string_view>* pieces, std::string* type = nullptr) {
    Frame f;
    std::vector<Member> v;
    pieces->clear();
    if (!keys_in_d(frame, {"auth_token"}, &v, &f)) return false;
    if (type) *type = type_name(f);
    size_t from = 0;
    for (const Member& m : v) { pieces->push_back(frame.substr(from, m.at - from)); from = m.end; }
    pieces->push_back(frame.substr(from));
    return true;
}
// An event as handlers changed it, on its way to Phoenix. A handler changes what is in an event, not
// which one it is. `came`: as Discord sent it. False: Phoenix gets that one.
// *shown: the same event for JavaScript, where that has to be another text than Phoenix's, else "".
inline bool restore_event(std::string_view came, std::string* answer, std::string* shown) {
    shown->clear();
    Frame was, now;
    if (!read_frame(came, &was) || !read_frame(*answer, &now) || was.op != now.op) return false;
    std::string type, type_now;
    if (!event_type(came, &type) || !event_type(*answer, &type_now) || type != type_now) return false;
    if (type != "READY") return true;
    std::vector<Member> v;
    if (was.d.size() != 1 || !members(came, was.d[0], {"auth_token", "resume_gateway_url"}, &v)) return false;
    std::vector<detail::Fixed> what = {{"resume_gateway_url", ""}, {"auth_token", ""}};   // both as they came
    for (const Member& m : v) what[m.key == "auth_token"].value = came.substr(m.at, m.end - m.at);
    if (what[1].value.size() > 1 && what[1].value[0] == '"') {
        *shown = *answer;
        std::vector<detail::Fixed> hidden = what;
        hidden[1].value = kHidden;
        if (!detail::fix(shown, now, hidden)) return false;
    }
    return detail::fix(answer, now, what);
}

// An event a plugin hands to Phoenix as if Discord had sent it: a dispatch, and not one that starts
// a connection.
inline bool dispatch_ok(std::string_view frame) {
    Frame f;
    if (!read_frame(frame, &f) || f.op != "0" || f.t.size() < 2 || f.t[0] != '"') return false;
    std::string type = detail::key_name(f.t);
    return type != "READY" && type != "RESUMED";
}

// The answer to a request of Cinder's own that changes the account (PATCH /users/@me): it comes with
// a new token, which JavaScript doesn't get. A text that isn't as expected becomes "".
inline void hide_answer(std::string* text) {
    std::vector<Member> v;
    if (text->find("token") == std::string::npos && text->find('\\') == std::string::npos) return;
    if (!members(*text, 0, {"token"}, &v)) { text->clear(); return; }
    for (size_t k = v.size(); k-- > 0;) text->replace(v[k].at, v[k].end - v[k].at, kHidden);
}

// A path as a server may read it, or whoever makes an address of it: escapes decoded, "." and empty
// parts gone, ".." followed, no query.
inline std::string plain_path(std::string_view path) {
    std::string s, out;
    path = path.substr(0, path.find_first_of("?#"));
    auto hex = [](char c) { return c >= '0' && c <= '9' ? c - '0' : (c | 32) >= 'a' && (c | 32) <= 'f' ? (c | 32) - 'a' + 10 : -1; };
    for (size_t i = 0; i < path.size(); i++) {
        if (path[i] == '%' && i + 2 < path.size() && hex(path[i + 1]) >= 0 && hex(path[i + 2]) >= 0) {
            s += (char)(hex(path[i + 1]) * 16 + hex(path[i + 2]));
            i += 2;
        } else if (path[i] == '\\') s += '/';
        else if (path[i] != '\t' && path[i] != '\n' && path[i] != '\r') s += path[i];
    }
    for (size_t i = 0; i <= s.size();) {
        size_t e = s.find('/', i);
        if (e == std::string::npos) e = s.size();
        std::string part = s.substr(i, e - i);
        for (char& c : part) if (c >= 'A' && c <= 'Z') c += 32;
        if (part == "..") out.erase(out.empty() ? 0 : out.rfind('/'));
        else if (!part.empty() && part != ".") out += "/" + part;
        i = e + 1;
    }
    return out;
}

// Changes to the account itself (name, password, picture): the answer has a new token.
inline bool route_is_account(std::string_view method, std::string_view path) { return method != "GET" && plain_path(path) == "/users/@me"; }
// What a plugin may send there: nothing that changes how you sign in. False as well for a text that isn't a whole object.
inline bool account_change_ok(std::string body) {
    mend_halves(&body);
    if (body.find('\0') != std::string::npos) return false;   // (the parser would stop there)
    const auto j = nlohmann::json::parse(body, nullptr, false);
    if (!j.is_object()) return false;
    for (const auto& member : j.items()) {
        std::string name = member.key();
        for (char& c : name) if (c >= 'A' && c <= 'Z') c += 32;
        for (const char* no : {"email", "email_token", "password", "new_password"}) if (name == no) return false;
    }
    return true;
}
// Routes that sign in, approve a login elsewhere, prove who is there or change how to sign in, close
// the account, or say where the gateway is. BetterSessions reads the list of sessions, which has none of that.
inline bool route_is_private(std::string_view method, std::string_view path) {
    const std::string p = plain_path(path);
    auto in = [&](std::string_view dir) { return p.size() >= dir.size() && p.compare(0, dir.size(), dir) == 0 && (p.size() == dir.size() || p[dir.size()] == '/'); };
    if (in("/auth")) return !(method == "GET" && p == "/auth/sessions");
    for (std::string_view dir : {"/gateway", "/mfa", "/phone-verifications", "/users/@me/remote-auth", "/users/@me/mfa", "/users/@me/phone",
                                 "/users/@me/email", "/users/@me/disable", "/users/@me/delete"}) if (in(dir)) return true;
    return false;
}
// The same for a handler's key, "req:POST /auth/login" (or "res:", "block:", "url:"), and the path.
inline bool key_is_private(std::string_view key, std::string_view path) {
    size_t c = key.find(':'), sp = key.find(' ');
    if (c == std::string_view::npos || sp == std::string_view::npos || sp < c) return false;
    std::string_view method = key.substr(c + 1, sp - c - 1);
    for (std::string_view p : {key.substr(sp + 1), path}) if (route_is_private(method, p) || route_is_account(method, p)) return true;
    return false;
}
// Somebody logs out. Cinder's stores have to know (js/cinder/stores.js currentLogin), so JavaScript is
// told that it happens: without the body, and with no say in it.
inline bool key_is_logout(std::string_view key, std::string_view path) {
    return key == "req:POST /auth/logout" && plain_path(path) == "/auth/logout";
}
}  // namespace token_guard
