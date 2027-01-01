#pragma once
// core/plugin_report.h in sentences, for the question before a plugin runs, its page, and the window that adds one. Every
// sentence is Cinder's. A name out of the plugin stands in quotes behind Cinder's words, so that none reads as a line of its own.
// Nothing here promises anything: the reader goes by names, and "some" was right for about half of the plugins it was tried
// with, the others did nothing. No Phoenix in here: test/plugin_report_test.cpp has every sentence.
#include <algorithm>
#include <map>
#include <optional>
#include <string>
#include <utility>
#include <vector>
#include "core/plugin_report.h"

namespace plugin_report {

inline constexpr const char* kTitle = "Will it work here?";
inline constexpr const char* kNotSafety = "This is only about whether it works. Cinder can't tell if it's safe.";
inline constexpr const char* kPatchNote = "Parts of this plugin change Discord's web app. They do nothing in Discord's new app.";   // as Loader::page_note says it
inline constexpr size_t kReasons = 6;

struct Words {
    std::string headline;
    std::vector<std::string> reasons;   // at most kReasons
    std::string more;                   // "and 2 more", or ""
    std::vector<std::string> after;     // whole sentences below the reasons
    std::vector<std::string> said;      // the ends of other lines of the page that say one of these reasons too (rest_of)
    bool operator==(const Words& o) const { return headline == o.headline && reasons == o.reasons && more == o.more && after == o.after; }
};

// What js/cinder.js (FEATURES) calls them is for people who write plugins. These are the ones that need other words here.
inline constexpr std::pair<const char*, const char*> kPlain[] = {
    {"commands", "slash commands"},
    {"gateway.rewrite", "changing what Discord gets from its server"},
    {"gateway.send", "changing what Discord sends to its server"},
    {"gateway.inject", "messages that only you see, and changes to messages on your screen"},
    {"rest", "requests to Discord in your name"},
    {"http.request", "changing what Discord sends"},
    {"http.response", "changing what Discord gets"},
    {"http.block", "stopping what Discord sends"},
    {"http.url", "changing which address Discord asks"},
    {"message.send", "looking at a message before it is sent"},
    {"notice", "the bar at the top of the window"},
    {"notify", "notifications"},
    {"modal", "windows of its own"},
    {"clipboard", "copying text"},
    {"links", "opening links"},
    {"navigate", "going to a channel or message"},
    {"links.hook", "looking at a link before it opens"},
    {"composer.text", "the text in the message box"},
    {"files.pick", "choosing a file"},
    {"message.click", "clicks on messages"},
    {"channel.click", "clicks on channels"},
    {"keys", "keyboard shortcuts"},
    {"assets", "other pictures in place of Discord's"},
    {"choices", "changing what Discord decides"},
};

// "a", "b" and 3 more
inline std::string and_more(const std::vector<std::string>& all, int more, const char* between) {
    std::string out;
    for (const std::string& one : all) out += (out.empty() ? "" : between) + one;
    return more <= 0 ? out : out + (out.empty() ? "" : " and ") + std::to_string(more) + (out.empty() ? "" : " more");
}
inline std::string feature_words(const Report& r, const std::string& id) {
    for (const auto& [name, plain] : kPlain) if (id == name) return plain;
    const auto it = r.words.find(id);
    return it == r.words.end() ? "" : it->second;
}

inline std::string reason(const Report& r, const Line& l, std::vector<std::string>* said = nullptr) {
    static const std::map<std::string, const char*> before = {
        {"module", "Parts of Vencord that Cinder doesn't have"},
        {"export", "Things from Vencord that Cinder doesn't have"},
        {"plugin", "Code of other plugins, which isn't in its files"},
        {"library", "Libraries that aren't in its files. Only the person who made the plugin can add them"},
        {"node", "Parts of Node.js. Discord's new app has none"},
        {"file", "Files of its own that aren't there"},
        {"constant", "Settings of Vencord's build that Cinder doesn't have"},
        {"page", "Parts of a web page or of Discord's web app. The new app has none"},
        {"event", "Events that don't come here"},
        {"action", "Actions of Discord's web app that do nothing here"},
        {"menu", "Menus that Cinder can't add to"},
        {"finder", "Code of Discord's web app. The new app has none"},
        {"member", "Functions that Cinder doesn't have"},
        {"element", "Elements that only a web page can show"},
        {"field", "Parts of a Vencord plugin that do nothing here"},
    };
    if (l.kind == "none") return "There is no Vencord plugin in this file.";
    if (l.kind == "patches") return "It changes Discord's web app" + (l.more > 1 ? " in " + std::to_string(l.more) + " places" : std::string()) + ". The new app has none, so that does nothing.";
    if (l.kind == "code") return "It loads more code while it runs, or makes some. Cinder can't tell what that needs.";
    if (l.kind == "style") return "It has styles for a web page. They do nothing here.";
    std::vector<std::string> names;
    int more = l.more;
    if (l.kind == "feature") {
        for (const std::string& id : l.names) {
            const std::string words = feature_words(r, id);
            if (words.empty()) { more++; continue; }
            names.push_back(words);
            if (said) if (const auto it = r.words.find(id); it != r.words.end()) said->push_back(": " + it->second);   // (hostNotes in js/cinder.js)
        }
        return "Cinder can't do this on your computer right now" + (names.empty() ? "." : ": " + and_more(names, more, "; ") + ".");
    }
    const auto it = before.find(l.kind);
    if (it == before.end()) return "";
    for (const std::string& n : l.names) names.push_back("\u201c" + n + "\u201d");
    return it->second + (names.empty() ? "." : ": " + and_more(names, more, ", ") + ".");
}

// Nothing: it is being read.
inline Words words(const std::optional<Report>& report) {
    Words w;
    if (!report) { w.headline = "Cinder is reading its files. That can take a few seconds."; return w; }
    const Report& r = *report;
    const bool some = r.verdict == "some";
    w.headline = r.verdict == "stops" ? "It can't start here."
               : r.verdict == "nothing" ? "It most likely does nothing here."
               : some ? "Some of what it needs isn't here. It may do little or nothing."
               : r.verdict == "clear" ? "Cinder found nothing that's missing."
               : "Cinder couldn't read all of it, so it can't tell.";
    size_t left = 0;
    bool patches = false;
    for (const Line& l : r.lines) {
        patches = patches || l.kind == "patches";
        if (w.reasons.size() >= kReasons) { left++; continue; }
        if (std::string line = reason(r, l, &w.said); !line.empty()) {
            w.reasons.push_back(std::move(line));
            if (l.kind == "patches") w.said.push_back(kPatchNote);
        }
    }
    if (left) w.more = "and " + std::to_string(left) + " more";
    if (r.verdict == "clear") w.after.push_back("Whether it does what it says, you'll see when it's on.");
    if (r.verdict == "nothing" && w.reasons.empty()) w.after.push_back("Cinder found nothing in it that starts something here.");
    if (!some) return w;
    std::vector<std::string> has;
    bool only_menus = patches, menus = false;
    for (const std::string& id : r.found) {
        const bool menu = id.compare(0, 5, "menu.") == 0;
        menus = menus || menu;
        only_menus = only_menus && (menu || id == "settings");
        if (const std::string one = id == "settings" ? "its settings" : feature_words(r, id); !one.empty()) has.push_back(one);
    }
    if (!has.empty()) {
        const int more = (int)has.size() - (int)std::min(has.size(), kReasons);
        has.resize(has.size() - (size_t)more);
        w.after.push_back("Cinder has what it needs for: " + and_more(has, more, "; ") + ".");
    }
    if (only_menus && menus) w.after.push_back("Its menu entries can appear, but what they switch may be a change to the web app.");
    return w;
}

// The other lines about the plugin on its page (PluginDef::note), without what the report above them says already.
inline std::vector<std::string> rest_of(const std::string& note, const Words& w) {
    std::vector<std::string> out;
    for (size_t at = 0; at < note.size();) {
        const size_t end = std::min(note.find('\n', at), note.size());
        std::string line = note.substr(at, end - at);
        at = end + 1;
        for (const std::string& s : w.said) if (line.size() >= s.size() && line.compare(line.size() - s.size(), s.size(), s) == 0) {
            line.resize(s[0] == ':' ? 0 : line.size() - s.size());
            while (!line.empty() && line.back() == ' ') line.pop_back();
        }
        if (!line.empty()) out.push_back(std::move(line));
    }
    return out;
}

// The small line on its card among the other plugins, or "". `part`: what else Cinder knows about it. One that didn't start keeps that.
// The line for a missing feature ("Works in part on ...: see its page") says too much about a plugin that nobody has tried.
inline std::string card_line(const std::optional<Report>& r, const std::string& part = "") {
    constexpr std::string_view kSee = ": see its page";
    const bool sum = part.size() > kSee.size() && part.compare(part.size() - kSee.size(), kSee.size(), kSee) == 0;
    if (!part.empty() && !sum) return part;
    const std::string& v = r ? r->verdict : part;
    return v == "stops" ? "Can't start here: see its page" : v == "nothing" ? "Most likely does nothing here: see its page"
         : v == "some" || sum ? "Some of what it needs isn't here: see its page" : "";
}

}  // namespace plugin_report
