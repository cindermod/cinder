// What people share when they ask for help must be safe to share. Every line of the log goes through
// cinder_log_clean, which takes out what can be recognised: ids, everything after the site in an address, and the
// user's name in a path. A name or a text looks like anything else, so no line may have one to begin with:
// test/private_core_logs_test.mjs reads them all. The launcher and the installer do the same (clean_log in
// patcher/buildinfo.py, install/install.sh and install.ps1). test/log_cases.json has the cases for all of them.
#pragma once
#include <algorithm>
#include <cstddef>
#include <cstdio>
#include <cstring>
#include <exception>
#include <functional>
#include <new>
#include <string>
#include <string_view>
#include <system_error>

// Linux: the user's own home folder, as it is: anywhere, and with a space in its name, where cinder_log_clean would end (before
// that one, in place, as _own_home in patcher/buildinfo.py and clean_log in install/install.sh). Gives the new length.
inline size_t cinder_log_clean_home(char* s, size_t n, std::string_view home) {
    while (!home.empty() && home.back() == '/') home.remove_suffix(1);
    if (home.empty() || home[0] != '/') return n;
    const size_t name = home.rfind('/') + 1, keep = home.substr(0, name).ends_with("/home/") ? name : 0;
    auto word = [](char c) { return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '_'; };
    size_t out = 0;
    for (size_t i = 0; i < n;) {
        const size_t end = i + home.size();
        if (end <= n && memcmp(s + i, home.data(), home.size()) == 0 && (end == n || !word(s[end]))) {
            memcpy(s + out, home.data(), keep);
            out += keep;
            s[out++] = '~';
            i = end;
        } else s[out++] = s[i++];
    }
    return out;
}

// Cleans s[0..n) in place and gives its new length, never a longer one. No allocation: a crash is logged too.
inline size_t cinder_log_clean(char* s, size_t n, bool show_ids) {
    size_t out = 0, i = 0;
    auto digit = [](char c) { return c >= '0' && c <= '9'; };
    auto lower = [](char c) { return c >= 'A' && c <= 'Z' ? (char)(c + 32) : c; };
    auto letter = [&](char c) { return lower(c) >= 'a' && lower(c) <= 'z'; };
    auto one_of = [](char c, const char* set) { return c != 0 && strchr(set, c) != nullptr; };
    auto slash = [](char c) { return c == '/' || c == '\\'; };
    auto copy = [&](size_t end) {   // what stays: s[i..end)
        memmove(s + out, s + i, end - i);
        out += end - i;
        i = end;
    };
    // An id: 16 digits or more. 0.30000000000000004 is none, and an address in memory starts with zeros.
    auto number = [&] {
        size_t end = i;
        while (end < n && digit(s[end])) end++;
        bool fraction = out >= 2 && s[out - 1] == '.' && digit(s[out - 2]);
        if (end - i < 16 || s[i] == '0' || fraction || show_ids) return copy(end);
        memcpy(s + out, ":id", 3);
        out += 3;
        i = end;
    };
    // Where an address goes on after "://", also as JSON (":\/\/") and inside another address ("%3A%2F%2F"). 0: it is none.
    bool coded = false;
    auto after_scheme = [&]() -> size_t {
        if (out < 2 || !(letter(s[out - 1]) || digit(s[out - 1])) ||
            !(letter(s[out - 2]) || digit(s[out - 2]) || one_of(s[out - 2], "+.-"))) return 0;
        size_t j = i;
        coded = s[i] == '%';
        for (const char* want : {"3a", "2f", "2f"}) {
            if (coded) {
                if (j >= n || s[j] != '%') return 0;
                for (j++; j + 1 < n && s[j] == '2' && s[j + 1] == '5'; j += 2) {}
                if (j + 1 >= n || s[j] != want[0] || lower(s[j + 1]) != want[1]) return 0;
                j += 2;
            } else {
                if (want[0] == '2') while (j < n && s[j] == '\\') j++;
                if (j >= n || s[j] != (want[0] == '3' ? ':' : '/')) return 0;
                j++;
            }
        }
        return j;
    };
    const char* const kEnd = " \t\r\n\v\f\"<>`";   // what ends an address: everything else can be in one
    while (i < n) {
        if (s[i] == ':' || s[i] == '%') {
            if (size_t j = after_scheme()) {
                copy(j);
                if (!coded) {
                    for (size_t e = i; e < n && !one_of(s[e], kEnd) && !one_of(s[e], "/?#\\"); e++)
                        if (s[e] == '@') i = e + 1;   // a sign-in
                    while (i < n && (letter(s[i]) || digit(s[i]) || one_of(s[i], "_.-"))) {
                        if (digit(s[i])) number(); else copy(i + 1);
                    }
                    if (i + 1 < n && s[i] == ':' && digit(s[i + 1])) {
                        copy(i + 1);
                        number();
                    }
                }
                while (i < n && !one_of(s[i], kEnd)) i++;
                continue;
            }
        }
        // The folder of a user: C:\Users\<name>, C:/users/<name>, /c/Users/<name>, /Users/<name>, /home/<name>. Discord has
        // routes that begin with /users/, so in small letters it is only one after a drive or with a backslash.
        if (slash(s[i])) {
            size_t w = i;
            while (w < n && slash(s[w])) w++;
            bool drive = out && (s[out - 1] == ':' || (out > 1 && letter(s[out - 1]) && slash(s[out - 2])));
            bool users = w + 5 < n && slash(s[w + 5]), home = !users && w + 4 < n && s[w + 4] == '/' && memcmp(s + w, "home", 4) == 0 && s[w - 1] == '/';
            for (size_t k = 0; k < 5 && users; k++) users = lower(s[w + k]) == "users"[k];
            bool windows = users && (drive || s[i] == '\\' || s[w + 5] == '\\');
            if (home || windows || (users && memcmp(s + w, "Users", 5) == 0)) {
                size_t name = w + (home ? 4 : 5);
                while (name < n && slash(s[name])) name++;
                copy(name);
                while (i < n && !one_of(s[i], windows ? "\\/:\"<>|\r\n" : "\\/:\"<>| \t\r\n")) i++;
                if (i > name) s[out++] = '~';
                continue;
            }
        }
        if (digit(s[i])) number(); else copy(i + 1);
    }
    return out;
}

// The first line of a log, for whoever is about to share it. The number goes up when more is taken out than before. Ids
// are shown when there is a file log-ids.txt beside the log (docs/building.md): for debugging only.
#define CINDER_LOG_NOTE "Cinder's log (3). "
inline const char* cinder_log_note(bool show_ids) {
    return show_ids ? CINDER_LOG_NOTE "DON'T SHARE IT: it shows ids, because of log-ids.txt in this folder"
                    : CINDER_LOG_NOTE "No names, texts, links or ids";
}
// What a file with the name of a log begins with, going by its first 4 KB. now: with our line. older: like a log Cinder wrote
// before that line, so it is started again, and the line is true for all of it. empty: with nothing. foreign: like nothing
// Cinder ever wrote. That one is somebody else's: it is left as it is, and nothing is written to it.
// The same in patcher/buildinfo.py, install/install.sh and install.ps1, with the cases in test/log_starts.json.
enum class CinderLogStart { empty, now, older, foreign };
inline CinderLogStart cinder_log_start(std::string_view name, std::string_view text) {
    auto like = [](std::string_view line, std::string_view shape) {   // 0 is any digit
        if (line.size() < shape.size()) return false;
        for (size_t i = 0; i < shape.size(); i++)
            if (shape[i] == '0' ? line[i] < '0' || line[i] > '9' : line[i] != shape[i]) return false;
        return true;
    };
    auto begins = [](std::string_view line, std::string_view with) { return line.substr(0, with.size()) == with; };
    if (text.empty()) return CinderLogStart::empty;
    if (begins(text, "\xEF\xBB\xBF")) text.remove_prefix(3);
    name = name.substr(name.rfind('/') + 1);   // (npos + 1 is 0)
    const bool launcher = begins(name, "launcher."), core = begins(name, "cindercore.") || begins(name, "vpcore.") || begins(name, "cinder.");
    bool first = true;
    while (!text.empty()) {
        std::string_view line = text.substr(0, text.find('\n'));
        text.remove_prefix((std::min)(line.size() + 1, text.size()));
        if (line.find_first_not_of(" \t\r") == line.npos) continue;
        if (first && begins(line, "Cinder's log")) return begins(line, CINDER_LOG_NOTE) ? CinderLogStart::now : CinderLogStart::older;
        if (core ? like(line, "00:00:00.000 ") : begins(name, "install.") ? like(line, "===== 0000-00-00T00:00:00  install.") : like(line, "0000-00-00 00:00:00,000 "))
            return CinderLogStart::older;
        // On Linux launcher.log also had what the launcher's helpers said, in their own words.
        if (launcher && (begins(line, "cinder: ") || begins(line, "Cinder: ") || begins(line, "Cinder ") || (begins(line, "Discord ") && line.find(" Cinder") != line.npos)))
            return CinderLogStart::older;
        if (!launcher) return CinderLogStart::foreign;
        first = false;
    }
    return first ? CinderLogStart::older : CinderLogStart::foreign;   // only blank lines: nothing to keep
}
// Every log that Cinder writes in its folder and in those of the other channels, with the older half of each: the
// first start empties all that are from before, whoever writes them. As in patcher/buildinfo.py. fn(path under the folder)
template <class F> void cinder_logs(F fn) {
    for (const char* folder : {"", "ptb/", "canary/"})
        for (const char* name : {"cindercore", "vpcore", "cinder", "launcher", "redirect", "install"})
            for (const char* end : {".log", ".log.1"}) fn(std::string(folder) + name + end);
}

// What kind of error an exception is, with its number, and never its own words: those of a file system error have the whole
// path in them, those of a JSON error the text that was read.
inline std::string cinder_error_kind(const std::exception& e) {
    if (auto* s = dynamic_cast<const std::system_error*>(&e))   // file system errors are among these
        return std::string("error ") + s->code().category().name() + " " + std::to_string(s->code().value());
    if (dynamic_cast<const std::bad_alloc*>(&e)) return "out of memory";
    const char* what = e.what();
    const char* end = strncmp(what, "[json.exception.", 16) == 0 ? strchr(what, ']') : nullptr;
    return end ? std::string(what, end + 1) : "another error";
}

// An error of JavaScript for the log: which of the engine's kinds it is, and where in Cinder's own files. Never what it says,
// nor a name in it: that can be a message somebody wrote. ours(file): whether a file is Cinder's. Another one is a plugin's
// file, of which only the line is said.
inline std::string cinder_js_error(const std::string& kind, const std::string& stack, const std::function<bool(const std::string&)>& ours) {
    std::string out = "Error";
    for (const char* k : {"TypeError", "ReferenceError", "RangeError", "SyntaxError", "InternalError", "EvalError", "URIError", "AggregateError"})
        if (kind == k) out = k;
    size_t at = 0;
    for (int said = 0; at < stack.size() && said < 8;) {   // "    at name (file:12:3)" or "    at file:12:3"
        size_t end = (std::min)(stack.find('\n', at), stack.size());
        std::string line = stack.substr(at, end - at);
        at = end + 1;
        while (!line.empty() && (line.back() == ')' || line.back() == ' ' || line.back() == '\r')) line.pop_back();
        size_t digits = line.size();
        while (digits > 0 && ((line[digits - 1] >= '0' && line[digits - 1] <= '9') || line[digits - 1] == ':')) digits--;
        digits = (std::min)(line.find(':', digits), line.size());   // (a file's name can end in a digit: "user plugin 1 of 2")
        const std::string where = line.substr(digits);   // ":12:3"
        if (where.size() < 2 || where[0] != ':' || where.size() > 16) continue;
        std::string file = line.substr(0, digits);
        size_t from = file.find_last_of(" (");
        if (from != std::string::npos) file.erase(0, from + 1);
        out += " at " + (ours(file) ? file : std::string("a plugin's file")) + where;
        said++;
    }
    return out;
}

// The route of a request, with or without its method: "GET /channels/123/messages?content=x" is "GET /channels/:id/messages".
// What isn't a plain word of Discord's (an invite, the token of a webhook, an emoji) is left out as well.
inline std::string cinder_log_route(const std::string& path) {
    size_t i = path.find('/'), n = path.find('?');
    if (n == std::string::npos) n = path.size();
    if (i == std::string::npos || i > 8 || i > n) return "(no route)";
    std::string route = path.substr(0, i), last;
    while (i < n) {   // path[i] is a slash
        size_t end = path.find('/', i + 1);
        if (end == std::string::npos || end > n) end = n;
        const std::string part = path.substr(i + 1, end - i - 1);
        bool digits = !part.empty(), word = part.size() <= 40;
        for (char c : part) {
            digits = digits && c >= '0' && c <= '9';
            word = word && ((c >= 'a' && c <= 'z') || c == '-' || c == '_');
        }
        bool secret = last == "invites" || last == "templates" || last == "gift-codes" || last == "reactions" || last == "vanity-url";
        bool known = part == "@me" || part == "@original" || part == ":id" || part == ":code" || (part.size() == 2 && part[0] == 'v');
        route += '/';
        route += digits ? ":id" : known || (word && !secret) ? part : ":code";
        last = part;
        i = end;
    }
    return route;
}
