#pragma once
// The parts of Vencord that one of the user's plugins imports and Cinder doesn't have. A missing name in an import keeps a
// whole file from loading, so the plugin gets a module of its own there: everything of Cinder's module, and for each missing
// name a stand-in (js/cinder/standin.js) that refuses in words when something uses it. Only modules of Vencord's and its forks'
// (userplugins::vencord_module): a library, a file of the plugin's own and a wrong name of Cinder's own modules still stop it.
// Cinder's own plugins never come here: the build has to fail on a wrong name.
// No Phoenix and no JS in here: core/js.cpp asks it, test/stand_ins_test.cpp and test/translate_test.cpp run it.
#include <algorithm>
#include <cstring>
#include <functional>
#include <map>
#include <set>
#include <string>
#include <utility>
#include <vector>
#include "json.hpp"
#include "core/user_plugins.h"

namespace stand_ins {

// One import (or export ... from) of a file: the module, as it stands in the quotes, and the names it takes from it.
struct Import {
    std::string from;
    std::vector<std::string> names;   // "default" too
};
inline constexpr size_t kNames = 1000, kLongest = 100;   // for each import; a longer name is none

inline bool part_of_word(char c) { return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '$' || (c & 0x80); }
inline bool is_word(const std::string& s) {
    return !s.empty() && s.size() <= kLongest && !(s[0] >= '0' && s[0] <= '9') && std::all_of(s.begin(), s.end(), [](char c) { return part_of_word(c) && !(c & 0x80); });
}

// What a file of JavaScript imports from modules that `wanted` names. Every "import" and "export" in it is tried, whatever it
// stands in: one too many (in a comment) is a name that nobody asks for, one too few would be an import that fails.
inline std::vector<Import> imports(const std::string& src, const std::function<bool(const std::string&)>& wanted) {
    const size_t n = src.size();
    std::vector<Import> out;
    std::vector<std::pair<std::string, size_t>> wholes;   // `import * as x`: the name x, and which of out it is
    size_t work = 0;   // (comments are read again from each "import" before them: a file made for that must not take long)
    auto skip = [&](size_t i) {
        for (;;) {
            while (i < n && (isspace((unsigned char)src[i]) || (unsigned char)src[i] == 0xa0)) i++;
            if (src.compare(i, 2, "//") != 0 && src.compare(i, 2, "/*") != 0) return i;
            const size_t from = i, e = src[i + 1] == '/' ? src.find('\n', i) : src.find("*/", i + 2);
            i = e == std::string::npos ? n : e + (src[i + 1] == '/' ? 1 : 2);
            work += i - from;
        }
    };
    auto word = [&](size_t& i) {
        const size_t from = i;
        while (i < n && part_of_word(src[i])) i++;
        return src.substr(from, std::min(i - from, kLongest + 1));
    };
    auto quoted = [&](size_t& i, std::string& text) {
        if (i >= n || (src[i] != '"' && src[i] != '\'')) return false;
        const size_t e = src.find_first_of(std::string("\n\\") + src[i], i + 1);
        if (e == std::string::npos || src[e] != src[i]) return false;
        text = src.substr(i + 1, e - i - 1);
        i = e + 1;
        return true;
    };
    // { a, b as c, default as d }: the names on the left. false: it isn't such a list. pattern: { a: b, c = 1 } of a const.
    auto list = [&](size_t& i, std::vector<std::string>& names, bool pattern) {
        if (i >= n || src[i] != '{') return false;
        for (i = skip(i + 1); i < n && src[i] != '}';) {
            if (src[i] == ',') { i = skip(i + 1); continue; }
            std::string text;
            const bool text_name = quoted(i, text);
            if (!text_name && (text = word(i)).empty()) return false;
            if (is_word(text) && names.size() < kNames) names.push_back(text);
            i = skip(i);
            if (pattern) {   // up to the next name of this level
                for (int depth = 0; i < n && (depth || (src[i] != ',' && src[i] != '}')); i++, work++)
                    depth += strchr("{[(", src[i]) ? 1 : strchr("}])", src[i]) ? -1 : 0;
                if (i < n) i = skip(i);
            } else if (src.compare(i, 2, "as") == 0 && i + 2 < n && !part_of_word(src[i + 2])) {
                i = skip(i + 2);
                if (!quoted(i, text) && word(i).empty()) return false;
                i = skip(i);
            }
            if (i < n && src[i] != ',' && src[i] != '}') return false;
        }
        if (i < n) i++;
        return i <= n;
    };
    // The "{" before a "}" that src[i - 1] is, or i.
    auto open_of = [&](size_t i) {
        for (size_t k = i; k && i - k < 4000; k--, work++) if (src[k - 1] == '{') return k - 1;
        return i;
    };
    auto put = [&](const std::string& from, std::vector<std::string> names, const std::vector<std::string>& whole = {}) {
        if (!wanted(from)) return;
        auto at = std::find_if(out.begin(), out.end(), [&](const Import& x) { return x.from == from; });
        if (at == out.end()) at = out.insert(out.end(), {from, {}});
        for (auto& x : names) if (at->names.size() < kNames) at->names.push_back(std::move(x));
        for (const auto& w : whole) if (is_word(w) && wholes.size() < 100) wholes.push_back({w, size_t(at - out.begin())});
    };
    // const { a, b } = await import("x"), const x = await import("x"), (await import("x")).a. at: where "import" stands.
    auto dynamic = [&](size_t at, size_t after, const std::string& from) {
        std::vector<std::string> names, whole;
        auto back = [&](size_t i) { while (i && isspace((unsigned char)src[i - 1])) i--; return i; };
        size_t i = back(at);
        if (i >= 5 && src.compare(i - 5, 5, "await") == 0) {
            i = back(i - 5);
            if (i && src[i - 1] == '(') {
                size_t k = skip(after);
                if (k < n && src[k] == ')' && (k = skip(k + 1)) < n && src[k] == '.') { k = skip(k + 1); names.push_back(word(k)); }
            } else if (i && src[i - 1] == '=') {
                i = back(i - 1);
                if (i && src[i - 1] == '}') {
                    size_t open = open_of(i);
                    list(open, names, true);
                } else {
                    size_t b = i;
                    while (b && part_of_word(src[b - 1])) b--;
                    whole.push_back(src.substr(b, std::min(i - b, kLongest + 1)));
                }
            }
        }
        names.erase(std::remove_if(names.begin(), names.end(), [](const std::string& x) { return !is_word(x); }), names.end());
        put(from, names, whole);
    };
    for (size_t at = 0; (at = src.find("port", at)) != std::string::npos && work < 32 * n + 1000000; at += 4) {
        const bool in = at >= 2 && src.compare(at - 2, 2, "im") == 0, ex = at >= 2 && src.compare(at - 2, 2, "ex") == 0;
        if ((!in && !ex) || (at > 2 && (part_of_word(src[at - 3]) || src[at - 3] == '.')) || (at + 4 < n && part_of_word(src[at + 4]))) continue;
        size_t i = skip(at + 4);
        std::string from, first;
        std::vector<std::string> names, whole;
        if (in && i < n && src[i] == '(') {
            i = skip(i + 1);
            if (quoted(i, from) && wanted(from) && (i = skip(i)) < n && (src[i] == ')' || src[i] == ',')) dynamic(at - 2, src[i] == ')' ? i + 1 : n, from);
            continue;
        }
        if (in && quoted(i, from)) { put(from, {}); continue; }
        if (in && i < n && part_of_word(src[i])) {
            word(i);
            names.push_back("default");
            i = skip(i);
            if (i < n && src[i] == ',') i = skip(i + 1);
        }
        if (i < n && src[i] == '*') {
            i = skip(i + 1);
            if (src.compare(i, 2, "as") == 0) { i = skip(i + 2); const std::string w = word(i); if (in) whole.push_back(w); i = skip(i); }
        } else if (i < n && src[i] == '{') {
            if (!list(i, names, false)) continue;
            i = skip(i);
        }
        if (src.compare(i, 4, "from") != 0) continue;
        i = skip(i + 4);
        if (quoted(i, from)) put(from, std::move(names), whole);
    }
    // x.name, x?.name and { name } = x of an `import * as x`.
    for (const auto& [name, index] : wholes) {
        auto& names = out[index].names;
        for (size_t at = 0; (at = src.find(name, at)) != std::string::npos && work < 64 * n + 1000000; ) {
            const size_t from = at;
            at += name.size();
            work += 16;
            if ((from && (part_of_word(src[from - 1]) || src[from - 1] == '.')) || (at < n && part_of_word(src[at]))) continue;
            size_t i = skip(at);
            if (src.compare(i, 2, "?.") == 0) i++;
            if (i < n && src[i] == '.') { i = skip(i + 1); if (std::string w = word(i); is_word(w) && names.size() < kNames) names.push_back(w); continue; }
            size_t b = from;
            while (b && isspace((unsigned char)src[b - 1])) b--;
            if (b < 2 || src[b - 1] != '=') continue;
            for (b--; b && isspace((unsigned char)src[b - 1]);) b--;
            if (!b || src[b - 1] != '}') continue;
            size_t open = open_of(b);
            list(open, names, true);
        }
    }
    for (auto& x : out) {   // each once, in their order
        std::set<std::string> seen;
        x.names.erase(std::remove_if(x.names.begin(), x.names.end(), [&](const std::string& w) { return !seen.insert(w).second; }), x.names.end());
    }
    return out;
}

// The modules that can get stand-ins: Vencord's, Node's and Electron's.
inline bool wanted(const std::string& from) { return userplugins::vencord_module(from) || !userplugins::node_here(from).empty() || !userplugins::node_module(from).empty(); }
// What Cinder calls it: "@utils/misc.js" is "@utils/misc", "node:path" is "cinder/nodePath".
inline std::string plain(const std::string& from) {
    if (std::string here = userplugins::node_here(from); !here.empty()) return here;
    return from.size() > 3 && from.compare(from.size() - 3, 3, ".js") == 0 ? from.substr(0, from.size() - 3) : from;
}

// What is asked while the user's plugins load, all under the JS lock.
class StandIns {
public:
    // Notes what a file of a plugin imports. code: as the engine gets it.
    void read(const std::string& path, const std::string& code) {
        auto found = imports(code, wanted);
        if (!found.empty()) files_[path] = std::move(found);
    }
    // Of the modules that these files import, the ones whose names nobody asked for yet. there: whether Cinder has one.
    template <class Files, class There> std::vector<std::string> unknown(const Files& files, There there) const {
        std::set<std::string> out;
        for (const auto& file : files)
            if (const auto it = files_.find(file.first); it != files_.end())
                for (const Import& x : it->second)
                    if (const std::string id = plain(x.from); !names_.count(id) && there(id)) out.insert(id);
        return {out.begin(), out.end()};
    }
    // The script that asks: it gives __cinder.modulesHave() each of them.
    static std::string question(const std::vector<std::string>& modules) {
        std::string imports, object;
        for (size_t i = 0; i < modules.size(); i++) {
            imports += "import * as m" + std::to_string(i) + " from " + nlohmann::json(modules[i]).dump() + "; ";
            object += nlohmann::json(modules[i]).dump() + ": m" + std::to_string(i) + ", ";
        }
        return imports + "__cinder.modulesHave({ " + object + "});";
    }
    // What it said: { "@webpack/common": ["React", ...] }.
    void known(const nlohmann::json& answer) {
        if (!answer.is_object()) return;
        for (const auto& [id, list] : answer.items()) {
            if (!list.is_array()) continue;
            auto& names = names_[id];
            for (const auto& x : list) if (x.is_string()) names.insert(x.get<std::string>());
        }
    }
    // The source of the module that the file gets for `from`, or "": nothing of it is missing (or nobody knows), and it gets
    // Cinder's. there: whether Cinder has the module. plugin: what the engine calls the plugin's main file, for standin.js.
    std::string module(const std::string& path, const std::string& from, bool there, const std::string& plugin) const {
        if (!wanted(from)) return "";
        const auto has = names_.find(plain(from));
        if (there && has == names_.end()) return "";
        std::vector<std::string> missing;
        bool whole = false;   // its default export is wanted, and it's there
        if (const auto it = files_.find(path); it != files_.end())
            for (const Import& x : it->second) if (x.from == from)
                for (const std::string& name : x.names) {
                    if (!there || !has->second.count(name)) missing.push_back(name);
                    else whole |= name == "default";
                }
        if (there && missing.empty()) return "";
        auto text = [](const std::string& s) { return nlohmann::json(s).dump(-1, ' ', true, nlohmann::json::error_handler_t::replace); };
        const bool node = !userplugins::vencord_module(from);
        const std::string maker = node ? "missingNode" : "missingPart", have = text(node ? plain(from) : from);
        std::string src = "import { " + maker + " } from \"cinder/standin\"; ";
        if (there) src += "export * from " + have + "; " + (whole ? "export { default } from " + have + "; " : "");
        src += "const part = " + maker + "(" + text(plugin) + ", " + text(from);
        if (node) src += ", " + text(from == "electron" ? "This plugin uses Electron's \"electron\", which Cinder doesn't have." : userplugins::node_module(from));
        src += ")";
        std::string exports;
        for (size_t i = 0; i < missing.size(); i++) {
            const std::string p = "p" + std::to_string(i);
            src += ", " + p + " = part(" + text(missing[i]) + ")";
            exports += p + " as " + missing[i] + ", ";
        }
        return src + "; export { " + exports + "};";
    }

private:
    std::map<std::string, std::vector<Import>> files_;     // path -> its imports of Vencord's modules
    std::map<std::string, std::set<std::string>> names_;   // a module of Cinder's -> what it exports
};

}  // namespace stand_ins
