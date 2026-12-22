// What people share when they ask for help must be safe to share. Every line of the log goes through
// cinder_log_clean, which takes out what can be recognised: ids, everything after the site in an address, and the
// user's name in a path. A name or a text looks like anything else, so no line may have one to begin with:
// test/private_core_logs_test.mjs reads them all. The launcher and the installer do the same (clean_log in
// patcher/buildinfo.py, install/install.sh and install.ps1). test/log_cases.json has the cases for all of them.
#pragma once
#include <cstddef>
#include <cstdio>
#include <cstring>
#include <exception>
#include <string>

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
#define CINDER_LOG_NOTE "Cinder's log (2). "
inline const char* cinder_log_note(bool show_ids) {
    return show_ids ? CINDER_LOG_NOTE "DON'T SHARE IT: it shows ids, because of log-ids.txt in this folder"
                    : CINDER_LOG_NOTE "No names, texts, links or ids";
}
// Whether a log starts with another line, so with less taken out than now. Such a log is started again: then the first
// line is true for all of it. Closes the file. whole: also when only the ids differ.
inline bool cinder_log_is_other(FILE* f, bool show_ids, bool whole = true) {
    if (!f) return false;
    char line[128] = "";
    bool any = fgets(line, sizeof line, f) != nullptr;
    fclose(f);
    line[strcspn(line, "\r\n")] = 0;
    return any && (whole ? strcmp(line, cinder_log_note(show_ids)) != 0 : strncmp(line, CINDER_LOG_NOTE, sizeof CINDER_LOG_NOTE - 1) != 0);
}
// Every log that Cinder writes in its folder and in those of the other channels, with the older half of each: the
// first start empties all that are from before, whoever writes them. As in patcher/buildinfo.py. fn(path under the folder)
template <class F> void cinder_logs(F fn) {
    for (const char* folder : {"", "ptb/", "canary/"})
        for (const char* name : {"vpcore", "cinder", "launcher", "redirect", "install"})
            for (const char* end : {".log", ".log.1"}) fn(std::string(folder) + name + end);
}

// What an exception says, without the piece of the text that JSON errors quote.
inline std::string cinder_error_text(const std::exception& e) {
    std::string what = e.what();
    size_t end = what.empty() || what[0] != '[' ? std::string::npos : what.find(']');
    return end == std::string::npos ? what : what.substr(0, end + 1);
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
