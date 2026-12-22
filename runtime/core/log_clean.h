// What people share when they ask for help must be safe to share. Every line of the log goes through
// cinder_log_clean, which takes out what can be recognised: ids, everything after the site in a link, and the
// user's name in a path. A name or a text looks like anything else, so no line may have one to begin with:
// test/private_core_logs_test.mjs reads them all.
#pragma once
#include <cstddef>
#include <cstdio>
#include <cstring>
#include <exception>
#include <string>

// Cleans s[0..n) in place and gives its new length, never a longer one. No allocation: a crash is logged too.
inline size_t cinder_log_clean(char* s, size_t n, bool show_ids) {
    auto digit = [](char c) { return c >= '0' && c <= '9'; };
    auto at = [&](size_t i, const char* word) {
        size_t k = strlen(word);
        if (i + k > n) return false;
        for (size_t j = 0; j < k; j++) {
            char c = s[i + j];
            if (c >= 'A' && c <= 'Z' && word[0] == '\\') c = (char)(c + 32);   // Windows' paths, in any case
            if (c != word[j]) return false;
        }
        return true;
    };
    auto one_of = [](char c, const char* set) { return c != 0 && strchr(set, c) != nullptr; };
    size_t out = 0, i = 0;
    bool link = false;   // in the site of a link
    while (i < n) {
        // A link: the site stays, without a sign-in, and nothing after it.
        static const char* const kSchemes[] = {"https://", "http://", "discord://"};
        for (const char* scheme : kSchemes) {
            if (!at(i, scheme)) continue;
            size_t k = strlen(scheme);
            memmove(s + out, s + i, k);
            out += k;
            i += k;
            link = true;
            for (size_t e = i; e < n && !one_of(s[e], "/?# \t\r\n\"'<>)"); e++)
                if (s[e] == '@') i = e + 1;
            break;
        }
        if (i >= n) break;
        if (link && one_of(s[i], "/?#")) {
            while (i < n && !one_of(s[i], " \t\r\n\"'<>)")) i++;
            link = false;
            continue;
        }
        if (one_of(s[i], " \t\r\n\"'<>)")) link = false;
        // The folder of a user: C:\Users\<name>, /Users/<name>, /home/<name>.
        size_t name = 0;
        const char* end = "\\/:\"<>|\r\n";   // what no name can have
        if (at(i, "\\users\\")) {
            name = i + 7;
            while (name < n && s[name] == '\\') name++;   // as JSON writes it
        } else if (at(i, "/Users/")) {
            name = i + 7;
            if (!(out && s[out - 1] == ':')) end = "\\/:\"<>| \r\n";   // C:/Users/John Smith, but no space on a Mac
        } else if (at(i, "/home/")) {
            name = i + 6;
            end = "\\/:\"<>| \r\n";
        }
        if (name) {
            size_t stop = name;
            while (stop < n && !one_of(s[stop], end)) stop++;
            memmove(s + out, s + i, name - i);
            out += name - i;
            if (stop > name) s[out++] = '~';
            i = stop;
            continue;
        }
        // An id: 16 digits or more. 0.30000000000000004 is none, and an address starts with zeros.
        if (digit(s[i])) {
            size_t stop = i;
            while (stop < n && digit(s[stop])) stop++;
            bool fraction = out >= 2 && s[out - 1] == '.' && digit(s[out - 2]);
            if (stop - i >= 16 && s[i] != '0' && !fraction && !show_ids) {
                memcpy(s + out, ":id", 3);
                out += 3;
            } else {
                memmove(s + out, s + i, stop - i);
                out += stop - i;
            }
            i = stop;
            continue;
        }
        s[out++] = s[i++];
    }
    return out;
}

// The first line of a log, for whoever is about to share it. Ids are shown when there is a file log-ids.txt beside
// the log (docs/building.md): for debugging only.
inline const char* cinder_log_note(bool show_ids) {
    return show_ids ? "Cinder's log. DON'T SHARE IT: it shows ids, because of log-ids.txt in this folder"
                    : "Cinder's log. No names, texts, links or ids";
}
// Whether a log starts with another line: it is from before Cinder kept private things out of it, or from when ids
// were shown or not. Such a log is started again, so the first line is true for all of it. Closes the file.
inline bool cinder_log_is_other(FILE* f, bool show_ids) {
    if (!f) return false;
    char line[128] = "";
    bool any = fgets(line, sizeof line, f) != nullptr;
    fclose(f);
    line[strcspn(line, "\r\n")] = 0;
    return any && strcmp(line, cinder_log_note(show_ids)) != 0;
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
