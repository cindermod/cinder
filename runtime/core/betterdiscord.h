#pragma once
// A plugin that was made for BetterDiscord. Cinder runs none: they work on the web page that Discord's old app was. Such a file
// is recognised before anybody is asked about it, and never run. What Cinder has itself for the same thing is in
// tools/plugin-report/have.json. Only the text of the file is looked at. No Phoenix in here: test/user_plugins_test.cpp.
#include <algorithm>
#include <cctype>
#include <initializer_list>
#include <string>
#include <string_view>
#include <vector>
#include "core/json_get.h"

namespace betterdiscord {

inline constexpr const char* kIs = "This is a BetterDiscord plugin. Cinder can't run those.";
inline constexpr const char* kOnly = "There are only BetterDiscord plugins at this address. Cinder can't run those.";
inline constexpr const char* kOnlyZip = "Cinder can't run BetterDiscord plugins.";   // (a toast: two short lines are all that it shows)

struct Found {
    bool is = false;
    std::string name;   // what it calls itself (hostile: for have.json only, never shown)
    std::string why;    // what it needs, when there is nothing else to say
};

inline bool letter(char c) { return isalnum((unsigned char)c) || c == '_' || c == '$'; }
inline bool has_word(std::string_view src, std::string_view w) {
    for (size_t at = 0; (at = src.find(w, at)) != src.npos; at += w.size())
        if ((!at || !letter(src[at - 1])) && (at + w.size() >= src.size() || !letter(src[at + w.size()]))) return true;
    return false;
}
inline bool named_so(std::string_view file) {
    constexpr std::string_view kEnd = ".plugin.js";
    if (file.size() <= kEnd.size()) return false;
    for (size_t i = 0; i < kEnd.size(); i++) if (tolower((unsigned char)file[file.size() - kEnd.size() + i]) != kEnd[i]) return false;
    return true;
}
// "a/Name.plugin.js" -> "Name"
inline std::string stem(std::string_view file) {
    file = file.substr(file.rfind('/') + 1);
    return std::string(named_so(file) ? file.substr(0, file.size() - 10) : file);
}

// file: what it is called. The comment at the top with its @name, or that ending, is BetterDiscord's. So is what it starts from:
// BdApi or module.exports. One that calls definePlugin is for Vencord or Cinder, whatever else is in it.
inline Found look(std::string_view file, std::string_view src) {
    Found f;
    size_t at = src.compare(0, 3, "\xEF\xBB\xBF") == 0 ? 3 : 0;
    while (at < src.size() && isspace((unsigned char)src[at])) at++;
    std::string_view head;
    if (src.compare(at, 2, "/*") == 0) head = src.substr(at, std::min(src.find("*/", at + 2), src.size()) - at);
    if (const size_t name = head.find("@name"); name != head.npos && name + 5 < head.size() && (head[name + 5] == ' ' || head[name + 5] == '\t')) {
        const std::string_view line = head.substr(name + 6, head.find_first_of("\r\n", name) - name - 6);
        const size_t from = line.find_first_not_of(" \t"), to = line.find_last_not_of(" \t");
        if (from != line.npos) f.name = line.substr(from, std::min<size_t>(to - from + 1, 100));
    }
    if (f.name.empty() && !named_so(file)) return f;
    if (f.name.empty()) f.name = stem(file);
    const std::string_view code = src.substr(at + head.size());
    const bool api = has_word(code, "BdApi");
    f.is = (api || code.find("module.exports") != code.npos) && !has_word(code, "definePlugin");
    if (!f.is) return f;
    auto any = [&](std::initializer_list<std::string_view> words) { for (std::string_view w : words) if (code.find(w) != code.npos) return true; return false; };
    f.why = any({"BDFDB", "ZeresPluginLibrary", "ZLibrary", "0PluginLibrary"}) ? "It needs a library that only BetterDiscord has."
          : any({"Patcher", "Webpack", "findModule", "getModule"}) ? "It changes Discord's web app. The new app has none."
          : any({"document.", "querySelector", "MutationObserver"}) ? "It changes the web page that Discord's old app was. The new app is none."
          : any({"addStyle", "injectCSS", "insertCSS"}) ? "It only has styles for Discord's web app. They do nothing in the new app."
          : "It needs functions that only BetterDiscord has.";
    return f;
}

// What Cinder has for that. have: have.json, {"same": {"Its name": ["Cinder's"]}, "part": {...}}. In any letters, without spaces.
struct Own { std::vector<std::string> names; bool part = false; };
inline std::string plain(std::string_view s) {
    std::string out;
    for (char c : s) if (c != ' ') out += (char)tolower((unsigned char)c);
    return out;
}
template <class Names> Own own(const nlohmann::json& have, const std::string& name, const Names& cinders) {
    const std::string wanted = plain(name);
    Own o;
    if (wanted.empty()) return o;
    for (const char* kind : {"same", "part"}) {
        if (!have.is_object() || !have.contains(kind) || !have[kind].is_object()) continue;
        for (const auto& [theirs, ours] : have[kind].items()) {
            if (plain(theirs) != wanted || !ours.is_array()) continue;
            for (const auto& n : ours) if (n.is_string() && cinders.count(n.template get<std::string>())) o.names.push_back(n.template get<std::string>());
            o.part = kind[0] == 'p';
            if (!o.names.empty()) return o;
        }
    }
    for (const std::string& n : cinders) if (plain(n) == wanted) return {{n}, false};
    return {};
}

// The same for a window that has no cards: a sentence to put behind kIs, or "".
struct Any : std::vector<std::string> { size_t count(const std::string&) const { return 1; } };   // (all of have.json are Cinder's: test/plugin_report_test.mjs)
inline std::string also(const nlohmann::json& have, const std::string& name) {
    const Own o = own(have, name, Any{});
    std::string all;
    for (const std::string& n : o.names) all += (all.empty() ? "" : ", ") + n;
    return all.empty() ? "" : (o.part ? " Cinder has something for a part of it: " : " Cinder has something for the same thing: ") + all + ". Look under Plugins.";
}

}  // namespace betterdiscord
