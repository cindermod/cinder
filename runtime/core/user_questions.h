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
#include "core/json_get.h"

namespace userplugins {

struct Shown {
    uint64_t id = 0;                 // of exactly this question: other files, or asked once more, is another one
    std::string key, hash;           // what the answer is about
    std::string title;
    std::vector<std::string> intro, important, can;
    std::string trust;
    std::vector<std::string> names;  // the plugins that it is about, as far as known: their pages show it too
    bool replaces = false;           // it is for a plugin of Cinder's: the buttons are "Use Mine" and "Use Cinder's"
    bool question = true;            // false: only says why something doesn't run, title is all of it
    bool operator==(const Shown& o) const { return id == o.id && title == o.title && important == o.important && names == o.names; }
};

// A yes counts only when the question has been on the screen for this long: a click may have been meant for what was there before.
constexpr int64_t kReadMs = 1500;

// protects: what a plugin of Cinder's protects ("file names"), "" for the others.
template <class Protects> Shown shown_question(const nlohmann::json& q, Protects protects) {
    Shown s;
    const std::string name = json_str(q, "name", ""), file = json_str(q, "file", ""), problem = json_str(q, "problem", "");
    s.key = json_str(q, "key", ""), s.hash = json_str(q, "sha256", "");
    const bool multiple = json_bool(q, "multiple");
    if (!problem.empty()) {
        s.question = false;
        if (json_bool(q, "aside")) {
            s.title = name + ": Your version can't be used right now. Cinder's is used instead.";
            return s;
        }
        const std::string source = multiple ? file + " (" + name + ")" : name;
        const std::string big = json_str(q, "bigFile", "");
        s.title = problem == "big" && !big.empty() ? source + " doesn't run: " + big + " is too big. A plugin can have up to 64 MB."
                : problem == "big" ? source + " is too big for Cinder to check (more than 4,000 files or 64 MB), so it doesn't run."
                                   : source + " is switched off: Discord crashed " + (problem == "start" ? "while it was starting" : "soon after it started, so it may be the reason") +
                                         ". You can switch it on again in Cinder's settings.";
        return s;
    }
    if (q.contains("names") && q["names"].is_array())
        for (const auto& n : q["names"]) if (n.is_string()) s.names.push_back(n.template get<std::string>());
    const nlohmann::json none = nlohmann::json::array(), &replaces = q.contains("replaces") && q["replaces"].is_array() ? q["replaces"] : none;
    if (!replaces.empty()) {
        // The same question for a file, a folder or a zip. The plugin's page has the details.
        s.replaces = true;
        s.title = name;
        s.intro = {"This replaces a plugin that comes with Cinder. Use yours?"};
        if (json_bool(q, "changed")) s.intro.push_back("Your files have changed since you said yes. If you didn't change them, choose Use Cinder's.");
        for (const auto& r : replaces)
            if (const std::string what = r.is_string() ? protects(r.template get<std::string>()) : std::string(); !what.empty())
                s.important.push_back("Cinder's protects " + what + ". That protection then comes from yours.");
    } else if (json_bool(q, "changed")) {
        s.title = name + (multiple ? " have changed" : " has changed");
        const std::string subject = multiple ? "these plugins" : "this plugin";
        s.intro = {"The files for " + subject + " (" + file + ") differ from what you allowed. If you didn't expect this update, choose Keep It Off. "
                   "This also stops any previous version still running."};
    } else {
        s.title = "Run " + name + "?";
        s.intro = {file + " is in your plugins folder, but Cinder hasn't run it yet."};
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
    // For the page, which draws them now. name: only those about this plugin, for its own page.
    std::vector<Shown> drawn(int64_t now_ms, const std::string& name = "") {
        std::lock_guard<std::mutex> lk(mu_);
        std::vector<Shown> out;
        for (const Shown& s : list_) if (s.question && (name.empty() || std::count(s.names.begin(), s.names.end(), name))) {
            seen_.emplace(s.id, now_ms);
            out.push_back(s);
        }
        return out;
    }
    // A click on one of them. None: there is no such question any more. Soon: a yes that came too soon.
    enum class Click { None, Soon, Ok };
    Click answer(uint64_t id, bool yes, int64_t now_ms, Shown& out) {
        std::lock_guard<std::mutex> lk(mu_);
        const auto it = std::find_if(list_.begin(), list_.end(), [&](const Shown& s) { return s.question && s.id == id; });
        if (it == list_.end()) return Click::None;
        const auto seen = seen_.find(id);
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
            if (!s.question) { if (!told_[s.id]) { told_[s.id] = true; said_.clear(); return s.title; } continue; }
            open++;
            one = s.replaces ? s.title + ": " + s.intro[0] : s.title;
            fresh = fresh || !told_[s.id];
        }
        if (!fresh) return "";
        said_.clear();
        for (const Shown& s : list_) if (s.question) told_[s.id] = true, said_.push_back(s.id);
        // Each question covers one file or folder. Its previous version can still be running.
        return (open == 1 ? one + (one.back() == '?' ? "" : ".") : std::to_string(open) + " items in your plugins folder need review.") +
               " Decide under Plugins in Cinder's settings. The new code stays off until you allow it.";
    }
    // The notice asks about nothing any more: each question it was for has its answer, or its file is gone. Never for a problem.
    bool settled() {
        std::lock_guard<std::mutex> lk(mu_);
        return !said_.empty() && std::none_of(list_.begin(), list_.end(), [&](const Shown& s) { return std::count(said_.begin(), said_.end(), s.id); });
    }
private:
    std::mutex mu_;
    std::vector<Shown> list_;
    std::vector<uint64_t> said_;   // the questions the last notice was for
    std::map<std::string, uint64_t> ids_;
    std::map<uint64_t, int64_t> seen_;   // when each was drawn first
    std::map<uint64_t, bool> told_;
    uint64_t last_ = 0;
};

// Since when an open plugin's page shows a question. Having seen it on the Plugins page before doesn't count there: the second
// click of a double click that opens the page can be on its yes.
class PageReads {
public:
    enum What { Question, Download };
    void opened() { since_.clear(); }
    // True the first time since the page was opened.
    bool drawn(What what, uint64_t id, int64_t now_ms) { return since_.emplace(std::pair(what, id), now_ms).second; }
    bool read(What what, uint64_t id, int64_t now_ms) const {
        const auto it = since_.find({what, id});
        return it != since_.end() && now_ms - it->second >= kReadMs;
    }
private:
    std::map<std::pair<What, uint64_t>, int64_t> since_;
};

}  // namespace userplugins

// core/js.cpp. The questions for the Plugins page, or for the page of the plugin with this name, and the user's click
// on one of them (id: Shown's).
std::vector<userplugins::Shown> cinder_user_questions(const std::string& name = "");
void cinder_user_answer(uint64_t id, bool yes);
