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
    // The plugins' files, "<folder>/name.js" or "<folder>/name/index.js", in the order they load: by name, as Windows
    // lists them. A folder "name" comes before "name.js": of two plugins with one name, the first counts.
    void plugins(std::vector<std::string> files) {
        auto key = [](std::string f) {
            if (in_folder(f)) f.resize(f.size() - kIndex.size());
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
    // Plugin development: one that turned up while Discord runs. The others keep their numbers.
    void add_plugin(const std::string& file) {
        files_.push_back(file);
        const std::string n = std::to_string(files_.size());
        add(file, "user plugin " + n + " of " + n);
    }
    // ... and one whose files changed. The engine keeps every module it has read under its name, so what a plugin
    // imports gets a new one. The plugin's own file keeps its number.
    void renew(const std::vector<std::string>& files) {
        for (const std::string& f : files)
            if (std::find(files_.begin(), files_.end(), f) == files_.end()) names_.erase(f);
    }

    // The engine's name for a file: the same one every time.
    std::string name(const std::string& path) {
        if (auto it = names_.find(path); it != names_.end()) return it->second;
        std::string owner = "a user plugin";
        for (const std::string& f : files_) {
            const size_t folder = f.size() - kIndex.size() + 1;   // with its slash
            if (in_folder(f) && path.compare(0, folder, f, 0, folder) == 0) owner = names_[f];
        }
        const int n = ++count_[owner] + 1;
        add(path, owner + ", file " + std::to_string(n));
        return names_[path];
    }
    // The file with that name in the engine, or null: no user plugin's.
    const std::string* path(const std::string& name) const {
        auto it = paths_.find(name);
        return it == paths_.end() ? nullptr : &it->second;
    }

private:
    inline static const std::string kIndex = "/index.js";
    static bool in_folder(const std::string& f) { return f.size() > kIndex.size() && f.compare(f.size() - kIndex.size(), kIndex.size(), kIndex) == 0; }
    void add(const std::string& path, const std::string& name) { names_[path] = name; paths_[name] = path; }

    std::vector<std::string> files_;
    std::map<std::string, std::string> names_, paths_;
    std::map<std::string, int> count_;
};
