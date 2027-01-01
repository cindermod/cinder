#pragma once
// The question before a file of the user plugins folder runs, as Cinder's own page draws it (ui/native_page.cpp, on top of
// Plugins). core/user_plugins.h decides what is asked and keeps the answers, core/js.cpp carries them between the two. All of
// it is C++: what a plugin's JavaScript does has no part in the question or its answer. No Phoenix in here: test/user_plugins_test.cpp.
#include <algorithm>
#include <cstdint>
#include <map>
#include <mutex>
#include <string>
#include <utility>
#include <vector>
#include "json.hpp"
#include "core/betterdiscord.h"
#include "core/json_get.h"
#include "core/own_instead.h"
#include "core/plugin_notes.h"
#include "core/report_words.h"

namespace userplugins {

struct Shown {
    uint64_t id = 0;                 // of exactly this question: other files, or asked once more, is another one
    std::string key, hash;           // what the answer is about
    std::string title;
    std::vector<std::string> intro, important, can;
    std::string trust;
    plugin_report::Words report;     // whether it will work here, for the page: drawn() adds it
    bool question = true;            // false: only says why something doesn't run, title is all of it
    bool card = false;               // ... and this has a card all the same, which OK takes away
    std::vector<std::string> ours;   // Cinder's own plugins that are used in place of the file
    own_instead::How how = own_instead::How::Same;
    std::string news;                // what the notice says about it
    bool operator==(const Shown& o) const { return id == o.id && title == o.title && important == o.important; }
};

// A yes counts only when the question has been on the screen for this long: a click may have been meant for what was there before.
constexpr int64_t kReadMs = 1500;

inline std::vector<std::string> names_at(const nlohmann::json& q, const char* key) {
    std::vector<std::string> out;
    if (const auto it = q.find(key); it != q.end() && it->is_array()) for (const auto& n : *it) if (n.is_string()) out.push_back(n.get<std::string>());
    return out;
}
// protects: what a plugin of Cinder's protects ("file names"), "" for the others.
template <class Protects> Shown shown_question(const nlohmann::json& q, Protects protects) {
    Shown s;
    const std::string name = json_str(q, "name", ""), file = json_str(q, "file", ""), problem = json_str(q, "problem", "");
    s.key = json_str(q, "key", ""), s.hash = json_str(q, "sha256", "");
    const std::vector<std::string> ours = names_at(q, "ours");
    if (json_bool(q, "other")) {
        s.question = false, s.card = true;
        s.ours = ours, s.how = q.value("how", 0) == (int)own_instead::How::Partly ? own_instead::How::Partly : own_instead::How::Alike;
        s.title = betterdiscord::kIs;
        s.intro = {file + " is in your plugins folder. It doesn't run."};
        if (const std::string needs = json_str(q, "needs"); !needs.empty()) s.intro.push_back(needs);
        s.news = "Cinder can't run " + file + ", a BetterDiscord plugin. See Plugins in Cinder's settings.";
        return s;
    }
    if (!ours.empty()) {
        s.question = false, s.card = true;
        s.ours = ours;
        s.title = ours.size() == 1 ? "Cinder already has this plugin" : "Cinder already has these plugins";
        s.intro = {file + " is in your plugins folder. It doesn't run, because Cinder uses its own."};
        s.news = s.title + (ours.size() == 1 ? ": " + ours[0] : "") + ". See Plugins in Cinder's settings.";
        // (names out of the file: in quotes, and not more than a card has room for)
        const std::vector<std::string> also = names_at(q, "also");
        std::string others;
        for (size_t i = 0; i < also.size() && i < 5; i++) others += (i ? ", \u201c" : "\u201c") + plugin_notes::short_name(also[i]) + "\u201d";
        if (also.size() > 5) others += " and " + std::to_string(also.size() - 5) + " more";
        if (!also.empty()) s.intro.push_back("What else is in that file doesn't run either: " + others + ".");
        return s;
    }
    const bool multiple = json_bool(q, "multiple");
    if (!problem.empty()) {
        s.question = false;
        const std::string source = multiple ? file + " (" + name + ")" : name;
        s.title = problem == "big" ? source + " is too big for Cinder to check (more than 4,000 files or 64 MB), so it doesn't run."
                                   : source + " is switched off: Discord crashed " + (problem == "start" ? "while it was starting" : "soon after it started, so it may be the reason") +
                                         ". You can switch it on again in Cinder's settings.";
        return s;
    }
    if (json_bool(q, "changed")) {
        s.title = name + (multiple ? " have changed" : " has changed");
        const std::string subject = multiple ? "these plugins" : "this plugin";
        s.intro = {"The files for " + subject + " (" + file + ") differ from what you allowed. If you didn't expect this update, choose Keep It Off. "
                   "This also stops any previous version still running."};
    } else {
        s.title = "Run " + name + "?";
        s.intro = {file + " is in your plugins folder, but Cinder hasn't run it yet."};
    }
    if (q.contains("replaces") && q["replaces"].is_array()) for (const auto& r : q["replaces"]) {
        const std::string ours = json_str(r, "name", ""), what = protects(ours);
        s.important.push_back("This replaces Cinder's own " + ours + " (" + json_str(r, "ours", "") + ") with " + json_str(r, "version", "") + "." +
                              (what.empty() ? "" : " It protects " + what + ". That protection then comes from this file."));
    }
    s.can = {"read your messages and what you type", "write, change and delete things in your name", "send what it sees to anybody on the internet", "open links, change your clipboard and keep files of its own"};
    s.trust = "Only allow it if you trust the person who made it. Nobody from Cinder has checked it.";
    return s;
}

class Questions {
public:
    // What waits for the user now (Loader::questions). True when that is something else than before.
    template <class Protects> bool set(const nlohmann::json& all, Protects protects) {
        std::vector<Shown> now;
        if (all.is_array()) for (const auto& q : all) now.push_back(shown_question(q, protects));
        std::lock_guard<std::mutex> lk(mu_);
        for (size_t i = 0; i < now.size(); i++) {
            const std::string what = now[i].key + '\n' + now[i].hash + '\n' + json_str(all[i], "problem", "") + '\n' +
                                     std::to_string(all[i].value("count", 0)) + '\n' + json_str(all[i], "source", "");
            uint64_t& id = ids_[what];
            now[i].id = id ? id : (id = ++last_);
        }
        if (now == list_) return false;
        list_ = std::move(now);
        seen_.clear();   // (they stand in other places now: the second click of a double click is no yes to the next one)
        return true;
    }
    // For the page, which draws them now. report_of(key, hash): what the report says by now. It never holds a question up.
    template <class ReportOf> std::vector<Shown> drawn(int64_t now_ms, ReportOf report_of) {
        std::vector<Shown> out;
        {
            std::lock_guard<std::mutex> lk(mu_);
            for (const Shown& s : list_) if (s.question) out.push_back(s);
            for (const Shown& s : list_) if (s.card) out.push_back(s);   // (below what needs an answer)
        }
        for (Shown& s : out) if (s.question) s.report = report_of(s.key, s.hash);   // (without the lock: it has one of its own)
        std::lock_guard<std::mutex> lk(mu_);
        // (a report that has come moves the buttons below it, and is there to be read)
        for (const Shown& s : out) if (const auto it = reported_.find(s.id); it != reported_.end() && !(it->second == s.report)) seen_.clear();
        reported_.clear();
        for (const Shown& s : out) {
            reported_[s.id] = s.report;
            seen_.emplace(s.id, now_ms);
        }
        return out;
    }
    // A click on one of them. None: there is no such question any more. Soon: a yes that came too soon.
    enum class Click { None, Soon, Ok };
    Click answer(uint64_t id, bool yes, int64_t now_ms, Shown& out) {
        std::lock_guard<std::mutex> lk(mu_);
        const auto it = std::find_if(list_.begin(), list_.end(), [&](const Shown& s) { return (s.question || s.card) && s.id == id; });
        if (it == list_.end()) return Click::None;
        const auto seen = seen_.find(id);
        if (yes && !it->question) return Click::None;
        if (yes && (seen == seen_.end() || now_ms - seen->second < kReadMs)) return Click::Soon;
        out = *it;
        return Click::Ok;
    }
    // What the notice says that hasn't been said yet, "" for nothing: each problem for itself, and one line for all questions.
    std::string news() {
        std::lock_guard<std::mutex> lk(mu_);
        std::string one;
        size_t open = 0;
        bool fresh = false;
        for (const Shown& s : list_) {
            if (!s.question) {
                if (std::exchange(told_[s.id], true)) continue;
                return s.card ? s.news : s.title;
            }
            open++;
            one = s.title;
            fresh = fresh || !told_[s.id];
        }
        if (!fresh) return "";
        for (const Shown& s : list_) if (s.question) told_[s.id] = true;
        // Each question covers one file or folder. Its previous version can still be running.
        return (open == 1 ? one + (one.back() == '?' ? "" : ".") : std::to_string(open) + " items in your plugins folder need review.") +
               " Decide under Plugins in Cinder's settings. The new code stays off until you allow it.";
    }
private:
    std::mutex mu_;
    std::vector<Shown> list_;
    std::map<std::string, uint64_t> ids_;
    std::map<uint64_t, int64_t> seen_;   // when each was drawn first
    std::map<uint64_t, plugin_report::Words> reported_;   // what the report said when it was drawn last
    std::map<uint64_t, bool> told_;
    uint64_t last_ = 0;
};

}  // namespace userplugins

// core/js.cpp. The questions for the Plugins page, and the user's click on one of them (id: Shown's).
std::vector<userplugins::Shown> cinder_user_questions();
void cinder_user_answer(uint64_t id, bool yes);
