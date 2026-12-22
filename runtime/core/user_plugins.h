#pragma once
// The user plugins folder: which files a plugin is made of, and whether the user has allowed them.
// core/js.cpp runs a user plugin only when user_plugins.json says yes to exactly these files, and
// only while the plugin is on. A plugin's code can do anything the user can do in Discord, so a file
// that turns up in the folder, or changes there, is asked about first (js/cinder/userplugins.js).
// No Phoenix and no JS in here: test/user_plugins_test.cpp runs it.
#include <algorithm>
#include <array>
#include <cstdint>
#include <cstring>
#include <filesystem>
#include <functional>
#include <map>
#include <string>
#include <vector>
#include "json.hpp"

namespace userplugins {

inline std::string sha256(const std::string& data) {
    static constexpr uint32_t K[64] = {
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be,
        0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa,
        0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85,
        0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3,
        0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f,
        0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2};
    uint32_t h[8] = {0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19};
    auto rot = [](uint32_t x, int n) { return (x >> n) | (x << (32 - n)); };
    std::string m = data;
    m += (char)0x80;
    while (m.size() % 64 != 56) m += (char)0;
    for (int i = 7; i >= 0; i--) m += (char)(((uint64_t)data.size() * 8) >> (i * 8));
    for (size_t at = 0; at < m.size(); at += 64) {
        uint32_t w[64], v[8];
        for (int i = 0; i < 16; i++) {
            const auto* b = (const unsigned char*)m.data() + at + i * 4;
            w[i] = (uint32_t)b[0] << 24 | (uint32_t)b[1] << 16 | (uint32_t)b[2] << 8 | b[3];
        }
        for (int i = 16; i < 64; i++)
            w[i] = w[i - 16] + (rot(w[i - 15], 7) ^ rot(w[i - 15], 18) ^ (w[i - 15] >> 3)) + w[i - 7] +
                   (rot(w[i - 2], 17) ^ rot(w[i - 2], 19) ^ (w[i - 2] >> 10));
        memcpy(v, h, sizeof v);
        for (int i = 0; i < 64; i++) {
            uint32_t a = v[7] + (rot(v[4], 6) ^ rot(v[4], 11) ^ rot(v[4], 25)) + ((v[4] & v[5]) ^ (~v[4] & v[6])) + K[i] + w[i];
            uint32_t b = (rot(v[0], 2) ^ rot(v[0], 13) ^ rot(v[0], 22)) + ((v[0] & v[1]) ^ (v[0] & v[2]) ^ (v[1] & v[2]));
            for (int k = 7; k > 0; k--) v[k] = v[k - 1];
            v[4] += a;
            v[0] = a + b;
        }
        for (int i = 0; i < 8; i++) h[i] += v[i];
    }
    std::string out;
    for (uint32_t x : h) for (int i = 28; i >= 0; i -= 4) out += "0123456789abcdef"[(x >> i) & 15];
    return out;
}

// "a/b/../c.js" -> "a/c.js", for the names QuickJS asks for ("<folder of the importer>/" + "./x").
// A leading "/" stays.
inline std::string collapse(const std::string& p) {
    std::vector<std::string> parts;
    for (size_t i = 0; i <= p.size();) {
        size_t j = std::min(p.find('/', i), p.size());
        std::string seg = p.substr(i, j - i);
        if (seg == "..") { if (!parts.empty()) parts.pop_back(); }
        else if (seg != "." && !(seg.empty() && !parts.empty())) parts.push_back(seg);
        i = j + 1;
    }
    std::string out;
    for (size_t k = 0; k < parts.size(); k++) out += (k ? "/" : "") + parts[k];
    return out;
}

inline std::string with_js(std::string p) {
    if (p.size() < 3 || p.compare(p.size() - 3, 3, ".js") != 0) p += ".js";
    return p;
}

// Every "./x" or "../x" in quotes: what the file may import. Too many is harmless (a name that is no
// file is left out), one too few is an import that fails.
inline std::vector<std::string> relative_names(const std::string& src) {
    std::vector<std::string> out;
    for (size_t i = 0; i + 2 < src.size(); i++) {
        char q = src[i];
        if ((q != '"' && q != '\'' && q != '`') || src[i + 1] != '.') continue;
        if (src.compare(i + 1, 2, "./") != 0 && src.compare(i + 1, 3, "../") != 0) continue;
        size_t e = src.find_first_of(std::string("\n") + q, i + 1);
        if (e == std::string::npos || src[e] != q || e - i > 1024) continue;
        out.push_back(src.substr(i + 1, e - i - 1));
    }
    return out;
}

using Reader = std::function<bool(const std::string& path, std::string& out)>;

struct Plugin {
    std::string key;     // "name.js" or "name/index.js": its place in the folder
    std::string entry;   // the path of that file, "/" between folders
    std::map<std::string, std::string> files;   // path -> contents: the entry and everything it imports
    std::string hash;    // over all of them, "" when it has more files than are looked at
};

inline constexpr size_t kMaxFiles = 4000, kMaxBytes = 64u << 20;

// Reads the plugin's files once. They run from here and not from the disk again: what was hashed is
// what runs.
inline Plugin collect(const std::string& folder, const std::string& key, const Reader& read) {
    Plugin p{key, folder + "/" + key, {}, ""};
    std::vector<std::string> todo{p.entry};
    size_t bytes = 0;
    while (!todo.empty()) {
        std::string path = todo.back();
        todo.pop_back();
        if (p.files.count(path)) continue;
        std::string src;
        if (!read(path, src)) continue;
        bytes += src.size();
        if (p.files.size() >= kMaxFiles || bytes > kMaxBytes) return p;
        std::string dir = path.substr(0, path.rfind('/') + 1);
        for (const std::string& n : relative_names(src)) todo.push_back(collapse(with_js(dir + n)));
        p.files.emplace(path, std::move(src));
    }
    if (!p.files.count(p.entry)) return p;
    std::string all;
    for (const auto& [path, src] : p.files) {
        std::string name = path.rfind(folder + "/", 0) == 0 ? path.substr(folder.size() + 1) : path;
        all += std::to_string(name.size()) + ":" + name + std::to_string(src.size()) + ":" + src;
    }
    p.hash = sha256(all);
    return p;
}

// ---- user_plugins.json: { "format": 1, "plugins": { "<key>": { "sha256", "allowed", "fresh", "about": [...] } } }
//   allowed  the user's answer for these files
//   fresh    allowed, but not run yet: its plugins are switched on when it first runs
//   about    the plugins it defined when it last ran (cinder.js describe()), so a plugin that is off
//            has its place on the Plugins page without its code being loaded
enum class Load {
    Run,       // allowed, and on or not known yet
    Off,       // allowed, and off: not loaded
    Ask,       // new or changed: asked about now
    Waiting,   // refused, or changed while it is off: asked about when it is switched on
};

struct Record {
    nlohmann::json plugins = nlohmann::json::object();
    // There was no file yet: the first start with this Cinder. What is in the folder then has been
    // running all along, so it counts as allowed.
    bool first = false;
};

inline Record parse(bool exists, const std::string& text) {
    Record r;
    r.first = !exists;
    nlohmann::json j = nlohmann::json::parse(text, nullptr, false);
    if (exists && j.is_object() && j.contains("plugins") && j["plugins"].is_object()) r.plugins = j["plugins"];
    return r;
}

inline std::string dump(const Record& r) {
    return nlohmann::json{{"format", 1}, {"plugins", r.plugins}}.dump(1, ' ', false, nlohmann::json::error_handler_t::replace) + "\n";
}

inline std::string text_of(const nlohmann::json& e, const char* key) {
    return e.is_object() && e.contains(key) && e[key].is_string() ? e[key].get<std::string>() : "";
}
inline bool flag_of(const nlohmann::json& e, const char* key) {
    return e.is_object() && e.contains(key) && e[key].is_boolean() && e[key].get<bool>();
}
// The plugins this file defined when it last ran.
inline std::vector<std::string> names_of(const nlohmann::json& e) {
    std::vector<std::string> out;
    if (e.is_object() && e.contains("about") && e["about"].is_array())
        for (const auto& a : e["about"]) if (std::string n = text_of(a, "name"); !n.empty()) out.push_back(n);
    return out;
}

// What to do with a plugin at start. entry: its part of the record (null when it has none).
// on(name): whether the user has that plugin switched on.
inline Load decide(const Record& r, const Plugin& p, const std::function<bool(const std::string&)>& on) {
    if (r.first) return Load::Run;
    const nlohmann::json none;
    const nlohmann::json& e = r.plugins.contains(p.key) ? r.plugins[p.key] : none;
    std::vector<std::string> names = names_of(e);
    bool any_on = std::any_of(names.begin(), names.end(), on);
    bool same = !p.hash.empty() && text_of(e, "sha256") == p.hash;
    if (same && flag_of(e, "allowed")) return names.empty() || flag_of(e, "fresh") || any_on ? Load::Run : Load::Off;
    if (same) return Load::Waiting;
    return !names.empty() && !any_on ? Load::Waiting : Load::Ask;
}

// The user's answer for these files.
inline void answer(Record& r, const std::string& key, const std::string& hash, bool yes) {
    nlohmann::json& e = r.plugins[key];
    if (!e.is_object()) e = nlohmann::json::object();
    e["sha256"] = hash;
    e["allowed"] = yes;
    e["fresh"] = yes;
}

// It ran: what it defined, for the next start.
inline void ran(Record& r, const Plugin& p, nlohmann::json about) {
    r.plugins[p.key] = {{"sha256", p.hash}, {"allowed", true}, {"fresh", false}, {"about", std::move(about)}};
}

// A file that is gone is forgotten: one that turns up in its place later is new.
inline void forget_missing(Record& r, const std::vector<std::string>& keys) {
    for (auto it = r.plugins.begin(); it != r.plugins.end();)
        it = std::find(keys.begin(), keys.end(), it.key()) == keys.end() ? r.plugins.erase(it) : std::next(it);
}

}  // namespace userplugins
