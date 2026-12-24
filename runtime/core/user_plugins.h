#pragma once
// The user plugins folder: which files a plugin is made of, and whether the user has allowed them.
// core/js.cpp runs a user plugin only when user-plugins.json says yes to exactly these files, and
// only while the plugin is on. A plugin's code can do anything the user can do in Discord, so a file
// that turns up in the folder, or changes there, is asked about first (js/cinder/userplugins.js).
// Only while the user has plugin development on (CINDER_PLUGIN_DEV) does a yes also count for later changes. Those
// are not written down as allowed: a normal start asks about them.
// No Phoenix and no JS in here: test/user_plugins_test.cpp runs it.
#include <algorithm>
#include <cstdint>
#include <cstring>
#include <functional>
#include <iterator>
#include <map>
#include <set>
#include <string>
#include <utility>
#include <vector>
#include "json.hpp"
#include "core/log.h"

namespace userplugins {

// People share the log, and a file's name can be anything, also somebody's. A plugin that hasn't run yet goes by the
// name of its file on the Plugins page (core/js.cpp): this is what the log calls it. One that ran has its own name.
inline const char* log_name(const char* name) {
    const size_t n = strlen(name);
    return n >= 3 && strcmp(name + n - 3, ".js") == 0 ? "a user plugin" : name;
}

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
    m += '\x80';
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
        size_t j = (std::min)(p.find('/', i), p.size());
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
    int number = 0;      // its place in the folder, as core/user_modules.h counts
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

// ---- user-plugins.json: { "format": 1, "plugins": { "<key>": { "sha256", "allowed", ... } } }
//   allowed  the user's answer for these files
//   fresh    allowed by an answer, but not run yet: its plugins are switched on when it first runs
//   turnOn   they had a switch that was off, and turning it on with the answer could not be saved
//   about    the plugins it defined when it last ran (cinder.js describe()), so a plugin that is off
//            has its place on the Plugins page without its code being loaded
//   big      it has more files than Cinder looks at, and the user has been told
enum class Load {
    Run,       // allowed, and on or not known yet
    Off,       // allowed, and off: not loaded
    Ask,       // new or changed: asked about now
    Waiting,   // refused, or changed while it is off: asked about when it is switched on
    Held,      // allowed, but Cinder's list of what this version of Discord broke (core/broken.h) has a plugin of it: nothing of it runs
};

struct Record {
    nlohmann::json plugins = nlohmann::json::object();
};

// A plugin's name: some text without control characters. The settings and the page know it as a C string, which a NUL
// would end early. js/cinder.js (definePlugin) refuses the same.
inline bool good_name(const std::string& s) {
    for (size_t i = 0; i < s.size(); i++) {
        unsigned char c = (unsigned char)s[i], next = i + 1 < s.size() ? (unsigned char)s[i + 1] : 0;
        if (c < 0x20 || c == 0x7f || (c == 0xc2 && next >= 0x80 && next < 0xa0)) return false;
    }
    return !s.empty();
}

// Whether what cinder.js said about a plugin (describe()) still has the types that core/js.cpp reads.
inline bool valid_about(const nlohmann::json& a) {
    using nlohmann::json;
    if (!a.is_object() || !a.contains("name") || !a["name"].is_string() || !good_name(a["name"].get_ref<const std::string&>())) return false;
    auto is = [](const json& o, const char* k, bool (json::*type)() const noexcept) { return !o.contains(k) || (o[k].*type)(); };
    auto texts = [&](const char* k) {
        return !a.contains(k) || (a[k].is_array() && std::all_of(a[k].begin(), a[k].end(), [](const json& x) { return x.is_string(); }));
    };
    for (const char* k : {"enabledByDefault", "required", "hidden", "protects"}) if (!is(a, k, &json::is_boolean)) return false;
    for (const char* k : {"authors", "menus", "flux", "gateway", "privacy", "security"}) if (!texts(k)) return false;
    if (!is(a, "description", &json::is_string) || !is(a, "options", &json::is_array)) return false;
    if (a.contains("options")) for (const json& o : a["options"]) {
        if (!o.is_object() || !is(o, "type", &json::is_number_integer) || !is(o, "key", &json::is_string) || !is(o, "description", &json::is_string) ||
            !is(o, "unavailable", &json::is_boolean)) return false;
        if (o.contains("options") && o["options"].is_array())
            for (const json& c : o["options"]) if (!c.is_object() || !is(c, "label", &json::is_string)) return false;
    }
    return true;
}
// An entry with something of another type was not written by Cinder like that.
inline bool valid_entry(const nlohmann::json& e) {
    if (!e.is_object() || (e.contains("sha256") && !e["sha256"].is_string())) return false;
    for (const char* k : {"allowed", "fresh", "turnOn", "big"}) if (e.contains(k) && !e[k].is_boolean()) return false;
    return !e.contains("about") || (e["about"].is_array() && std::all_of(e["about"].begin(), e["about"].end(), valid_about));
}

// A damaged entry is left out: its file is asked about again.
inline Record parse(const std::string& text) {
    Record r;
    nlohmann::json j = nlohmann::json::parse(text, nullptr, false);
    if (!j.is_object() || !j.contains("plugins") || !j["plugins"].is_object()) return r;
    for (auto& [key, e] : j["plugins"].items()) if (valid_entry(e)) r.plugins[key] = std::move(e);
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
inline nlohmann::json entry_of(const Record& r, const std::string& key) {
    return r.plugins.contains(key) ? r.plugins[key] : nlohmann::json();
}
// The plugins this file defined when it last ran.
inline std::vector<std::string> names_of(const nlohmann::json& e) {
    std::vector<std::string> out;
    if (e.is_object() && e.contains("about") && e["about"].is_array())
        for (const auto& a : e["about"]) if (std::string n = text_of(a, "name"); !n.empty()) out.push_back(n);
    return out;
}

// A file that ran and named no plugin: its card has the file's name, and its switch is the file's.
inline nlohmann::json file_card(const std::string& key) {
    return {{"name", key}, {"fileName", true}, {"authors", nlohmann::json::array()},
            {"description", "A file in your plugins folder that doesn't say what it is. Switched off, it stays off from the next start."}};
}
// Before the description of a plugin whose code failed, and instead of "you haven't allowed it" after a yes.
inline const std::string kBroken = "Its code stopped with an error, so it doesn't work. Cinder's log says where.";
inline const std::string kAllowed = "You allowed it. It runs from the next start of Discord.";
inline bool only_file_card(const nlohmann::json& e) {
    return e.is_object() && e.contains("about") && e["about"].is_array() && e["about"].size() == 1 && flag_of(e["about"][0], "fileName");
}

// What to do with a plugin at start. on(name): whether the user has that plugin switched on.
inline Load decide(const Record& r, const Plugin& p, const std::function<bool(const std::string&)>& on) {
    const nlohmann::json e = entry_of(r, p.key);
    if (p.hash.empty()) return flag_of(e, "big") ? Load::Waiting : Load::Ask;
    std::vector<std::string> names = names_of(e);
    bool any_on = std::any_of(names.begin(), names.end(), on);
    bool same = text_of(e, "sha256") == p.hash;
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
    e.erase("turnOn");
}

// It ran: what it defined, for the next start.
inline void ran(Record& r, const Plugin& p, nlohmann::json about) {
    r.plugins[p.key] = {{"sha256", p.hash}, {"allowed", true}, {"about", std::move(about)}};
}

// A file that is gone is forgotten: one that turns up in its place later is new.
inline void forget_missing(Record& r, const std::vector<std::string>& keys) {
    for (auto it = r.plugins.begin(); it != r.plugins.end();)
        it = std::find(keys.begin(), keys.end(), it.key()) == keys.end() ? r.plugins.erase(it) : std::next(it);
}

// What a start finds on the disk.
struct Disk {
    std::string folder;
    bool listed = true;                // false: the folder is there, but could not be read (to its end)
    std::vector<std::string> keys;     // in the order they load
    bool record_exists = false;        // also when it can't be read: then record is ""
    std::string record;
    bool ask = true;                   // false: Cinder's own JavaScript is being worked on (CINDER_JS_DIR)
    bool dev = false;                  // a plugin is being worked on (CINDER_PLUGIN_DEV): a yes also counts for its changes
    Reader read;
};

struct Start {
    Record record;
    std::vector<std::pair<Plugin, Load>> plugins;
    bool keep = false;       // the record may be written again after the plugins ran
};

// Before any user plugin runs. Only an answer in the record lets one run: without a record everything
// in the folder is asked about, whenever it got there.
inline Start begin(const Disk& d, const std::function<bool(const std::string&)>& on) {
    Start s;
    s.record = parse(d.record);
    int number = 0;
    for (const std::string& key : d.keys) {
        Plugin p = collect(d.folder, key, d.read);
        p.number = ++number;   // (a file that can't be read has one too)
        if (!p.files.count(p.entry)) continue;
        Load what = decide(s.record, p, on);
        if (what == Load::Ask && !d.ask && !p.hash.empty()) what = Load::Run;
        const nlohmann::json e = entry_of(s.record, p.key);
        if (d.dev && !p.hash.empty() && text_of(e, "sha256") != p.hash && flag_of(e, "allowed")) {
            const std::vector<std::string> names = names_of(e);
            what = names.empty() || flag_of(e, "fresh") || std::any_of(names.begin(), names.end(), on) ? Load::Run : Load::Off;
        }
        s.plugins.push_back({std::move(p), what});
    }
    if (d.listed) forget_missing(s.record, d.keys);
    // A damaged record stays as it is until there is an answer to write: maybe it can be read next time.
    s.keep = d.ask && (!d.record_exists || nlohmann::json::parse(d.record, nullptr, false).is_object());
    return s;
}

// When a plugin that doesn't run is asked about: at the start, and each time the user switches it on.
struct Question {
    bool open = false;
    int count = 0;     // how often it was asked: the window shows each one once
    bool on = false;   // the switch, when it was last looked at
    void ask() { open = true; count++; }
    // The switch now. True when the user has just switched it on.
    bool looked(bool now) { bool was = std::exchange(on, now); return now && !was; }
};

// The names that the plugin's code gives plugins, as far as they stand there as name: "Text". A plugin that
// has not run has no other names yet.
inline std::vector<std::string> written_names(const Plugin& p) {
    std::vector<std::string> out;
    for (const auto& [path, src] : p.files)
        for (size_t at = src.find("name"); at != std::string::npos; at = src.find("name", at + 4)) {
            auto skip = [&](size_t i) { return std::min(src.find_first_not_of(" \t\r\n", i), src.size()); };
            size_t i = at + 4;
            if (i < src.size() && (src[i] == '"' || src[i] == '\'')) i++;   // "name": "Text"
            i = skip(i);
            if (i >= src.size() || src[i] != ':') continue;
            i = skip(i + 1);
            if (i >= src.size() || (src[i] != '"' && src[i] != '\'' && src[i] != '`')) continue;
            size_t e = src.find(src[i], i + 1);
            if (e != std::string::npos && e - i <= 200) out.push_back(src.substr(i + 1, e - i - 1));
        }
    return out;
}

// What the loader needs from Cinder (core/js.cpp; a stand-in in the test).
struct Host {
    std::function<bool(const Plugin&, nlohmann::json& about)> run;   // runs the code; about: what describe() says of what it defined
    std::function<void(const std::string& name)> loaded;             // that plugin's code has run
    std::function<bool(const std::string& name)> on, has_switch;     // switched on; switched on or off by anybody
    std::function<bool(const std::string& name, bool on)> set_switch;   // false: can't be saved now
    std::function<bool()> flush;                                     // the settings are on the disk. False: they aren't
    std::function<void(const std::string& name)> drop;               // forget a plugin's settings
    std::function<bool(const std::string& name)> blocked;            // on Cinder's list of what this version of Discord broke
    std::function<std::string(const std::string& name)> why;         // ... and the reason, or ""
    std::function<bool(const std::string& text)> write_record;
    std::function<void()> changed;                                   // questions() has something new
    std::function<bool(const std::string& name)> may_be_off;         // it, or a feature it can need, is off in this version of Discord
    std::function<std::string(const Plugin&)> label;                 // what the log and the engine call this file (core/user_modules.h), or not set
    // Plugin development only (Loader::dev), where files run and change while Discord runs. Not set: nothing more to do.
    std::function<void(const nlohmann::json& about)> defined;        // the code has run and has this plugin
    std::function<void(const std::string& name)> dropped;            // the code failed after it had defined this one: it is taken out again
};

// Which user plugins run, what the user is asked, and what is remembered. Used on the JS thread or, before it
// starts, at startup.
class Loader {
public:
    struct Item {
        Plugin files;
        Load what;
        Question question;
        bool ran = false, allowed_now = false;   // allowed_now: in this session, so it runs from the next start
        std::set<std::string> defined;           // the plugins its code defined in this session
        bool failed = false;                     // in plugin development: its code failed, and nothing of it is there
        bool broken = false;                     // its code failed, and its switch and what it had defined by then stay
    };
    Host host;
    Record record;
    std::vector<Item> items;
    nlohmann::json stubs = nlohmann::json::array();   // describe()-like entries of the plugins that are not loaded
    std::map<std::string, size_t> by_name;            // the name on the Plugins page -> items
    std::set<std::string> seen_on;                    // the plugins that were on when their switch was last looked at
    std::set<std::string> own;                        // the names of Cinder's own plugins, from before any file here ran
    bool dev = false;    // plugin development (Disk::dev): a yes counts at once and for later changes, core/js.cpp runs changed files again
    bool safe = false;   // a start in safe mode: no file here runs and nothing is asked. What is remembered stays

    void load(const Disk& d, int& loaded, int& failed) {
        if (!d.listed) vp_log("js: the user plugins folder could not be read to its end");
        dev = d.dev;
        Start s = begin(d, host.on);
        record = std::move(s.record);
        for (auto& [files, what] : s.plugins) items.push_back({std::move(files), what, {}});
        for (Item& u : items) {
            if (safe && u.what == Load::Run) u.what = Load::Off;
            // (in safe mode every plugin is blocked, whatever this version of Discord broke)
            if (!safe && (u.what == Load::Run || u.what == Load::Off) && !held_by(u).empty()) u.what = Load::Held;
            if (u.what == Load::Run) { (run(u) ? loaded : failed)++; continue; }
            const nlohmann::json e = entry_of(record, u.files.key);
            nlohmann::json about = names_of(e).empty() ? nlohmann::json::array({{
                {"name", u.files.key}, {"fileName", true}, {"authors", nlohmann::json::array()},
                {"description", u.what == Load::Held ? "A file in your plugins folder." :
                    "A file in your plugins folder that Cinder doesn't run, because you haven't allowed it. Switch it on to be asked." +
                    (host.label ? " Cinder's log only calls it \"" + host.label(u.files) + "\"." : std::string())},
            }}) : e["about"];
            bool any = false;
            for (nlohmann::json& a : about) {
                std::string name = text_of(a, "name");
                a.erase("off");
                if (u.what == Load::Held) a["off"] = off_text(u);
                any = any || host.on(name);
                by_name.emplace(name, &u - items.data());
                stubs.push_back(a);
            }
            u.question.looked(any);   // a switch that is on now is no second reason to ask
            if (u.what == Load::Ask && !safe) {   // (safe mode: at the next start without it)
                ask(u);
                if (u.files.hash.empty()) record.plugins[u.files.key] = {{"big", true}};
            } else vp_log("js: user plugin %d is %s", number(u), u.what == Load::Held ? "off in this version of Discord, not loaded"
                          : u.what == Load::Off ? "off, not loaded" : "not allowed, not loaded");
        }
        if (s.keep && dump(record) != d.record) save();
    }

    // Every plugin there is, for the page and the hooks. ours: what describe() said of Cinder's own before the first file
    // here ran. now: what it says since. A file that ran shares the engine with that function and can change what it says,
    // so of the user's plugins only new names count, each once, and none of them says that it is Cinder's ("user" is set
    // here). Each file that ran has a card. ours is no list when that call failed: then by_name tells them apart.
    nlohmann::json page(const nlohmann::json& ours, const nlohmann::json& now) {
        using nlohmann::json;
        json out = json::array();
        std::set<std::string> taken, users;
        auto add_own = [&](json p) {
            std::string name = text_of(p, "name");
            if (!good_name(name) || !taken.insert(name).second) return;
            p["user"] = false;
            out.push_back(std::move(p));
        };
        auto add_user = [&](json p, bool loaded) {
            std::string name = text_of(p, "name");
            if (taken.count(name)) return false;
            if (p.is_object()) for (const char* k : {"privacy", "security"}) if (p.contains(k)) {   // one that is no text costs the note, not the plugin
                json texts = json::array();
                if (p[k].is_array()) for (const json& t : p[k]) if (t.is_string()) texts.push_back(t);
                if (texts.empty() && !(p[k].is_array() && p[k].empty())) p.erase(k);
                else p[k] = std::move(texts);
            }
            if (!valid_about(p)) return false;
            for (const char* k : {"authors", "options", "menus", "flux", "gateway"}) if (!p.contains(k)) p[k] = json::array();
            for (const char* k : {"enabledByDefault", "required", "hidden"}) p[k] = false;
            p["user"] = true;
            p["loaded"] = loaded;
            taken.insert(name);
            users.insert(name);
            out.push_back(std::move(p));
            return true;
        };
        if (ours.is_array()) for (const json& p : ours) add_own(p);
        if (now.is_array()) for (json p : now) {
            if (!p.is_object()) continue;
            const std::string name = text_of(p, "name");
            auto it = by_name.find(name);
            if (!ours.is_array() && it == by_name.end()) { add_own(std::move(p)); continue; }
            // The name of a file that hasn't run, or of a plugin in it, is that file's: its switch is under it, and so is its card.
            if (it != by_name.end() ? !items[it->second].ran :
                std::any_of(items.begin(), items.end(), [&](const Item& u) { return u.files.key == name; })) continue;
            p.erase("fileName");
            if (p.contains("off") && !(host.may_be_off && host.may_be_off(name))) p.erase("off");   // (a card that is off has no switch)
            add_user(std::move(p), true);
        }
        for (const json& p : stubs) {
            if (add_user(p, false)) continue;
            // As definePlugin: a name is taken once, and the switch on the page is the other one's.
            if (auto it = by_name.find(text_of(p, "name")); it != by_name.end() && !items[it->second].ran) by_name.erase(it);
        }
        bool changed = false;
        for (size_t i = 0; i < items.size(); i++) {
            Item& u = items[i];
            if (!u.ran) continue;
            bool shown = std::any_of(by_name.begin(), by_name.end(), [&](const auto& n) { return n.second == i && users.count(n.first) > 0; });
            const json e = entry_of(record, u.files.key);
            // (every name it is remembered by: one that is on keeps the file running, so its switch has to be there)
            if (e.is_object() && e.contains("about") && e["about"].is_array()) for (const json& a : e["about"]) {
                const std::string name = text_of(a, "name");
                if (auto it = by_name.find(name); it != by_name.end() && it->second != i) continue;
                if (!add_user(a, u.defined.count(name) > 0)) continue;
                by_name[name] = i;
                shown = true;
            }
            if (shown || u.failed) continue;
            // Nothing it is remembered by can be shown, so from now on it is remembered by its file's name.
            add_user(file_card(u.files.key), false);   // (js.cpp logs the name of what is loaded)
            const std::vector<std::string> names = names_of(e);
            if (std::any_of(names.begin(), names.end(), host.on)) host.set_switch(u.files.key, true);
            by_name[u.files.key] = i;
            if (host.on(u.files.key)) seen_on.insert(u.files.key);
            json& r = record.plugins[u.files.key];
            if (!r.is_object()) r = {{"sha256", u.files.hash}, {"allowed", true}};
            r["about"] = json::array({file_card(u.files.key)});
            changed = true;
        }
        if (changed) { host.flush(); save(); }
        for (json& p : out) {   // only here: the record keeps what it says of itself, for a start where it works
            auto it = by_name.find(text_of(p, "name"));
            if (!flag_of(p, "user") || it == by_name.end() || !items[it->second].broken) continue;
            const std::string says = flag_of(p, "fileName") ? "A file in your plugins folder." : text_of(p, "description");
            p["description"] = kBroken + (says.empty() ? "" : " " + says);
        }
        return out;
    }

    // Before the plugin of this name starts or stops: one whose code has not run is loaded or asked about when it is switched on.
    void sync(const std::string& name) {
        if (safe) return;
        auto it = by_name.find(name);
        if (it == by_name.end()) return;
        Item& u = items[it->second];
        if (host.on(name)) seen_on.insert(name);
        else if (seen_on.erase(name) && !host.blocked(name)) switched_off(u);
        if (u.ran || u.allowed_now || u.what == Load::Held || u.what == Load::Run) return;   // (Run: in plugin development, right after a yes)
        bool on = false;
        for (const auto& [n, i] : by_name) on = on || (i == it->second && host.on(n));
        bool now_on = u.question.looked(on);
        if (!on) return;
        if (u.what == Load::Off) {
            vp_log("js: user plugin %d: switched on, loading it", number(u));
            if (run(u)) save();
        } else if (now_on) ask(u);
    }

    // The user's answer for exactly these files. A yes counts from the next start: the Plugins page and the
    // hooks learn at startup what a plugin has. False when there is no such question, or when it could not
    // be saved: then a yes counts for nothing. (In plugin development core/js.cpp runs it at once.)
    bool answer(const std::string& key, const std::string& hash, bool yes) {
        if (hash.empty()) return false;
        for (Item& u : items) {
            if (!u.question.open || u.files.key != key || u.files.hash != hash) continue;
            u.question.open = false;
            Record before = record;
            userplugins::answer(record, key, hash, yes);
            bool saved = save();
            if (!saved) record = std::move(before);
            else {
                u.allowed_now = yes;
                u.what = Load::Waiting;
            }
            bool set = false, kept = true;
            for (const auto& [name, i] : by_name)
                if (&items[i] == &u && (saved || !yes) && host.has_switch(name)) {
                    kept = host.set_switch(name, yes) && kept;
                    set = true;
                    if (host.on(name)) seen_on.insert(name);
                }
            if (saved && yes && set && !(host.flush() && kept)) {   // else the next start finds it switched off
                record.plugins[key]["turnOn"] = true;
                save();
            }
            vp_log("js: user plugin %d: %s%s", number(u), !yes ? "kept off" : dev && saved ? "allowed, runs now" : "allowed, runs from the next start", saved ? "" : " (not saved, so it is off)");
            return saved;
        }
        return false;
    }

    // [{ key, sha256, file, name, changed, count, problem, number }]. problem "big" is no question: this one never runs.
    nlohmann::json questions() const {
        nlohmann::json out = nlohmann::json::array();
        for (const Item& u : items) {
            if (!u.question.open) continue;
            const nlohmann::json e = entry_of(record, u.files.key);
            const std::string file = u.files.key.substr(0, u.files.key.find('/'));   // "name.js", or the folder's name
            std::string shown;
            for (const std::string& n : names_of(e)) shown += (shown.empty() ? "" : ", ") + n;
            out.push_back({{"key", u.files.key}, {"sha256", u.files.hash}, {"file", file}, {"name", shown.empty() ? file : shown},
                           {"changed", !shown.empty() && text_of(e, "sha256") != u.files.hash}, {"count", u.question.count},
                           {"problem", u.files.hash.empty() ? "big" : ""}});
            if (host.label) out.back()["number"] = host.label(u.files);
        }
        return out;
    }

    // The log goes to other people: a user plugin is its number in there, never its file's name.
    static int number(const Item& u) { return u.files.number; }

    bool save() {
        if (host.write_record(dump(record))) return true;
        vp_log("js: user-plugins.json could not be written");
        return false;
    }

    // The plugin of this file that is on Cinder's list, or "". Asked before any of its code runs.
    std::string held_by(const Item& u) const {
        std::vector<std::string> names = names_of(entry_of(record, u.files.key));
        for (std::string& n : written_names(u.files)) names.push_back(std::move(n));
        names.push_back(u.files.key);
        auto it = std::find_if(names.begin(), names.end(), host.blocked);
        return it == names.end() ? "" : *it;
    }

    // Runs the code. What it defines is off until the user switches it on, whatever it says about itself.
    bool run(Item& u) {
        u.ran = true;
        u.failed = false;
        u.broken = false;
        if (dev) u.defined.clear();
        nlohmann::json about;
        const bool ok = host.run(u.files, about) && about.is_array();
        if (!ok && dev) {   // it can be put right while Discord runs: nothing stays of it that would be in the way then
            u.failed = true;
            if (about.is_array() && host.dropped) for (const nlohmann::json& a : about) host.dropped(text_of(a, "name"));
            return false;
        }
        u.broken = !ok;
        const nlohmann::json was = entry_of(record, u.files.key);
        const std::vector<std::string> before = names_of(was);
        const size_t me = &u - items.data();
        // Not one of Cinder's own, and not another file's.
        auto mine = [&](const std::string& name) {
            return good_name(name) && !own.count(name) &&
                   std::none_of(items.begin(), items.end(), [&](const Item& o) { return &o != &u && o.files.key == name; });
        };
        nlohmann::json good = nlohmann::json::array();
        if (about.is_array()) for (nlohmann::json& a : about) if (std::string name = text_of(a, "name"); mine(name)) {
            u.defined.insert(name);
            good.push_back(std::move(a));
        }
        about = std::move(good);
        if (!ok) {
            // Its part of the record stays: tried again at the next start, unless it is switched off until then.
            bool known = false;
            for (const std::string& name : before) {
                auto it = by_name.find(name);
                if (!mine(name) || (it != by_name.end() && it->second != me && items[it->second].ran)) continue;
                by_name[name] = me;
                if (host.on(name)) seen_on.insert(name);
                known = true;
            }
            if (known) {
                for (const std::string& name : u.defined) by_name[name] = me;
                return false;
            }
        }
        // It names no plugin, but it runs: it is on the page all the same, and on if what it was known by is.
        const bool silent = about.empty();
        if (silent) about.push_back(file_card(u.files.key));
        // Until its first run a file has one switch, under its own name. On means yes for what it defines, also when the
        // user had it off in between (switched_off).
        const bool said_yes = flag_of(was, "fresh") || ((before.empty() || only_file_card(was)) && host.on(u.files.key)) ||
                              (silent && std::any_of(before.begin(), before.end(), host.on)), turn_on = flag_of(was, "turnOn");
        bool set = false, kept = true, own_name = false;   // own_name: one of its plugins is called like the file
        for (nlohmann::json& a : about) {
            std::string name = text_of(a, "name");
            own_name = own_name || name == u.files.key;
            if (said_yes && (turn_on || !host.has_switch(name))) {   // the user has just allowed it
                kept = host.set_switch(name, true) && kept;
                set = true;
                if (host.on(name)) seen_on.insert(name);
            }
            a.erase("off");   // true for this version of Discord only, and the entry stays for later ones
            by_name[name] = &u - items.data();
            if (host.defined) host.defined(a);
            host.loaded(name);
        }
        if (said_yes && !own_name) host.drop(u.files.key);   // the switch it had under its file name
        // A switch that isn't on the disk is lost with this session. Then the record keeps the answer, and the
        // next start turns it on again.
        if (set) kept = host.flush() && kept;
        // (in plugin development also files that the user hasn't seen the question for: those stay unknown to a normal start)
        if (kept && (!dev || text_of(was, "sha256") == u.files.hash)) {
            ran(record, u.files, about);
            // Stopped halfway: the yes still counts for what it defines when it gets through.
            if (!ok) for (const char* k : {"fresh", "turnOn"}) if (flag_of(was, k)) record.plugins[u.files.key][k] = true;
        }
        return ok;
    }

    void ask(Item& u) {
        u.question.ask();
        vp_log("js: user plugin %d is %s, not run; asking", number(u),
               u.files.hash.empty() ? "too big" : record.plugins.contains(u.files.key) ? "changed or was refused" : "new");
        host.changed();
    }

private:
    // The user has switched off a plugin of this file. That is newer than a yes whose switch is still to be turned
    // on at the next start, so the record forgets that part. The files stay allowed.
    void switched_off(Item& u) {
        const nlohmann::json e = entry_of(record, u.files.key);
        if (!flag_of(e, "fresh") && !flag_of(e, "turnOn")) return;
        record.plugins[u.files.key].erase("fresh");
        record.plugins[u.files.key].erase("turnOn");
        save();
    }

    std::string off_text(const Item& u) const {   // as offLine in js/cinder.js
        std::string why = host.why(held_by(u));
        why.erase(why.find_last_not_of(". \t\r\n") + 1);
        return "Off in this version of Discord" + (why.empty() ? "" : ": " + why) + ". It comes back by itself.";
    }
};

}  // namespace userplugins
