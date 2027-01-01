#pragma once
// What a plugin of the user's needs that Cinder doesn't have, for the page that asks about it and the plugin's own page. The
// plugin's files are read, never run: tools/plugin-report/read.mjs says how and what each word means, core/translate.h has
// the engine. No Phoenix in here: test/plugin_report_test.cpp.
//
// Nothing in a Report is a sentence. verdict and kind are words of a fixed list, and what is on the screen is written in C++
// for each of them. Only names comes from the plugin: it has the signs of a name and nothing else (letters, digits and
// _ $ @ ~ . / -), no spaces, and is short. words is Cinder's own text. An answer that isn't like this is no report.
#include <algorithm>
#include <chrono>
#include <cstdint>
#include <cstring>
#include <deque>
#include <map>
#include <mutex>
#include <optional>
#include <string>
#include <utility>
#include <vector>
#include "json.hpp"
#include "core/json_get.h"

namespace plugin_report {

// "stops": its code doesn't run here. "nothing": it runs, and nothing it does is left. "some": part of what it uses isn't there.
// "clear": nothing missing was found, which is no promise. "unread": Cinder couldn't read it.
inline constexpr const char* kVerdicts[] = {"stops", "nothing", "some", "clear", "unread"};
inline constexpr const char* kKinds[] = {"none", "module", "export", "plugin", "library", "node", "file", "constant", "page", "patches", "event",
                                         "action", "menu", "finder", "code", "member", "element", "field", "feature", "style"};
inline constexpr size_t kNames = 6, kLongest = 48, kFound = 40;
inline constexpr int kMore = 9999;

struct Line {   // one for each kind at most, the ones that stop the plugin first
    std::string kind;
    std::vector<std::string> names;   // for "feature": ids, words has them in words
    int more = 0;                     // that many others. "patches" has no names, only their number
    bool stops = false;
};
struct Report {
    std::string verdict = "unread";
    std::vector<Line> lines;
    std::vector<std::string> found;              // what of it can work: ids of features, and "settings"
    std::map<std::string, std::string> words;    // id of a feature -> what it does, in Cinder's words, without a capital
};

inline bool is_name(const std::string& s) {
    return !s.empty() && s.size() <= kLongest && std::all_of(s.begin(), s.end(), [](char c) {
        return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || (c && strchr("_$@~./-", c)); });
}
template <size_t N> bool one_of(const std::string& s, const char* const (&all)[N]) {
    return std::any_of(all, all + N, [&](const char* a) { return s == a; });
}
inline std::vector<std::string> names(const nlohmann::json& o, const char* key, size_t most) {
    std::vector<std::string> out;
    if (o.is_object() && o.contains(key) && o[key].is_array())
        for (const auto& n : o[key]) if (out.size() < most && n.is_string() && is_name(n.get<std::string>())) out.push_back(n.get<std::string>());
    return out;
}
// The answer of the reader. It read a stranger's code, so nothing in the answer is taken for granted.
inline Report parse(const std::string& text) {
    const nlohmann::json j = json_file(text);
    Report r;
    if (!j.is_object() || j.value("format", nlohmann::json()) != 1 || !one_of(json_str(j, "verdict", ""), kVerdicts)) return r;
    r.verdict = json_str(j, "verdict", "");
    if (j.contains("lines") && j["lines"].is_array()) for (const auto& l : j["lines"]) {
        Line line;
        line.kind = json_str(l, "kind", "");
        if (!one_of(line.kind, kKinds) || std::any_of(r.lines.begin(), r.lines.end(), [&](const Line& o) { return o.kind == line.kind; })) continue;
        line.names = names(l, "names", kNames);
        if (l.contains("more") && l["more"].is_number_integer()) line.more = (int)std::clamp<int64_t>(l["more"].get<int64_t>(), 0, kMore);
        line.stops = json_bool(l, "stops");
        r.lines.push_back(std::move(line));
    }
    r.found = names(j, "found", kFound);
    if (j.contains("words") && j["words"].is_object())
        for (const auto& [id, w] : j["words"].items()) if (is_name(id) && w.is_string() && r.words.size() < 2 * kFound) r.words[id] = w.get<std::string>();
    return r;
}

inline constexpr int kPluginMs = 20000;           // for all files of a plugin
inline constexpr size_t kPluginBytes = 8u << 20;  // the same
inline constexpr size_t kNeedsBytes = 4u << 20;   // of what the reader noted about one file

struct Plugin {
    std::string entry, native, own;             // own: its folder, "" for a single file
    std::map<std::string, std::string> files;   // path -> contents
    std::vector<std::string> left_out;          // the paths of those that are too much
};
// From a userplugins::Plugin. A copy, because it is read on another thread: no more than kPluginBytes of it.
template <class P> Plugin take(const P& p) {
    Plugin out{p.entry, p.native, "", {}, {}};
    const size_t slash = p.key.rfind('/');   // "name/index.tsx" is a folder, "name.tsx" and "index.tsx" are files
    if (slash != std::string::npos && p.key.compare(slash, 7, "/index.") == 0) out.own = p.entry.substr(0, p.entry.rfind('/'));
    size_t bytes = 0;
    for (const auto& [path, source] : p.files) {
        if (source.size() > kPluginBytes - bytes) { out.left_out.push_back(path); continue; }
        bytes += source.size();
        out.files.emplace(path, source);
    }
    return out;
}

// t: a translate::Translator. host: hostInfo() as JSON (core/js.cpp), because what is missing depends on the Cinder that runs.
template <class T> Report read(T& t, const Plugin& p, const std::string& host, int ms = kPluginMs) {
    const auto end = std::chrono::steady_clock::now() + std::chrono::milliseconds(ms);
    auto text = [](const std::string& s) { return nlohmann::json(s).dump(-1, ' ', false, nlohmann::json::error_handler_t::replace); };
    std::string all = "{\"entry\":" + text(p.entry) + ",\"native\":" + text(p.native) + ",\"own\":" + text(p.own) + ",\"host\":" + (host.empty() ? "null" : host) + ",\"files\":{";
    const char* comma = "";
    // null: one that can't be read. The report says so, and still what is in the others.
    auto add = [&](const std::string& path, const std::string& about) { all += comma + text(path) + ":" + about; comma = ","; };
    for (const std::string& path : p.left_out) add(path, "null");
    for (const auto& [path, source] : p.files) {
        std::string about = "null";
        if (std::chrono::steady_clock::now() < end) {
            const auto js = t.file(source, path);
            if (js.ok) if (auto r = t.needs(js.code); r.ok && r.code.size() <= kNeedsBytes) about = std::move(r.code);
        }
        add(path, about);
    }
    const auto r = t.report(all + "}}");
    return r.ok ? parse(r.code) : Report{};
}

// The reports that somebody asked for in this session, by the plugin's key and its files' hash. Any thread.
class Reports {
public:
    // Nothing: it is being read, or nobody read it yet. ask: true the first time, then the caller sees to that.
    std::optional<Report> get(const std::string& id, bool& ask) {
        std::lock_guard<std::mutex> lk(mu_);
        const auto [it, fresh] = all_.try_emplace(id);
        ask = fresh;
        return it->second;
    }
    // True: a thread has to call work().
    bool add(const std::string& id, Plugin p) {
        std::lock_guard<std::mutex> lk(mu_);
        todo_.emplace_back(id, std::move(p));
        return !std::exchange(busy_, true);
    }
    void forget(const std::string& id) {   // it can be asked for again
        std::lock_guard<std::mutex> lk(mu_);
        all_.erase(id);
    }
    // What this Cinder can do is known, or other than it was: every report is made anew when somebody asks for it. False: there was none.
    bool again() {
        std::lock_guard<std::mutex> lk(mu_);
        todo_.clear();
        round_++;
        return !std::exchange(all_, {}).empty();
    }
    // One that was made before the plugin's files were in the folder.
    void put(const std::string& id, Report r) {
        std::lock_guard<std::mutex> lk(mu_);
        all_[id] = std::move(r);
    }
    // Reads until nothing waits. read(plugin) -> Report. done(): after each one, without the lock.
    template <class Read, class Done> void work(Read read, Done done) {
        for (;;) {
            std::pair<std::string, Plugin> one;
            int round;
            {
                std::lock_guard<std::mutex> lk(mu_);
                if (todo_.empty()) { busy_ = false; return; }
                one = std::move(todo_.front());
                todo_.pop_front();
                round = round_;
            }
            Report r;
            try { r = read(one.second); } catch (...) {}   // (no memory left: it is unread)
            {
                std::lock_guard<std::mutex> lk(mu_);
                if (round == round_) all_[one.first] = std::move(r);
            }
            done();
        }
    }

private:
    std::mutex mu_;
    std::map<std::string, std::optional<Report>> all_;
    std::deque<std::pair<std::string, Plugin>> todo_;
    int round_ = 0;
    bool busy_ = false;
};

}  // namespace plugin_report

// core/js.cpp. The report for a plugin in the plugins folder: userplugins::Shown has its key and hash. For whoever draws a
// page: it never waits. Nothing while the plugin is read, on a thread of its own; the pages are drawn again after that.
std::optional<plugin_report::Report> cinder_plugin_report(const std::string& key, const std::string& hash);
