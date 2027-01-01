#pragma once
// "Add from a Link": what somebody typed or pasted. A file on any server is downloaded as it is. A page on GitHub (a
// repository, a folder or a file in it) becomes the address of the repository's zip, and the place in it.
// No network in here: test/user_pick_test.cpp runs it.
#include <algorithm>
#include <cctype>
#include <cstring>
#include <string>
#include <vector>
#include "core/user_add.h"

namespace user_address {

inline std::string lower(std::string s) { return userplugins::lower_name(std::move(s)); }

// Only https, a plain host and no name or password in it. "" when it is fine, or why not.
inline std::string bad_address(const std::string& url) {
    if (url.size() > 2048) return "This address is too long.";
    for (unsigned char c : url) if (c <= 0x20 || c >= 0x7f || c == '\\' || c == '"' || c == '<' || c == '>') return "This address has a character in it that isn't allowed there.";
    if (url.find("://") == std::string::npos) return "This isn't a whole address. Copy it from your browser, for example github.com/name/plugin.";
    if (lower(url.substr(0, 8)) != "https://") return "The address has to start with https://.";
    const std::string host = url.substr(8, url.find_first_of("/?#", 8) - 8);
    if (host.empty() || host.find('@') != std::string::npos || host.front() == ':' || host.front() == '.') return "This isn't a whole address.";
    return "";
}
inline std::string host_of(const std::string& url) { return url.size() < 8 ? "" : url.substr(8, url.find_first_of("/?#", 8) - 8); }

// "github.com/alice/pets" is an address too: with https://. Anything that doesn't begin with a server's name stays as it is.
inline std::string whole(const std::string& typed) {
    if (typed.find("://") != std::string::npos) return typed;
    const std::string host = typed.substr(0, typed.find_first_of("/?#"));
    const size_t dot = host.find('.');
    if (dot == std::string::npos || dot == 0 || host.back() == '.') return typed;
    for (char c : host) if (!isalnum((unsigned char)c) && c != '.' && c != '-') return typed;
    return "https://" + typed;
}

// "%20" -> " ". False: there is a "%" that means nothing.
inline bool decode(const std::string& s, std::string& out) {
    auto hex = [](char c) { return c >= '0' && c <= '9' ? c - '0' : (c | 32) >= 'a' && (c | 32) <= 'f' ? (c | 32) - 'a' + 10 : -1; };
    out.clear();
    for (size_t i = 0; i < s.size(); i++) {
        if (s[i] != '%') { out += s[i]; continue; }
        if (i + 2 >= s.size() || hex(s[i + 1]) < 0 || hex(s[i + 2]) < 0) return false;
        out += (char)(hex(s[i + 1]) * 16 + hex(s[i + 2]));
        i += 2;
    }
    return true;
}
// slashes: they separate folders, so they stay.
inline std::string encode(const std::string& s, bool slashes) {
    std::string out;
    for (unsigned char c : s) {
        if ((c < 0x80 && isalnum(c)) || strchr("-._~", c) || (slashes && c == '/')) { out += (char)c; continue; }
        out += '%';
        out += "0123456789ABCDEF"[c >> 4];
        out += "0123456789ABCDEF"[c & 15];
    }
    return out;
}

// The file's name, from the end of the address, or "" when that is no plugin's.
inline std::string file_name(const std::string& url) {
    const std::string path = url.substr(0, url.find_first_of("?#"));
    const size_t slash = path.rfind('/');
    std::string out;
    if (slash == std::string::npos || slash < 8 || !decode(path.substr(slash + 1), out)) return "";
    return user_add::ending(out).empty() || utf8_repair(out) != out ? "" : out;
}

// GitHub also takes git's own ways to name a commit ("main~3", "main^2", "main@{1}"). No branch, tag or commit is called so.
inline bool ref_name(const std::string& s) {
    if (s.compare(0, 5, "refs/") == 0 && s.compare(5, 6, "heads/") != 0 && s.compare(5, 5, "tags/") != 0) return false;
    return s.find_first_of("~^:?*[\\") == std::string::npos && s.find("@{") == std::string::npos;
}

struct Address {
    std::string problem;   // why it can't be one, for the user
    std::string url, name;   // a file on any server, and what it is called
    // GitHub: owner/repo, then a branch, tag or commit and a path. A branch can have a slash in its name, and the address
    // doesn't say where it ends: what tries() gives is asked for one after the other.
    std::string owner, repo;
    std::vector<std::string> parts;
    size_t shortest = 1;   // how many parts are the branch at least
    bool exact = false;    // ... and at most
    bool all = false;      // every part is
    bool file = false;     // the path is a file's
    std::string place{};   // in a zip on another server, which has several plugins: the one that was picked

    bool github() const { return !repo.empty(); }
    static constexpr size_t kTries = 4;
    size_t tries() const {
        if (parts.empty() || exact || all) return ref_name(branch(0)) ? 1 : 0;
        const size_t most = parts.size() - (file ? 1 : 0);
        size_t n = 0;
        while (shortest + n <= most && n < kTries && ref_name(branch(n))) n++;
        return n;
    }
    std::string join(size_t from, size_t to) const {
        std::string out;
        for (size_t i = from; i < to && i < parts.size(); i++) out += (i > from ? "/" : "") + parts[i];
        return out;
    }
    size_t cut(size_t n) const { return all ? parts.size() : shortest + n; }
    std::string branch(size_t n) const { return parts.empty() ? "HEAD" : join(0, cut(n)); }
    std::string path(size_t n) const { return parts.empty() ? "" : join(cut(n), parts.size()); }
    std::string base() const { return "https://github.com/" + owner + "/" + repo; }
    std::string zip(size_t n) const { return base() + "/archive/" + encode(branch(n), true) + ".zip"; }
    // Of a file: where it is alone.
    std::string raw(size_t n) const { return base() + "/raw/" + encode(branch(n), true) + "/" + encode(path(n), true); }
    // The same place in the branch of this name, when there is a tag with it too.
    Address in_branch(size_t n) const {
        Address a = *this;
        a.parts.assign(1, "refs/heads/" + branch(n));
        a.parts.insert(a.parts.end(), parts.begin() + (long)std::min(cut(n), parts.size()), parts.end());
        a.shortest = 1, a.exact = true, a.all = false;
        return a;
    }
    // The address of a plugin found there, for "Check for an Update": it has no doubt about the branch.
    std::string remember(size_t n, const std::string& at, bool is_file) const {
        if (!github()) return url.substr(0, url.find('#')) + (is_file ? "#file=" : "#plugin=") + encode(at, true);
        if (at.empty() && parts.empty()) return base();
        return base() + (is_file ? "/blob/" : "/tree/") + encode(branch(n), false) + (at.empty() ? "" : "/" + encode(at, true));
    }
};

inline bool on_github(const std::string& url) {
    const std::string host = lower(host_of(url));
    return host == "github.com" || host == "raw.githubusercontent.com";
}
// Where it comes from, in few words: "github.com/alice/pets", or the server.
inline std::string from(const std::string& url) {
    const std::string host = host_of(url);
    if (lower(host) != "github.com") return host;
    const size_t a = url.find('/', 8), b = a == std::string::npos ? a : url.find('/', a + 1);
    return b == std::string::npos ? host : url.substr(8, url.find_first_of("/?#", b + 1) - 8);
}

// A commit's whole name (SHA-1 or SHA-256), or "" for anything else.
inline std::string commit(const std::string& s) {
    if (s.size() != 40 && s.size() != 64) return "";
    for (char c : s) if ((c < '0' || c > '9') && (c < 'a' || c > 'f')) return "";
    return s;
}

// Whether a name in the place of a branch is a commit's, whole, short or behind other words ("7fd1a60", "v2-4-g7fd1a60").
// is: the commit that GitHub sent, or "" when it isn't known.
inline bool by_commit(const std::string& ref, const std::string& is) {
    size_t n = ref.size();
    while (n && isxdigit((unsigned char)ref[n - 1])) n--;
    const std::string id = lower(ref.substr(n));
    if (id.size() < 5 || (n && !(n > 1 && ref.compare(n - 2, 2, "-g") == 0))) return false;
    return is.empty() || is.compare(0, id.size(), id) == 0;
}
// Which branch, tag or commit of the repository, for the question: it is a part of what somebody trusts.
inline std::string ref_said(const std::string& ref, const std::string& commit) {
    if (ref == "HEAD") return "";
    if (by_commit(ref, commit)) return ", commit " + (commit.empty() ? ref : commit.substr(0, 10));
    if (ref.compare(0, 11, "refs/heads/") == 0) return ", branch " + ref.substr(11);
    if (ref.compare(0, 10, "refs/tags/") == 0) return ", tag " + ref.substr(10);
    return ", branch or tag " + ref;
}
// One file on GitHub that is taken as it is: what stands behind the repository in its address ("main/out/Cat.zip"), and whether
// that can name a commit.
struct Alone { std::string place; bool commit = false; };
inline Alone alone(const std::string& url) {
    const std::string host = lower(host_of(url));
    if (!on_github(url)) return {};
    std::vector<std::string> p;
    const std::string path = url.substr(0, url.find_first_of("?#"));
    for (size_t at = path.find('/', 8), e; at != std::string::npos; at = e) {
        e = path.find('/', at + 1);
        std::string one;
        decode(path.substr(at + 1, e == std::string::npos ? e : e - at - 1), one);
        p.push_back(std::move(one));
    }
    const bool server = host != "github.com", raw = server || (p.size() > 4 && p[2] == "raw");
    const size_t from = server ? 0 : raw || (p.size() > 3 && p[2] == "releases") ? 3 : p.size();
    Alone out;
    for (size_t i = from; i < p.size(); i++) out.place += (i > from ? "/" : "") + p[i];
    for (size_t i = server ? 2 : 3; raw && i + 1 < p.size(); i++) out.commit = out.commit || by_commit(p[i], "");
    return out;
}

// remembered: the address of an installed plugin, which only means a repository when remember() made it.
inline Address read(const std::string& typed, bool remembered = false) {
    Address a;
    auto no = [&](const char* why) { a.problem = why; return a; };
    a.url = whole(typed);
    if (a.problem = bad_address(a.url); !a.problem.empty()) return a;
    std::string host = lower(host_of(a.url));
    const size_t written = host.size();
    if (host.compare(0, 4, "www.") == 0) host.erase(0, 4);
    if (host.ends_with(":443")) host.resize(host.size() - 4);
    if (host.ends_with(".")) host.pop_back();
    if (host == "github.com" || host == "raw.githubusercontent.com" || host == "codeload.github.com") a.url.replace(8, written, host);
    const bool raw = host == "raw.githubusercontent.com", zips = host == "codeload.github.com";
    const std::string query = a.url.substr(std::min(a.url.find('?'), a.url.size()));
    a.name = file_name(a.url);
    if (host != "github.com" && !raw && !zips) {
        if (a.name.empty()) return no("The address has to be a page on GitHub or end with a file's name: .tsx, .ts, .jsx, .js or .zip.");
        for (const char* mark : {"#plugin=", "#file="})
            if (const size_t at = a.url.find(mark); remembered && at != std::string::npos && decode(a.url.substr(at + strlen(mark)), a.place)) {
                a.url.resize(at);
                a.exact = true, a.file = mark[1] == 'f';
            }
        return a;
    }
    std::vector<std::string> path;
    std::string rest = a.url.substr(0, a.url.find_first_of("?#"));
    rest.erase(0, std::min(rest.find('/', 8), rest.size()));
    for (size_t i = 0; i < rest.size();) {
        const size_t e = std::min(rest.find('/', i + 1), rest.size());
        std::string one;
        // (a slash that is written as "%2F" can only belong to a branch)
        if (!decode(rest.substr(i + 1, e - i - 1), one) || utf8_repair(one) != one || one == "." || one == ".." || one.find('\\') != std::string::npos ||
            (one.find('/') != std::string::npos && path.size() != (raw ? 2u : 3u)) || (!one.empty() && !userplugins::good_name(one)))
            return no("This address has a character in it that isn't allowed there.");
        if (!one.empty()) path.push_back(one);
        i = e;
    }
    // A pull request is anybody's code under the repository's address. Its page, and what git calls its files.
    std::string behind;
    for (size_t i = raw ? 2 : 3; i < path.size(); i++) behind += path[i] + "/";
    behind = lower(behind);
    if (behind.compare(0, 10, "refs/pull/") == 0 || (behind.compare(0, 5, "pull/") == 0 && isdigit((unsigned char)behind[5])) || (!raw && !zips && path.size() > 3 && path[2] == "pull"))
        return no("This is the address of a pull request, so its code isn't the repository's own. Use the address of its author's own repository.");
    // (a private file's address has a word in it that only opens this file)
    if (raw && query.find("token=") != std::string::npos && !a.name.empty()) return a;
    if (path.size() < 2) return no("This page on GitHub isn't a plugin's. Open the plugin's repository there and copy its address.");
    std::string repo = path[1];
    if (repo.size() > 4 && lower(repo.substr(repo.size() - 4)) == ".git") repo.resize(repo.size() - 4);
    for (const std::string& s : {path[0], repo})
        for (char c : s) if (!isalnum((unsigned char)c) && !strchr("-_.", c)) return no("This isn't the address of a repository on GitHub.");
    const std::string what = path.size() > 2 ? path[2] : "";
    auto repository = [&](size_t skip) {
        a.owner = path[0], a.repo = repo;
        a.parts.assign(path.begin() + (long)std::min(skip, path.size()), path.end());
        // "refs/heads/main" is the long name of "main".
        if (a.parts.size() > 2 && a.parts[0] == "refs" && (a.parts[1] == "heads" || a.parts[1] == "tags")) a.shortest = 3;
        if (!a.tries()) a.problem = ref_name(a.branch(0)) ? "This isn't a whole address." : "This isn't the name of a branch, a tag or a commit on GitHub.";
        return a;
    };
    if (remembered) {
        if (path.size() > 2 && ((what != "tree" && what != "blob") || path.size() == 3 || raw || zips)) return a;   // (a file, as it was downloaded)
        a.exact = true, a.file = what == "blob";
        return repository(3);
    }
    // One file. A zip is taken as it is. Of code its helper files may be needed too, so it comes from the repository.
    auto file = [&](size_t skip) {
        if (a.name.empty() || path.size() < skip + 2) return no("This file on GitHub is no plugin. Use the address of the repository, of the plugin's folder or of its .tsx, .ts, .jsx or .js file.");
        if (user_add::ending(a.name) == ".zip") {
            a.url = "https://github.com/" + path[0] + "/" + repo + "/raw";
            for (size_t i = skip; i < path.size(); i++) a.url += "/" + encode(path[i], false);
            return a;
        }
        a.file = true;
        return repository(skip);
    };
    if (raw) return file(2);
    if (zips) {   // owner/repo/zip/refs/heads/main
        if (path.size() < 4) return no("This page on GitHub isn't a plugin's. Open the plugin's repository there and copy its address.");
        a.all = true;
        return repository(3);
    }
    if (what.empty()) return repository(3);
    if (what == "tree" && path.size() > 3) return repository(3);
    if (what == "blob" || what == "raw" || what == "blame") return file(3);
    if (what == "archive" && path.size() > 3 && lower(path.back()).ends_with(".zip")) {
        path.back().resize(path.back().size() - 4);
        a.all = true;
        return repository(3);
    }
    if (what == "releases" && !a.name.empty()) return a;   // a file that belongs to a release
    return no("This page on GitHub isn't a plugin's. Use the address of the repository, or of a folder or file in it.");
}

}  // namespace user_address
