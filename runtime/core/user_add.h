#pragma once
// "Add Plugin": puts a file that the user picked into the plugins folder. Whether it runs is asked there as for any other.
// No Phoenix and no JS in here: test/dev_files_test.cpp runs it.
#include <filesystem>
#include <fstream>
#include <functional>
#include <iterator>
#include <string>
#include "core/user_plugins.h"
#include "core/user_remove.h"
#include "core/zip_read.h"

namespace user_add {
namespace fs = std::filesystem;
using Write = std::function<bool(const fs::path&, const std::string&)>;

struct Added {
    bool ok = false;        // it is in the folder now
    bool replaced = false;  // ... and the one from before is in userplugins-removed
    std::string text;       // for the user, when it isn't, or when it was there already
};

// The ending of a file that can be a plugin, in lower case, or "".
inline std::string ending(const std::string& name) {
    const size_t dot = name.rfind('.');
    std::string e = dot == std::string::npos || dot == 0 ? "" : name.substr(dot);
    for (char& c : e) if (c >= 'A' && c <= 'Z') c += 32;
    if (e == ".zip") return e;
    for (const char* k : userplugins::kEndings) if (e == k) return e;
    return "";
}

// name: the file's own, in UTF-8. Nothing is overwritten: another file of that name moves to userplugins-removed first.
inline Added add(const fs::path& cinder, const std::string& name, const std::string& bytes, const Write& write) {
    auto no = [](std::string why) { return Added{false, false, std::move(why)}; };
    const std::string e = ending(name), stem = name.substr(0, name.size() - e.size());
    if (e.empty()) return no("That is no plugin. Choose a .tsx, .ts, .jsx, .js or .zip file.");
    if (cinder.empty() || !userplugins::good_name(name) || name.size() > 200 || name.find_first_of("/\\:*?\"<>|") != std::string::npos) return no("Cinder can't use a file with this name. Give it another one.");
    if (stem == "index") return no("This is one file of a plugin with its own folder. Put that folder into a zip, then add the zip.");
    if (bytes.empty()) return no("The file is empty.");
    if (bytes.size() > userplugins::kMaxBytes) return no("The file is too big for a plugin. It can have up to 64 MB.");
    const fs::path plugins = cinder / "userplugins", file{std::u8string(name.begin(), name.end())};
    std::error_code ec;
    if (e == ".zip") {
        const userplugins::Zip zip(bytes, userplugins::kMaxBytes);
        if (!zip.problem().empty()) return no("Cinder can't use this zip: " + zip.problem());
        if (fs::exists(plugins / file.stem(), ec)) return no("Your plugins folder has a folder with this name, and Cinder would use that one. Remove that plugin first.");
    }
    fs::create_directories(plugins, ec);
    const fs::file_status there = fs::symlink_status(plugins / file, ec);
    if (there.type() == fs::file_type::regular) {
        std::ifstream f(plugins / file, std::ios::binary);
        if (f && std::string(std::istreambuf_iterator<char>(f), {}) == bytes) return {true, false, plugin_notes::short_name(name) + " is already in your plugins folder."};
    } else if (there.type() != fs::file_type::not_found) return no("Your plugins folder has a folder with this name already.");
    // Written beside the folder first, so a full disk changes nothing in it.
    const fs::path away = cinder / "userplugins-removed";
    fs::path next = away / file, old;
    next += ".adding";
    fs::create_directories(away, ec);
    const std::string failed = "The plugin couldn't be saved. Check if your disk is full.";
    if (!write(next, bytes)) { fs::remove(next, ec); return no(failed); }
    if (there.type() == fs::file_type::regular && !user_remove::move_away(cinder, name, &old)) {
        fs::remove(next, ec);
        return no("The version from before couldn't be moved away. Close the programs that have it open, then try again.");
    }
    fs::rename(next, plugins / file, ec);
    if (!ec) return {true, !old.empty(), ""};
    if (!old.empty()) fs::rename(old, plugins / file, ec);
    fs::remove(next, ec);
    return no(failed);
}

}  // namespace user_add
