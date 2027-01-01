#pragma once
// The plugins in a GitHub repository, or in a zip with several, and the file that is made of the one somebody picks: only
// what Cinder would read of it, so the window can show all that is saved. Nothing here touches the disk or the network.
// test/user_pick_test.cpp runs it.
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <set>
#include <string>
#include <vector>
#include "core/user_add.h"
#include "core/user_address.h"

namespace user_pick {

constexpr size_t kLooked = userplugins::kMaxBytes;             // of code, while looking for plugins
constexpr size_t kMostPlugins = 5000;
constexpr int kUp = 8;   // how many folders above a file can have the plugin's index file

struct One {
    std::string dir;    // the plugin's folder as it is written there, "" or "pets/"; of a single file the folder it is in
    std::string main;   // "index.tsx", or "cat.tsx"
    std::string name;   // what the plugin calls itself, else its folder or file
    bool folder = true;
    bool again = false;   // another one has this name too
    std::string at() const { return folder ? dir.substr(0, dir.empty() ? 0 : dir.size() - 1) : dir + main; }
};

struct Packed {
    std::string problem;
    std::string name, index, bytes;             // the file for the plugins folder; index: of a zip
    std::map<std::string, std::string> files;   // all that is in it
    std::vector<std::string> outside;           // files it asks for that are there, but not in its folder
    std::vector<std::string> missing;           // ... and its imports that lead to no file with code
};

// Whether a file calls definePlugin(...). Vencord's own function of that name isn't a plugin.
inline bool defines(const std::string& src) {
    auto word = [](char c) { return isalnum((unsigned char)c) || c == '_' || c == '$'; };
    for (size_t at = 0; (at = src.find("definePlugin", at)) != std::string::npos;) {
        size_t before = at, end = at += 12;
        if (before && word(src[before - 1])) continue;
        while (end < src.size() && isspace((unsigned char)src[end])) end++;
        if (end >= src.size() || src[end] != '(') continue;
        while (before && isspace((unsigned char)src[before - 1])) before--;
        if (before < 8 || src.compare(before - 8, 8, "function") != 0) return true;
    }
    return false;
}

// The "./x" that a file imports, as they are written, each once: of `import`, `export ... from` and `require`. What stands in a
// comment or only brings types isn't asked for when the plugin runs.
inline std::set<std::string> imported(const std::string& src) {
    auto letter = [](char c) { return isalnum((unsigned char)c) || c == '_' || c == '$'; };
    auto space = [](char c) { return isspace((unsigned char)c) != 0; };
    auto trimmed = [&](size_t end) { while (end && space(src[end - 1])) end--; return end; };
    auto word = [&](size_t end, const char* w) {
        const size_t n = strlen(w);
        return end >= n && src.compare(end - n, n, w) == 0 && (end == n || (!letter(src[end - n - 1]) && src[end - n - 1] != '.'));
    };
    auto types = [&](size_t end) {   // import type { A } from
        const size_t start = end - std::min<size_t>(end, 1024);
        const std::string s = src.substr(start, end - start);
        size_t after = 0;
        for (const char* w : {"import", "export"})
            for (size_t at = s.rfind(w); at != std::string::npos; at = at ? s.rfind(w, at - 1) : std::string::npos)
                if ((!at || !letter(s[at - 1])) && !letter(s[at + 6])) { after = std::max(after, at + 6); break; }
        if (!after) return false;
        while (space(s[after])) after++;
        if (s.compare(after, 4, "type") != 0 || letter(s[after + 4])) return false;
        for (after += 4; space(s[after]);) after++;
        return s[after] != ',' && after + 4 != s.size();   // (else "type" is the name of what it imports)
    };
    std::set<std::string> out;
    size_t lead = 0;        // the first sign of the line
    bool begun = false;
    for (size_t i = 0; i + 2 < src.size(); i++) {
        const char q = src[i];
        if (q == '\n') begun = false;
        else if (!begun && !space(q)) begun = true, lead = i;
        if ((q != '"' && q != '\'') || src[i + 1] != '.' || src[lead] == '*' || (src[lead] == '/' && (src[lead + 1] == '/' || src[lead + 1] == '*'))) continue;
        const size_t e = src.find_first_of(std::string("\n") + q, i + 1);
        if (e == std::string::npos || src[e] != q || e - i > 1024) continue;
        const std::string name = src.substr(i + 1, e - i - 1);
        if (!userplugins::relative(name) || out.count(name)) continue;
        const size_t b = trimmed(i);
        bool asks = word(b, "from") ? !types(b) : word(b, "import");
        if (const size_t call = b && src[b - 1] == '(' ? trimmed(b - 1) : 0; call)   // (typeof import("./x") is a type)
            asks = word(call, "require") || (word(call, "import") && !word(trimmed(call - 6), "typeof"));
        if (asks) out.insert(name);
    }
    return out;
}
// What a plugin imports that doesn't lead to a file with code. A style sheet isn't one of them, no plugin stops without it, and
// neither is a file that only has types. A text that it wants (file://) is one.
inline std::vector<std::string> missing(const userplugins::Plugin& p, const std::function<bool(const std::string&)>& is_file) {
    std::set<std::string> out;
    const std::string own = p.key.find('/') == std::string::npos ? "" : p.entry.substr(0, p.entry.rfind('/'));
    for (const auto& [path, src] : p.files) if (!userplugins::text_file(path)) {
        for (const std::string& name : userplugins::library_names(src))
            if (name.compare(0, 7, "file://") == 0 && !p.files.count(userplugins::text_path(own, path.substr(0, path.rfind('/') + 1), name))) out.insert(name.substr(7, name.find('?') - 7));
        for (const std::string& name : imported(src)) {
            if (userplugins::lower_name(name.substr(0, name.find('?'))).ends_with(".css")) continue;
            const std::string to = userplugins::neighbour(path.substr(0, path.rfind('/') + 1), name);
            if (userplugins::resolve(to, is_file).empty() && !is_file(to + ".d.ts")) out.insert(name);
        }
    }
    return {out.begin(), out.end()};
}

// A plugin's name as a file's, on every system: "" when nothing is left of it.
inline std::string file_stem(const std::string& name) {
    std::string s;
    for (char c : plugin_notes::visible_text(name, true)) if (!strchr("/\\:*?\"<>|", c)) s += c;
    size_t n = std::min<size_t>(s.size(), 60);
    while (n && n < s.size() && ((unsigned char)s[n] & 0xc0) == 0x80) n--;
    s.resize(n);
    while (!s.empty() && (s.back() == '.' || s.back() == ' ')) s.pop_back();
    s.erase(0, std::min(s.find_first_not_of(". "), s.size()));
    std::string first = userplugins::lower_name(s.substr(0, s.find('.')));   // (Windows' names for devices)
    while (!first.empty() && first.back() == ' ') first.pop_back();
    for (const char* device : {"con", "prn", "aux", "nul", "index", "node_modules"}) if (first == device) return "";
    if (first.size() == 4 && (first.compare(0, 3, "com") == 0 || first.compare(0, 3, "lpt") == 0) && isdigit((unsigned char)first[3])) return "";
    while (s.size() > 2 && s.ends_with(".d")) s.resize(s.size() - 2);   // (name.d.ts isn't a plugin)
    return s;
}

class Files {
public:
    // name: for a plugin that has none and lies at the top. by_folder: the folder around everything says it better.
    Files(std::string bytes, std::string name, bool by_folder = false) : zip_(std::move(bytes), kLooked, userplugins::Zip::Kind::Several), name_(std::move(name)) {
        const std::vector<std::string> all = zip_.written();
        // One folder around everything, as GitHub makes it with the commit in its name, says nothing.
        size_t top = all.empty() ? 0 : all[0].find('/') + 1;
        for (const std::string& p : all) if (userplugins::lower_name(p.substr(0, top)) != userplugins::lower_name(all[0].substr(0, top))) top = 0;
        if (top) top_ = all[0].substr(0, top);
        if (top && by_folder) name_ = top_.substr(0, top - 1);
        for (const std::string& p : all) {
            const std::string below = p.substr(top);
            paths_[userplugins::lower_name(below)] = below;
        }
    }
    const std::string& problem() const { return zip_.problem(); }
    // The commit that GitHub made this zip of, or "".
    std::string commit() const { return user_address::commit(zip_.comment()); }

    // The plugins below a folder ("pets", "" for all), as Vencord finds them: a folder with an index file, else a single file.
    // When the folder itself is one, it is the only one.
    std::vector<One> find(const std::string& below) {
        std::lock_guard<std::mutex> lk(mu_);
        const std::string from = below.empty() ? "" : userplugins::lower_name(below) + "/";
        std::map<std::string, One> found;   // by their place
        std::vector<std::string> calls;
        for (auto it = paths_.lower_bound(from); it != paths_.end() && it->first.compare(0, from.size(), from) == 0; ++it)
            if (looked_at(it->first.substr(from.size())) && calls_it(it->first)) calls.push_back(it->first);
        for (const std::string& path : calls) {
            const std::string dir = folder_of(path);
            const bool main = index_of(dir) == path;
            std::string own = main ? dir : "?";   // the folder of the plugin that this file belongs to
            int up = 0;
            for (std::string d = dir; up < kUp; d = folder_of(d.substr(0, d.size() - 1)), up++) {
                const std::string index = index_of(d);
                if (!index.empty() && index != path && ((!main && calls_it(index)) || reached(d, index).count(path))) { own = d; break; }
                if (d.size() <= from.size()) break;
            }
            const bool folder = own != "?";
            One& one = found[folder ? own : path];
            if (!one.main.empty()) continue;
            one = make(folder ? index_of(own) : path, folder);
            // (its index file can leave definePlugin to another one)
            if (const std::string named = named_in(path); !named.empty() && named_in(userplugins::lower_name(one.dir + one.main)).empty()) one.name = named;
        }
        // (the code of a whole repository isn't kept: a plugin that is picked is read again)
        sources_.clear(), imports_.clear(), reached_.clear();
        std::vector<One> out;
        if (const auto top = found.find(from); top != found.end()) return {top->second};
        std::map<std::string, int> names;
        for (auto& [path, one] : found) {
            if (out.size() >= kMostPlugins) break;
            names[userplugins::lower_name(one.name)]++;
            out.push_back(std::move(one));
        }
        for (One& one : out) one.again = names[userplugins::lower_name(one.name)] > 1;
        // (a copy of Vencord has its owner's plugins in userplugins, beside all of Vencord's)
        auto order = [](const One& one) { return std::make_pair((userplugins::lower_name("/" + one.dir).find("/userplugins/") == std::string::npos), userplugins::lower_name(one.name)); };
        std::stable_sort(out.begin(), out.end(), [&](const One& a, const One& b) { return order(a) < order(b); });
        return out;
    }
    // Exactly the plugin at this place, for an address of a file and for an update. main "": there is none.
    One at(const std::string& place, bool file) {
        std::lock_guard<std::mutex> lk(mu_);
        const std::string path = userplugins::lower_name(place), dir = file ? folder_of(path) : path.empty() ? "" : path + "/";
        const std::string index = index_of(dir);
        if (file && index != path) return paths_.count(path) && calls_it(path) ? make(path, false) : One{};
        return index.empty() ? One{} : make(index, true);
    }
    // Of a zip that is one plugin and is kept as it came: what its file is called.
    std::string stem() {
        const std::vector<One> all = find("");
        return stem_of(all.size() == 1 ? all[0] : One{});
    }
    // installed: the file it is an update for, which keeps its name.
    Packed pack(const One& one, const std::string& installed = "") {
        std::lock_guard<std::mutex> lk(mu_);
        Packed out;
        auto no = [&](std::string why) { out = {}; out.problem = std::move(why); return out; };
        // The plugins folder as the loader would see it with all of the repository in it: what it reads there is the plugin.
        const std::string all = "/r/all/", main = userplugins::lower_name(one.dir + one.main), dir = userplugins::lower_name(one.dir);
        std::string entry = all + main, root = entry.substr(0, entry.rfind('/'));
        if (one.folder) root.resize(root.rfind('/'));
        std::set<std::string> used, outside;
        bool twice = false;
        zip_.allow(kLooked);
        const userplugins::Plugin p = userplugins::collect(root, entry.substr(root.size() + 1), [&](const std::string& asked, std::string& src) {
            const std::string path = userplugins::lower_name(asked);
            if (path.compare(0, all.size(), all) != 0) return false;
            const std::string place = path.substr(all.size()), file = plain(place), there = written(file, userplugins::text_file(place));
            if (there.empty()) return false;
            if (file.compare(0, dir.size(), dir) != 0) { outside.insert(there); return false; }
            used.insert(place);
            twice = twice || zip_.twice(userplugins::lower_name(top_) + file);
            src = source(place);
            return problem().empty();
        });
        if (!problem().empty()) return no("Cinder can't use these files: " + problem());
        if (twice) return no("Two files of this plugin have the same name, or differ only in upper and lower case. Cinder can't tell which one is meant.");
        size_t bytes = 0;
        const std::string ending = userplugins::ending_of(main);
        const bool alone = !one.folder && used.size() == 1 && (installed.empty() || !userplugins::zip_file(installed));
        for (const std::string& path : used) {
            const bool text = userplugins::text_file(path);
            std::string name = written(plain(path), text).substr(dir.size());
            if (text && used.count(plain(path))) continue;   // (it is code too, and in there already)
            if (!alone && path == main) name = "index" + ending;
            // (a file that leads back to the main one by its old name would not find it)
            const bool back = !text && !alone && !one.folder && path != main && imports(path).count(main);
            if (back || !out.files.emplace(name, source(path)).second) return no("This plugin has files whose names Cinder can't put together. Copy its files into your plugins folder yourself.");
            bytes += out.files[name].size();
        }
        if (p.hash.empty() || bytes > kSaved) return no("This plugin's files are bigger than 5 MB.");
        const std::string stem = stem_of(one);
        if (alone) {
            out.name = installed.empty() ? stem + ending : installed;
            if (userplugins::ending_of(out.name) != ending) return no(kOtherShape);
            auto file = out.files.extract(out.files.begin());
            out.bytes = file.mapped();
            file.key() = out.name;
            out.files.insert(std::move(file));
        } else {
            out.name = installed.empty() ? stem + ".zip" : installed;
            if (!userplugins::zip_file(out.name)) return no(kOtherShape);
            out.index = "index" + ending;
            out.bytes = userplugins::stored_zip(out.files);
            // What Cinder will find in it is what was in the repository.
            userplugins::Zip made(out.bytes, kLooked);
            const userplugins::Plugin again = userplugins::collect("/u", "x/" + made.index(), [&](const std::string& path, std::string& src) {
                return path.compare(0, 5, "/u/x/") == 0 && made.read(path.substr(5), src);
            });
            std::set<std::string> read;
            for (const auto& [path, src] : again.files) read.insert(userplugins::lower_name(path));
            if (out.bytes.size() > kSaved) return no("This plugin's files are bigger than 5 MB.");
            if (read.size() != used.size()) return no("This plugin has files whose names Cinder can't put together. Copy its files into your plugins folder yourself.");
        }
        out.outside.assign(outside.begin(), outside.end());
        out.missing = missing(p, [&](const std::string& path) { const std::string l = userplugins::lower_name(path); return l.compare(0, all.size(), all) == 0 && paths_.count(l.substr(all.size())) > 0; });
        return out;
    }

    static constexpr size_t kSaved = 5u << 20;
    static constexpr const char* kOtherShape = "This plugin is made of other files now, so it can't take the place of the old one. Remove it on its page under Plugins, then add it again.";

private:
    static std::string plain(const std::string& path) { return userplugins::text_file(path) ? path.substr(0, path.size() - strlen(userplugins::kText)) : path; }
    // A file's path as it is written there, "" when there is none. text: any file, not only code.
    std::string written(const std::string& path, bool text) const {
        const auto it = paths_.find(path);
        if (it != paths_.end()) return it->second;
        const std::string other = text ? zip_.other(top_ + path) : "";
        return other.empty() ? "" : other.substr(top_.size());
    }
    std::string stem_of(const One& one) const {
        for (const std::string& name : {one.name, last_of(one.at()), name_}) if (const std::string s = file_stem(name); !s.empty()) return s;
        return "plugin";
    }
    static std::string folder_of(const std::string& path) { return path.substr(0, path.rfind('/') + 1); }
    static std::string last_of(const std::string& path) {
        const std::string file = path.substr(path.rfind('/') + 1);
        return file.substr(0, file.size() - userplugins::ending_of(file).size());
    }
    // What Vencord's build passes over, and what a repository has beside its plugins.
    static bool looked_at(const std::string& path) {
        for (size_t i = 0; i <= path.size();) {
            const size_t e = std::min(path.find('/', i), path.size());
            const std::string part = path.substr(i, e - i);
            if (part.empty() || part[0] == '.' || part[0] == '_') return false;
            if (e == path.size()) return userplugins::plugin_file(part) && part.find(".test.") == std::string::npos && part.find(".spec.") == std::string::npos;
            for (const char* other : {"node_modules", "dist", "build", "test", "tests", "scripts"}) if (part == other) return false;
            i = e + 1;
        }
        return false;
    }
    std::string index_of(const std::string& dir) const {
        for (const char* e : userplugins::kEndings) if (paths_.count(dir + "index" + e)) return dir + "index" + e;
        return "";
    }
    bool calls_it(const std::string& path) {
        const auto [it, fresh] = calls_.try_emplace(path);
        if (fresh) it->second = defines(source(path));
        return it->second;
    }
    const std::string& source(const std::string& path) {
        const auto [it, fresh] = sources_.try_emplace(path);
        if (fresh) zip_.read(top_ + path, it->second);
        return it->second;
    }
    std::string named_in(const std::string& path) {
        const auto all = userplugins::written_plugins(source(path));
        return all.empty() || !userplugins::good_name(all[0].name) ? "" : all[0].name;
    }
    One make(const std::string& main, bool folder) {
        One one;
        const std::string& path = paths_.at(main);
        one.dir = folder_of(path), one.main = path.substr(one.dir.size()), one.folder = folder;
        one.name = named_in(main);
        if (one.name.empty()) one.name = last_of(one.at());
        if (one.name.empty()) one.name = name_;
        return one;
    }
    // Every file below dir that its index file leads to.
    const std::set<std::string>& reached(const std::string& dir, const std::string& index) {
        const auto [it, fresh] = reached_.try_emplace(dir);
        if (!fresh) return it->second;
        std::vector<std::string> todo{index};
        while (!todo.empty()) {
            const std::string path = todo.back();
            todo.pop_back();
            if (!it->second.insert(path).second) continue;
            for (const std::string& to : imports(path)) if (to.compare(0, dir.size(), dir) == 0) todo.push_back(to);
        }
        return it->second;
    }
    const std::set<std::string>& imports(const std::string& path) {
        const auto [it, fresh] = imports_.try_emplace(path);
        if (fresh) for (const std::string& name : userplugins::relative_names(source(path))) {
            const std::string to = userplugins::resolve(userplugins::neighbour("/" + folder_of(path), userplugins::lower_name(name)), [&](const std::string& p) { return p[0] == '/' && paths_.count(p.substr(1)) > 0; });
            if (!to.empty()) it->second.insert(to.substr(1));
        }
        return it->second;
    }

    std::mutex mu_;   // (the window can ask for another one while the first is still being packed)
    userplugins::Zip zip_;
    std::string top_, name_;
    std::map<std::string, std::string> paths_;     // code below the top folder: its path in lower case -> as written
    std::map<std::string, std::string> sources_;   // read already
    std::map<std::string, bool> calls_;            // what defines() said
    std::map<std::string, std::set<std::string>> imports_, reached_;
};

}  // namespace user_pick
