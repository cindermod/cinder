#pragma once
// The names that the files of the user plugins folder have in the JavaScript engine: "user plugin 3 of 5", and
// "user plugin 3 of 5, file 2" for what one imports. The engine writes a module's name into its errors, and people share
// the log. A path has the name of a user in it, and a file can be called anything: so the engine never gets to know one.
// Only the core has the paths. No Phoenix and no JS in here: test/user_modules_test.cpp runs it.
#include <algorithm>
#include <map>
#include <string>
#include <vector>

class UserModules {
public:
    // The plugins' files, "<folder>/name.tsx" or "<folder>/name/index.tsx" (or .ts, .jsx, .js), in the order they load: by name, as Windows
    // lists them. A folder "name" comes before "name.tsx": of two plugins with one name, the first counts. root: that folder.
    void plugins(std::vector<std::string> files, const std::string& root) {
        root_ = root;
        auto key = [&](std::string f) {
            if (const size_t n = folder_of(f)) f.resize(n - 1);
            for (char& c : f) if (c >= 'a' && c <= 'z') c = (char)(c - 32);
            return f;
        };
        std::sort(files.begin(), files.end(), [&](const std::string& a, const std::string& b) {
            const std::string x = key(a), y = key(b);
            return x != y ? x < y : a < b;
        });
        files_ = std::move(files);
        for (size_t i = 0; i < files_.size(); i++) add(files_[i], "user plugin " + std::to_string(i + 1) + " of " + std::to_string(files_.size()));
    }
    const std::vector<std::string>& plugins() const { return files_; }
    const std::string& root() const { return root_; }
    // A plugin that came or changed while Discord runs, with its number. Its path is its own ("<root>\x01<n>/...": userplugins::moved).
    void later(const std::string& file, int number) {
        if (names_.count(file)) return;
        const std::string name = "user plugin " + std::to_string(number);
        int n = 2;
        while (paths_.count(name + ", version " + std::to_string(n))) n++;
        files_.push_back(file);
        add(file, name + ", version " + std::to_string(n));
    }

    // The engine's name for a file: the same one every time.
    std::string name(const std::string& path) {
        if (auto it = names_.find(path); it != names_.end()) return it->second;
        std::string owner = "a user plugin";
        for (const std::string& f : files_) {
            const size_t folder = folder_of(f);
            if (folder && path.compare(0, folder, f, 0, folder) == 0) owner = names_[f];
        }
        const int n = ++count_[owner] + 1;
        add(path, owner + ", file " + std::to_string(n));
        return names_[path];
    }
    // Another name for a file that has a new text now: the engine keeps a module for good, under the name that it had.
    void renew(const std::string& path) {
        names_.erase(path);
        name(path);
    }
    // The file with that name in the engine, or null: no user plugin's.
    const std::string* path(const std::string& name) const {
        auto it = paths_.find(name);
        return it == paths_.end() ? nullptr : &it->second;
    }

    // The folder of the plugin that a file belongs to ("<folder>/name"), or "": it is a plugin in a single file, or none.
    std::string own_folder(const std::string& path) const {
        for (const std::string& f : files_)
            if (const size_t n = folder_of(f); n && path.compare(0, n, f, 0, n) == 0) return f.substr(0, n - 1);
        return "";
    }

    // An error's text with the files' own names instead, for whoever looks at the plugin's page. Never for the log.
    std::string readable(std::string text) const {
        for (auto it = paths_.rbegin(); it != paths_.rend(); ++it) {   // backwards: "..., file 12" before "..., file 1", and that before the plugin
            size_t from = 0;
            for (const auto& f : files_)
                if (const size_t n = folder_of(f); n && it->second.compare(0, n, f, 0, n) == 0) from = n;
            if (!from) from = it->second.rfind('/') + 1;
            for (size_t at = 0; (at = text.find(it->first, at)) != std::string::npos;) {
                const size_t end = at + it->first.size();
                if (end < text.size() && text[end] >= '0' && text[end] <= '9') { at = end; continue; }
                text.replace(at, end - at, it->second, from);
                at += it->second.size() - from;
            }
        }
        return text;
    }

private:
    // The length of a plugin's own folder with its slash, 0 for one that is a single file: also for an index.tsx that lies
    // directly in the user plugins folder, which is everybody's.
    size_t folder_of(const std::string& f) const {
        const size_t slash = f.rfind('/');
        if (slash == std::string::npos || slash == 0 || (f.compare(0, root_.size(), root_) == 0 && (slash == root_.size() || (f[root_.size()] == '\x01' && f.find('/', root_.size()) == slash)))) return 0;
        const std::string n = f.substr(slash + 1);
        return n == "index.tsx" || n == "index.ts" || n == "index.jsx" || n == "index.js" ? slash + 1 : 0;
    }
    void add(const std::string& path, const std::string& name) { names_[path] = name; paths_[name] = path; }

    std::string root_;
    std::vector<std::string> files_;
    std::map<std::string, std::string> names_, paths_;
    std::map<std::string, int> count_;
};
