#pragma once
// "Add Plugin": puts a file that the user picked into the plugins folder. Whether it runs is asked there as for any other.
// No Phoenix and no JS in here: test/dev_files_test.cpp runs it.
#include <filesystem>
#include <fstream>
#include <functional>
#include <iterator>
#include <string>
#include "core/user_plugins.h"
#include "core/user_zips.h"
#include "core/user_remove.h"
#include "core/zip_read.h"

namespace user_add {
namespace fs = std::filesystem;
using Write = std::function<bool(const fs::path&, const std::string&)>;

struct Added {
    bool ok = false;        // it is in the folder now
    bool replaced = false;  // ... and the one from before is in userplugins-removed
    std::string text;       // why the file was refused or already there
    std::string key{};      // newly added item, for clearing a previous download source
};

// The ending of a file that can be a plugin, in lower case, or "".
inline std::string ending(const std::string& name) {
    if (userplugins::zip_file(name)) return ".zip";
    return userplugins::plugin_file(name) ? userplugins::ending_of(name) : "";
}

// A file can grow or disappear between preview and save. Never read more
// than the approved size limit or use an incomplete read as the previous copy.
inline bool read_current(const fs::path& path, size_t limit, std::string& out) {
    std::error_code ec;
    if (fs::symlink_status(path, ec).type() != fs::file_type::regular) return false;
    const auto size = fs::file_size(path, ec);
    if (ec || size > limit || size > userplugins::kMaxBytes) return false;
    std::ifstream input(path, std::ios::binary);
    if (!input) return false;
    std::string bytes((size_t)size, char{});
    if (!input.read(bytes.data(), (std::streamsize)size)) return false;
    if (input.peek() != std::char_traits<char>::eof() || input.bad() || !input.eof()) return false;
    out.swap(bytes);
    return true;
}

// The system's file window gave an error and no bytes. name: "" when no file was chosen, so there was no window.
inline Added not_opened(const std::string& name, const std::string& error) {
    if (name.empty()) {   // (its own words first: a toast shows about 60 letters)
        std::string said = error + ".";
        if (said[0] >= 'a' && said[0] <= 'z') said[0] = (char)(said[0] - 'a' + 'A');
        return {false, false, said};
    }
    return {false, false, "The file couldn't be opened."};
}

// A new file `name`, before anybody is asked about it: which one is in its place already, for the user, or "". The same plugin
// can be there as a folder, a zip or a file, and in other letters.
inline std::string taken(const fs::path& plugins, const std::string& name) {
    auto stem = [](const std::string& s) { return userplugins::lower_name(s.substr(0, s.size() - ending(s).size())); };
    std::error_code ec;
    for (fs::directory_iterator it(plugins, ec), end; !ec && it != end; it.increment(ec)) {
        std::string there;
        try { const auto u = it->path().filename().u8string(); there.assign(u.begin(), u.end()); } catch (const std::exception&) { continue; }
        if (stem(there) == stem(name)) return "You already have " + plugin_notes::short_name(there) + " in your plugins folder. If it came from a link, look for an update on its page under Plugins. Else remove it there first.";
    }
    return "";
}

// name: the file's own, in UTF-8. Only an explicit update may replace a file, and only the version the user reviewed.
inline Added add(const fs::path& cinder, const std::string& name, const std::string& bytes, const Write& write, const std::string* previous = nullptr) {
    auto no = [](std::string why) { return Added{false, false, std::move(why)}; };
    const std::string e = ending(name), stem = name.substr(0, name.size() - e.size());
    if (e.empty()) return no("Choose a .tsx, .ts, .jsx, .js or .zip file. Use lowercase source extensions. A .d.ts file only declares types.");
    if (cinder.empty() || !userplugins::good_name(name) || name.size() > 200 || name.find_first_of("/\\:*?\"<>|") != std::string::npos) return no("Cinder can't use a file with this name. Give it another one.");
    if (e != ".zip" && stem == "index") return no("This is one file of a plugin with its own folder. Put that folder into a zip, then add the zip.");
    if (bytes.empty()) return no("The file is empty.");
    if (bytes.size() > userplugins::kMaxBytes) return no("The file is too big for a plugin. It can have up to 64 MB.");
    const fs::path plugins = cinder / "userplugins", file{std::u8string(name.begin(), name.end())};
    std::error_code ec;
    std::string key = name;
    if (e == ".zip") {
        const userplugins::Zip zip(bytes, userplugins::kMaxBytes);
        if (!zip.problem().empty()) return no("Cinder can't use this zip: " + zip.problem());
        key = stem + "/" + zip.index();
        if (fs::exists(plugins / file.stem(), ec)) return no("Your plugins folder has a folder with this name, and Cinder would use that one. Remove that plugin first.");
    }
    fs::create_directories(plugins, ec);
    const fs::file_status there = fs::symlink_status(plugins / file, ec);
    if (there.type() == fs::file_type::regular) {
        std::string current;
        if (!read_current(plugins / file, userplugins::kMaxBytes, current))
            return no("The existing plugin could not be read completely or exceeds 64 MB.");
        if (current == bytes) return {true, false, plugin_notes::short_name(name) + " is already in your plugins folder."};
        if (!previous) return no("A plugin with this file name already exists. Remove it first or choose a different name.");
        if (*previous != current) return no("The installed plugin changed. Check for an update again.");
    } else if (there.type() != fs::file_type::not_found) return no("Your plugins folder has a folder with this name already.");
    else if (previous) return no("The plugin is no longer installed.");
    // Written beside the folder first, so a full disk changes nothing in it.
    const fs::path away = cinder / "userplugins-removed";
    fs::create_directories(away, ec);
    const std::string more = user_remove::stuck(""), failed = "The plugin couldn't be saved. Check if your disk is full." + (more.empty() ? "" : " " + more);
    if (ec || fs::symlink_status(away, ec).type() != fs::file_type::directory) return no(failed);
    // Reserve a fresh directory. An earlier attempt or a removed plugin can
    // own any existing name, including the former <name>.adding path.
    fs::path dir, old;
    for (int i = 0; i < 1000; ++i) {
        const auto candidate = away / (".adding-" + std::to_string(i));
        if (fs::create_directory(candidate, ec)) { dir = candidate; break; }
        if (ec && ec != std::errc::file_exists) return no(failed);
    }
    if (dir.empty()) return no(failed);
    const auto next = dir / "incoming";
    struct Scratch {
        fs::path file, folder;
        ~Scratch() {
            std::error_code ignored;
            fs::remove(file, ignored);
            fs::remove(folder, ignored);   // only if empty
        }
    } scratch{next, dir};
    if (!write(next, bytes)) return no(failed);
    // Writing can take time. Check the reviewed file again before moving it.
    if (fs::symlink_status(plugins / file, ec).type() != there.type())
        return no("The plugins folder changed. Check the file again.");
    if (previous) {
        std::string current;
        if (!read_current(plugins / file, previous->size(), current) || current != *previous)
            return no("The installed plugin changed. Check for an update again.");
    }
    if (there.type() == fs::file_type::regular && !user_remove::move_away(cinder, name, &old)) {
        return no(std::string("The version from before couldn't be moved away. ") + user_remove::stuck("Close the programs that have it open, then try again."));
    }
    fs::rename(next, plugins / file, ec);
    if (!ec) return {true, !old.empty(), "", key};
    if (!old.empty()) fs::rename(old, plugins / file, ec);
    return no(failed);
}

}  // namespace user_add
