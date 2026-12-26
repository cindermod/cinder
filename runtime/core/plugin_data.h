#pragma once
// The files that a plugin keeps for itself (js/cinder/native.js): plugin-data/<plugin>/<file>, beside the settings. A plugin
// names a file and never a path, so nothing outside is reached, and all of it has a limit.
// No Phoenix and no JS in here: test/dev_files_test.cpp runs it.
#include <algorithm>
#include <filesystem>
#include <functional>
#include <string>
#include <utility>
#include <vector>
#include "core/dev_files.h"

namespace plugin_data {
namespace fs = std::filesystem;

constexpr size_t kFile = 10u << 20, kAll = 50u << 20, kFiles = 500;

// Letters, digits, space and "-_.()" only, so it means the same on every system: "notes.json".
inline bool good_name(const std::string& name) {
    if (name.empty() || name.size() > 80 || name.front() == '.' || name.front() == ' ' || name.back() == '.' || name.back() == ' ') return false;
    for (char c : name)
        if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == ' ' || c == '-' || c == '_' || c == '.' || c == '(' || c == ')')) return false;
    std::string stem = name.substr(0, name.find('.'));   // (Windows' names for devices, with any ending)
    while (!stem.empty() && stem.back() == ' ') stem.pop_back();
    for (char& c : stem) if (c >= 'A' && c <= 'Z') c += 32;
    if (stem == "con" || stem == "prn" || stem == "aux" || stem == "nul" || stem == "conin$" || stem == "conout$") return false;
    return !(stem.size() == 4 && (stem.compare(0, 3, "com") == 0 || stem.compare(0, 3, "lpt") == 0) && stem[3] >= '0' && stem[3] <= '9');
}
// The plugin's folder, or empty. plugin: the name of its file or folder in userplugins, so it can be one.
inline fs::path folder(const fs::path& cinder, const std::string& plugin) {
    if (cinder.empty() || plugin.empty() || plugin == "." || plugin == ".." || plugin.find_first_of("/\\:") != std::string::npos || plugin.find('\0') != std::string::npos) return {};
    const fs::path all = cinder / "plugin-data", own = all / fs::path(std::u8string(plugin.begin(), plugin.end()));
    std::error_code ec;   // a link leads somewhere else
    if (fs::is_symlink(fs::symlink_status(all, ec)) || fs::is_symlink(fs::symlink_status(own, ec))) return {};
    return own;
}
inline bool plain(const fs::path& file) {
    std::error_code ec;
    return fs::symlink_status(file, ec).type() == fs::file_type::regular;
}

// Its files with their sizes, by name.
inline std::vector<std::pair<std::string, size_t>> list(const fs::path& own) {
    std::vector<std::pair<std::string, size_t>> out;
    std::error_code ec;
    if (own.empty()) return out;
    for (fs::directory_iterator it(own, ec), end; !ec && it != end && out.size() < 2 * kFiles; it.increment(ec)) {
        const std::u8string u = it->path().filename().u8string();
        const std::string name(u.begin(), u.end());
        std::error_code size;
        if (good_name(name) && plain(it->path())) out.push_back({name, (size_t)it->file_size(size)});
    }
    std::sort(out.begin(), out.end());
    return out;
}
inline bool read(const fs::path& own, const std::string& name, std::string& out) {
    if (own.empty() || !good_name(name) || !plain(own / name)) return false;
    std::error_code ec;
    return fs::file_size(own / name, ec) <= kFile && !ec && dev_files::read(own / name, out);
}
// "" when it is there, or why not.
inline std::string write(const fs::path& own, const std::string& name, const std::string& bytes, const dev_files::Write& write) {
    if (own.empty()) return "the plugin's folder can't be used";
    if (!good_name(name)) return "a file's name can have letters, digits, spaces and -_.() in it, up to 80";
    if (bytes.size() > kFile) return "a file can have up to 10 MB";
    size_t all = bytes.size(), files = 1;
    for (const auto& [other, size] : list(own)) {
        std::string a = other, b = name;   // (one file on Windows and macOS)
        for (std::string* s : {&a, &b}) for (char& c : *s) if (c >= 'A' && c <= 'Z') c += 32;
        if (a != b) all += size, files++;
    }
    if (all > kAll) return "all files of a plugin can have up to 50 MB";
    if (files > kFiles) return "a plugin can have up to 500 files";
    std::error_code ec;
    if (const auto t = fs::symlink_status(own / name, ec).type(); t != fs::file_type::not_found && t != fs::file_type::regular) return "there is something else with this name";
    fs::create_directories(own, ec);
    return write(own / name, bytes) ? "" : "the file could not be written";
}
inline bool remove(const fs::path& own, const std::string& name) {
    std::error_code ec;
    return !own.empty() && good_name(name) && plain(own / name) && fs::remove(own / name, ec);
}

}  // namespace plugin_data
