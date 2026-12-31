#pragma once
// "Add from a Link" and "Check for an Update": what the user typed, and what came back, before any of it is in the plugins
// folder. No Phoenix, JS or network in here: test/dev_files_test.cpp runs it.
#include <cstdint>
#include <map>
#include <memory>
#include <string>
#include <utility>
#include <vector>
#include "core/fetch.h"
#include "core/user_add.h"
#include "core/user_address.h"
#include "core/user_pick.h"

namespace user_link {

constexpr size_t kMost = 5u << 20, kUnpacked = 16u << 20;   // of the download, and of the code in a zip
constexpr size_t kRepository = 20u << 20;                   // of a repository's zip: only the plugin's own files are kept of it
constexpr size_t kNamed = 20;                               // of a zip's files, on the card
constexpr size_t kLines = 200, kLineLength = 400;           // of a file that are shown at once

using user_address::bad_address;
using user_address::file_name;
using user_address::host_of;

struct Got {
    std::string url, name, bytes, index;            // index: of a zip, "index.tsx"
    std::map<std::string, std::string> files;       // what would run, by its path in the plugin
    std::string problem;                            // why it can't be used
    std::string previous{};   // only for a requested update
    std::string from{};       // where it comes from, in few words
    bool made = false;        // of files that were picked out of others: files is all that is in it
    std::vector<std::string> outside{};   // files it asks for that aren't in its folder
    bool github = false;      // from there: then the commit is shown, or that it isn't known
    std::string commit{};     // ... that the files are of
    std::string was{};        // only for an update: the commit of the installed files, when it is known
    std::string hash{};       // tie(): of the files, which a commit is remembered for
    std::string was_key{}, was_hash{};   // ... and of the installed ones, by which `was` is found
    // Where the plugin is in the folder (userplugins::Plugin::key).
    std::string key() const { return index.empty() ? name : name.substr(0, name.size() - 4) + "/" + index; }
};
// What Cinder's own card says about a zip before it is saved: every file in it, or as many as a card has room for.
inline std::string listed(const Got& g) {
    if (g.index.empty()) return "";
    std::string out = g.made ? (g.files.size() == 1 ? "It has one file: " : "It has " + std::to_string(g.files.size()) + " files: ") : "The code in it: ";
    size_t n = 0;
    for (const auto& [path, source] : g.files) {
        if (n == kNamed) return out + " and " + std::to_string(g.files.size() - n) + " more.";
        out += (n++ ? ", " : "") + plugin_notes::short_text(path, 80, 0);
    }
    return out + ".";
}
// ... and which commit they are of, in a line, or two for an update. "" for a file from elsewhere. The commit's whole name: a
// short one can be made to fit other files.
inline std::string commits(const Got& g) {
    if (!g.github) return "";
    auto one = [](const std::string& c) { return c.empty() ? "commit not known" : "commit " + c; };
    if (g.previous.empty()) return g.commit.empty() ? "GitHub didn't say which commit this is." : "Commit " + g.commit + ".";
    return "Installed: " + one(g.was) + (g.previous == g.bytes ? ".\nOn GitHub now, with the same files: " : ".\nNew: ") + one(g.commit) + ".";
}
// What the plugins folder will find in this file: userplugins::Plugin::hash. It ties a commit to the files that are of it.
inline userplugins::Plugin as_installed(const Got& g, const std::string& bytes) {
    const std::string key = g.key(), own = "/u/" + key.substr(0, key.find('/') + 1);
    std::unique_ptr<userplugins::Zip> zip;
    if (!g.index.empty()) zip = std::make_unique<userplugins::Zip>(bytes, userplugins::kMaxBytes);
    return userplugins::collect("/u", zip ? own.substr(3) + zip->index() : key, [&](const std::string& path, std::string& src) {
        if (zip) return path.compare(0, own.size(), own) == 0 && zip->read(path.substr(own.size()), src);
        if (path != "/u/" + key) return false;
        src = bytes;
        return true;
    });
}
inline void tie(Got& g) {
    if (!g.github || !g.problem.empty()) return;
    g.hash = as_installed(g, g.bytes).hash;
    if (g.previous.empty()) return;
    const userplugins::Plugin was = as_installed(g, g.previous);
    g.was_key = was.key, g.was_hash = was.hash;
}
// Owned by the JS thread. A preview is inert until the matching native
// confirmation. Keep only the original bytes and the previous snapshot.
class Pending {
    uint32_t ticket = 0;
    Got held;
public:
    bool begin(uint32_t id, Got& preview) {
        if (!id || ticket || preview.bytes.empty() || !preview.problem.empty() || preview.previous == preview.bytes) return false;
        held = std::exchange(preview, Got{});
        held.files.clear();
        ticket = id;
        return true;
    }
    Got answer(uint32_t id, bool save) {
        if (!id || id != ticket) return {};
        ticket = 0;
        if (!save) { held = {}; return {}; }
        return std::exchange(held, Got{});
    }
};

// Why the answer is no file, or "".
inline std::string refused(const FetchResult& r, bool repository) {
    if (r.error == "response too large" || r.body.size() > (repository ? kRepository : kMost))
        return repository ? "This repository is bigger than 20 MB. Download the plugin's folder yourself, put it into a zip, then use Add Plugin." : "The file is bigger than 5 MB.";
    if (r.status == 0) return "The download didn't work. Check the address and your connection.";
    if (r.status >= 300 && r.status < 400) return "The address leads to another one that Cinder doesn't follow. Only https is allowed.";
    if (r.status == 200) return "";
    const std::string status = " (" + std::to_string(r.status) + ").";
    if (!repository) return "The server has no file for you there" + status;
    if (r.status == 404) return "GitHub has nothing at this address, or it's private.";
    if (r.status == 403 || r.status == 429) return "GitHub doesn't give out more downloads to you right now" + status + " Try again in some minutes.";
    if (r.status >= 500) return "GitHub can't give the files right now" + status + " Try again later.";
    return "GitHub doesn't give out these files" + status;
}

// What the server answered. name: what the file is called.
inline Got take(const std::string& url, const std::string& name, const FetchResult& r) {
    Got g{url, name, "", "", {}, ""};
    g.from = user_address::from(url);
    g.github = user_address::on_github(url);
    auto no = [&](std::string why) { g.problem = std::move(why); g.files.clear(); return g; };
    if (std::string why = refused(r, false); !why.empty()) return no(std::move(why));
    std::string start = r.body.substr(0, 200);
    for (char& c : start) if (c >= 'A' && c <= 'Z') c += 32;
    const size_t first = start.find_first_not_of(" \t\r\n\xef\xbb\xbf");
    const bool zip = user_add::ending(name) == ".zip";
    if (first != std::string::npos && (start.compare(first, 9, "<!doctype") == 0 || start.compare(first, 5, "<html") == 0))
        return no("There is a web page at this address, not the file itself. On GitHub, use the address behind the \"Raw\" button.");
    if (r.body.empty()) return no("The file is empty.");
    if (!zip) g.files[name] = r.body;
    else {
        userplugins::Zip z(r.body, kUnpacked);
        for (const std::string& f : z.names()) if (!z.read(f, g.files[f])) break;
        if (!z.problem().empty()) return no("Cinder can't use this zip: " + z.problem());
        g.index = z.index();
    }
    g.bytes = r.body;
    return g;
}

// A repository, or a zip that isn't one plugin by itself: what was found in it, and which file is made of the one that is picked.
struct Several {
    std::shared_ptr<user_pick::Files> files;
    std::vector<user_pick::One> all;
    user_address::Address address;   // empty: a zip from this computer
    size_t tried = 0;                // which of the address' branches it was
    std::string from;
    Got make(size_t i, const std::string& installed = "") const {
        Got g;
        if (!files || i >= all.size()) { g.problem = "This list has changed. Try again."; return g; }
        user_pick::Packed p = files->pack(all[i], installed);
        if (!p.problem.empty()) { g.problem = std::move(p.problem); return g; }
        if (!address.url.empty()) g.url = address.remember(tried, all[i].at(), !all[i].folder);
        g.name = std::move(p.name), g.bytes = std::move(p.bytes), g.index = std::move(p.index), g.files = std::move(p.files), g.outside = std::move(p.outside);
        g.from = from, g.made = true;
        if (address.github()) g.github = true, g.commit = files->commit();
        if (const std::string at = all[i].at(); !at.empty()) g.from += (all[i].folder ? ", folder " : ", file ") + at;
        return g;
    }
};
// place: a folder or file in it. exact: only the plugin right there.
inline Several several(const std::string& bytes, const std::string& name, const std::string& place, bool file, bool exact, std::string& problem) {
    Several s;
    s.files = std::make_shared<user_pick::Files>(bytes, name);
    const std::string leaf = userplugins::lower_name(place.substr(place.rfind('/') + 1));
    if (exact || (file && leaf != "index" + userplugins::ending_of(leaf))) {
        if (user_pick::One one = s.files->at(place, file); !one.main.empty()) s.all.push_back(std::move(one));
        problem = exact ? "This plugin isn't at its old place any more. If it moved, remove it on its page under Plugins, then add it again from its new address."
                        : "This file isn't a plugin by itself. Use the address of the folder it is in.";
    } else {
        s.all = s.files->find(file ? place.substr(0, place.size() - std::min(place.size(), leaf.size() + 1)) : place);
        problem = "There is no plugin at this address.";
    }
    if (!s.files->problem().empty()) problem = "Cinder can't use these files: " + s.files->problem(), s.all.clear();
    if (!s.all.empty()) problem.clear();
    return s;
}

// All that can come of a download: one file, a list, or another address to ask.
struct Answer {
    Got got;             // or why not (problem)
    Several several;     // more than one: got is empty
    bool next = false;   // the branch has a longer name
    user_address::Address alone{};   // the repository is too big for a file of it: the file's own address
};
inline Answer answer(const user_address::Address& a, size_t tried, const FetchResult& r, const std::string& installed) {
    Answer out;
    out.got.name = installed.empty() ? a.name : installed;
    const bool repository = a.github();
    if (repository && r.status == 404 && tried + 1 < a.tries()) { out.next = true; return out; }
    if (repository && r.error == "response too large" && !a.raw.empty() && userplugins::lower_name(a.name).compare(0, 6, "index.") != 0) {
        out.alone.url = a.raw, out.alone.name = a.name;
        return out;
    }
    if (!repository && a.place.empty()) {
        out.got = take(a.url, out.got.name, r);
        const bool zip = r.status == 200 && !out.got.problem.empty() && user_add::ending(out.got.name) == ".zip";
        if (!zip || !installed.empty()) return out;
    } else if (out.got.problem = refused(r, repository); !out.got.problem.empty()) return out;
    std::string problem;
    Several s = several(r.body, repository ? a.repo : a.name.substr(0, a.name.size() - 4), repository ? a.path(tried) : a.place, a.file, a.exact, problem);
    // (a zip that isn't one keeps its own words, and so does a zip without any plugin)
    if (!problem.empty()) { if (out.got.problem.empty()) out.got.problem = std::move(problem); return out; }
    s.address = a, s.tried = tried, s.from = user_address::from(repository ? a.base() : a.url);
    if (s.all.size() == 1) out.got = s.make(0, installed);
    if (s.all.size() > 1) out.got = {};
    out.several = std::move(s);
    return out;
}
// A zip from this computer that user_add::add can't take as it is. Empty: there is no plugin in it either.
inline Several picked(const std::string& name, const std::string& bytes) {
    std::string problem;
    if (user_add::ending(name) != ".zip" || userplugins::Zip(bytes, userplugins::kMaxBytes).problem().empty()) return {};
    Several s = several(bytes, name.substr(0, name.size() - 4), "", false, false, problem);
    s.from = plugin_notes::short_name(name);
    return s;
}

// Paginate by display rows so a very long source line remains readable in full.
struct Part { std::string text; bool more = false; size_t lines = 0; };
inline Part part(const std::string& source, size_t from) {
    Part p;
    size_t at = 0;
    while (at <= source.size()) {
        const size_t end = std::min(source.find('\n', at), source.size());
        size_t pos = at;
        do {
            const size_t start = pos;
            for (size_t count = 0; pos < end && count < kLineLength; count++) {
                ++pos;
                while (pos < end && pos - start < 4 * kLineLength && ((unsigned char)source[pos] & 0xc0) == 0x80) ++pos;
            }
            if (p.lines >= from && p.lines - from < kLines) {
                std::string row;
                for (size_t i = start; i < pos; i++) {
                    if (source[i] == '\t') row += "    ";
                    else if (source[i] != '\r') row += source[i];
                }
                p.text += plugin_notes::visible_text(row, false) + "\n";
            } else if (p.lines >= from) p.more = true;
            ++p.lines;
        } while (pos < end);
        at = end + 1;
    }
    return p;
}

}  // namespace user_link
