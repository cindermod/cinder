#pragma once
// "Add from a Link" and "Check for an Update": what the user typed, and what came back, before any of it is in the plugins
// folder. No Phoenix, JS or network in here: test/dev_files_test.cpp runs it.
#include <map>
#include <utility>
#include <cstdint>
#include <string>
#include "core/fetch.h"
#include "core/user_add.h"

namespace user_link {

constexpr size_t kMost = 5u << 20, kUnpacked = 16u << 20;   // of the download, and of the code in a zip
constexpr size_t kLines = 200, kLineLength = 400;           // of a file that are shown at once

// Only https, a plain host and no name or password in it. "" when it is fine, or why not.
inline std::string bad_address(const std::string& url) {
    if (url.size() > 2048) return "This address is too long.";
    for (unsigned char c : url) if (c <= 0x20 || c >= 0x7f || c == '\\' || c == '"' || c == '<' || c == '>') return "This address has a character in it that isn't allowed there.";
    std::string scheme = url.substr(0, 8);
    for (char& c : scheme) if (c >= 'A' && c <= 'Z') c += 32;
    if (scheme != "https://") return "The address has to start with https://.";
    const std::string host = url.substr(8, url.find_first_of("/?#", 8) - 8);
    if (host.empty() || host.find('@') != std::string::npos || host.front() == ':' || host.front() == '.') return "This isn't a whole address.";
    return "";
}
inline std::string host_of(const std::string& url) { return url.size() < 8 ? "" : url.substr(8, url.find_first_of("/?#", 8) - 8); }

// The file's name, from the end of the address, or "" when that is no plugin's.
inline std::string file_name(const std::string& url) {
    std::string path = url.substr(0, url.find_first_of("?#"));
    const size_t slash = path.rfind('/');
    if (slash == std::string::npos || slash < 8) return "";
    std::string out;
    auto hex = [](char c) { return c >= '0' && c <= '9' ? c - '0' : (c | 32) >= 'a' && (c | 32) <= 'f' ? (c | 32) - 'a' + 10 : -1; };
    for (size_t i = slash + 1; i < path.size(); i++) {
        if (path[i] != '%') { out += path[i]; continue; }
        if (i + 2 >= path.size() || hex(path[i + 1]) < 0 || hex(path[i + 2]) < 0) return "";
        out += (char)(hex(path[i + 1]) * 16 + hex(path[i + 2]));
        i += 2;
    }
    return user_add::ending(out).empty() || utf8_repair(out) != out ? "" : out;
}

struct Got {
    std::string url, name, bytes, index;            // index: of a zip, "index.tsx"
    std::map<std::string, std::string> files;       // what would run, by its path in the plugin
    std::string problem;                            // why it can't be used
    std::string previous{};   // only for a requested update
    // Where the plugin is in the folder (userplugins::Plugin::key).
    std::string key() const { return index.empty() ? name : name.substr(0, name.size() - 4) + "/" + index; }
};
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

// What the server answered. name: what the file is called.
inline Got take(const std::string& url, const std::string& name, const FetchResult& r) {
    Got g{url, name, "", "", {}, ""};
    auto no = [&](std::string why) { g.problem = std::move(why); g.files.clear(); return g; };
    if (r.error == "response too large" || r.body.size() > kMost) return no("The file is bigger than 5 MB.");
    if (r.status == 0) return no("The download didn't work. Check the address and your connection.");
    if (r.status >= 300 && r.status < 400) return no("The address leads to another one that Cinder doesn't follow. Only https is allowed.");
    if (r.status != 200) return no("The server has no file for you there (" + std::to_string(r.status) + ").");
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
